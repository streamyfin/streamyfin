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
import type { PickedTracks } from "@/utils/downloads/recordedTracks";
import {
  clearAllDownloadedItems,
  ensureCarriedOver,
  getAllDownloadedItems,
  getDownloadedItemById,
  getUnlistedCopies,
  removeDownloadedItem,
} from "../database";
import { cancelItem, cancelStopped, requestDownload } from "../door/door";
import { bytesOnDevice } from "../door/handOver";
import { giveToNative } from "../door/nativeQueue";
import { currentDoorContext } from "../door/openings";
import { isOnItsWay, listJobs } from "../door/processes";
import {
  calculateTotalDownloadedSize,
  deleteAllAssociatedFiles,
  deleteFilesOfVersions,
} from "../fileOperations";
import { isFinished } from "../store/downloadedItem";
import { recordId } from "../store/files";
import { getRecord, listRecords } from "../store/store";
import type { DownloadedItem, JobStatus } from "../types";
import { getDownloadToastId } from "../utils";
import { clearSpeedData } from "./useDownloadSpeedCalculator";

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
      pickedTracks?: PickedTracks,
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

      const reportFailure = (error: unknown) => {
        toast.error(t("home.downloads.toasts.failed_to_start_download"), {
          description:
            error instanceof Error ? error.message : t("common.unknown_error"),
        });
        return error;
      };

      const result = await requestDownload(
        {
          url,
          item,
          mediaSource,
          maxBitrate,
          audioStreamIndex,
          subtitleStreamIndex,
          pickedTracks,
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
        case "left": {
          // Its account can be back already, and settled its downloads before this one was saved.
          // Does nothing for another one, which has nothing to be told either.
          const given = await giveToNative(
            recordId(item.Id, mediaSource.Id ?? item.Id),
            currentDoorContext(),
          );
          setProcesses(listJobs);
          // No card shows it to another account, only the count of the titles that wait.
          onDataChange?.();
          if (given.outcome === "failed") throw reportFailure(given.error);
          return;
        }
        case "failed":
          throw reportFailure(result.error);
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
    [
      api,
      authHeader,
      setProcesses,
      saveImage,
      saveSeriesPrimaryImage,
      t,
      onDataChange,
    ],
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
    // Before the others: a file they share is still wanted then, and goes with the last one.
    const stuck = cancelStopped();
    // Out of the database first: downloads that share a file name would otherwise keep each
    // other's files alive.
    const removed = clearAllDownloadedItems();

    const failed = deleteFilesOf(removed);

    onDataChange?.();
    // A title the storage refused to remove is still in the list. The screen reports the error.
    const left = getAllDownloadedItems().length + stuck;
    if (left > 0 || failed > 0) {
      throw new Error(
        `${left} downloads and the files of ${failed} could not be deleted`,
      );
    }
    toast.success(t("home.downloads.toasts.all_files_deleted"));
  }, [t, onDataChange]);

  const deleteFileByType = useCallback(
    async (itemType: string) => {
      let failed = cancelStopped(({ media }) => media?.item.Type === itemType);
      const allItems = getAllDownloadedItems();
      const itemsToDelete = allItems.filter(
        (item) => item.item.Type === itemType,
      );

      if (itemsToDelete.length === 0 && failed === 0) {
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
            : t("library.item_types.items");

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

    // Also count what is not finished, failed ones included, instead of leaving
    // it in the generic device share.
    for (const record of listRecords()) {
      if (!isFinished(record)) totalSize += bytesOnDevice(record);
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
