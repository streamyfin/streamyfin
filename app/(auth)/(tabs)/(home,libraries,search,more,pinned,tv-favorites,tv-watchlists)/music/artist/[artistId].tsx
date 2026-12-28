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
  Platform,
  TouchableOpacity,
  View,
} from "react-native";
import { OutputButton } from "@/components/cast/OutputButton";
import { HeaderButtonGroup } from "@/components/common/HeaderButton";
import { HorizontalScroll } from "@/components/common/HorizontalScroll";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { ArtworkImage } from "@/components/music/ArtworkImage";
import { ROUND_BUTTON } from "@/components/music/CoverPageTop";
import { CreatePlaylistModal } from "@/components/music/CreatePlaylistModal";
import { MusicAlbumCard } from "@/components/music/MusicAlbumCard";
import { MusicTrackItem } from "@/components/music/MusicTrackItem";
import { PlaylistPickerSheet } from "@/components/music/PlaylistPickerSheet";
import { TrackOptionsSheet } from "@/components/music/TrackOptionsSheet";
import { useHeaderHasButtons } from "@/hooks/useHeaderHasButtons";
import { useMusicPlayQueue } from "@/hooks/useMusicPlayQueue";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useMusicPlayer } from "@/providers/MusicPlayerProvider";
import { squareArtworkSide } from "@/utils/artworkSize";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";

export default function ArtistDetailScreen() {
  const { artistId } = useLocalSearchParams<{ artistId: string }>();
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const headerHasButtons = useHeaderHasButtons();
  const { t } = useTranslation();
  const { playQueue } = useMusicPlayer();
  const windowSize = usePageDimensions();
  // The square follows the window's short side, see utils/artworkSize.ts.
  const artworkSize = squareArtworkSide(windowSize, { ratio: 0.4 });

  const [selectedTrack, setSelectedTrack] = useState<BaseItemDto | null>(null);
  const [trackOptionsOpen, setTrackOptionsOpen] = useState(false);
  const [playlistPickerOpen, setPlaylistPickerOpen] = useState(false);
  const [createPlaylistOpen, setCreatePlaylistOpen] = useState(false);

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

  const { data: artist, isLoading: loadingArtist } = useQuery({
    queryKey: ["music-artist", artistId, user?.Id],
    queryFn: async () => {
      const response = await getLibraryApi(api!).getItem({
        userId: user?.Id,
        itemId: artistId!,
      });
      return response.data;
    },
    enabled: !!api && !!user?.Id && !!artistId,
  });

  const { data: albums, isLoading: loadingAlbums } = useQuery({
    queryKey: ["music-artist-albums", artistId, user?.Id],
    queryFn: async () => {
      const response = await getLibraryApi(api!).getItems({
        userId: user?.Id,
        artistIds: [artistId!],
        includeItemTypes: ["MusicAlbum"],
        sortBy: ["ProductionYear", "SortName"],
        sortOrder: ["Descending", "Ascending"],
        recursive: true,
      });
      return response.data.Items || [];
    },
    enabled: !!api && !!user?.Id && !!artistId,
  });

  const { data: topTracks, isLoading: loadingTracks } = useQuery({
    queryKey: ["music-artist-top-tracks", artistId, user?.Id],
    queryFn: async () => {
      const response = await getLibraryApi(api!).getItems({
        userId: user?.Id,
        artistIds: [artistId!],
        includeItemTypes: ["Audio"],
        sortBy: ["PlayCount"],
        sortOrder: ["Descending"],
        limit: 10,
        recursive: true,
        filters: ["IsPlayed"],
      });
      return response.data.Items || [];
    },
    enabled: !!api && !!user?.Id && !!artistId,
  });

  useEffect(() => {
    navigation.setOptions({
      title: artist?.Name ?? "",
      headerTransparent: true,
      headerStyle: { backgroundColor: "transparent" },
      headerShadowVisible: false,
      headerRight:
        Platform.isTV || !headerHasButtons
          ? undefined
          : () => (
              <HeaderButtonGroup>
                <OutputButton />
              </HeaderButtonGroup>
            ),
    });
  }, [artist?.Name, headerHasButtons, navigation]);

  const imageUrl = useMemo(
    () => getItemImageUrl(api, artist, "primary", { width: artworkSize }),
    [api, artist, artworkSize],
  );

  const handlePlayAllTracks = useCallback(() => {
    if (topTracks && topTracks.length > 0) {
      playQueue(topTracks, 0);
    }
  }, [playQueue, topTracks]);

  // All of the artist's songs, not only the played ones among the top songs.
  const queueSource = useMemo(
    () => (user?.Id && artistId ? { userId: user.Id, artistId } : null),
    [user?.Id, artistId],
  );
  const { shuffle, isStarting } = useMusicPlayQueue(queueSource);

  const isLoading = loadingArtist || loadingAlbums || loadingTracks;

  // Only show loading if we have no cached data to display
  if (isLoading && !artist) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Loader />
      </View>
    );
  }

  if (!artist) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Text className='text-neutral-500'>{t("music.artist_not_found")}</Text>
      </View>
    );
  }

  const sections = [];

  // Top tracks section
  if (topTracks && topTracks.length > 0) {
    sections.push({
      id: "top-tracks",
      title: t("music.top_tracks"),
      type: "tracks" as const,
      data: topTracks,
    });
  }

  // Albums section
  if (albums && albums.length > 0) {
    sections.push({
      id: "albums",
      title: t("music.tabs.albums"),
      type: "albums" as const,
      data: albums,
    });
  }

  return (
    <FlashList
      data={sections}
      contentContainerStyle={{
        paddingBottom: insets.bottom + 100,
      }}
      ListHeaderComponent={
        <View
          className='items-center px-4 pb-6 bg-black'
          style={{ paddingTop: insets.top + 50 }}
        >
          {/* Artist image */}
          <View
            style={{
              width: artworkSize,
              height: artworkSize,
              borderRadius: artworkSize / 2,
              overflow: "hidden",
              backgroundColor: "#1a1a1a",
              shadowColor: "#000",
              shadowOffset: { width: 0, height: 8 },
              shadowOpacity: 0.3,
              shadowRadius: 12,
              elevation: 8,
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
                <Ionicons name='person' size={60} color='#666' />
              </View>
            )}
          </View>

          {/* Artist info */}
          <Text className='text-white text-2xl font-bold mt-4 text-center'>
            {artist.Name}
          </Text>
          <Text className='text-neutral-500 text-sm mt-1'>
            {albums?.length || 0} {t("music.tabs.albums").toLowerCase()}
          </Text>

          <View className='flex-row items-center mt-4'>
            <TouchableOpacity
              accessibilityRole='button'
              accessibilityLabel={t("music.shuffle")}
              accessibilityState={{ busy: isStarting }}
              onPress={shuffle}
              disabled={isStarting}
              style={ROUND_BUTTON}
              className='items-center justify-center rounded-full'
            >
              {isStarting ? (
                <ActivityIndicator size={20} color='white' />
              ) : (
                <Ionicons name='shuffle' size={22} color='white' />
              )}
            </TouchableOpacity>
            {/* Only what was played before counts as a top song */}
            {topTracks && topTracks.length > 0 && (
              <TouchableOpacity
                accessibilityRole='button'
                onPress={handlePlayAllTracks}
                style={{ height: ROUND_BUTTON.height }}
                className='flex-row items-center bg-purple-600 px-6 rounded-full ml-3.5'
              >
                <Ionicons name='play' size={20} color='white' />
                <Text className='text-white font-medium ml-2'>
                  {t("music.play_top_tracks")}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      }
      renderItem={({ item: section }) => (
        <View className='mb-6'>
          <Text className='text-lg font-bold px-4 mb-3'>{section.title}</Text>
          {section.type === "albums" ? (
            <HorizontalScroll
              data={section.data}
              height={178}
              keyExtractor={(item) => item.Id!}
              renderItem={(item) => <MusicAlbumCard album={item} />}
            />
          ) : (
            section.data
              .slice(0, 5)
              .map((track, index) => (
                <MusicTrackItem
                  key={track.Id}
                  track={track}
                  index={index + 1}
                  queue={section.data}
                  onOptionsPress={handleTrackOptionsPress}
                />
              ))
          )}
        </View>
      )}
      keyExtractor={(item) => item.id}
      ListFooterComponent={
        <>
          <TrackOptionsSheet
            open={trackOptionsOpen}
            setOpen={setTrackOptionsOpen}
            track={selectedTrack}
            onAddToPlaylist={handleAddToPlaylist}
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
        </>
      }
    />
  );
}
