import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import type { FlashListRef } from "@shopify/flash-list";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import type React from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, RefreshControl, View } from "react-native";
import { LoadError } from "@/components/common/LoadError";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { MusicFolderRow } from "@/components/music/MusicFolderRow";
import {
  LETTERS_GAP,
  MusicLetterList,
} from "@/components/music/MusicLetterList";
import { MusicListFooter } from "@/components/music/MusicListFooter";
import { MusicPlayAllHeader } from "@/components/music/MusicPlayAllHeader";
import { MusicTrackItem } from "@/components/music/MusicTrackItem";
import { TrackOptionsSheets } from "@/components/music/TrackOptionsSheets";
import { Colors } from "@/constants/Colors";
import { MUSIC_FOLDER_LETTERS_MIN } from "@/constants/Music";
import { useChipTabsInset } from "@/hooks/useChipTabsInset";
import { useClearHeader } from "@/hooks/useClearHeader";
import { useIncludeSubfolders } from "@/hooks/useIncludeSubfolders";
import { useLetterJump } from "@/hooks/useLetterJump";
import { useMusicPlayQueue } from "@/hooks/useMusicPlayQueue";
import { usePlayFromSongList } from "@/hooks/usePlayFromSongList";
import {
  useAdjustedListBottomInset,
  useSafeAreaInsets,
} from "@/hooks/useSafeAreaInsets";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import {
  musicFolderLetterIndex,
  sortMusicFolders,
} from "@/utils/music/musicFolders";
import {
  buildFolderSongsPageQuery,
  buildSubfoldersQuery,
  type SongListPage,
} from "@/utils/music/musicQueries";

const ITEMS_PER_PAGE = 100;

interface Props {
  /** The music library itself for the Folders tab, or a folder inside it. */
  folderId: string | undefined;
  /** Space the chips take that float over the top of the list. */
  topInset?: number;
}

/** A music folder as it is on disk: its subfolders, then its songs. */
export const MusicFolderContents: React.FC<Props> = ({
  folderId,
  topInset: chipsInset = 0,
}) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const bottomInset = useAdjustedListBottomInset();
  const insets = useSafeAreaInsets();
  // iOS insets the list under its transparent header, so its top is above 0.
  const headerBottom = useChipTabsInset().top;
  const headerInset = Platform.OS === "ios" ? headerBottom : 0;
  const header = useClearHeader();
  const topInset = header.inset + chipsInset;
  const { t } = useTranslation();
  const includeSubfolders = useIncludeSubfolders();
  const [selectedTrack, setSelectedTrack] = useState<BaseItemDto | null>(null);
  const [trackOptionsOpen, setTrackOptionsOpen] = useState(false);

  // The server can only sort folders by the album name it gave them, so they
  // come in one request and are sorted here by their name on disk.
  const subfoldersQuery = useQuery({
    queryKey: ["music-folder-subfolders", folderId, user?.Id],
    queryFn: async () => {
      const response = await getLibraryApi(api!).getItems(
        buildSubfoldersQuery(user!.Id!, folderId!),
      );
      return sortMusicFolders(response.data.Items || []);
    },
    enabled: !!api && !!user?.Id && !!folderId,
  });

  const {
    data,
    isLoading: songsLoading,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    refetch: refetchSongs,
  } = useInfiniteQuery({
    queryKey: ["music-folder-songs", folderId, user?.Id],
    queryFn: async ({ pageParam = 0 }) => {
      const response = await getLibraryApi(api!).getItems(
        buildFolderSongsPageQuery(user!.Id!, folderId!, {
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
    enabled: !!api && !!user?.Id && !!folderId,
  });

  const subfolders = subfoldersQuery.data ?? [];
  const tracks = useMemo(
    () => data?.pages.flatMap((page) => page.items) || [],
    [data],
  );
  const items = useMemo(
    () => [...(subfoldersQuery.data ?? []), ...tracks],
    [subfoldersQuery.data, tracks],
  );
  // Every folder is loaded, so a letter only scrolls to it. The songs below them
  // are few in a folder with this many, and have no letters.
  const listRef = useRef<FlashListRef<BaseItemDto>>(null);
  const { letter, jumpTo } = useLetterJump(folderId);
  const scrollToLetter = (picked: string) => {
    jumpTo(picked);
    const index = musicFolderLetterIndex(subfolders, picked);
    if (index === 0) {
      listRef.current?.scrollToOffset({
        offset: -headerInset,
        animated: false,
      });
    } else {
      listRef.current?.scrollToIndex({
        index,
        animated: false,
        viewOffset: -(headerInset + topInset),
      });
    }
  };
  const hasLetters =
    subfolders.length >= MUSIC_FOLDER_LETTERS_MIN && !Platform.isTV;
  const hasSubfolders = subfolders.length > 0;
  const isLoading = subfoldersQuery.isLoading || songsLoading;
  // Either half missing would show a folder that looks complete but is not.
  const failed = !subfoldersQuery.data || !data;
  const refetch = useCallback(() => {
    subfoldersQuery.refetch();
    refetchSongs();
  }, [subfoldersQuery.refetch, refetchSongs]);

  const source = useMemo(
    () =>
      user?.Id && folderId
        ? {
            userId: user.Id,
            parentId: folderId,
            // The switch is hidden without subfolders, and the server orders a
            // recursive answer differently from the list.
            recursive: hasSubfolders && includeSubfolders.value,
          }
        : null,
    [user?.Id, folderId, hasSubfolders, includeSubfolders.value],
  );
  const { playAll, shuffle, isStarting } = useMusicPlayQueue(source);

  // Tapping a song plays on through the songs of this folder.
  const buildPage = useCallback(
    (page: SongListPage) =>
      buildFolderSongsPageQuery(user!.Id!, folderId!, page),
    [user?.Id, folderId],
  );
  const playFromList = usePlayFromSongList(tracks, hasNextPage, buildPage);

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

  if (failed) {
    return <LoadError onRetry={refetch} />;
  }

  if (items.length === 0) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Text className='text-neutral-500'>{t("music.folder_empty")}</Text>
      </View>
    );
  }

  return (
    <View className='flex-1 bg-black'>
      <MusicLetterList
        ref={listRef}
        topInset={topInset}
        letters={
          hasLetters
            ? { active: letter, onSelect: scrollToLetter, resultKey: null }
            : undefined
        }
        data={items}
        // iOS places the list below the header, and blurs what scrolls under it.
        contentInsetAdjustmentBehavior='automatic'
        contentContainerStyle={{
          paddingTop: topInset,
          paddingBottom: bottomInset + 100,
          paddingRight: hasLetters ? insets.right + LETTERS_GAP : 0,
        }}
        scrollIndicatorInsets={{ top: topInset }}
        onScroll={header.onScroll}
        refreshControl={
          <RefreshControl
            refreshing={false}
            progressViewOffset={topInset}
            onRefresh={refetch}
            tintColor={Colors.primary}
          />
        }
        ListHeaderComponent={
          <MusicPlayAllHeader
            onPlayAll={playAll}
            onShuffle={shuffle}
            isStarting={isStarting}
            includeSubfolders={hasSubfolders ? includeSubfolders : undefined}
          />
        }
        onEndReached={handleEndReached}
        onEndReachedThreshold={0.5}
        getItemType={(item) => (item.IsFolder ? "folder" : "track")}
        renderItem={({ item }) =>
          item.IsFolder ? (
            <MusicFolderRow folder={item} />
          ) : (
            <MusicTrackItem
              track={item}
              onPlay={playFromList}
              onOptionsPress={handleTrackOptionsPress}
            />
          )
        }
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
};
