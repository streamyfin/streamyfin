import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { Paths } from "expo-file-system";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner-native";
import type { Bitrate } from "@/components/BitrateSelector";
import useImageStorage from "@/hooks/useImageStorage";
import useDownloadHelper from "@/utils/download";
import {
  clearAllDownloadedItems,
  getAllDownloadedItems,
  removeDownloadedItem,
} from "../database";
import { cancelItem, cancelStopped, requestDownload } from "../door/door";
import { videoOf } from "../door/handOver";
import { giveToNative } from "../door/nativeQueue";
import { currentDoorContext } from "../door/openings";
import { isOnItsWay, listJobs } from "../door/processes";
import {
  calculateTotalDownloadedSize,
  deleteAllAssociatedFiles,
} from "../fileOperations";
import { recordId } from "../store/files";
import { getRecord, listRecords } from "../store/store";
import type { JobStatus } from "../types";
import { getDownloadToastId } from "../utils";
import { clearSpeedData } from "./useDownloadSpeedCalculator";

interface UseDownloadOperationsProps {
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
    ) => {
      if (!api || !item.Id || !authHeader) {
        console.warn("startBackgroundDownload ~ Missing required params");
        throw new Error("startBackgroundDownload ~ Missing required params");
      }

      // A season goes on title by title: `url` has the token of the account that asked for it.
      const context = currentDoorContext();
      if (context.api?.accessToken !== api.accessToken) {
        throw new Error("The account that asked for the download has left");
      }

      const result = await requestDownload(
        {
          url,
          item,
          mediaSource,
          maxBitrate,
          audioStreamIndex,
          subtitleStreamIndex,
          saveImage,
          saveSeriesImage: saveSeriesPrimaryImage,
          // The card, and its cancel button, do not wait for native.
          onSaved: () => setProcesses(listJobs),
        },
        context,
      );
      setProcesses(listJobs);

      switch (result.outcome) {
        case "already":
          toast.info(
            t("home.downloads.toasts.item_already_downloading", {
              item: item.Name,
            }),
          );
          return;
        case "cancelled":
          // cancelDownload has told the user.
          return;
        case "left":
          // Its account can be back already, and settled its downloads before this one was saved.
          // Does nothing for another one, which has nothing to be told either.
          await giveToNative(
            recordId(item.Id, mediaSource.Id ?? item.Id),
            currentDoorContext(),
          );
          return;
        case "failed": {
          const { error } = result;
          toast.error(t("home.downloads.toasts.failed_to_start_download"), {
            description:
              error instanceof Error ? error.message : "Unknown error",
          });
          throw error;
        }
      }

      // Native can report a failure before it answers: the reason is on screen then, under the
      // toast id this one would take over.
      const record = getRecord(recordId(item.Id, mediaSource.Id ?? item.Id));
      if (!record || !isOnItsWay(record)) return;
      toast.success(
        t("home.downloads.toasts.download_started_for_item", {
          item: item.Name,
        }),
        { id: getDownloadToastId(item.Id) },
      );
    },
    [api, authHeader, setProcesses, saveImage, saveSeriesPrimaryImage, t],
  );

  const cancelDownload = useCallback(
    async (id: string) => {
      cancelItem(id);
      removeProcess(id);
      clearSpeedData(id);
      toast.info(t("home.downloads.toasts.download_cancelled"));
    },
    [removeProcess, t],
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
    // Before the others: a file they share is still wanted then, and goes with the last one.
    cancelStopped();
    // Out of the database first: downloads that share a file name would otherwise keep each
    // other's files alive.
    const removed = clearAllDownloadedItems();

    for (const item of removed) {
      try {
        deleteAllAssociatedFiles(item);
      } catch (error) {
        console.error("Failed to delete file:", error);
      }
    }

    onDataChange?.();
    // A title the storage refused to remove is still in the list. The screen reports the error.
    const left = getAllDownloadedItems().length;
    if (left > 0) throw new Error(`${left} downloads could not be deleted`);
    toast.success(t("home.downloads.toasts.all_files_deleted"));
  }, [t, onDataChange]);

  const deleteFileByType = useCallback(
    async (itemType: string) => {
      cancelStopped(({ media }) => media?.item.Type === itemType);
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
    // into the generic device share until completion.
    for (const record of listRecords()) {
      if (isOnItsWay(record)) totalSize += videoOf(record)?.size ?? 0;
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
  }, []);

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
