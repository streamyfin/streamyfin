import { Ionicons } from "@expo/vector-icons";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { TouchableOpacity, View } from "react-native";
import { Text } from "@/components/common/Text";
import { ArtworkImage } from "@/components/music/ArtworkImage";
import { Colors } from "@/constants/Colors";
import { useSongsDownloadState } from "@/hooks/useSongsDownloadState";
import { apiAtom } from "@/utils/atoms/api";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import type { AlbumDownload } from "@/utils/music/songDownloads";
import { cancelAlbumDownload } from "@/utils/music/trackDownloads";

const COVER_SIZE = 56;

/** An album, or a single song of it, on its way to the phone. */
export const AlbumDownloadCard = ({
  download,
}: {
  download: AlbumDownload;
}) => {
  const { t } = useTranslation();
  const api = useAtomValue(apiAtom);
  const { album, songs, downloading } = download;
  const all = useMemo(() => [...songs, ...downloading], [songs, downloading]);
  const { percent, downloadedCount } = useSongsDownloadState(all);
  const imageUrl = getItemImageUrl(api, album, "primary", {
    width: COVER_SIZE,
  });

  return (
    <View className='relative bg-neutral-900 border border-neutral-800 rounded-2xl overflow-hidden'>
      <View
        className='bg-purple-600 h-1 absolute bottom-0 left-0'
        style={{ width: `${percent}%` }}
      />
      <View className='flex-row items-center px-3 py-2'>
        <View
          className='rounded-lg overflow-hidden mr-4 bg-neutral-800 items-center justify-center'
          style={{ width: COVER_SIZE, height: COVER_SIZE }}
        >
          {imageUrl ? (
            <ArtworkImage
              source={{ uri: imageUrl }}
              style={{ width: "100%", height: "100%" }}
              contentFit='cover'
              cachePolicy='memory-disk'
            />
          ) : (
            <Ionicons
              name='musical-note'
              size={20}
              color={Colors.foregroundDisabled}
            />
          )}
        </View>
        <View className='flex-1 mr-3'>
          <Text numberOfLines={1} className='font-semibold'>
            {album.Name}
          </Text>
          <Text numberOfLines={1} className='text-xs opacity-50'>
            {album.AlbumArtist || album.Artists?.join(", ")}
          </Text>
          <Text className='text-xs opacity-75 mt-1'>
            {`${percent}% · ${t("music.songs_downloaded", {
              downloaded: downloadedCount,
              count: all.length,
            })}`}
          </Text>
        </View>
        <TouchableOpacity
          accessibilityRole='button'
          accessibilityLabel={t("common.cancel")}
          onPress={() => cancelAlbumDownload(download)}
          className='p-2 bg-neutral-800 rounded-full'
        >
          <Ionicons name='close' size={20} color='red' />
        </TouchableOpacity>
      </View>
    </View>
  );
};
