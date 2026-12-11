import { File, Paths } from "expo-file-system";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { toast } from "sonner-native";
import { DOWNLOAD_FAILURE_TOAST_DURATION_MS } from "@/constants/Downloads";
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
      for (const record of pending) {
        if (
          record.status === "paused" &&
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

      for (const record of pending) {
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
        // pause: native reports it, the record does not know it yet.
        if (record.status === "paused" || nativeTask?.state === "paused") {
          const finishedWhileDead =
            !nativeTask && completedFileSize(record) > 0;
          if (nativeTask?.state !== "running" && !finishedWhileDead) {
            console.log(`[RECONCILE] Still paused: ${record.item.Name}`);
            updatePendingDownload(record.itemId, {
              status: "paused",
              taskId: undefined,
            });
            restored.push(jobFromRecord(record, "paused"));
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
            // above was in flight — only restore processes whose record still exists.
            ...restored.filter(
              (process) =>
                !known.has(process.id) && getPendingDownload(process.id),
            ),
          ];
        });
      }
    })();
  }, [setProcesses, onDataChange, t]);
}
