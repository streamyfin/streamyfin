import { File, Paths } from "expo-file-system";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { toast } from "sonner-native";
import {
  DOWNLOAD_FAILURE_TOAST_DURATION_MS,
  DOWNLOAD_PART_FILE_SUFFIX,
  DOWNLOAD_PART_VALIDATOR_SUFFIX,
} from "@/constants/Downloads";
import type { ActiveDownload } from "@/modules";
import { BackgroundDownloader } from "@/modules";
import { getHeadersForUrl } from "@/utils/customHeaders";
import {
  expectedDownloadSize,
  isTruncatedDownload,
} from "@/utils/downloadSize";
import { logAndCaptureError } from "@/utils/log";
import { downloadFailureReason } from "../downloadErrors";
import { deletePendingDownloadFiles } from "../fileOperations";
import {
  getNotificationContent,
  sendDownloadNotification,
} from "../notifications";
import {
  finalizePendingDownload,
  getPendingDownload,
  getPendingDownloads,
  type PendingDownload,
  pendingDownloadFileUri,
  removePendingDownload,
  updatePendingDownload,
} from "../pendingDownloads";
import type { JobStatus } from "../types";
import { getDownloadToastId, isPlainFileName, uriToFilePath } from "../utils";

interface UseDownloadReconciliationProps {
  setProcesses: (updater: (prev: JobStatus[]) => JobStatus[]) => void;
  onDataChange?: () => void;
}

// Once per JS runtime, not per provider mount — remounts must not re-enqueue anything.
let hasReconciled = false;

function jobFromRecord(
  record: PendingDownload,
  status: "queued" | "downloading" | "paused",
): JobStatus {
  return {
    id: record.itemId,
    inputUrl: record.inputUrl,
    item: record.item,
    itemId: record.itemId,
    deviceId: record.deviceId,
    progress: status === "paused" ? (record.progress ?? 0) : 0,
    status,
    timestamp: new Date(),
    mediaSource: record.mediaSource,
    maxBitrate: record.maxBitrate,
    bytesDownloaded: status === "paused" ? (record.bytesDownloaded ?? 0) : 0,
    estimatedTotalSizeBytes:
      status === "paused" ? record.estimatedTotalSizeBytes : undefined,
    trickPlayData: record.trickPlayData,
    introSegments: record.introSegments,
    creditSegments: record.creditSegments,
    recapSegments: record.recapSegments,
    commercialSegments: record.commercialSegments,
    previewSegments: record.previewSegments,
    audioStreamIndex: record.audioStreamIndex,
    subtitleStreamIndex: record.subtitleStreamIndex,
  };
}

/**
 * Size of the record's finished video, or 0 when there is none. A stored name with a path in it is
 * never looked up, so such a record is never taken for finished.
 */
function completedFileSize(record: PendingDownload): number {
  if (!isPlainFileName(record.videoFileName)) return 0;
  const file = new File(Paths.document, record.videoFileName);
  return file.exists ? (file.size ?? 0) : 0;
}

/**
 * Bytes of a continuable partial download, or 0. Android stages transfers in
 * `<video>.part` beside its `.part.validator` (the response the bytes belong to); both
 * surviving a process death is exactly what a user pause keeps, and what a resume splices
 * onto. Without the validator the bytes belong to no known file, so they are not continued.
 * iOS keeps partials in URLSession's own store, never in Documents, so this is 0 there --
 * its equivalent pause arrives through the native task list instead.
 */
function resumablePartialSize(record: PendingDownload): number {
  if (!isPlainFileName(record.videoFileName)) return 0;
  const part = new File(
    Paths.document,
    `${record.videoFileName}${DOWNLOAD_PART_FILE_SUFFIX}`,
  );
  const validator = new File(
    Paths.document,
    `${record.videoFileName}${DOWNLOAD_PART_VALIDATOR_SUFFIX}`,
  );
  if (!part.exists || !validator.exists) return 0;
  return part.size ?? 0;
}

/**
 * Hands a record back to the native queue, with the headers it has to be sent
 * with. Returns whether the record survived — a failed re-enqueue drops it.
 */
async function reEnqueue(
  record: PendingDownload,
  headers?: Record<string, string>,
): Promise<boolean> {
  try {
    const destinationPath = uriToFilePath(pendingDownloadFileUri(record));
    const taskId = await BackgroundDownloader.enqueueDownload(
      record.inputUrl,
      destinationPath,
      record.activityMetadata,
      headers,
    );
    if (taskId !== -1) {
      updatePendingDownload(record.itemId, { status: "downloading", taskId });
    }
    return true;
  } catch (error) {
    // Dropping the record permanently loses the download without any user
    // signal, so report it.
    logAndCaptureError("Re-enqueueing interrupted download failed", error, {
      itemType: record.item?.Type,
    });
    removePendingDownload(record.itemId);
    deletePendingDownloadFiles(record);
    return false;
  }
}

/**
 * Settles pending download records left behind by a previous JS runtime.
 *
 * The native layer keeps transferring after the app dies and moves the finished file into place on
 * relaunch — but it cannot write the downloads database. On startup each persisted record is
 * matched against reality:
 *
 * - task still running natively → resurrect the UI process; progress events flow again
 * - paused (by the record, or natively) → resurrect the UI process as paused. A pause native
 *   has forgotten (Android keeps it in memory) is handed back first, before anything is
 *   re-enqueued, so the queue stays held behind it. A paused record whose video is finished is
 *   not a pause: the resume started and completed while JS was dead
 * - still queued natively (iOS persists its queue and re-arms it on launch) → resurrect the UI
 *   process as queued; native starts it when its turn comes. Custom proxy headers don't survive
 *   that persistence, so a download that needs them is re-queued with them
 * - never started (`queued`) and native lost it (Android process death) → re-enqueue as a backstop
 * - video file exists → the download finished while JS was dead; finalize it into the database
 * - downloading, no task, no finished file, but a continuable `.part` survived (Android process
 *   death) → resurrect as paused, with the partial's progress; resuming continues it
 * - started but no task and no file → genuinely lost (e.g. force-quit cancels background
 *   transfers); drop the record
 */
export function useDownloadReconciliation({
  setProcesses,
  onDataChange,
}: UseDownloadReconciliationProps) {
  const { t } = useTranslation();

  useEffect(() => {
    if (Platform.isTV || hasReconciled) return;
    hasReconciled = true;

    (async () => {
      const pending = getPendingDownloads();
      if (pending.length === 0) return;

      let active: ActiveDownload[] = [];
      try {
        active = await BackgroundDownloader.getActiveDownloads();
      } catch (error) {
        // An empty list here makes the loop below misclassify every
        // in-flight download as lost or completed.
        logAndCaptureError("Querying native downloads failed", error);
      }
      const nativeByItemId = new Map(
        active
          .filter((download) => download.itemId)
          .map((download) => [download.itemId as string, download]),
      );

      // Before the loop re-enqueues anything: native holds its queue behind a pause, but only one it
      // knows of.
      for (const snapshot of pending) {
        const record = getPendingDownload(snapshot.itemId);
        if (
          record?.status === "paused" &&
          !nativeByItemId.has(record.itemId) &&
          completedFileSize(record) === 0
        ) {
          try {
            BackgroundDownloader.restorePausedDownload(
              record.itemId,
              record.inputUrl,
              uriToFilePath(pendingDownloadFileUri(record)),
            );
          } catch (error) {
            logAndCaptureError("Restoring a paused download failed", error, {
              itemType: record.item?.Type,
            });
          }
        }
      }

      const restored: JobStatus[] = [];

      for (const snapshot of pending) {
        // Re-read the record: events land while this loop awaits below (a connection pause, a
        // completion, a cancel), and branching on the snapshot taken at launch would write
        // that stale state back over them.
        const record = getPendingDownload(snapshot.itemId);
        if (!record) continue;
        const nativeTask = nativeByItemId.get(record.itemId);

        if (nativeTask?.state === "queued") {
          // A queued task hasn't sent its request yet, and the headers it was
          // enqueued with are gone (they must not be written to the App Group
          // container). Behind a gateway it would start and 403, so it is
          // re-armed with them; without headers it can simply carry on.
          const headers = getHeadersForUrl(record.inputUrl, {});
          if (!headers) {
            console.log(
              `[RECONCILE] Still queued natively: ${record.item.Name}`,
            );
            restored.push(jobFromRecord(record, "queued"));
            continue;
          }

          console.log(
            `[RECONCILE] Re-arming queued download with headers: ${record.item.Name}`,
          );
          BackgroundDownloader.cancelQueuedDownload(record.inputUrl);
          if (await reEnqueue(record, headers)) {
            restored.push(jobFromRecord(record, "queued"));
          }
          continue;
        }

        // A pause whose answer never reached JS (the app died while native paused) is still a
        // pause: native reports it, the record does not know it yet. A record JS itself paused
        // after the native snapshot was taken (its connection dropped during this loop) outranks
        // that snapshot's now-stale "running": writing downloading back would resurrect a card
        // for a transfer native has stopped, holding the queue. The two pauses are told apart by
        // the interrupted task: a pause received during this loop names the very task the snapshot
        // still calls running, while a persisted pause's marker is an earlier task's -- and a
        // persisted paused record beside a running native task is a resume a previous process
        // began and JS never recorded, adopted below as downloading.
        if (record.status === "paused" || nativeTask?.state === "paused") {
          const finishedWhileDead =
            !nativeTask && completedFileSize(record) > 0;
          const pausedDuringLoop =
            record.status === "paused" &&
            record.interruptedTaskId !== undefined &&
            nativeTask?.state === "running" &&
            record.interruptedTaskId === nativeTask.taskId;
          const nativeRunning =
            nativeTask?.state === "running" && !pausedDuringLoop;
          if (!nativeRunning && !finishedWhileDead) {
            // Native can report a pause that kept nothing (a failed resume-data write, a
            // transcode, expired data). The record may still carry the progress of a file that
            // was replaced, and a later process would restore it as paused at a percentage the
            // next resume cannot reach: reset it, persisted and displayed, unless something says
            // the bytes survived. Native's snapshot is the first word. Without one, a pause the
            // event handler already processed (interruptedTaskId) is current, and otherwise the
            // partial left on disk is all the evidence there is (iOS keeps its partials
            // outside Documents, so nothing there reads as kept).
            const kept =
              nativeTask?.state === "paused"
                ? nativeTask.kept !== false
                : record.interruptedTaskId !== undefined ||
                  resumablePartialSize(record) > 0;
            const pausedRecord = kept
              ? record
              : { ...record, progress: 0, bytesDownloaded: 0 };
            console.log(`[RECONCILE] Still paused: ${record.item.Name}`);
            updatePendingDownload(record.itemId, {
              status: "paused",
              taskId: undefined,
              ...(kept ? {} : { progress: 0, bytesDownloaded: 0 }),
            });
            restored.push(jobFromRecord(pausedRecord, "paused"));
            continue;
          }
        }

        if (nativeTask) {
          console.log(`[RECONCILE] Still downloading: ${record.item.Name}`);
          updatePendingDownload(record.itemId, {
            status: "downloading",
            taskId: nativeTask.taskId,
          });
          restored.push(jobFromRecord(record, "downloading"));
          continue;
        }

        const finishedSize = completedFileSize(record);
        if (finishedSize > 0) {
          const expectedBytes = expectedDownloadSize(
            record.mediaSource,
            record.maxBitrate?.value,
            record.item.RunTimeTicks,
          );
          if (isTruncatedDownload(finishedSize, expectedBytes)) {
            // The transfer ended early while the app was dead (e.g. a
            // length-less stream cut after its header): the file on disk is
            // not the finished download it looks like. Drop it instead of
            // finalizing an unplayable file, and tell the user it failed as
            // the live completion path does — the record is gone either way,
            // so without this the download vanishes silently on relaunch.
            console.log(
              `[RECONCILE] Truncated download dropped: ${record.item.Name}`,
            );
            logAndCaptureError(
              "Downloaded file is far smaller than expected",
              new Error(
                `Truncated download: ${finishedSize} of ~${expectedBytes} bytes`,
              ),
              { itemType: record.item?.Type },
            );
            removePendingDownload(record.itemId);
            deletePendingDownloadFiles(record);
            const notificationContent = getNotificationContent(
              record.item,
              t,
              downloadFailureReason(
                "unexpected end of stream",
                !!record.mediaSource.TranscodingUrl,
              ),
            );
            const notified = await sendDownloadNotification(
              notificationContent.title,
              notificationContent.body,
            );
            const toastId = getDownloadToastId(record.itemId);
            if (notified) {
              toast.dismiss(toastId);
            } else {
              toast.error(notificationContent.title, {
                id: toastId,
                description: notificationContent.body,
                duration: DOWNLOAD_FAILURE_TOAST_DURATION_MS,
              });
            }
            continue;
          }
          console.log(
            `[RECONCILE] Completed while app was dead: ${record.item.Name}`,
          );
          finalizePendingDownload(record, finishedSize);
          onDataChange?.();
          continue;
        }

        if (record.status === "queued") {
          // Backstop: native lost the queued item (Android queue dies with the process; on iOS
          // this only fires if the persisted queue failed to restore).
          console.log(`[RECONCILE] Re-enqueueing: ${record.item.Name}`);
          if (await reEnqueue(record, getHeadersForUrl(record.inputUrl, {}))) {
            restored.push(jobFromRecord(record, "queued"));
          }
          continue;
        }

        // The process died mid-transfer (Android): native is gone, but its continuable .part
        // and validator are on disk -- exactly what a user pause keeps. The download becomes
        // a pause at the partial's progress instead of being dropped for a fresh download
        // from zero. (A transcode's .part has no validator beside it, so it still drops.)
        const partialSize =
          record.status === "downloading" ? resumablePartialSize(record) : 0;
        if (partialSize > 0) {
          console.log(
            `[RECONCILE] Process died mid-download, pausing at the partial: ${record.item.Name}`,
          );
          // A continuable partial is a direct file's bytes (a transcode has no validator), so
          // the source Size is its true total when known; the bitrate estimate can undershoot
          // a direct file and would inflate the paused percentage.
          const expectedBytes =
            record.mediaSource.Size && record.mediaSource.Size > 0
              ? record.mediaSource.Size
              : expectedDownloadSize(
                  record.mediaSource,
                  record.maxBitrate?.value,
                  record.item.RunTimeTicks,
                );
          const estimatedTotalSizeBytes =
            expectedBytes ?? record.estimatedTotalSizeBytes;
          const progress =
            estimatedTotalSizeBytes && estimatedTotalSizeBytes > 0
              ? Math.min(
                  99,
                  Math.floor((partialSize / estimatedTotalSizeBytes) * 100),
                )
              : (record.progress ?? 0);
          updatePendingDownload(record.itemId, {
            status: "paused",
            taskId: undefined,
            progress,
            bytesDownloaded: partialSize,
            estimatedTotalSizeBytes,
          });
          try {
            BackgroundDownloader.restorePausedDownload(
              record.itemId,
              record.inputUrl,
              uriToFilePath(pendingDownloadFileUri(record)),
            );
          } catch (error) {
            logAndCaptureError("Restoring a paused download failed", error, {
              itemType: record.item?.Type,
            });
          }
          restored.push(
            jobFromRecord(
              {
                ...record,
                progress,
                bytesDownloaded: partialSize,
                estimatedTotalSizeBytes,
              },
              "paused",
            ),
          );
          continue;
        }

        console.log(`[RECONCILE] Lost download dropped: ${record.item.Name}`);
        removePendingDownload(record.itemId);
        deletePendingDownloadFiles(record);
      }

      if (restored.length > 0) {
        setProcesses((prev) => {
          const known = new Set(prev.map((process) => process.id));
          return [
            ...prev,
            // A completion event may have finalized (and removed) a record while the native query
            // above was in flight. One landing after an item's iteration (its connection drops
            // during a later record's awaits) leaves its record correctly paused while the
            // snapshot restored it downloading: rebuild each restored process from the record's
            // current state rather than dropping it, which would strand a paused download with
            // no card (this pass runs once per launch) while native holds the queue behind it.
            ...restored.flatMap((process) => {
              const current = getPendingDownload(process.id);
              return current && !known.has(process.id)
                ? [jobFromRecord(current, current.status)]
                : [];
            }),
          ];
        });
      }
    })();
  }, [setProcesses, onDataChange, t]);
}
