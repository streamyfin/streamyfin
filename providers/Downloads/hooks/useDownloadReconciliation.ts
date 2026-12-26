import { File, Paths } from "expo-file-system";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import type { ActiveDownload } from "@/modules";
import { BackgroundDownloader } from "@/modules";
import { apiAtom } from "@/utils/atoms/api";
import { getHeadersForUrl } from "@/utils/customHeaders";
import { isDownloadIncomplete } from "@/utils/downloadedMedia";
import { logAndCaptureError, writeToLog } from "@/utils/log";
import { store } from "@/utils/store";
import { awaitStart, cancelTransfer } from "../cancelledTransfers";
import { cutShortReason } from "../downloadErrors";
import { withDownloadAuthorization } from "../downloadHeaders";
import { notifyDownloadFailure } from "../failureNotice";
import { deletePendingDownloadFiles } from "../fileOperations";
import { finishDownload } from "../finishDownload";
import {
  getPendingDownload,
  getPendingDownloads,
  isTransferOf,
  type PendingDownload,
  pendingDownloadFileUri,
  removePendingDownload,
  updatePendingDownload,
} from "../pendingDownloads";
import type { JobStatus } from "../types";
import { isPlainFileName, uriToFilePath } from "../utils";

interface UseDownloadReconciliationProps {
  setProcesses: (updater: (prev: JobStatus[]) => JobStatus[]) => void;
  onDataChange?: () => void;
}

// Once per JS runtime, not per provider mount — remounts must not re-enqueue anything.
let hasReconciled = false;

function jobFromRecord(record: PendingDownload): JobStatus {
  return {
    id: record.itemId,
    inputUrl: record.inputUrl,
    item: record.item,
    itemId: record.itemId,
    deviceId: record.deviceId,
    progress: 0,
    status: record.status,
    timestamp: new Date(),
    mediaSource: record.mediaSource,
    maxBitrate: record.maxBitrate,
    bytesDownloaded: 0,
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
 * Whether `record` is still the one stored for its item. While the run waits on native, a download
 * can finish or fail, and the item can be started again: the stored record then has another start
 * time, even for the same version.
 */
function isCurrent(record: PendingDownload): boolean {
  return getPendingDownload(record.itemId)?.enqueuedAt === record.enqueuedAt;
}

const isNativeTaskOf = (
  record: PendingDownload,
  { itemId, destinationPath }: ActiveDownload,
): boolean =>
  itemId === record.itemId &&
  (!destinationPath || isTransferOf(record, destinationPath));

/**
 * The headers `record` has to be sent with, or undefined when it cannot be sent on this launch:
 * native did not say what still runs, or iOS refuses to read them (a locked phone that was not
 * unlocked since it started).
 */
function sendingFor(
  record: PendingDownload,
  active: ActiveDownload[] | undefined,
  nativeTask: ActiveDownload | undefined,
): { headers?: Record<string, string> } | undefined {
  // One that runs is not sent again.
  if (!active || (nativeTask && nativeTask.state !== "queued")) {
    return undefined;
  }
  try {
    return { headers: getHeadersForUrl(record.inputUrl, {}) };
  } catch (error) {
    logAndCaptureError("Reading the headers of a download failed", error);
    return undefined;
  }
}

/**
 * Stops the transfers native started from its queue before `records` were taken out of it. They
 * went without their headers, and each would be a second copy of a download about to be sent
 * again. Returns false when native cannot say whether there are any.
 */
async function stopStartedFromQueue(
  records: PendingDownload[],
): Promise<boolean> {
  if (records.length === 0) return true;
  try {
    const active = await BackgroundDownloader.getActiveDownloads();
    for (const record of records.filter(isCurrent)) {
      for (const task of active) {
        if (task.state !== "queued" && isNativeTaskOf(record, task)) {
          cancelTransfer(task.taskId);
        }
      }
    }
    return true;
  } catch (error) {
    logAndCaptureError("Querying native downloads failed", error);
    return false;
  }
}

/**
 * Hands a record back to the native queue, to be downloaded from the start, with the headers it
 * has to be sent with. Returns whether the record survived — a failed re-enqueue drops it.
 */
async function reEnqueue(
  record: PendingDownload,
  proxyHeaders?: Record<string, string>,
): Promise<boolean> {
  try {
    const destinationPath = uriToFilePath(pendingDownloadFileUri(record));
    // The task of the earlier transfer is gone. With its id left here, a cancel would aim at it
    // and leave the download in the queue. What its response said of its length goes too: a cut
    // file is judged by it. Written first: native can start before it answers.
    updatePendingDownload(record.itemId, {
      status: "queued",
      taskId: undefined,
      hasContentLength: undefined,
    });
    awaitStart(record.itemId);
    // The account can have changed since the download was started. The header
    // would win over the token in the link, so only its own session adds one.
    const api = store.get(apiAtom);
    const isOwnSession =
      !!api?.accessToken && record.inputUrl.includes(api.accessToken);
    const taskId = await BackgroundDownloader.enqueueDownload(
      record.inputUrl,
      destinationPath,
      record.activityMetadata,
      withDownloadAuthorization(
        record.inputUrl,
        isOwnSession ? api : null,
        proxyHeaders,
      ),
    );
    if (!isCurrent(record)) return false;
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
    if (!isCurrent(record)) return false;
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
 * - still queued natively (iOS persists its queue and re-arms it on launch) → resurrect the UI
 *   process as queued; native starts it when its turn comes. Custom proxy headers don't survive
 *   that persistence, so a download that needs them is re-queued with them
 * - video file exists → the download finished while JS was dead; finalize it into the database,
 *   or drop it and say so when the file is cut short
 * - no task and no file → native lost it, waiting or running (Android process death; on iOS a
 *   force-quit cancels background transfers); re-enqueue it. One that was running starts again
 *   from zero. A link the server no longer accepts ends in the usual download error, which drops
 *   the record, so it is not tried again on every launch
 *
 * When native cannot be asked, or the headers of a download cannot be read, it is shown as its
 * record says and waits for the next launch. A finished video is still finalized.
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

      // Without the list a transfer that still runs looks lost, and re-enqueueing it would start a
      // second copy: undefined, not empty.
      let active: ActiveDownload[] | undefined;
      try {
        active = await BackgroundDownloader.getActiveDownloads();
      } catch (error) {
        logAndCaptureError("Querying native downloads failed", error);
      }

      // Settled or replaced while native answered: its files may be another download's.
      const found = pending.filter(isCurrent).map((record) => {
        // Native lists what runs before what is queued. When both are there for one file, the queued
        // transfer is the newer start.
        const nativeTask = active?.findLast((task) =>
          isNativeTaskOf(record, task),
        );
        const sending = sendingFor(record, active, nativeTask);

        // A queued task hasn't sent its request yet, and the headers it was enqueued with are gone
        // (they must not be written to the App Group container). Behind a gateway it would start
        // and 403, so it leaves the queue here, before the loop below waits on anything: iOS
        // starts the next one by itself once it reports the interrupted transfer gone. The
        // Authorization that reEnqueue adds does not count: every session has one, so every queue
        // would be rebuilt on each launch.
        const isTakenOut = nativeTask?.state === "queued" && !!sending?.headers;
        if (isTakenOut) {
          BackgroundDownloader.cancelQueuedDownload(record.inputUrl);
        }
        return { record, nativeTask, sending, isTakenOut };
      });

      // Asked after the cancels: nothing they missed can still be waiting to start.
      const canSendAgain = await stopStartedFromQueue(
        found.flatMap(({ record, isTakenOut }) => (isTakenOut ? record : [])),
      );

      const restored: string[] = [];

      for (const { record, nativeTask, sending, isTakenOut } of found) {
        // Again, for what happened while an earlier step waited.
        if (!isCurrent(record)) continue;

        if (nativeTask?.state === "queued" && !sending?.headers) {
          console.log(`[RECONCILE] Still queued natively: ${record.item.Name}`);
          restored.push(record.itemId);
          continue;
        }

        if (nativeTask && nativeTask.state !== "queued") {
          console.log(`[RECONCILE] Still downloading: ${record.item.Name}`);
          updatePendingDownload(record.itemId, {
            status: "downloading",
            taskId: nativeTask.taskId,
          });
          restored.push(record.itemId);
          continue;
        }

        // A stored name with a path in it is never looked up: the record falls through, and
        // reEnqueue drops it.
        const file = isPlainFileName(record.videoFileName)
          ? new File(Paths.document, record.videoFileName)
          : undefined;
        if (!nativeTask && file?.exists && (file.size ?? 0) > 0) {
          if (isDownloadIncomplete(file, record)) {
            writeToLog("WARN", "Downloaded file is cut short", {
              bytes: file.size,
            });
            removePendingDownload(record.itemId);
            deletePendingDownloadFiles(record);
            BackgroundDownloader.rejectLiveActivity(record.itemId);
            // Nothing else tells the user: the record is gone, and so is its card.
            await notifyDownloadFailure(
              record.itemId,
              record.item,
              cutShortReason(!!record.mediaSource.TranscodingUrl),
              t,
            );
            continue;
          }
          console.log(
            `[RECONCILE] Completed while app was dead: ${record.item.Name}`,
          );
          finishDownload(record, file.size ?? 0);
          onDataChange?.();
          continue;
        }

        // Read again: they can have been changed while an earlier download was handed back.
        const sendingNow = sending && sendingFor(record, active, nativeTask);
        if (!sendingNow || (isTakenOut && !canSendAgain)) {
          console.log(
            `[RECONCILE] Left for the next launch: ${record.item.Name}`,
          );
          restored.push(record.itemId);
          continue;
        }

        console.log(`[RECONCILE] Re-enqueueing: ${record.item.Name}`);
        if (await reEnqueue(record, sendingNow.headers)) {
          restored.push(record.itemId);
        }
      }

      if (restored.length > 0) {
        setProcesses((prev) => {
          const known = new Set(prev.map((process) => process.id));
          return [
            ...prev,
            // Read again: since its turn above, a download may have started, or finished and
            // left no record.
            ...restored.flatMap((itemId) => {
              const record = getPendingDownload(itemId);
              return record && !known.has(itemId)
                ? [jobFromRecord(record)]
                : [];
            }),
          ];
        });
      }
    })();
  }, [setProcesses, onDataChange, t]);
}
