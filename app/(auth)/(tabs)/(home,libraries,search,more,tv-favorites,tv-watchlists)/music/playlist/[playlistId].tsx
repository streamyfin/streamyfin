import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { FlashList } from "@shopify/flash-list";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useNavigation } from "expo-router";
import { useAtom } from "jotai";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  TouchableOpacity,
  View,
} from "react-native";
import { OutputButton } from "@/components/cast/OutputButton";
import {
  HeaderButton,
  HeaderButtonGroup,
} from "@/components/common/HeaderButton";
import { HeaderGradient } from "@/components/common/HeaderGradient";
import { HeaderIcon } from "@/components/common/HeaderIcon";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { ArtworkImage } from "@/components/music/ArtworkImage";
import { CoverGradient } from "@/components/music/CoverGradient";
import { CreatePlaylistModal } from "@/components/music/CreatePlaylistModal";
import { MusicTrackItem } from "@/components/music/MusicTrackItem";
import { PlaylistOptionsSheet } from "@/components/music/PlaylistOptionsSheet";
import { PlaylistPickerSheet } from "@/components/music/PlaylistPickerSheet";
import { TrackOptionsSheet } from "@/components/music/TrackOptionsSheet";
import { useArtworkColor } from "@/hooks/useMiniPlayerTint";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import { useRemoveFromPlaylist } from "@/hooks/usePlaylistMutations";
import {
  useAdjustedListBottomInset,
  useSafeAreaInsets,
} from "@/hooks/useSafeAreaInsets";
import { useStampPlaylistPlayed } from "@/hooks/useStampPlaylistPlayed";
import { downloadTrack, getLocalPath } from "@/providers/AudioStorage";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useMusicPlayer } from "@/providers/MusicPlayerProvider";
import { squareArtworkSide } from "@/utils/artworkSize";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { runtimeTicksToMinutes } from "@/utils/time";

/** The cover's share of the page's short side. */
const ARTWORK_RATIO = 0.55;
/** The header under the status bar, with the back button and the options. */
const HEADER_HEIGHT = 56;
/** iOS starts the list under the header by itself. */
const HEADER_ADDS_INSET = Platform.OS === "ios";
const BUTTON_SIZE = 48;
const BUTTON_COLOR = "rgba(255, 255, 255, 0.15)";
const LIST_PADDING_BOTTOM = 24;

export default function PlaylistDetailScreen() {
  const { playlistId } = useLocalSearchParams<{ playlistId: string }>();
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const insets = useSafeAreaInsets();
  const bottomInset = useAdjustedListBottomInset();
  const navigation = useNavigation();
  const { t } = useTranslation();
  const artworkSize = squareArtworkSide(usePageDimensions(), {
    ratio: ARTWORK_RATIO,
  });
  const { playQueue, playTrack } = useMusicPlayer();
  const stampPlayed = useStampPlaylistPlayed();

  const [selectedTrack, setSelectedTrack] = useState<BaseItemDto | null>(null);
  const [trackOptionsOpen, setTrackOptionsOpen] = useState(false);
  const [playlistPickerOpen, setPlaylistPickerOpen] = useState(false);
  const [createPlaylistOpen, setCreatePlaylistOpen] = useState(false);
  const [playlistOptionsOpen, setPlaylistOptionsOpen] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  // The header takes over the name once the page's own top has scrolled under
  // it, the white Play button too: the title would not read on that.
  const [topHeight, setTopHeight] = useState(Number.POSITIVE_INFINITY);
  const [isTopHidden, setIsTopHidden] = useState(false);

  const removeFromPlaylist = useRemoveFromPlaylist();

  const handleTrackOptionsPress = useCallback((track: BaseItemDto) => {
    setSelectedTrack(track);
    setTrackOptionsOpen(true);
  }, []);

  const handleAddToPlaylist = useCallback(() => {
    setPlaylistPickerOpen(true);
  }, []);

  const handleCreateNewPlaylist = useCallback(() => {
    setCreatePlaylistOpen(true);
  }, []);

  const handleRemoveFromPlaylist = useCallback(() => {
    if (selectedTrack?.Id && playlistId) {
      removeFromPlaylist.mutate({
        playlistId,
        entryIds: [selectedTrack.PlaylistItemId ?? selectedTrack.Id],
      });
    }
  }, [selectedTrack, playlistId, removeFromPlaylist]);

  const { data: playlist, isLoading: loadingPlaylist } = useQuery({
    queryKey: ["music-playlist", playlistId, user?.Id],
    queryFn: async () => {
      const response = await getLibraryApi(api!).getItem({
        userId: user?.Id,
        itemId: playlistId!,
      });
      return response.data;
    },
    enabled: !!api && !!user?.Id && !!playlistId,
  });

  const { data: tracks, isLoading: loadingTracks } = useQuery({
    queryKey: ["music-playlist-tracks", playlistId, user?.Id],
    queryFn: async () => {
      const response = await getLibraryApi(api!).getItems({
        userId: user?.Id,
        parentId: playlistId,
      });
      return response.data.Items || [];
    },
    enabled: !!api && !!user?.Id && !!playlistId,
  });

  useEffect(() => {
    navigation.setOptions({
      title: isTopHidden ? (playlist?.Name ?? "") : "",
      headerTransparent: true,
      headerStyle: { backgroundColor: "transparent" },
      headerShadowVisible: false,
      // The shared dark scrim, once songs pass under the title. Before that it
      // would cover the cover's color.
      headerBackground:
        isTopHidden && Platform.OS === "ios"
          ? () => <HeaderGradient />
          : undefined,
      headerRight: () => (
        <HeaderButtonGroup>
          {!Platform.isTV && <OutputButton />}
          <HeaderButton onPress={() => setPlaylistOptionsOpen(true)}>
            <HeaderIcon name='more' />
          </HeaderButton>
        </HeaderButtonGroup>
      ),
    });
  }, [playlist?.Name, isTopHidden, navigation]);

  const imageUrl = useMemo(
    () => getItemImageUrl(api, playlist, "primary", { width: artworkSize }),
    [api, playlist, artworkSize],
  );
  const coverColor = useArtworkColor(
    imageUrl,
    imageUrl ? getJellyfinHeadersForUrl(imageUrl, api?.basePath) : undefined,
  );

  const handleScroll = useCallback(
    ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) =>
      setIsTopHidden(
        nativeEvent.contentOffset.y + insets.top + HEADER_HEIGHT > topHeight,
      ),
    [insets.top, topHeight],
  );

  const totalDuration = useMemo(() => {
    if (!tracks) return "";
    const totalTicks = tracks.reduce(
      (acc, track) => acc + (track.RunTimeTicks || 0),
      0,
    );
    return runtimeTicksToMinutes(totalTicks);
  }, [tracks]);

  const handlePlayAll = useCallback(() => {
    if (tracks && tracks.length > 0) {
      playQueue(tracks, 0);
      stampPlayed(playlistId);
    }
  }, [playQueue, tracks, stampPlayed, playlistId]);

  const handlePlayTrack = useCallback(
    (track: BaseItemDto) => {
      playTrack(track, tracks);
      stampPlayed(playlistId);
    },
    [playTrack, tracks, stampPlayed, playlistId],
  );

  const handleShuffle = useCallback(() => {
    if (tracks && tracks.length > 0) {
      const shuffled = [...tracks].sort(() => Math.random() - 0.5);
      playQueue(shuffled, 0);
      stampPlayed(playlistId);
    }
  }, [playQueue, tracks, stampPlayed, playlistId]);

  // Check if all tracks are already downloaded
  const allTracksDownloaded = useMemo(() => {
    if (!tracks || tracks.length === 0) return false;
    return tracks.every((track) => !!getLocalPath(track.Id));
  }, [tracks]);

  const handleDownloadPlaylist = useCallback(async () => {
    if (!tracks || !api || !user?.Id || isDownloading) return;

    setIsDownloading(true);
    try {
      for (const track of tracks) {
        if (!track.Id || getLocalPath(track.Id)) continue;
        const result = await getAudioStreamUrl(api, user.Id, track.Id);
        if (result?.url && !result.isTranscoding) {
          await downloadTrack(track.Id, result.url, {
            permanent: true,
            container: result.mediaSource?.Container || undefined,
            headers: getJellyfinHeadersForUrl(result.url, api?.basePath),
          });
        }
      }
    } catch {
      // Silent fail
    }
    setIsDownloading(false);
  }, [tracks, api, user?.Id, isDownloading]);

  const isLoading = loadingPlaylist || loadingTracks;

  // Only show loading if we have no cached data to display
  if (isLoading && !playlist) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Loader />
      </View>
    );
  }

  if (!playlist) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Text className='text-neutral-500'>
          {t("music.playlist_not_found")}
        </Text>
      </View>
    );
  }

  return (
    <FlashList
      data={tracks || []}
      contentInsetAdjustmentBehavior='automatic'
      onScroll={handleScroll}
      contentContainerStyle={{
        paddingBottom: bottomInset + LIST_PADDING_BOTTOM,
      }}
      ListHeaderComponent={
        <View
          className='items-center px-4 pb-6'
          onLayout={({ nativeEvent }) =>
            setTopHeight(nativeEvent.layout.height)
          }
          style={{
            paddingTop: HEADER_ADDS_INSET ? 8 : insets.top + HEADER_HEIGHT,
          }}
        >
          <CoverGradient
            // Without a cover there is no color to wait for.
            color={imageUrl ? coverColor : null}
          />
          {/* Playlist artwork */}
          <View
            style={{
              width: artworkSize,
              height: artworkSize,
              borderRadius: 10,
              overflow: "hidden",
              backgroundColor: "#1a1a1a",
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
              <View className='flex-1 items-center justify-center bg-neutral-800'>
                <Ionicons name='list' size={60} color='#666' />
              </View>
            )}
          </View>

          {/* Playlist info */}
          <Text
            accessibilityRole='header'
            className='text-white text-2xl font-bold mt-4 text-center'
          >
            {playlist.Name}
          </Text>
          <Text className='text-white/70 text-sm mt-1'>
            {tracks &&
              `${t("music.song_count", { count: tracks.length })} · ${totalDuration}`}
          </Text>

          {/* Play in the middle, the lesser actions beside it */}
          <View className='flex-row mt-4 items-center'>
            <TouchableOpacity
              accessibilityRole='button'
              accessibilityLabel={t("music.shuffle")}
              onPress={handleShuffle}
              style={{
                width: BUTTON_SIZE,
                height: BUTTON_SIZE,
                backgroundColor: BUTTON_COLOR,
              }}
              className='items-center justify-center rounded-full'
            >
              <Ionicons name='shuffle' size={22} color='white' />
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole='button'
              accessibilityLabel={t("music.play")}
              onPress={handlePlayAll}
              style={{ height: BUTTON_SIZE }}
              className='flex-row items-center bg-white px-9 rounded-full mx-3.5'
            >
              <Ionicons name='play' size={20} color='black' />
              <Text className='text-black font-semibold ml-2'>
                {t("music.play")}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole='button'
              accessibilityLabel={t(
                allTracksDownloaded
                  ? "music.track_options.downloaded"
                  : "music.track_options.download",
              )}
              accessibilityState={{ busy: isDownloading }}
              onPress={handleDownloadPlaylist}
              disabled={allTracksDownloaded || isDownloading}
              style={{
                width: BUTTON_SIZE,
                height: BUTTON_SIZE,
                backgroundColor: BUTTON_COLOR,
              }}
              className='items-center justify-center rounded-full'
            >
              {isDownloading ? (
                <ActivityIndicator size={20} color='white' />
              ) : (
                <Ionicons
                  name={
                    allTracksDownloaded
                      ? "checkmark-circle"
                      : "download-outline"
                  }
                  size={22}
                  color={allTracksDownloaded ? "#22c55e" : "white"}
                />
              )}
            </TouchableOpacity>
          </View>
        </View>
      }
      renderItem={({ item, index }) => (
        <MusicTrackItem
          track={item}
          index={index + 1}
          onPlay={handlePlayTrack}
          onOptionsPress={handleTrackOptionsPress}
        />
      )}
      keyExtractor={(item) => item.Id!}
      ListFooterComponent={
        <>
          <TrackOptionsSheet
            open={trackOptionsOpen}
            setOpen={setTrackOptionsOpen}
            track={selectedTrack}
            onAddToPlaylist={handleAddToPlaylist}
            playlistId={playlistId}
            onRemoveFromPlaylist={handleRemoveFromPlaylist}
          />
          <PlaylistPickerSheet
            open={playlistPickerOpen}
            setOpen={setPlaylistPickerOpen}
            trackToAdd={selectedTrack}
            onCreateNew={handleCreateNewPlaylist}
          />
          <CreatePlaylistModal
            open={createPlaylistOpen}
            setOpen={setCreatePlaylistOpen}
            initialTrackId={selectedTrack?.Id}
          />
          <PlaylistOptionsSheet
            open={playlistOptionsOpen}
            setOpen={setPlaylistOptionsOpen}
            playlist={playlist}
          />
        </>
      }
    />
  );
}
