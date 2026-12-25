import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { Platform, View } from "react-native";
import { toast } from "sonner-native";
import { Text } from "@/components/common/Text";
import { ListGroup } from "@/components/list/ListGroup";
import { ListItem } from "@/components/list/ListItem";
import { useHaptic } from "@/hooks/useHaptic";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import {
  clearCache,
  clearPermanentDownloads,
  getStorageStats,
} from "@/providers/AudioStorage";

/**
 * The music player's storage: the songs cached ahead, and the ones downloaded
 * for good, each with its size and a way to clear it. Storage, not a music
 * setting: the layout places it on the storage page.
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

  // No music player on TV.
  if (Platform.isTV) return null;

  return (
    <View className='mt-4'>
      <ListGroup
        title={t("home.settings.storage.music_cache_title")}
        description={
          <Text className='text-[#8E8D91] text-xs'>
            {t("home.settings.storage.music_cache_description")}
          </Text>
        }
      >
        <ListItem
          onPress={() =>
            clearWith(
              clearCache,
              t("home.settings.storage.music_cache_cleared"),
            )
          }
          title={t("home.settings.storage.clear_music_cache")}
          subtitle={t("home.settings.storage.music_cache_size", {
            size: (musicCacheStats?.cacheSize ?? 0).bytesToReadable(),
          })}
        />
      </ListGroup>
      <ListGroup className='mt-4'>
        <ListItem
          textColor='red'
          onPress={() =>
            clearWith(
              clearPermanentDownloads,
              t("home.settings.storage.downloaded_songs_deleted"),
            )
          }
          title={t("home.settings.storage.delete_all_downloaded_songs")}
          subtitle={t("home.settings.storage.downloaded_songs_size", {
            size: (musicCacheStats?.permanentSize ?? 0).bytesToReadable(),
          })}
        />
      </ListGroup>
    </View>
  );
};
