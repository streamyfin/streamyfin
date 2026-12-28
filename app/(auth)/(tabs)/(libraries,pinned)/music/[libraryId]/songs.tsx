import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { FlashList } from "@shopify/flash-list";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl, View } from "react-native";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { useMusicLibraryId } from "@/components/music/MusicLibraryContext";
import { MusicListFooter } from "@/components/music/MusicListFooter";
import { MusicLoadError } from "@/components/music/MusicLoadError";
import { MusicPlayAllHeader } from "@/components/music/MusicPlayAllHeader";
import { MusicTrackItem } from "@/components/music/MusicTrackItem";
import { TrackOptionsSheets } from "@/components/music/TrackOptionsSheets";
import { Colors } from "@/constants/Colors";
import { useChipTabsInset } from "@/hooks/useChipTabsInset";
import { useMusicPlayQueue } from "@/hooks/useMusicPlayQueue";
import { usePlayFromSongList } from "@/hooks/usePlayFromSongList";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import {
  buildSongsPageQuery,
  SONGS_TAB_ORDER,
  type SongListPage,
} from "@/utils/music/musicQueries";

const ITEMS_PER_PAGE = 100;

export default function SongsScreen() {
  const libraryId = useMusicLibraryId();
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const insets = useSafeAreaInsets();
  const { bottom: topInset } = useChipTabsInset();
  const { t } = useTranslation();
  const [selectedTrack, setSelectedTrack] = useState<BaseItemDto | null>(null);
  const [trackOptionsOpen, setTrackOptionsOpen] = useState(false);

  const {
    data,
    isLoading,
    isError,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    refetch,
  } = useInfiniteQuery({
    queryKey: ["music-songs", libraryId, user?.Id],
    queryFn: async ({ pageParam = 0 }) => {
      const response = await getLibraryApi(api!).getItems(
        buildSongsPageQuery(user!.Id!, libraryId!, {
          startIndex: pageParam,
          limit: ITEMS_PER_PAGE,
        }),
      );
      return {
        items: response.data.Items || [],
        totalCount: response.data.TotalRecordCount || 0,
        startIndex: pageParam,
      };
    },
    getNextPageParam: (lastPage) => {
      const nextStart = lastPage.startIndex + ITEMS_PER_PAGE;
      return nextStart < lastPage.totalCount ? nextStart : undefined;
    },
    initialPageParam: 0,
    enabled: !!api && !!user?.Id && !!libraryId,
  });

  const songs = useMemo(
    () => data?.pages.flatMap((page) => page.items) || [],
    [data],
  );
  const totalCount = data?.pages[0]?.totalCount ?? 0;

  const source = useMemo(
    () =>
      user?.Id && libraryId
        ? {
            userId: user.Id,
            parentId: libraryId,
            recursive: true,
            order: SONGS_TAB_ORDER,
          }
        : null,
    [user?.Id, libraryId],
  );
  const { playAll, shuffle, isStarting } = useMusicPlayQueue(source);

  const buildPage = useCallback(
    (page: SongListPage) => buildSongsPageQuery(user!.Id!, libraryId!, page),
    [user?.Id, libraryId],
  );
  const playFromList = usePlayFromSongList(songs, hasNextPage, buildPage);

  const handleTrackOptionsPress = useCallback((track: BaseItemDto) => {
    setSelectedTrack(track);
    setTrackOptionsOpen(true);
  }, []);

  const handleEndReached = useCallback(() => {
    // A failed page waits for its Retry button: the footer changes the height
    // of the list, which can report its end again and ask in a loop.
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError)
      fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  if (isLoading) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Loader />
      </View>
    );
  }

  // A first page that failed is not an empty library.
  if (isError && songs.length === 0) {
    return <MusicLoadError onRetry={refetch} />;
  }

  if (songs.length === 0) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Text className='text-neutral-500'>{t("music.no_songs")}</Text>
      </View>
    );
  }

  return (
    <View className='flex-1 bg-black'>
      <FlashList
        data={songs}
        contentContainerStyle={{
          paddingTop: topInset,
          paddingBottom: insets.bottom + 100,
        }}
        scrollIndicatorInsets={{ top: topInset }}
        refreshControl={
          <RefreshControl
            refreshing={false}
            progressViewOffset={topInset}
            onRefresh={() => {
              refetch();
            }}
            tintColor={Colors.primary}
          />
        }
        ListHeaderComponent={
          <MusicPlayAllHeader
            onPlayAll={playAll}
            onShuffle={shuffle}
            isStarting={isStarting}
            subtitle={t("music.song_count", { count: totalCount })}
          />
        }
        onEndReached={handleEndReached}
        onEndReachedThreshold={0.5}
        renderItem={({ item }) => (
          <MusicTrackItem
            track={item}
            onPlay={playFromList}
            onOptionsPress={handleTrackOptionsPress}
          />
        )}
        keyExtractor={(item) => item.Id!}
        ListFooterComponent={
          <>
            <MusicListFooter
              isFetchingNextPage={isFetchingNextPage}
              isFetchNextPageError={isFetchNextPageError}
              fetchNextPage={fetchNextPage}
            />
            <TrackOptionsSheets
              track={selectedTrack}
              open={trackOptionsOpen}
              setOpen={setTrackOptionsOpen}
            />
          </>
        }
      />
    </View>
  );
}
