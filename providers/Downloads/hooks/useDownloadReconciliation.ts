import { File, Paths } from "expo-file-system";
import { useEffect } from "react";
import { Platform } from "react-native";
import type { ActiveDownload } from "@/modules";
import { BackgroundDownloader } from "@/modules";
import { getHeadersForUrl } from "@/utils/customHeaders";
import { logAndCaptureError } from "@/utils/log";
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

/**
 * Hands a record back to the native queue, to be downloaded from the start, with the headers it
 * has to be sent with. Returns whether the record survived — a failed re-enqueue drops it.
 */
async function reEnqueue(
  record: PendingDownload,
  headers?: Record<string, string>,
): Promise<boolean> {
  try {
    const destinationPath = uriToFilePath(pendingDownloadFileUri(record));
    // The task of the earlier transfer is gone. With its id left here, a cancel would aim at it
    // and leave the download in the queue. Written first: native can start before it answers.
    updatePendingDownload(record.itemId, {
      status: "queued",
      taskId: undefined,
    });
    const taskId = await BackgroundDownloader.enqueueDownload(
      record.inputUrl,
      destinationPath,
      record.activityMetadata,
      headers,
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
 * - video file exists → the download finished while JS was dead; finalize it into the database
 * - no task and no file → native lost it, waiting or running (Android process death; on iOS a
 *   force-quit cancels background transfers); re-enqueue it. One that was running starts again
 *   from zero. A link the server no longer accepts ends in the usual download error, which drops
 *   the record, so it is not tried again on every launch
 *
 * When native cannot be asked, nothing is settled: the records wait for the next launch.
 */
export function useDownloadReconciliation({
  setProcesses,
  onDataChange,
}: UseDownloadReconciliationProps) {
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
        // Without the list a transfer that still runs looks lost, and re-enqueueing it would
        // start a second copy.
        logAndCaptureError("Querying native downloads failed", error);
        return;
      }

      const restored: string[] = [];

      for (const record of pending) {
        // Settled or replaced while an earlier step waited: its files may be another download's.
        if (!isCurrent(record)) continue;

        // Native lists what runs before what is queued. When both are there for one file, the queued
        // transfer is the newer start.
        const nativeTask = active.findLast(
          ({ itemId, destinationPath }) =>
            itemId === record.itemId &&
            (!destinationPath || isTransferOf(record, destinationPath)),
        );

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
            restored.push(record.itemId);
            continue;
          }

          console.log(
            `[RECONCILE] Re-arming queued download with headers: ${record.item.Name}`,
          );
          BackgroundDownloader.cancelQueuedDownload(record.inputUrl);
          if (await reEnqueue(record, headers)) {
            restored.push(record.itemId);
          }
          continue;
        }

        if (nativeTask) {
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
        if (file?.exists && (file.size ?? 0) > 0) {
          console.log(
            `[RECONCILE] Completed while app was dead: ${record.item.Name}`,
          );
          finishDownload(record, file.size ?? 0);
          onDataChange?.();
          continue;
        }

        console.log(`[RECONCILE] Re-enqueueing: ${record.item.Name}`);
        if (await reEnqueue(record, getHeadersForUrl(record.inputUrl, {}))) {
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
  }, [setProcesses, onDataChange]);
}
