import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { File, Paths } from "expo-file-system";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner-native";
import type { Bitrate } from "@/components/BitrateSelector";
import useImageStorage from "@/hooks/useImageStorage";
import { BackgroundDownloader } from "@/modules";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { getOrSetDeviceId } from "@/utils/device";
import useDownloadHelper from "@/utils/download";
import { estimateDownloadActivitySize } from "@/utils/downloadSize";
import type { PickedTracks } from "@/utils/downloads/recordedTracks";
import { logAndCaptureError } from "@/utils/log";
import { redactCredentials } from "@/utils/redactCredentials";
import { downloadAdditionalAssets } from "../additionalDownloads";
import { cancelTransfer } from "../cancelledTransfers";
import {
  clearAllDownloadedItems,
  ensureCarriedOver,
  getAllDownloadedItems,
  getDownloadedItemById,
  getUnlistedCopies,
  removeDownloadedItem,
} from "../database";
import { withDownloadAuthorization } from "../downloadHeaders";
import {
  calculateTotalDownloadedSize,
  deleteAllAssociatedFiles,
  deleteFilesOfVersions,
  deletePendingDownloadFiles,
} from "../fileOperations";
import { buildDownloadActivityMetadata } from "../liveActivity";
import {
  getPendingDownload,
  pendingDownloadFileUri,
  removePendingDownload,
  savePendingDownload,
  updatePendingDownload,
} from "../pendingDownloads";
import type { DownloadedItem, JobStatus } from "../types";
import { getDownloadToastId, mediaFileName, uriToFilePath } from "../utils";
import { clearSpeedData } from "./useDownloadSpeedCalculator";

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
  mediaSource: MediaSourceInfo;
  videoFileName: string;
};
const startsInFlight = new Map<string, StartInFlight>();

/** Deletes the files of downloads that left the list. Returns how many could not be deleted. */
function deleteFilesOf(removed: DownloadedItem[]): number {
  let failed = 0;
  for (const download of removed) {
    try {
      deleteAllAssociatedFiles(download);
    } catch (error) {
      failed++;
      console.error("Failed to delete files:", error);
    }
  }
  // The room they leave can be what an unfinished carry-over was waiting for.
  ensureCarriedOver();
  return failed;
}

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

  const startBackgroundDownload = useCallback(
    async (
      url: string,
      item: BaseItemDto,
      mediaSource: MediaSourceInfo,
      maxBitrate: Bitrate,
      audioStreamIndex?: number,
      subtitleStreamIndex?: number,
      pickedTracks?: PickedTracks,
    ) => {
      if (!api || !item.Id || !authHeader) {
        console.warn("startBackgroundDownload ~ Missing required params");
        throw new Error("startBackgroundDownload ~ Missing required params");
      }

      const processId = item.Id;
      const videoFileName = mediaFileName(
        item.Id,
        mediaSource.Id ?? item.Id,
        "mp4",
      );
      const start: StartInFlight = {
        cancelled: false,
        mediaSource,
        videoFileName,
      };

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
          videoFileName,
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
        // written. They go now, unless the same version has been started again since and owns
        // them.
        if (start.cancelled) {
          const newer =
            startsInFlight.get(processId) ?? getPendingDownload(processId);
          if (newer?.videoFileName !== videoFileName) {
            deletePendingDownloadFiles({
              itemId: processId,
              mediaSource,
              videoFileName,
            });
          }
          return;
        }

        // Add to processes. From here on the card, and its cancel button, is on screen.
        setProcesses((prev) => [...prev, jobStatus]);

        // Generate destination path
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
          pickedTracks,
          activityMetadata,
        });

        // Start the download using enqueueDownload for sequential processing
        const taskId = await BackgroundDownloader.enqueueDownload(
          downloadUrl,
          destinationPath,
          activityMetadata,
          withDownloadAuthorization(
            downloadUrl,
            api,
            getJellyfinHeadersForUrl(downloadUrl, api?.basePath),
          ),
        );

        // A cancel while native was taking the download found the record, so the files are
        // gone, but not the task id: it could only try the queue, where the download was not
        // yet, or no longer.
        if (start.cancelled) {
          if (taskId !== -1) {
            cancelTransfer(taskId);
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
            record ?? { itemId: item.Id, mediaSource, videoFileName },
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

      if (record?.status === "downloading" && record.taskId !== undefined) {
        // Cancel active download by taskId
        cancelTransfer(record.taskId);
      } else if (record) {
        // Still queued natively — cancel by URL
        BackgroundDownloader.cancelQueuedDownload(record.inputUrl);
      }

      removePendingDownload(id);
      removeProcess(id);
      clearSpeedData(id);

      // The record knows which files the enqueue step wrote. A start cancelled before it saved
      // one is cleaned up here as well, not when it resumes: by then the same names may belong
      // to a new start of the item.
      if (record) {
        deletePendingDownloadFiles(record);
      } else if (start) {
        deletePendingDownloadFiles({
          itemId: id,
          mediaSource: start.mediaSource,
          videoFileName: start.videoFileName,
        });
      }
      toast.info(t("home.downloads.toasts.download_cancelled"));
    },
    [removeProcess, t],
  );

  const deleteFile = useCallback(
    async (id: string): Promise<boolean> => {
      const removed = removeDownloadedItem(id);
      let failed = 0;
      if (removed.length > 0) {
        failed = deleteFilesOf(removed);
        // A version the storage refused to remove leaves the title in the list.
        if (failed === 0 && !getDownloadedItemById(id)) {
          toast.success(
            t("home.downloads.toasts.file_deleted", {
              item: removed[0].item.Name,
            }),
          );
        }
        onDataChange?.();
      }
      if (failed > 0 || getDownloadedItemById(id)) {
        // The screens that call this do not show an error of their own. They drop the promise
        // too, so the failure is returned: a rejection would go unhandled.
        toast.error(t("home.settings.toasts.error_deleting_files"));
        return false;
      }
      return true;
    },
    [t, onDataChange],
  );

  const deleteItems = useCallback(
    async (ids: string[]): Promise<number> => {
      let failed = 0;
      for (const id of ids) {
        // One that stays must not keep the others from being deleted.
        if (!(await deleteFile(id))) failed++;
      }
      return failed;
    },
    [deleteFile],
  );

  const deleteAllFiles = useCallback(async () => {
    // Out of the database first: downloads that share a file name would otherwise keep each
    // other's files alive.
    const removed = clearAllDownloadedItems();

    const failed = deleteFilesOf(removed);

    onDataChange?.();
    // A title the storage refused to remove is still in the list. The screen reports the error.
    const left = getAllDownloadedItems().length;
    if (left > 0 || failed > 0) {
      throw new Error(
        `${left} downloads and the files of ${failed} could not be deleted`,
      );
    }
    toast.success(t("home.downloads.toasts.all_files_deleted"));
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

      // By title: taking one off the list takes all its versions, so their files go first.
      // The copies are read now: the first title removed can finish the carry-over, which drops them.
      const copies = getUnlistedCopies().filter(
        ({ item }) => item.Type === itemType,
      );
      const titles = new Map<string, DownloadedItem[]>();
      for (const download of [...itemsToDelete, ...copies]) {
        const id = download.item.Id || "";
        titles.set(id, [...(titles.get(id) ?? []), download]);
      }

      let failed = 0;
      for (const [id, versions] of titles) {
        try {
          deleteFilesOfVersions(versions);
          removeDownloadedItem(id);
          if (getDownloadedItemById(id)) failed++;
        } catch (error) {
          failed++;
          console.error(
            `Failed to delete ${itemType} file ${versions[0].item.Name}:`,
            error,
          );
        }
      }
      // A title that fails is not taken off the list, which is what tries the carry-over again.
      ensureCarriedOver();

      onDataChange?.();
      // What could not be deleted is still in the list. The screen reports the error.
      if (failed > 0)
        throw new Error(`${failed} downloads could not be deleted`);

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
    },
    [t, onDataChange],
  );

  const appSizeUsage = useCallback(async () => {
    let totalSize = calculateTotalDownloadedSize();

    // Also count in-progress downloads (they write straight to their final
    // path) so the growing file shows up as app usage instead of drifting
    // into the generic device share until completion.
    for (const process of processes) {
      try {
        const record = getPendingDownload(process.id);
        if (!record) continue;
        const file = new File(pendingDownloadFileUri(record));
        if (file.exists) {
          totalSize += file.size ?? 0;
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
    deleteFile,
    deleteItems,
    deleteAllFiles,
    deleteFileByType,
    appSizeUsage,
  };
}
