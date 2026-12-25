import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { toast } from "sonner-native";
import { useHaptic } from "@/hooks/useHaptic";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import {
  clearCache,
  clearPermanentDownloads,
  getStorageStats,
} from "@/providers/AudioStorage";
import { ActionRow } from "./rows/ActionRow";
import { RowSeparator } from "./rows/SettingsGroup";

/**
 * The music player's storage: the songs cached ahead, and the ones downloaded
 * for good, each with its size and a way to clear it: two rows of the storage
 * page's music group, which says what the cache is.
 */
export const MusicCacheSettings = () => {
  const { t } = useTranslation();
  const queryClient = useNetworkAwareQueryClient();
  const successHapticFeedback = useHaptic("success");
  const errorHapticFeedback = useHaptic("error");

  const { data: musicCacheStats } = useQuery({
    queryKey: ["musicCacheStats"],
    queryFn: () => getStorageStats(),
  });

  const clearWith = useCallback(
    async (clear: () => Promise<void>, done: string) => {
      try {
        await clear();
        queryClient.invalidateQueries({ queryKey: ["musicCacheStats"] });
        queryClient.invalidateQueries({ queryKey: ["appSize"] });
        successHapticFeedback();
        toast.success(done);
      } catch (_e) {
        errorHapticFeedback();
        toast.error(t("home.settings.toasts.error_deleting_files"));
      }
    },
    [queryClient, successHapticFeedback, errorHapticFeedback, t],
  );

  return (
    <View testID='setting-row-music-cache'>
      <ActionRow
        id='clear-music-cache'
        title={t("home.settings.storage.clear_music_cache")}
        description={t("home.settings.storage.music_cache_size", {
          size: (musicCacheStats?.cacheSize ?? 0).bytesToReadable(),
        })}
        onPress={() =>
          clearWith(clearCache, t("home.settings.storage.music_cache_cleared"))
        }
      />
      <RowSeparator />
      <ActionRow
        id='downloaded-songs'
        title={t("home.settings.storage.delete_all_downloaded_songs")}
        description={t("home.settings.storage.downloaded_songs_size", {
          size: (musicCacheStats?.permanentSize ?? 0).bytesToReadable(),
        })}
        destructive
        onPress={() =>
          clearWith(
            clearPermanentDownloads,
            t("home.settings.storage.downloaded_songs_deleted"),
          )
        }
      />
    </View>
  );
};
