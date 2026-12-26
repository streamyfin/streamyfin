import type { QueryClient } from "@tanstack/react-query";
import { Directory, Paths } from "expo-file-system";
import { AUTO_BITRATE_MEASURES_STORAGE_KEY } from "@/constants/Bitrate";
import {
  SAVED_SUBTITLES_CACHE_DIR,
  SUBTITLE_PREFETCH_CACHE_DIR,
} from "@/constants/Playback";
import { clearCache as clearAudioCache } from "@/providers/AudioStorage";
import { DOWNLOADED_SUBTITLES_KEY } from "@/utils/atoms/downloadedSubtitles";
import { clearImageCache } from "@/utils/imageCache";
import { storage } from "@/utils/mmkv";
import { clearTopShelfCacheSafely } from "@/utils/topshelf/cache";

/**
 * All the cache of a TV at once: what the server or a new measure gives back.
 * Each cache is named here, never "every key but these": the store also holds
 * the schema version, the plugin's applied defaults and the Seerr session, and
 * a key added later would be lost without a word.
 */
export const clearAllCache = async (
  queryClient: QueryClient,
): Promise<void> => {
  // 1. Clear React Query Cache (memory & MMKV)
  storage.remove("REACT_QUERY_OFFLINE_CACHE");
  await queryClient.resetQueries();

  // 2. Clear the images and the colors taken from them
  await clearImageCache();

  // 3. Clear AudioStorage (music) cache
  await clearAudioCache();

  // 4. Clear TopShelf cache
  clearTopShelfCacheSafely();

  // 5. Clear Subtitle Cache
  storage.remove(DOWNLOADED_SUBTITLES_KEY);
  // The downloaded remote subtitles, and the sidecars the player
  // prefetches before an ExoPlayer session.
  for (const name of [SAVED_SUBTITLES_CACHE_DIR, SUBTITLE_PREFETCH_CACHE_DIR]) {
    const subtitlesDir = new Directory(Paths.cache, name);
    if (subtitlesDir.exists) {
      await subtitlesDir.delete();
    }
  }

  // 6. Clear the speeds Auto measured
  storage.remove(AUTO_BITRATE_MEASURES_STORAGE_KEY);
};
