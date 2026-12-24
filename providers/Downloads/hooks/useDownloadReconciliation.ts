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

function jobFromRecord(
  record: PendingDownload,
  status: "queued" | "downloading",
): JobStatus {
  return {
    id: record.itemId,
    inputUrl: record.inputUrl,
    item: record.item,
    itemId: record.itemId,
    deviceId: record.deviceId,
    progress: 0,
    status,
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
 * Hands a record back to the native queue, with the headers it has to be sent
 * with. Returns whether the record survived — a failed re-enqueue drops it.
 */
async function reEnqueue(
  record: PendingDownload,
  proxyHeaders?: Record<string, string>,
): Promise<boolean> {
  try {
    const destinationPath = uriToFilePath(pendingDownloadFileUri(record));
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
 * - never started (`queued`) and native lost it (Android process death) → re-enqueue as a backstop
 * - video file exists → the download finished while JS was dead; finalize it into the database,
 *   or drop it and say so when the file is cut short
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

      const restored: JobStatus[] = [];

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
          // re-armed with them; without headers it can simply carry on. The
          // Authorization that reEnqueue adds does not count: every session
          // has one, so every queue would be rebuilt on each launch.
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

        if (nativeTask) {
          console.log(`[RECONCILE] Still downloading: ${record.item.Name}`);
          updatePendingDownload(record.itemId, {
            status: "downloading",
            taskId: nativeTask.taskId,
          });
          restored.push(jobFromRecord(record, "downloading"));
          continue;
        }

        // A stored name with a path in it is never looked up: the record falls through and is
        // dropped below.
        const file = isPlainFileName(record.videoFileName)
          ? new File(Paths.document, record.videoFileName)
          : undefined;
        if (file?.exists && (file.size ?? 0) > 0) {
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
