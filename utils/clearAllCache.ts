import type { QueryClient } from "@tanstack/react-query";
import { Directory, Paths } from "expo-file-system";
import { Image } from "expo-image";
import { PERMISSION_ASKED_KEY } from "@/constants/Notifications";
import {
  SAVED_SUBTITLES_CACHE_DIR,
  SUBTITLE_PREFETCH_CACHE_DIR,
} from "@/constants/Playback";
import { clearCache as clearAudioCache } from "@/providers/AudioStorage";
import { INTEGRATION_CONFIG_KEY_PREFIX } from "@/utils/customHeaders";
import { storage } from "@/utils/mmkv";
import { clearTopShelfCacheSafely } from "@/utils/topshelf/cache";

/**
 * All the cache of a TV at once. It keeps a list of keys, so a phone, which
 * keeps more of its own, does not use it (`clear-cache` in the settings layout).
 */
export const clearAllCache = async (
  queryClient: QueryClient,
): Promise<void> => {
  // 1. Clear React Query Cache (memory & MMKV)
  storage.remove("REACT_QUERY_OFFLINE_CACHE");
  await queryClient.resetQueries();

  // 2. Clear expo-image cache (memory & disk)
  await Image.clearDiskCache();
  Image.clearMemoryCache();

  // 3. Clear AudioStorage (music) cache
  await clearAudioCache();

  // 4. Clear TopShelf cache
  clearTopShelfCacheSafely();

  // 5. Clear Subtitle Cache
  storage.remove("downloadedSubtitles.json");
  // The downloaded remote subtitles, and the sidecars the player
  // prefetches before an ExoPlayer session.
  for (const name of [
    SAVED_SUBTITLES_CACHE_DIR,
    SUBTITLE_PREFETCH_CACHE_DIR,
  ]) {
    const subtitlesDir = new Directory(Paths.cache, name);
    if (subtitlesDir.exists) {
      await subtitlesDir.delete();
    }
  }

  // 6. Clear MMKV caches like extracted image colors and other non-essential storage keys
  const keysToKeep = [
    "settings",
    "serverUrl",
    "token",
    "user",
    "deviceId",
    "previousServers",
    PERMISSION_ASKED_KEY,
    "hasShownIntro",
    "multiAccountMigrated",
    "selectedTVServer",
    "downloads.v2.json",
  ];
  const allKeys = storage.getAllKeys();
  for (const key of allKeys) {
    // The per-integration header configs are settings, not cache —
    // clearing them would silently drop the user's proxy auth.
    if (
      !keysToKeep.includes(key) &&
      !key.startsWith(INTEGRATION_CONFIG_KEY_PREFIX)
    ) {
      storage.remove(key);
    }
  }
};
