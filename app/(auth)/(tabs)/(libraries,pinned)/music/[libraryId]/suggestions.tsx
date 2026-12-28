import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { FlashList } from "@shopify/flash-list";
import { useQuery } from "@tanstack/react-query";
import { useNavigation } from "expo-router";
import { useAtom } from "jotai";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl, View } from "react-native";
import { HorizontalScroll } from "@/components/common/HorizontalScroll";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { CreatePlaylistModal } from "@/components/music/CreatePlaylistModal";
import { MusicAlbumCard } from "@/components/music/MusicAlbumCard";
import { useMusicLibraryId } from "@/components/music/MusicLibraryContext";
import { MusicPlaylistCard } from "@/components/music/MusicPlaylistCard";
import { MusicShelfTitle } from "@/components/music/MusicShelfTitle";
import { MusicShortcutGrid } from "@/components/music/MusicShortcutGrid";
import { MusicTrackItem } from "@/components/music/MusicTrackItem";
import { PlaylistPickerSheet } from "@/components/music/PlaylistPickerSheet";
import { TrackOptionsSheet } from "@/components/music/TrackOptionsSheet";
import { Colors } from "@/constants/Colors";
import { useChipTabsInset } from "@/hooks/useChipTabsInset";
import { useRecentPlaylists } from "@/hooks/useRecentPlaylists";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { writeDebugLog } from "@/utils/log";
import { startShortcuts, wasPlayed } from "@/utils/music/startShortcuts";

const SHORTCUT_COUNT = 8;
/** Enough songs to find the last played albums in, a playlist's songs among them. */
const RECENT_SONG_COUNT = 50;
/** How many of them play on from a song tapped here. */
const RECENT_QUEUE_COUNT = 10;
const COVER_WIDTH = 130;

export default function SuggestionsScreen() {
  const libraryId = useMusicLibraryId();
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const insets = useSafeAreaInsets();
  const { bottom: topInset } = useChipTabsInset();
  const navigation = useNavigation<{ navigate: (tab: string) => void }>();
  const { t } = useTranslation();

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

  const isReady = Boolean(api && user?.Id && libraryId);

  writeDebugLog("Music suggestions params", {
    libraryId,
    isReady,
  });

  // Latest audio is grouped into the most recently added albums by Jellyfin.
  const {
    data: latestAlbums,
    isLoading: loadingLatest,
    isError: isLatestError,
    error: latestError,
    refetch: refetchLatest,
  } = useQuery({
    queryKey: ["music-latest", libraryId, user?.Id],
    queryFn: async () => {
      const libraryApi = getLibraryApi(api!);
      const response = await libraryApi.getLatestMedia({
        userId: user!.Id!,
        parentId: libraryId,
        includeItemTypes: ["Audio"],
        limit: 20,
        fields: ["PrimaryImageAspectRatio"],
        imageTypeLimit: 1,
        enableImageTypes: ["Primary", "Backdrop", "Banner", "Thumb"],
      });

      if (Array.isArray(response.data) && response.data.length > 0) {
        return response.data;
      }

      // Some servers do not group latest audio into albums.
      const fallback = await libraryApi.getItems({
        userId: user!.Id!,
        parentId: libraryId,
        includeItemTypes: ["MusicAlbum"],
        sortBy: ["DateCreated"],
        sortOrder: ["Descending"],
        limit: 20,
        recursive: true,
        fields: ["PrimaryImageAspectRatio", "SortName"],
        imageTypeLimit: 1,
        enableImageTypes: ["Primary", "Backdrop", "Banner", "Thumb"],
        enableTotalRecordCount: false,
      });
      return fallback.data.Items || [];
    },
    enabled: isReady,
  });

  // Recently played - matches web: SortBy=DatePlayed, Filters=IsPlayed
  const {
    data: recentlyPlayed,
    isLoading: loadingRecentlyPlayed,
    isError: isRecentlyPlayedError,
    error: recentlyPlayedError,
    refetch: refetchRecentlyPlayed,
  } = useQuery({
    queryKey: ["music-recently-played", libraryId, user?.Id],
    queryFn: async () => {
      const response = await getLibraryApi(api!).getItems({
        userId: user?.Id,
        parentId: libraryId,
        includeItemTypes: ["Audio"],
        sortBy: ["DatePlayed"],
        sortOrder: ["Descending"],
        limit: RECENT_SONG_COUNT,
        recursive: true,
        fields: ["PrimaryImageAspectRatio", "SortName"],
        filters: ["IsPlayed"],
        imageTypeLimit: 1,
        enableImageTypes: ["Primary", "Backdrop", "Banner", "Thumb"],
        enableTotalRecordCount: false,
      });
      return response.data.Items || [];
    },
    enabled: isReady,
  });

  // Frequently played - matches web: SortBy=PlayCount, Filters=IsPlayed
  const {
    data: frequentlyPlayed,
    isLoading: loadingFrequent,
    isError: isFrequentError,
    error: frequentError,
    refetch: refetchFrequent,
  } = useQuery({
    queryKey: ["music-frequently-played", libraryId, user?.Id],
    queryFn: async () => {
      const response = await getLibraryApi(api!).getItems({
        userId: user?.Id,
        parentId: libraryId,
        includeItemTypes: ["Audio"],
        sortBy: ["PlayCount"],
        sortOrder: ["Descending"],
        limit: 10,
        recursive: true,
        fields: ["PrimaryImageAspectRatio", "SortName"],
        filters: ["IsPlayed"],
        imageTypeLimit: 1,
        enableImageTypes: ["Primary", "Backdrop", "Banner", "Thumb"],
        enableTotalRecordCount: false,
      });
      return response.data.Items || [];
    },
    enabled: isReady,
  });

  // Not an error to stop at while there is anything else on the page.
  const {
    data: playlists,
    isLoading: loadingPlaylists,
    isError: isPlaylistsError,
    error: playlistsError,
    refetch: refetchPlaylists,
  } = useRecentPlaylists();

  const isLoading =
    loadingPlaylists ||
    loadingLatest ||
    loadingRecentlyPlayed ||
    loadingFrequent;

  const handleRefresh = useCallback(() => {
    refetchLatest();
    refetchRecentlyPlayed();
    refetchFrequent();
    refetchPlaylists();
  }, [refetchLatest, refetchRecentlyPlayed, refetchFrequent, refetchPlaylists]);

  const shortcuts = useMemo(
    () => startShortcuts(playlists ?? [], recentlyPlayed ?? [], SHORTCUT_COUNT),
    [playlists, recentlyPlayed],
  );

  const sections = useMemo(() => {
    const result: {
      title: string;
      data: BaseItemDto[];
      type: "playlists" | "albums" | "tracks";
      /** The tab that has all of them. */
      tab?: "playlists" | "albums";
    }[] = [];

    // The playlists that are not a shortcut already
    const shown = new Set(shortcuts.map(({ id }) => id));
    const morePlaylists = (playlists ?? []).filter(
      ({ Id }) => Id && !shown.has(Id),
    );
    if (morePlaylists.length > 0) {
      result.push({
        // Until one has been played there is nothing recent about them.
        title: t(
          morePlaylists.some(wasPlayed)
            ? "music.recent_playlists"
            : "music.tabs.playlists",
        ),
        data: morePlaylists,
        type: "playlists",
        tab: "playlists",
      });
    }

    // Latest albums section
    if (latestAlbums && latestAlbums.length > 0) {
      result.push({
        title: t("music.recently_added"),
        data: latestAlbums,
        type: "albums",
        tab: "albums",
      });
    }

    // Recently played tracks
    if (recentlyPlayed && recentlyPlayed.length > 0) {
      result.push({
        title: t("music.recently_played"),
        data: recentlyPlayed.slice(0, RECENT_QUEUE_COUNT),
        type: "tracks",
      });
    }

    // Frequently played tracks
    if (frequentlyPlayed && frequentlyPlayed.length > 0) {
      result.push({
        title: t("music.frequently_played"),
        data: frequentlyPlayed,
        type: "tracks",
      });
    }

    return result;
  }, [shortcuts, playlists, latestAlbums, frequentlyPlayed, recentlyPlayed, t]);

  if (!api || !user?.Id) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Loader />
      </View>
    );
  }

  if (!libraryId) {
    return (
      <View className='flex-1 justify-center items-center bg-black px-6'>
        <Text className='text-neutral-500 text-center'>
          {t("music.missing_library_id")}
        </Text>
      </View>
    );
  }

  const isEmpty = sections.length === 0 && shortcuts.length === 0;
  // The playlists are the user's, not the library's: they can fill the page
  // while nothing of the library itself could be loaded.
  const isPartMissing =
    (isLatestError && !latestAlbums) ||
    (isRecentlyPlayedError && !recentlyPlayed) ||
    (isFrequentError && !frequentlyPlayed);

  // Only show loading if we have no cached data to display
  if (isLoading && isEmpty) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Loader />
      </View>
    );
  }

  // Only show error if we have no cached data to display
  // This allows offline access to previously cached suggestions
  if (
    (isLatestError ||
      isRecentlyPlayedError ||
      isFrequentError ||
      isPlaylistsError) &&
    isEmpty
  ) {
    const msg =
      (latestError as Error | undefined)?.message ||
      (recentlyPlayedError as Error | undefined)?.message ||
      (frequentError as Error | undefined)?.message ||
      playlistsError?.message ||
      "Unknown error";
    return (
      <View className='flex-1 justify-center items-center bg-black px-6'>
        <Text className='text-neutral-500 text-center'>
          Failed to load music: {msg}
        </Text>
      </View>
    );
  }

  if (isEmpty) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Text className='text-neutral-500'>{t("music.no_suggestions")}</Text>
      </View>
    );
  }

  return (
    <View className='flex-1 bg-black'>
      <FlashList
        data={sections}
        // By default the list stays with the rows it shows when others come in
        // above them, and opens scrolled down when those take longer to load.
        maintainVisibleContentPosition={{ disabled: true }}
        ListHeaderComponent={
          shortcuts.length > 0 ? (
            <MusicShortcutGrid shortcuts={shortcuts} />
          ) : null
        }
        ListFooterComponent={
          isPartMissing ? (
            <Text className='text-neutral-400 text-sm px-4'>
              {t("music.part_not_loaded")}
            </Text>
          ) : null
        }
        contentContainerStyle={{
          paddingBottom: insets.bottom + 100,
          paddingTop: topInset + 8,
        }}
        scrollIndicatorInsets={{ top: topInset }}
        refreshControl={
          <RefreshControl
            refreshing={false}
            progressViewOffset={topInset}
            onRefresh={handleRefresh}
            tintColor={Colors.primary}
          />
        }
        renderItem={({ item: section }) => (
          <View className='mb-6'>
            <MusicShelfTitle
              title={section.title}
              onPress={section.tab && (() => navigation.navigate(section.tab!))}
            />
            {section.type !== "tracks" ? (
              <HorizontalScroll
                data={section.data}
                height={178}
                keyExtractor={(item) => item.Id!}
                renderItem={(item) =>
                  section.type === "playlists" ? (
                    <MusicPlaylistCard
                      playlist={item}
                      width={COVER_WIDTH}
                      showsPlayed={false}
                    />
                  ) : (
                    <MusicAlbumCard album={item} width={COVER_WIDTH} />
                  )
                }
              />
            ) : (
              section.data
                .slice(0, 5)
                .map((track, index, _tracks) => (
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
        keyExtractor={(item) => item.title}
      />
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
    </View>
  );
}
