import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { File, Paths } from "expo-file-system";
import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner-native";
import type { Bitrate } from "@/components/BitrateSelector";
import { DOWNLOAD_PART_FILE_SUFFIX } from "@/constants/Downloads";
import useImageStorage from "@/hooks/useImageStorage";
import { BackgroundDownloader } from "@/modules";
import {
  getHeadersForUrl,
  getJellyfinHeadersForUrl,
} from "@/utils/customHeaders";
import { getOrSetDeviceId } from "@/utils/device";
import useDownloadHelper from "@/utils/download";
import { estimateDownloadActivitySize } from "@/utils/downloadSize";
import { logAndCaptureError } from "@/utils/log";
import { redactCredentials } from "@/utils/redactCredentials";
import { downloadAdditionalAssets } from "../additionalDownloads";
import {
  clearAllDownloadedItems,
  getAllDownloadedItems,
  removeDownloadedItem,
} from "../database";
import {
  calculateTotalDownloadedSize,
  deleteAllAssociatedFiles,
  deletePendingDownloadFiles,
} from "../fileOperations";
import { buildDownloadActivityMetadata } from "../liveActivity";
import {
  getPendingDownload,
  type PendingDownload,
  pendingDownloadFileUri,
  removePendingDownload,
  savePendingDownload,
  updatePendingDownload,
} from "../pendingDownloads";
import { forgetProgress, latestProgress } from "../progressCache";
import type { JobStatus } from "../types";
import { generateFilename, getDownloadToastId, uriToFilePath } from "../utils";
import { clearSpeedData } from "./useDownloadSpeedCalculator";

/** Where native writes the record's video, or undefined for a record with an unsafe name. */
function destinationPathOf(record: PendingDownload): string | undefined {
  try {
    return uriToFilePath(pendingDownloadFileUri(record));
  } catch {
    return undefined;
  }
}

/**
 * Starts that have not finished handing their download to native yet, by item id.
 *
 * A start is in here from its first step, which is what keeps a second start of the same item
 * out while the first is still writing its subtitles and trickplay sheets: neither the card nor
 * the pending record exists yet at that point.
 *
 * It is also what a cancel goes by. The card, with its cancel button, is on screen before the
 * pending record that cancelDownload works from, and the record has no task id until native
 * answers. A cancel in that stretch removes what the start wrote, takes the start out of here so
 * the item can be started again, and leaves a mark for the start to stop at its next step.
 */
type StartInFlight = {
  cancelled: boolean;
  item: BaseItemDto;
  mediaSource: MediaSourceInfo;
};
const startsInFlight = new Map<string, StartInFlight>();

/**
 * Pauses and resumes still waiting on native, by item id. The record only changes once native
 * answers, so without this a second tap passes the same status check: two resumes start two
 * transfers to one destination, the first having already taken the paused entry native held.
 */
const togglesInFlight = new Set<string>();

interface UseDownloadOperationsProps {
  processes: JobStatus[];
  setProcesses: (updater: (prev: JobStatus[]) => JobStatus[]) => void;
  removeProcess: (id: string) => void;
  api: any;
  authHeader?: string;
  onDataChange?: () => void;
}

/**
 * Hook providing download operation functions (start, cancel, delete)
 */
export function useDownloadOperations({
  processes,
  setProcesses,
  removeProcess,
  api,
  authHeader,
  onDataChange,
}: UseDownloadOperationsProps) {
  const { t } = useTranslation();
  const { saveSeriesPrimaryImage } = useDownloadHelper();
  const { saveImage } = useImageStorage();
  // pauseDownload reads the fallback progress from the processes of the render it runs in, a
  // JS-only value: a ref keeps its identity stable across progress ticks (processes changes on
  // every one), which the memoized card button below depends on.
  const processesRef = useRef(processes);
  useEffect(() => {
    processesRef.current = processes;
  }, [processes]);

  const startBackgroundDownload = useCallback(
    async (
      url: string,
      item: BaseItemDto,
      mediaSource: MediaSourceInfo,
      maxBitrate: Bitrate,
      audioStreamIndex?: number,
      subtitleStreamIndex?: number,
    ) => {
      if (!api || !item.Id || !authHeader) {
        console.warn("startBackgroundDownload ~ Missing required params");
        throw new Error("startBackgroundDownload ~ Missing required params");
      }

      const processId = item.Id;
      const start: StartInFlight = { cancelled: false, item, mediaSource };

      try {
        const deviceId = getOrSetDeviceId();

        // Check if already downloading — in-memory process, persisted pending record, or a
        // start that has produced neither yet
        const existingProcess = processes.find((p) => p.id === processId);
        if (
          existingProcess ||
          getPendingDownload(processId) ||
          startsInFlight.has(processId)
        ) {
          toast.info(
            t("home.downloads.toasts.item_already_downloading", {
              item: item.Name,
            }),
          );
          return;
        }
        startsInFlight.set(processId, start);

        // Download all additional assets BEFORE starting native video download
        const additionalAssets = await downloadAdditionalAssets({
          item,
          mediaSource,
          api,
          saveImageFn: saveImage,
          saveSeriesImageFn: saveSeriesPrimaryImage,
        });

        // Ensure URL is absolute (not relative) before storing
        let downloadUrl = url;
        if (url.startsWith("/")) {
          const basePath = api.basePath || "";
          downloadUrl = `${basePath}${url}`;
          console.log(
            `[DOWNLOAD] Converted relative URL to absolute: ${redactCredentials(downloadUrl)}`,
          );
        }

        // Create job status with pre-downloaded assets
        const jobStatus: JobStatus = {
          id: processId,
          inputUrl: downloadUrl,
          item,
          itemId: item.Id,
          deviceId,
          progress: 0,
          status: "queued",
          timestamp: new Date(),
          mediaSource: additionalAssets.updatedMediaSource,
          maxBitrate,
          bytesDownloaded: 0,
          trickPlayData: additionalAssets.trickPlayData,
          introSegments: additionalAssets.introSegments,
          creditSegments: additionalAssets.creditSegments,
          recapSegments: additionalAssets.recapSegments,
          commercialSegments: additionalAssets.commercialSegments,
          previewSegments: additionalAssets.previewSegments,
          audioStreamIndex,
          subtitleStreamIndex,
        };

        // Cancelled before its card was up, so the cancel ran before the assets above were all
        // written. They go now, unless the item has been started again since and owns them.
        if (start.cancelled) {
          if (
            !startsInFlight.has(processId) &&
            !getPendingDownload(processId)
          ) {
            deletePendingDownloadFiles({
              itemId: processId,
              item,
              mediaSource,
            });
          }
          return;
        }

        // Add to processes. From here on the card, and its cancel button, is on screen.
        setProcesses((prev) => [...prev, jobStatus]);

        // Generate destination path
        const filename = generateFilename(item);
        const videoFileName = `${filename}.mp4`;
        const videoFile = new File(Paths.document, videoFileName);
        const destinationPath = uriToFilePath(videoFile.uri);

        console.log(`[DOWNLOAD] Starting video: ${item.Name}`);
        console.log(
          `[DOWNLOAD] Download URL: ${redactCredentials(downloadUrl)}`,
        );

        // Download metadata for native: drives the iOS Live Activity, and its itemId is echoed
        // back in every download event on both platforms — it is how events find their way back
        // here without any taskId bookkeeping. Poster staging can fail; itemId must not, so a
        // minimal payload is always produced.
        let activityMetadata: Awaited<
          ReturnType<typeof buildDownloadActivityMetadata>
        >;
        try {
          activityMetadata = await buildDownloadActivityMetadata({
            item,
            api,
            t,
            estimatedTotalBytes: estimateDownloadActivitySize(
              mediaSource,
              maxBitrate.value,
              item.RunTimeTicks,
            ),
          });
        } catch (error) {
          console.warn("[DOWNLOAD] Live Activity metadata failed:", error);
        }
        activityMetadata ??= {
          itemId: item.Id,
          title: item.Name ?? "",
          subtitle: "",
          labels: {},
        };

        // cancelDownload has already taken the card down, removed what this start wrote and
        // told the user. Nothing is cleaned up here: the item may have been started again in
        // the meantime, and those files would be the new start's.
        if (start.cancelled) return;

        // Persist the pending record BEFORE handing the download to native, so there is no window
        // where a transfer exists that a later app session cannot account for.
        savePendingDownload({
          itemId: processId,
          status: "queued",
          enqueuedAt: new Date().toISOString(),
          inputUrl: downloadUrl,
          videoFileName,
          item,
          mediaSource: additionalAssets.updatedMediaSource,
          maxBitrate,
          deviceId,
          trickPlayData: additionalAssets.trickPlayData,
          introSegments: additionalAssets.introSegments,
          creditSegments: additionalAssets.creditSegments,
          recapSegments: additionalAssets.recapSegments,
          commercialSegments: additionalAssets.commercialSegments,
          previewSegments: additionalAssets.previewSegments,
          audioStreamIndex,
          subtitleStreamIndex,
          activityMetadata,
        });

        // Start the download using enqueueDownload for sequential processing
        const taskId = await BackgroundDownloader.enqueueDownload(
          downloadUrl,
          destinationPath,
          activityMetadata,
          getJellyfinHeadersForUrl(downloadUrl, api?.basePath),
        );

        // A cancel while native was taking the download found the record, so the files are
        // gone, but not the task id: it could only try the queue, where the download was not
        // yet, or no longer.
        if (start.cancelled) {
          if (taskId !== -1) {
            BackgroundDownloader.cancelDownload(taskId);
          } else {
            BackgroundDownloader.cancelQueuedDownload(downloadUrl);
          }
          return;
        }

        // Native can report a failure before this answer comes back: the error handler then
        // removed the record and put the reason under the toast id this one would take over.
        if (!getPendingDownload(processId)) return;

        if (taskId !== -1) {
          updatePendingDownload(processId, {
            status: "downloading",
            taskId,
          });
          setProcesses((prev) =>
            prev.map((p) =>
              p.id === processId && p.status === "queued"
                ? {
                    ...p,
                    status: "downloading",
                    startTime: p.startTime ?? new Date(),
                  }
                : p,
            ),
          );
        }

        toast.success(
          t("home.downloads.toasts.download_started_for_item", {
            item: item.Name,
          }),
          { id: getDownloadToastId(processId) },
        );
      } catch (error) {
        // The user cancelled this start and has been told so. cancelDownload cleaned up, and
        // the record and the files of the item may belong to a newer start by now.
        if (start.cancelled) {
          console.warn("[DOWNLOAD] Cancelled start failed afterwards:", error);
          return;
        }

        logAndCaptureError("Failed to start download", error, {
          itemType: item.Type,
        });
        if (item.Id) {
          const record = getPendingDownload(item.Id);
          removePendingDownload(item.Id);
          removeProcess(item.Id);
          // A start that fails before the record is saved has still written its subtitles
          // and trickplay sheets.
          deletePendingDownloadFiles(
            record ?? { itemId: item.Id, item, mediaSource },
          );
        }
        toast.error(t("home.downloads.toasts.failed_to_start_download"), {
          description: error instanceof Error ? error.message : "Unknown error",
        });
        throw error;
      } finally {
        if (startsInFlight.get(processId) === start) {
          startsInFlight.delete(processId);
        }
      }
    },
    [api, authHeader, processes, setProcesses, removeProcess, t],
  );

  const cancelDownload = useCallback(
    async (id: string) => {
      const start = startsInFlight.get(id);
      if (start) {
        start.cancelled = true;
        // Out of the map right away: the cancelled start may take a while to notice, and the
        // item can be started again before it does.
        startsInFlight.delete(id);
      }

      const record = getPendingDownload(id);

      if (record?.status === "paused") {
        // Awaited so a native rejection is reported instead of surfacing as an unhandled
        // rejection after the cancel already told the user it worked. Native removes the pause
        // in its first step, before anything that can throw, so the cancel stands either way.
        try {
          await BackgroundDownloader.cancelPausedDownload(
            id,
            destinationPathOf(record),
          );
        } catch (error) {
          logAndCaptureError("Cancelling a paused download failed", error, {
            itemType: record.item?.Type,
          });
        }
      } else if (
        record?.status === "downloading" &&
        record.taskId !== undefined
      ) {
        // Cancel active download by taskId
        BackgroundDownloader.cancelDownload(record.taskId);
      } else if (record) {
        // Still queued natively — cancel by URL
        BackgroundDownloader.cancelQueuedDownload(record.inputUrl);
      }

      removePendingDownload(id);
      removeProcess(id);
      clearSpeedData(id);
      forgetProgress(id);

      // The record knows which files the enqueue step wrote. A start cancelled before it saved
      // one is cleaned up here as well, not when it resumes: by then the same names may belong
      // to a new start of the item.
      if (record) {
        deletePendingDownloadFiles(record);
      } else if (start) {
        deletePendingDownloadFiles({
          itemId: id,
          item: start.item,
          mediaSource: start.mediaSource,
        });
      }
      toast.info(t("home.downloads.toasts.download_cancelled"));
    },
    [removeProcess, t],
  );

  const patchProcess = useCallback(
    (id: string, patch: Partial<JobStatus>) =>
      setProcesses((prev) =>
        prev.map((process) =>
          process.id === id ? { ...process, ...patch } : process,
        ),
      ),
    [setProcesses],
  );

  const pauseDownload = useCallback(
    async (id: string) => {
      if (togglesInFlight.has(id)) return;
      const record = getPendingDownload(id);
      if (record?.status !== "downloading" || record.taskId === undefined) {
        toast.error(t("home.downloads.toasts.could_not_pause_download"));
        return;
      }
      togglesInFlight.add(id);

      let result: Awaited<
        ReturnType<typeof BackgroundDownloader.pauseDownload>
      > = "failed";
      try {
        result = await BackgroundDownloader.pauseDownload(record.taskId);
      } catch (error) {
        logAndCaptureError("Pausing download failed", error, {
          itemType: record.item?.Type,
        });
      } finally {
        togglesInFlight.delete(id);
      }

      // Only an answer about this download, on the task this pause stopped, may change it. The
      // transfer can finish, fail, be cancelled (and the item started again) or lose its
      // connection (native then pauses it itself) while native pauses it; each of those has its
      // own handler, which told the user.
      const current = getPendingDownload(id);
      const sameTask =
        current?.enqueuedAt === record.enqueuedAt &&
        current.taskId === record.taskId;
      if (result === "failed" || !sameTask) {
        if (sameTask && current?.status === "downloading") {
          toast.error(t("home.downloads.toasts.could_not_pause_download"));
        }
        return;
      }

      // Read now, not before the await: progress kept arriving while native paused.
      const latest = latestProgress(id, record.taskId);
      const process = processesRef.current.find((p) => p.id === id);
      const kept = result === "kept";
      const progress = kept ? (latest?.progress ?? process?.progress ?? 0) : 0;
      const bytesDownloaded = kept
        ? (latest?.bytesDownloaded ?? process?.bytesDownloaded ?? 0)
        : 0;
      updatePendingDownload(id, {
        status: "paused",
        taskId: undefined,
        progress,
        bytesDownloaded,
        estimatedTotalSizeBytes:
          latest?.estimatedTotalSizeBytes ??
          process?.estimatedTotalSizeBytes ??
          record.estimatedTotalSizeBytes,
      });
      patchProcess(id, {
        status: "paused",
        progress,
        bytesDownloaded,
        speed: undefined,
      });
      clearSpeedData(id);
      // The task this progress came from is stopped; its cache entry must not outlive it.
      forgetProgress(id);
      toast.info(
        t(
          kept
            ? "home.downloads.toasts.download_paused"
            : "home.downloads.toasts.download_paused_will_restart",
        ),
      );
    },
    [patchProcess, t],
  );

  const resumeDownload = useCallback(
    async (id: string) => {
      if (togglesInFlight.has(id)) return;
      const record = getPendingDownload(id);
      if (record?.status !== "paused") return;
      togglesInFlight.add(id);

      try {
        // A marker an earlier attempt left must not be read as this one's: Android numbers its
        // tasks from 1 in every process, so an old task id can come back. Inside the try so a
        // storage write failure still releases the toggle guard in the finally below.
        updatePendingDownload(id, { interruptedTaskId: undefined });
        const taskId = await BackgroundDownloader.resumeDownload(
          id,
          record.inputUrl,
          destinationPathOf(record),
          record.activityMetadata,
          // Resolved against the saved servers, not the connected one: the stored URL is the
          // one the download was enqueued with, which may be the remote gateway's while the
          // app has since switched to the LAN address (and vice versa). The resolver keeps
          // its origin checks, so headers only ever go to a configured server's own URL.
          getHeadersForUrl(record.inputUrl, {}),
        );
        // Cancelled while native was starting it: the started handler has already cancelled
        // the new task, as it does for any task without a record.
        // Gone, or cancelled and started again: the record is not this resume's any more.
        const current = getPendingDownload(id);
        if (!current || current.enqueuedAt !== record.enqueuedAt) return;
        // Still offline: the new task lost its connection before native answered, and native
        // paused it again. The paused handler has said so.
        if (current.interruptedTaskId === taskId) return;
        if (current.taskId !== undefined && current.taskId !== taskId) return;

        updatePendingDownload(id, { status: "downloading", taskId });
        // A fresh stall window from the resume: the pre-pause lastProgressUpdateTime would
        // otherwise read as stalled (and hide speed/ETA) until the first new progress event.
        patchProcess(id, {
          status: "downloading",
          lastProgressUpdateTime: new Date(),
        });
        toast.info(t("home.downloads.toasts.download_resumed"));
      } catch (error) {
        // Cancelled and started again while native was resuming it: the record is no longer
        // this resume's, and its card must not get this resume's error toast or log entry.
        const current = getPendingDownload(id);
        if (
          !current ||
          current.enqueuedAt !== record.enqueuedAt ||
          current.status !== "paused"
        ) {
          return;
        }
        logAndCaptureError("Resuming download failed", error, {
          itemType: record.item?.Type,
        });
        toast.error(t("home.downloads.toasts.could_not_resume_download"));
      } finally {
        togglesInFlight.delete(id);
      }
    },
    [patchProcess, t],
  );

  const deleteFile = useCallback(
    async (id: string) => {
      const itemToDelete = removeDownloadedItem(id);

      if (itemToDelete) {
        try {
          deleteAllAssociatedFiles(itemToDelete);
          toast.success(
            t("home.downloads.toasts.file_deleted", {
              item: itemToDelete.item.Name,
            }),
          );
          onDataChange?.();
        } catch (error) {
          console.error("Failed to delete files:", error);
        }
      }
    },
    [t, onDataChange],
  );

  const deleteItems = useCallback(
    async (ids: string[]) => {
      for (const id of ids) {
        await deleteFile(id);
      }
    },
    [deleteFile],
  );

  const deleteAllFiles = useCallback(async () => {
    const allItems = getAllDownloadedItems();

    // Out of the database first: downloads that share a file name would otherwise keep each
    // other's files alive.
    clearAllDownloadedItems();

    for (const item of allItems) {
      try {
        deleteAllAssociatedFiles(item);
      } catch (error) {
        console.error("Failed to delete file:", error);
      }
    }

    toast.success(t("home.downloads.toasts.all_files_deleted"));
    onDataChange?.();
  }, [t, onDataChange]);

  const deleteFileByType = useCallback(
    async (itemType: string) => {
      const allItems = getAllDownloadedItems();
      const itemsToDelete = allItems.filter(
        (item) => item.item.Type === itemType,
      );

      if (itemsToDelete.length === 0) {
        console.log(`[DELETE] No items found with type: ${itemType}`);
        return;
      }

      console.log(
        `[DELETE] Deleting ${itemsToDelete.length} items of type: ${itemType}`,
      );

      for (const item of itemsToDelete) {
        try {
          deleteAllAssociatedFiles(item);
          removeDownloadedItem(item.item.Id || "");
        } catch (error) {
          console.error(
            `Failed to delete ${itemType} file ${item.item.Name}:`,
            error,
          );
        }
      }

      const itemLabel =
        itemType === "Movie"
          ? t("common.movies")
          : itemType === "Episode"
            ? t("common.episodes")
            : itemType;

      toast.success(
        t("home.downloads.toasts.files_deleted_by_type", {
          count: itemsToDelete.length,
          type: itemLabel,
          defaultValue: `${itemsToDelete.length} ${itemLabel} deleted`,
        }),
      );

      onDataChange?.();
    },
    [t, onDataChange],
  );

  const appSizeUsage = useCallback(async () => {
    let totalSize = calculateTotalDownloadedSize();

    // Also count in-progress downloads (they write straight to their final
    // path) so the growing file shows up as app usage instead of drifting
    // into the generic device share until completion. Android stages the
    // transfer in `<name>.part` until it is complete -- and a paused download
    // keeps that file indefinitely -- so both are counted, never both existing.
    for (const process of processes) {
      try {
        const videoFileName =
          getPendingDownload(process.id)?.videoFileName ??
          `${generateFilename(process.item)}.mp4`;
        const file = new File(Paths.document, videoFileName);
        if (file.exists) {
          totalSize += file.size ?? 0;
        }
        const part = new File(
          Paths.document,
          `${videoFileName}${DOWNLOAD_PART_FILE_SUFFIX}`,
        );
        if (part.exists) {
          totalSize += part.size ?? 0;
        }
      } catch {
        // File not created yet — ignore.
      }
    }

    // The volume that holds Documents, where downloads are written.
    try {
      return {
        total: Paths.totalDiskSpace,
        remaining: Paths.availableDiskSpace,
        appSize: totalSize,
      };
    } catch (error) {
      console.error("Failed to get disk storage info:", error);
      return {
        total: 0,
        remaining: 0,
        appSize: totalSize,
      };
    }
  }, [processes]);

  return {
    startBackgroundDownload,
    cancelDownload,
    pauseDownload,
    resumeDownload,
    deleteFile,
    deleteItems,
    deleteAllFiles,
    deleteFileByType,
    appSizeUsage,
  };
}
