import type {
  BaseItemDto,
  PlaybackProgressInfo,
} from "@jellyfin/sdk/lib/generated-client";
import {
  getSessionApi,
  getShowApi,
  getUserDataApi,
} from "@jellyfin/sdk/lib/utils/api";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { useDownload } from "@/providers/DownloadProvider";
import { DownloadedItem } from "@/providers/Downloads/types";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { shuffleQueueAtom } from "@/utils/atoms/shuffleQueue";
import { markExpectedError } from "@/utils/errors";
import { writeErrorLog } from "@/utils/log";
import {
  isQueuedSave,
  markOfflineProgress,
} from "@/utils/offlineProgressQueue";
import { useNetworkStatus } from "./useNetworkStatus";

interface PlaybackManagerProps {
  item?: BaseItemDto | null;
  isOffline?: boolean;
}

/**
 * Gets adjacent items (previous/current/next) for offline mode from downloaded files
 */
const getOfflineAdjacentItems = (
  item: BaseItemDto,
  downloadedFiles: DownloadedItem[],
): BaseItemDto[] | null => {
  if (!item.SeriesId || !downloadedFiles) {
    return null;
  }

  const seriesEpisodes = downloadedFiles
    .filter((f) => f.item.SeriesId === item.SeriesId)
    .map((f) => f.item);

  seriesEpisodes.sort((a, b) => {
    if (a.ParentIndexNumber !== b.ParentIndexNumber) {
      return (a.ParentIndexNumber ?? 0) - (b.ParentIndexNumber ?? 0);
    }
    return (a.IndexNumber ?? 0) - (b.IndexNumber ?? 0);
  });

  const currentIndex = seriesEpisodes.findIndex((ep) => ep.Id === item.Id);

  if (currentIndex === -1) {
    return null;
  }

  const result: BaseItemDto[] = [];
  if (currentIndex > 0) {
    result.push(seriesEpisodes[currentIndex - 1]);
  }
  result.push(seriesEpisodes[currentIndex]);
  if (currentIndex < seriesEpisodes.length - 1) {
    result.push(seriesEpisodes[currentIndex + 1]);
  }
  return result;
};

/**
 * A hook to manage playback state, abstracting away the complexities of
 * online/offline and local/remote state management.
 *
 * This provides a simple facade for player components to report playback
 * without needing to know the underlying details of data syncing.
 */
/**
 * The LastPlayedDate each user's own save last wrote into a download, by
 * `${userId}:${itemId}`. A failed report may only queue a stamp its user wrote:
 * the record's current one can be another account's (downloads carry no
 * owner), and the offline sync takes a matching stamp as proof of ownership.
 * Module level, as several playback managers report for the same items.
 */
const ownSavedStamps = new Map<string, string>();

/** The downloads whose refused save is in the log: progress is saved every few seconds. */
const loggedSaveFailures = new Set<string>();

/**
 * Runs a write the storage refuses, by throwing, once the disk is full. Playback
 * reports from effects, where the error would replace the player: it is logged
 * once per download instead. Returns whether the write went through.
 */
const tryToSave = (itemId: string, write: () => void): boolean => {
  try {
    write();
    return true;
  } catch (error) {
    if (!loggedSaveFailures.has(itemId)) {
      loggedSaveFailures.add(itemId);
      writeErrorLog("Could not save the playback state of a download", error);
    }
    return false;
  }
};

export const usePlaybackManager = ({
  item,
  isOffline = false,
}: PlaybackManagerProps = {}) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const shuffleQueue = useAtomValue(shuffleQueueAtom);
  const { isConnected, serverConnected } = useNetworkStatus();
  const queryClient = useQueryClient();
  const { getDownloadedItemById, updateDownloadedItem, getDownloadedItems } =
    useDownload();

  /** Whether the device is online. actually it's connected to the internet. */
  const isOnline = isConnected;

  const saveDownload = (itemId: string, download: DownloadedItem) =>
    tryToSave(itemId, () => updateDownloadedItem(itemId, download));

  const queueForSync = (userId: string, itemId: string, lastPlayed: string) =>
    tryToSave(itemId, () => markOfflineProgress(userId, itemId, lastPlayed));

  /**
   * Whether the download still carries the save stamped [stamp]: it can be
   * saved again, or deleted, while a request is out.
   */
  const isStillSaved = (itemId: string, stamp: string) =>
    isQueuedSave(
      getDownloadedItemById(itemId)?.item.UserData?.LastPlayedDate,
      stamp,
    );

  /** Puts back the record a mark was written over, on the open pages too. */
  const takeBackMark = (itemId: string, before: DownloadedItem) => {
    saveDownload(itemId, before);
    queryClient.invalidateQueries({ queryKey: ["item", itemId] });
    queryClient.invalidateQueries({ queryKey: ["episodes"] });
  };

  // Adjacent episodes logic
  const { data: adjacentItems } = useQuery({
    queryKey: ["adjacentItems", item?.Id, item?.SeriesId, isOffline],
    queryFn: async (): Promise<BaseItemDto[] | null> => {
      if (!item?.SeriesId) {
        return null;
      }

      if (isOffline) {
        return getOfflineAdjacentItems(item, getDownloadedItems() || []);
      }

      if (!api) {
        return null;
      }

      const res = await getShowApi(api).getEpisodes({
        seriesId: item.SeriesId,
        adjacentTo: item.Id,
        limit: 3,
        fields: ["MediaSources", "MediaStreams", "ParentId"],
      });

      return res.data.Items || null;
    },
    enabled:
      (isOffline || !!api) &&
      !!item?.Id &&
      !!item?.SeriesId &&
      (item?.Type === "Episode" || item?.Type === "Audio"),
    staleTime: 0,
  });

  /**
   * When a queue is active and contains the current item, prev/next come from
   * the queued order instead of the sequential adjacent-episode order. The
   * current item has to be in it, so an unrelated item opened while a stale
   * queue is set falls back to the adjacent-items path cleanly. Membership is
   * the whole guard: a library queue holds movies, which belong to no series.
   */
  const shuffleActive =
    !!shuffleQueue &&
    !!item?.Id &&
    shuffleQueue.items.some((e) => e.Id === item.Id);

  /**
   * Derive prev/next from the current item's real position in the adjacent
   * list rather than from the array length. `getEpisodes({ adjacentTo })` does
   * not guarantee a fixed [prev, current, next] shape — at the first/last
   * episode it can still return the current item as the first/last entry — so
   * length-based indexing wrongly surfaces the current episode as "previous".
   */
  const currentIndex = useMemo(
    () => adjacentItems?.findIndex((e) => e.Id === item?.Id) ?? -1,
    [adjacentItems, item],
  );

  /** Index of the current item within the shuffle queue (or -1). */
  const shuffleIndex = useMemo(
    () =>
      shuffleActive
        ? (shuffleQueue?.items.findIndex((e) => e.Id === item?.Id) ?? -1)
        : -1,
    [shuffleActive, shuffleQueue, item],
  );

  /** A neighbour is only navigable if it has an actual media file (not a
   * "Virtual"/missing episode placeholder, e.g. an absent Special). */
  const isNavigable = (episode?: BaseItemDto | null): episode is BaseItemDto =>
    !!episode && episode.Id !== item?.Id && episode.LocationType !== "Virtual";

  const previousItem = useMemo(() => {
    if (shuffleActive) {
      if (shuffleIndex <= 0) return null;
      const candidate = shuffleQueue?.items[shuffleIndex - 1];
      return isNavigable(candidate) ? candidate : null;
    }
    if (!adjacentItems || currentIndex <= 0) return null;
    const candidate = adjacentItems[currentIndex - 1];
    return isNavigable(candidate) ? candidate : null;
  }, [
    shuffleActive,
    shuffleQueue,
    shuffleIndex,
    adjacentItems,
    currentIndex,
    item,
  ]);

  /** The next item in the series */
  const nextItem = useMemo(() => {
    if (shuffleActive) {
      if (shuffleIndex < 0) return null;
      const candidate = shuffleQueue?.items[shuffleIndex + 1];
      return isNavigable(candidate) ? candidate : null;
    }
    if (!adjacentItems || currentIndex < 0) return null;
    const candidate = adjacentItems[currentIndex + 1];
    return isNavigable(candidate) ? candidate : null;
  }, [
    shuffleActive,
    shuffleQueue,
    shuffleIndex,
    adjacentItems,
    currentIndex,
    item,
  ]);

  /**
   * Writes progress to the downloads database when the item is downloaded.
   * Synchronous, so a caller that queues its server reports can still save
   * the resume position at once. Never throws: on a full disk the position is
   * not kept, and the next one is tried again.
   */
  const saveLocalPlaybackProgress = (
    playbackProgressInfo: PlaybackProgressInfo,
  ) => {
    const positionTicks = playbackProgressInfo.PositionTicks || 0;
    const itemId = playbackProgressInfo.ItemId!;
    const localItem = getDownloadedItemById(itemId);

    if (localItem) {
      const runTimeTicks = localItem.item.RunTimeTicks ?? 0;
      const playedPercentage =
        runTimeTicks > 0 ? (positionTicks / runTimeTicks) * 100 : 0;

      // Jellyfin thresholds
      const MINIMUM_PERCENTAGE = 5; // 5% minimum to save progress
      const PLAYED_THRESHOLD_PERCENTAGE = 90; // 90% to mark as played

      const isItemConsideredPlayed =
        playedPercentage > PLAYED_THRESHOLD_PERCENTAGE;
      const meetsMinimumPercentage = playedPercentage >= MINIMUM_PERCENTAGE;

      const shouldSaveProgress =
        meetsMinimumPercentage && !isItemConsideredPlayed;
      // A watched download re-opened for a moment stays watched, as Jellyfin
      // 12 keeps it: otherwise the offline sync would push Played=false and
      // un-mark it everywhere.
      if (localItem.item.UserData?.Played && !meetsMinimumPercentage) return;
      const lastPlayed = new Date().toISOString();

      const isSaved = saveDownload(itemId, {
        ...localItem,
        item: {
          ...localItem.item,
          UserData: {
            // SDK 1.0 requires Key; local-only state has none yet. Preserve
            // a real key when present, and never send this default to Jellyfin.
            Key: "",
            ...localItem.item.UserData,
            PlaybackPositionTicks:
              isItemConsideredPlayed || !shouldSaveProgress
                ? 0
                : Math.floor(positionTicks),
            Played: isItemConsideredPlayed,
            LastPlayedDate: lastPlayed,
            PlayedPercentage:
              isItemConsideredPlayed || !shouldSaveProgress
                ? 0
                : playedPercentage,
          },
        },
      });
      // Nothing new on the device: nothing to queue, nor to refetch.
      if (!isSaved) return;
      if (user?.Id) ownSavedStamps.set(`${user.Id}:${itemId}`, lastPlayed);
      // Saved where the server cannot see it: queue it for the sync that
      // runs once the server answers again (useOfflineProgressSync).
      if (user?.Id && (!isOnline || serverConnected !== true)) {
        queueForSync(user.Id, itemId, lastPlayed);
      }
      // Force invalidate queries so they refetch from updated local database
      queryClient.invalidateQueries({ queryKey: ["item", itemId] });
      queryClient.invalidateQueries({ queryKey: ["episodes"] });
    }
  };

  /** Reports progress to the server when online. Never throws. */
  const reportRemotePlaybackProgress = async (
    playbackProgressInfo: PlaybackProgressInfo,
    signal?: AbortSignal,
  ) => {
    if (isOnline && api) {
      try {
        await getSessionApi(api).reportPlaybackProgress(
          { playbackProgressInfo },
          { signal },
        );
      } catch (error) {
        console.error("Failed to report playback progress", error);
        // A downloaded item's progress is still on the device: queue it, with
        // the stamp this user's own save wrote, and only while the record
        // carries it: a mark made since has its own stamp in the queue.
        const itemId = playbackProgressInfo.ItemId;
        const stamp =
          user?.Id && itemId
            ? ownSavedStamps.get(`${user.Id}:${itemId}`)
            : undefined;
        if (user?.Id && itemId && stamp && isStillSaved(itemId, stamp)) {
          queueForSync(user.Id, itemId, stamp);
        }
      }
    }
  };

  /**
   * Reports playback progress.
   *
   * - If offline and the item is downloaded, updates are saved locally.
   * - If online and the item is downloaded, it updates locally and syncs with the server.
   * - If online and streaming, it reports directly to the server.
   */
  const reportPlaybackProgress = async (
    playbackProgressInfo: PlaybackProgressInfo,
  ) => {
    saveLocalPlaybackProgress(playbackProgressInfo);
    await reportRemotePlaybackProgress(playbackProgressInfo);
  };

  /**
   * Marks an item as played.
   *
   * - If offline and downloaded, it marks as played locally.
   * - If online, it marks as played on the server and syncs the state back to the local item if it exists.
   *
   * @param itemId The ID of the item.
   */
  const markItemPlayed = async (itemId: string) => {
    const localItem = getDownloadedItemById(itemId);
    const lastPlayed = new Date().toISOString();
    let isSaved = false;
    /** Unset until the queue is asked. */
    let isQueued: boolean | undefined;

    // Handle local state update for downloaded items
    if (localItem) {
      isSaved = saveDownload(itemId, {
        ...localItem,
        item: {
          ...localItem.item,
          UserData: {
            Key: "",
            ...localItem.item.UserData,
            Played: true,
            PlaybackPositionTicks: 0,
            PlayedPercentage: 0,
            LastPlayedDate: lastPlayed,
          },
        },
      });
      // Marked where the server cannot see it: the offline sync sends it once
      // the server answers again (useOfflineProgressSync).
      if (isSaved && user?.Id && (!isOnline || serverConnected !== true)) {
        isQueued = queueForSync(user.Id, itemId, lastPlayed);
      }
      // Force invalidate queries so they refetch from updated local database
      queryClient.invalidateQueries({ queryKey: ["item", itemId] });
      queryClient.invalidateQueries({ queryKey: ["episodes"] });
    }

    // Handle remote state update if online
    if (isOnline && api && user) {
      try {
        await getUserDataApi(api).markPlayedItem({
          itemId,
          userId: user.Id,
        });
      } catch (error) {
        // The download keeps the mark: queue it for the offline sync, or take
        // it back when nothing would ever send it. A newer save is left alone.
        if (
          localItem &&
          isSaved &&
          user.Id &&
          !isQueued &&
          isStillSaved(itemId, lastPlayed)
        ) {
          isQueued = queueForSync(user.Id, itemId, lastPlayed);
          if (!isQueued) takeBackMark(itemId, localItem);
        }
        console.error("Failed to mark item as played on server", error);
        throw error;
      }
    } else if (localItem && (!isSaved || isQueued === false)) {
      // Not on the device, or on it alone with no sync to ever send it: the
      // caller undoes the mark.
      if (isSaved) takeBackMark(itemId, localItem);
      throw markExpectedError(
        new Error("Could not save the mark on the download"),
      );
    }
  };

  /**
   * Marks an item as unplayed.
   *
   * - If offline and downloaded, it marks as unplayed locally.
   * - If online, it marks as unplayed on the server and syncs the state back to the local item if it exists.
   *
   * @param itemId The ID of the item.
   */
  const markItemUnplayed = async (itemId: string) => {
    const localItem = getDownloadedItemById(itemId);
    const lastPlayed = new Date().toISOString();
    let isSaved = false;
    /** Unset until the queue is asked. */
    let isQueued: boolean | undefined;

    // Handle local state update for downloaded items
    if (localItem) {
      isSaved = saveDownload(itemId, {
        ...localItem,
        item: {
          ...localItem.item,
          UserData: {
            Key: "",
            ...localItem.item.UserData,
            Played: false,
            PlaybackPositionTicks: 0,
            PlayedPercentage: 0,
            LastPlayedDate: lastPlayed,
          },
        },
      });
      // Marked where the server cannot see it: the offline sync sends it once
      // the server answers again (useOfflineProgressSync).
      if (isSaved && user?.Id && (!isOnline || serverConnected !== true)) {
        isQueued = queueForSync(user.Id, itemId, lastPlayed);
      }
      // Force invalidate queries so they refetch from updated local database
      queryClient.invalidateQueries({ queryKey: ["item", itemId] });
      queryClient.invalidateQueries({ queryKey: ["episodes"] });
    }

    // Handle remote state update if online
    if (isOnline && api && user) {
      try {
        await getUserDataApi(api).markUnplayedItem({
          itemId,
          userId: user.Id,
        });
      } catch (error) {
        // The download keeps the mark: queue it for the offline sync, or take
        // it back when nothing would ever send it. A newer save is left alone.
        if (
          localItem &&
          isSaved &&
          user.Id &&
          !isQueued &&
          isStillSaved(itemId, lastPlayed)
        ) {
          isQueued = queueForSync(user.Id, itemId, lastPlayed);
          if (!isQueued) takeBackMark(itemId, localItem);
        }
        console.error("Failed to mark item as unplayed on server", error);
        throw error;
      }
    } else if (localItem && (!isSaved || isQueued === false)) {
      // Not on the device, or on it alone with no sync to ever send it: the
      // caller undoes the mark.
      if (isSaved) takeBackMark(itemId, localItem);
      throw markExpectedError(
        new Error("Could not save the mark on the download"),
      );
    }
  };

  return {
    reportPlaybackProgress,
    saveLocalPlaybackProgress,
    reportRemotePlaybackProgress,
    markItemPlayed,
    markItemUnplayed,
    previousItem,
    nextItem,
  };
};
