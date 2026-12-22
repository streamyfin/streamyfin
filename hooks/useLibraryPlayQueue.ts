import { useQueryClient } from "@tanstack/react-query";
import { NavigationContext } from "expo-router/react-navigation";
import { useAtomValue } from "jotai";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner-native";
import { useShuffleQueue } from "@/hooks/useShuffleQueue";
import { apiAtom } from "@/providers/JellyfinProvider";
import { fetchQueueItems } from "@/utils/library/itemsPage";
import type { LibraryItemsFilter } from "@/utils/library/libraryItemsQuery";
import { writeErrorLog } from "@/utils/log";

/**
 * Play All and Shuffle for a library page: asks the server for the list the
 * filters currently select, queues it and starts the first item.
 */
export const useLibraryPlayQueue = (filter: LibraryItemsFilter | null) => {
  const api = useAtomValue(apiAtom);
  const client = useQueryClient();
  const { t } = useTranslation();
  const { startQueue } = useShuffleQueue();
  const navigation = useContext(NavigationContext);
  const [isStarting, setIsStarting] = useState(false);
  // The state above lags a render behind, which is long enough for a second
  // tap to send a second request and open a second player.
  const startingRef = useRef<AbortController | null>(null);

  // Genres or tags that must all match are looked for in the app, which can
  // take seconds in a large library. Nobody waits for that list any more once
  // the filter changed or the page is left.
  useEffect(() => {
    const cancel = () => startingRef.current?.abort();
    const unsubscribe = navigation?.addListener?.("blur", cancel);
    return () => {
      unsubscribe?.();
      cancel();
    };
  }, [filter, navigation]);

  const start = useCallback(
    async (shuffle: boolean) => {
      if (!api || !filter || startingRef.current) return;
      const controller = new AbortController();
      startingRef.current = controller;
      setIsStarting(true);
      try {
        const items = await fetchQueueItems({
          api,
          client,
          filter,
          shuffle,
          signal: controller.signal,
        });
        // A cancelled start need not fail: a pick count React Query has cached
        // is handed back as it was, and a 0 makes for an empty list.
        if (controller.signal.aborted) return;
        // The answer can arrive after the user left the page, or after an
        // earlier tap already opened the player. Starting then would present
        // a player nobody asked for, or swap the queue under the one playing.
        if (navigation?.isFocused?.() === false) return;
        // The grid can show items while the queue comes back empty: an audio
        // playlist, or a library whose last match was just deleted.
        if (!startQueue(items)) {
          toast(t("library.no_results"));
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        writeErrorLog("Library play queue failed to start", error);
        toast.error(t("common.something_went_wrong"));
      } finally {
        startingRef.current = null;
        setIsStarting(false);
      }
    },
    [api, client, filter, startQueue, t, navigation],
  );

  const playAll = useCallback(() => start(false), [start]);
  const shuffle = useCallback(() => start(true), [start]);

  return { playAll, shuffle, isStarting };
};
