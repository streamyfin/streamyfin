import {
  type QueryClient,
  useIsRestoring,
  useQueryClient,
} from "@tanstack/react-query";
import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { Linking } from "react-native";
import { storage } from "@/utils/mmkv";

export const DEV_CLEAR_CACHE_LINK =
  /^streamyfin:\/\/dev\/clear-cache(?:\/|\?|$)/i;

export const isDevClearCacheLink = (url: string | null | undefined): boolean =>
  __DEV__ && typeof url === "string" && DEV_CLEAR_CACHE_LINK.test(url);

/**
 * Empties the caches that make a loading-proof run warm: the persisted React
 * Query snapshot, its in-memory copy, and expo-image's disk and memory caches.
 * Auth and session keys are deliberately not part of this.
 *
 * streamyfin://dev/clear-cache runs right before the app is terminated and
 * cold-launched for a clean cold-boot test, so mounted query consumers are
 * intentionally not refetched or remounted here: refetching would re-populate
 * REACT_QUERY_OFFLINE_CACHE before termination.
 */
export const clearDevAppCaches = async (
  queryClient: QueryClient,
): Promise<boolean> => {
  storage.remove("REACT_QUERY_OFFLINE_CACHE");
  // Clear only; do not invalidate. Mounted consumers must stay stale until the
  // cold launch, or the offline cache refills before termination.
  queryClient.clear();

  try {
    const [diskCleared, memoryCleared] = await Promise.all([
      Image.clearDiskCache(),
      Image.clearMemoryCache(),
    ]);
    if (diskCleared === true && memoryCleared === true) {
      console.log("[DEV-CACHE] cleared react-query and image caches");
      return true;
    }
    console.warn("[DEV-CACHE] failed to clear image caches", {
      diskCleared,
      memoryCleared,
    });
    return false;
  } catch (error) {
    console.warn("[DEV-CACHE] failed to clear image caches", error);
    return false;
  }
};

/**
 * Clears the proof caches when a dev build is opened with
 * streamyfin://dev/clear-cache, waiting for any in-flight cache restore to
 * settle so old queries cannot re-hydrate after clearing.
 */
export const useDevClearCacheLink = (queryClient: QueryClient): void => {
  const isRestoring = useIsRestoring();
  const [pendingClears, setPendingClears] = useState(0);

  useEffect(() => {
    if (!__DEV__) return;

    let active = true;
    const queueIfDevLink = (url: string | null | undefined) => {
      if (active && isDevClearCacheLink(url)) {
        setPendingClears((count) => count + 1);
      }
    };

    void Linking.getInitialURL().then(queueIfDevLink);
    const subscription = Linking.addEventListener("url", ({ url }) => {
      queueIfDevLink(url);
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (pendingClears === 0 || isRestoring) return;
    setPendingClears(0);
    void clearDevAppCaches(queryClient);
  }, [pendingClears, isRestoring, queryClient]);
};

export const DevClearCacheListener = (): null => {
  useDevClearCacheLink(useQueryClient());
  return null;
};
