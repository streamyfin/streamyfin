import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtom } from "jotai";
import React, { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { TouchableOpacity, View } from "react-native";
import { Text } from "@/components/common/Text";
import { ArtworkImage } from "@/components/music/ArtworkImage";
import { Colors } from "@/constants/Colors";
import useRouter from "@/hooks/useAppRouter";
import { usePlayedDayLabel } from "@/hooks/usePlayedDayLabel";
import { getLocalPath } from "@/providers/AudioStorage";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";

interface Props {
  playlist: BaseItemDto;
  /** Draws the playlist as a cover this wide, in place of a row. */
  width?: number;
  /** Says when it was last played. A narrow cover has no room for it. */
  showsPlayed?: boolean;
  onOptionsPress?: (playlist: BaseItemDto) => void;
}

const ROW_IMAGE_SIZE = 56;
const ROW_IMAGE_RADIUS = 8;
const COVER_RADIUS = 10;
/** Brings the 20 point dots to the 44 a finger needs. */
const OPTIONS_HIT_SLOP = 12;

/** A playlist in the Playlists tab: a row of its list, or a cover of its grid. */
export const MusicPlaylistCard: React.FC<Props> = ({
  playlist,
  width,
  showsPlayed = true,
  onOptionsPress,
}) => {
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const router = useRouter();
  const { t } = useTranslation();
  const playedDayLabel = usePlayedDayLabel();

  const imageSize = width ?? ROW_IMAGE_SIZE;
  const imageUrl = useMemo(
    () => getItemImageUrl(api, playlist, "primary", { width: imageSize }),
    [api, playlist, imageSize],
  );

  // Fetch playlist tracks to check download status
  const { data: tracks } = useQuery({
    queryKey: ["playlist-tracks-status", playlist.Id, user?.Id],
    queryFn: async () => {
      const response = await getLibraryApi(api!).getItems({
        userId: user?.Id,
        parentId: playlist.Id,
        fields: ["MediaSources"],
      });
      return response.data.Items || [];
    },
    enabled: !!api && !!user?.Id && !!playlist.Id,
    staleTime: 5 * 60 * 1000, // 5 minutes
  });

  // Calculate download status
  const downloadStatus = useMemo(() => {
    if (!tracks || tracks.length === 0) {
      return { downloaded: 0, total: playlist.ChildCount || 0 };
    }
    const downloaded = tracks.filter(
      (track) => !!getLocalPath(track.Id),
    ).length;
    return { downloaded, total: tracks.length };
  }, [tracks, playlist.ChildCount]);

  const allDownloaded =
    downloadStatus.total > 0 &&
    downloadStatus.downloaded === downloadStatus.total;
  const hasDownloads = downloadStatus.downloaded > 0;

  const handlePress = useCallback(() => {
    router.push({
      pathname: "/music/playlist/[playlistId]",
      params: { playlistId: playlist.Id! },
    });
  }, [router, playlist.Id]);

  const details = [
    typeof playlist.ChildCount === "number"
      ? t("music.song_count", { count: playlist.ChildCount })
      : null,
    showsPlayed ? playedDayLabel(playlist.UserData?.LastPlayedDate) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const artwork = (
    <View
      style={{
        width: imageSize,
        height: imageSize,
        borderRadius: width ? COVER_RADIUS : ROW_IMAGE_RADIUS,
        overflow: "hidden",
        backgroundColor: Colors.surface,
      }}
    >
      {imageUrl ? (
        <ArtworkImage
          source={{ uri: imageUrl }}
          style={{ width: "100%", height: "100%" }}
          contentFit='cover'
          cachePolicy='memory-disk'
        />
      ) : (
        <View className='flex-1 items-center justify-center bg-surface-raised'>
          <Text className={width ? "text-4xl" : "text-2xl"}>🎶</Text>
        </View>
      )}
    </View>
  );

  const downloadBadge = allDownloaded ? (
    <Ionicons name='checkmark-circle' size={18} color={Colors.success} />
  ) : hasDownloads ? (
    <Text className='text-foreground-muted text-xs'>
      {downloadStatus.downloaded}/{downloadStatus.total}
    </Text>
  ) : null;

  const handleOptions = onOptionsPress
    ? () => onOptionsPress(playlist)
    : undefined;

  if (width) {
    return (
      <TouchableOpacity
        accessibilityRole='button'
        onPress={handlePress}
        onLongPress={handleOptions}
        style={{ width }}
      >
        {artwork}
        <View className='flex-row items-center mt-2'>
          <View className='flex-1'>
            <Text
              numberOfLines={1}
              className='text-foreground text-sm font-medium'
            >
              {playlist.Name}
            </Text>
            <Text
              numberOfLines={1}
              className='text-foreground-muted text-xs mt-0.5'
            >
              {details}
            </Text>
          </View>
          {downloadBadge}
        </View>
      </TouchableOpacity>
    );
  }

  // The dots stand beside the row's button, not in it: VoiceOver reads one
  // inside another as a single button.
  return (
    <View className='flex-row items-center'>
      <TouchableOpacity
        accessibilityRole='button'
        onPress={handlePress}
        onLongPress={handleOptions}
        className='flex-1 flex-row items-center py-2'
      >
        {artwork}
        <View className='flex-1 ml-3 mr-2'>
          <Text
            numberOfLines={1}
            className='text-foreground text-base font-medium'
          >
            {playlist.Name}
          </Text>
          <Text
            numberOfLines={1}
            className='text-foreground-muted text-sm mt-0.5'
          >
            {details}
          </Text>
        </View>
        {downloadBadge}
      </TouchableOpacity>
      {handleOptions && (
        <TouchableOpacity
          accessibilityRole='button'
          accessibilityLabel={t("music.playlists.playlist_options")}
          onPress={handleOptions}
          hitSlop={OPTIONS_HIT_SLOP}
          className='ml-3'
        >
          <Ionicons
            name='ellipsis-vertical'
            size={20}
            color={Colors.foregroundDisabled}
          />
        </TouchableOpacity>
      )}
    </View>
  );
};
