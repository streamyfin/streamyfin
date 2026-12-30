import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl } from "react-native";
import { View } from "react-native-css/components";
import { LoadError } from "@/components/common/LoadError";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import {
  LETTERS_GAP,
  MusicLetterList,
} from "@/components/music/MusicLetterList";
import { useMusicLibraryId } from "@/components/music/MusicLibraryContext";
import { MusicListFooter } from "@/components/music/MusicListFooter";
import { MusicPlayAllHeader } from "@/components/music/MusicPlayAllHeader";
import { MusicTrackItem } from "@/components/music/MusicTrackItem";
import { TrackOptionsSheets } from "@/components/music/TrackOptionsSheets";
import { Colors } from "@/constants/Colors";
import { useChipTabsList } from "@/hooks/useChipTabsList";
import { useLetterJump } from "@/hooks/useLetterJump";
import { useMusicLetters } from "@/hooks/useMusicLetters";
import { useMusicPlayQueue } from "@/hooks/useMusicPlayQueue";
import { usePlayFromSongList } from "@/hooks/usePlayFromSongList";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useServerVersion } from "@/hooks/useServerVersion";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { NON_LETTER } from "@/utils/jellyfin/alphabetJump";
import {
  buildSongsPageQuery,
  buildSongTitlesQuery,
  SONGS_TAB_ORDER,
  type SongListPage,
} from "@/utils/music/musicQueries";
import { findTitleStart, titleIsBefore } from "@/utils/music/songTitleJump";

const ITEMS_PER_PAGE = 100;

export default function SongsScreen() {
  const libraryId = useMusicLibraryId();
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const insets = useSafeAreaInsets();
  const { listProps, paddingTop, paddingBottom } = useChipTabsList();
  const { t } = useTranslation();
  const [selectedTrack, setSelectedTrack] = useState<BaseItemDto | null>(null);
  const [trackOptionsOpen, setTrackOptionsOpen] = useState(false);

  // The letters down the side. "#" is the top of the list, so it shows the one
  // it opened with, from its cache.
  const serverVersion = useServerVersion();
  const jump = useLetterJump(libraryId);
  const { letter } = jump;
  const startLetter = letter === NON_LETTER ? null : letter;

  /** Where in the whole list the letter's first song stands. */
  const findLetterStart = async (from: string, signal: AbortSignal) => {
    const fetchPart = async (page: SongListPage, countsAll = false) =>
      (
        await getLibraryApi(api!).getItems(
          {
            ...buildSongTitlesQuery(user!.Id!, libraryId!, page),
            enableTotalRecordCount: countsAll,
          },
          { signal },
        )
      ).data;
    const all = await fetchPart({ startIndex: 0, limit: 1 }, true);
    return findTitleStart(
      all.TotalRecordCount ?? 0,
      titleIsBefore(from, serverVersion!),
      async (startIndex, limit) =>
        (await fetchPart({ startIndex, limit })).Items?.map(
          ({ Name }) => Name ?? "",
        ) ?? [],
    );
  };

  const list = useInfiniteQuery({
    queryKey: [
      "music-songs",
      libraryId,
      user?.Id,
      ...(startLetter ? [startLetter] : []),
    ],
    queryFn: async (context) => {
      // Only a jump is given up when another one replaces it. Reading the
      // signal is what makes React Query drop a load nobody waits for, and the
      // whole list is worth keeping.
      const signal = startLetter ? context.signal : undefined;
      const startIndex =
        context.pageParam ??
        (startLetter ? await findLetterStart(startLetter, context.signal) : 0);
      const response = await getLibraryApi(api!).getItems(
        buildSongsPageQuery(user!.Id!, libraryId!, {
          startIndex,
          limit: ITEMS_PER_PAGE,
        }),
        { signal },
      );
      return {
        items: response.data.Items || [],
        totalCount: response.data.TotalRecordCount || 0,
        startIndex,
      };
    },
    getNextPageParam: (lastPage) => {
      const nextStart = lastPage.startIndex + ITEMS_PER_PAGE;
      return nextStart < lastPage.totalCount ? nextStart : undefined;
    },
    // Null for the start of the list, which a letter has to be looked up for.
    initialPageParam: null as number | null,
    // The songs on screen stay up until the ones at the letter are here.
    placeholderData: letter ? keepPreviousData : undefined,
    enabled: !!api && !!user?.Id && !!libraryId,
  });
  const {
    data,
    isLoading,
    isError,
    isRefetching,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    refetch,
  } = list;
  const letters = useMusicLetters(jump, !!serverVersion, list);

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
  const playFromList = usePlayFromSongList(
    songs,
    hasNextPage,
    buildPage,
    data?.pages[0]?.startIndex,
  );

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

  // A first page that never arrived is not an empty library, nor is an empty
  // list that could not be loaded again.
  const failed = !data || (isError && songs.length === 0 && !letter);

  // Over an empty list, Retry is a refetch: `isLoading` stays false.
  if (isLoading || (failed && isRefetching)) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Loader />
      </View>
    );
  }

  if (failed) {
    return <LoadError onRetry={refetch} />;
  }

  if (songs.length === 0 && !letter) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Text className='text-neutral-500'>{t("music.no_songs")}</Text>
      </View>
    );
  }

  return (
    <View className='flex-1 bg-black'>
      <MusicLetterList
        {...listProps}
        letters={letters}
        topInset={paddingTop}
        data={songs}
        contentContainerStyle={{
          paddingTop,
          paddingBottom,
          paddingRight: letters ? insets.right + LETTERS_GAP : 0,
        }}
        refreshControl={
          <RefreshControl
            refreshing={false}
            progressViewOffset={paddingTop}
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
