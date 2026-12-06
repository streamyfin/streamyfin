import type { QueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { useEffect } from "react";
import { Linking } from "react-native";
import { storage } from "@/utils/mmkv";

export const DEV_CLEAR_CACHE_LINK =
  /^streamyfin:\/\/dev\/clear-cache(?:\/|\?|$)/i;

export const isDevClearCacheLink = (
  url: string | null | undefined,
  isDev = __DEV__,
): boolean => {
  if (!isDev || typeof url !== "string") return false;
  return DEV_CLEAR_CACHE_LINK.test(url);
};

/**
 * Empties the caches that make a loading-proof run warm: the persisted React
 * Query snapshot, its in-memory copy, and expo-image's disk and memory caches.
 * Auth and session keys are deliberately not part of this.
 */
export const clearDevAppCaches = async (
  queryClient: QueryClient,
): Promise<void> => {
  storage.remove("REACT_QUERY_OFFLINE_CACHE");
  queryClient.clear();
  await Image.clearDiskCache();
  await Image.clearMemoryCache();
  console.log("[DEV-CACHE] cleared react-query and image caches");
};

/**
 * Clears the proof caches when a dev build is opened with
 * streamyfin://dev/clear-cache.
 */
export const useDevClearCacheLink = (queryClient: QueryClient): void => {
  useEffect(() => {
    if (!__DEV__) return;

    const clearIfDevLink = (url: string | null | undefined) => {
      if (isDevClearCacheLink(url)) void clearDevAppCaches(queryClient);
    };

    void Linking.getInitialURL().then(clearIfDevLink);
    const subscription = Linking.addEventListener("url", ({ url }) => {
      clearIfDevLink(url);
    });
    return () => subscription.remove();
  }, [queryClient]);
};
