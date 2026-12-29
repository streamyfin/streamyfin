import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigation } from "expo-router";
import { useAtom } from "jotai";
import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl } from "react-native";
import { TouchableOpacity, View } from "react-native-css/components";
import { HeaderButton } from "@/components/common/HeaderButton";
import { HeaderIcon } from "@/components/common/HeaderIcon";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { CreatePlaylistModal } from "@/components/music/CreatePlaylistModal";
import {
  LETTERS_GAP,
  MusicLetterList,
} from "@/components/music/MusicLetterList";
import { useMusicLibraryId } from "@/components/music/MusicLibraryContext";
import { MusicPlaylistCard } from "@/components/music/MusicPlaylistCard";
import { PlaylistOptionsSheet } from "@/components/music/PlaylistOptionsSheet";
import { PlaylistSortSheet } from "@/components/music/PlaylistSortSheet";
import { Colors } from "@/constants/Colors";
import { useChipTabsList } from "@/hooks/useChipTabsList";
import { useLetterJump } from "@/hooks/useLetterJump";
import { useMusicLetters } from "@/hooks/useMusicLetters";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import { usePlaylistsView } from "@/hooks/usePlaylistsView";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useServerVersion } from "@/hooks/useServerVersion";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { alphabetJumpParams } from "@/utils/jellyfin/alphabetJump";
import { supportsNameBounds } from "@/utils/jellyfin/serverVersion";
import { longestCachedList } from "@/utils/music/longestCachedList";
import {
  hasDirection,
  playlistSortChoice,
  playlistSortParams,
} from "@/utils/music/playlistSort";

const ITEMS_PER_PAGE = 40;
const PAGE_PADDING = 16;
const COVER_GAP = 14;
const MIN_COVER_WIDTH = 150;
const HEADER_HIT_SLOP = 10;

export default function PlaylistsScreen() {
  const navigation = useNavigation();
  const libraryId = useMusicLibraryId();
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const insets = useSafeAreaInsets();
  const { listProps, paddingTop, paddingBottom } = useChipTabsList();
  const { t } = useTranslation();

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [sortSheetOpen, setSortSheetOpen] = useState(false);
  const [optionsPlaylist, setOptionsPlaylist] = useState<BaseItemDto | null>(
    null,
  );
  const [optionsOpen, setOptionsOpen] = useState(false);
  const { sort, covers, update } = usePlaylistsView();

  const isReady = Boolean(api && user?.Id && libraryId);

  const pageWidth =
    usePageDimensions().width - insets.left - insets.right - PAGE_PADDING * 2;
  const columns = covers
    ? Math.max(
        2,
        Math.floor((pageWidth + COVER_GAP) / (MIN_COVER_WIDTH + COVER_GAP)),
      )
    : 1;
  const coverWidth = (pageWidth - COVER_GAP * (columns - 1)) / columns;
  // Each cover carries half the gap on both sides, the outer ones too.
  const sideGap = covers ? COVER_GAP / 2 : 0;

  const handleOptionsPress = useCallback((playlist: BaseItemDto) => {
    setOptionsPlaylist(playlist);
    setOptionsOpen(true);
  }, []);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <HeaderButton onPress={() => setCreateModalOpen(true)}>
          <HeaderIcon name='add' />
        </HeaderButton>
      ),
    });
  }, [navigation]);

  const queryClient = useQueryClient();
  // The letters down the side, while the list is by name. Another order opens
  // at its top.
  const serverVersion = useServerVersion();
  const canJump = sort.by === "SortName" && supportsNameBounds(serverVersion);
  const jump = useLetterJump(`${libraryId}|${sort.by}|${sort.order}`);
  const letter = canJump ? jump.letter : null;
  // From Z to A, "#" is where the names without a letter are, at the end, and Z
  // is the top: the film library's letters do the same.
  const bounds = useMemo(
    () => alphabetJumpParams(letter, sort.order === "Descending"),
    [letter, sort.order],
  );
  const wholeListKey = [
    "music-playlists",
    libraryId,
    user?.Id,
    sort.by,
    sort.order,
  ];
  const queryKey = [...wholeListKey, ...Object.values(bounds)];
  const list = useInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam = 0 }) => {
      const response = await getLibraryApi(api!).getItems({
        userId: user?.Id,
        includeItemTypes: ["Playlist"],
        ...playlistSortParams(sort),
        ...bounds,
        // The server draws a random order anew for each request: a second page
        // would repeat playlists of the first and skip others.
        limit: sort.by === "Random" ? undefined : ITEMS_PER_PAGE,
        startIndex: pageParam,
        recursive: true,
        mediaTypes: ["Audio"],
      });
      return {
        items: response.data.Items || [],
        totalCount: response.data.TotalRecordCount || 0,
        startIndex: pageParam,
      };
    },
    getNextPageParam: (lastPage) => {
      const nextStart = lastPage.startIndex + lastPage.items.length;
      if (lastPage.items.length === 0) return undefined;
      return nextStart < lastPage.totalCount ? nextStart : undefined;
    },
    initialPageParam: 0,
    enabled: isReady,
    // Another sort is the same playlists: they stay on screen until it is here.
    // Not so a list from a letter on, which leaves some of them out: the whole
    // list stands in for it below.
    placeholderData: (previous, previousQuery) =>
      letter || previousQuery?.queryKey.length === wholeListKey.length
        ? previous
        : undefined,
    // The whole list is what is kept for browsing offline, not each letter.
    meta: { persist: Object.keys(bounds).length === 0 },
  });
  const {
    data,
    isLoading,
    isError,
    error,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isPaused,
    isPlaceholderData,
    refetch,
  } = list;
  const letters = useMusicLetters(jump, canJump, list);

  // Offline, a sort that was never loaded has nothing to show. The longest list
  // of another sort stands in: without one there is no button either to pick
  // that sort again.
  const shown =
    data ??
    (letter
      ? undefined
      : longestCachedList(
          queryClient.getQueryCache().findAll({
            queryKey: ["music-playlists", libraryId, user?.Id],
            // Not one that starts at a letter: it leaves out what is before.
            predicate: ({ queryKey: { length } }) =>
              length === wholeListKey.length,
          }),
        ));
  const isStandIn =
    !letter && (!data || isPlaceholderData) && (isError || isPaused);
  const playlists = useMemo(
    () => shown?.pages.flatMap((page) => page.items) || [],
    [shown],
  );

  const handleEndReached = () => {
    if (!hasNextPage || isFetchingNextPage) return;
    const loadNext = () => fetchNextPage({ cancelRefetch: false });
    // While the pages are read again, as after a playlist was played, the next
    // one would cancel that and leave these in their old order. The first call
    // then only waits for them, and the next page is asked for after: the list
    // says that its end was reached only once.
    const isRefreshing = queryClient.isFetching({ queryKey, exact: true }) > 0;
    const loading = loadNext();
    if (isRefreshing) loading.then(loadNext);
  };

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

  // Only show loading if we have no cached data to display
  if (isLoading && playlists.length === 0) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Loader />
      </View>
    );
  }

  // Only show error if we have no cached data to display
  // This allows offline access to previously cached playlists
  if (isError && playlists.length === 0 && !letter) {
    return (
      <View className='flex-1 justify-center items-center bg-black px-6'>
        <Text className='text-neutral-500 text-center'>
          Failed to load playlists:{" "}
          {(error as Error)?.message || "Unknown error"}
        </Text>
      </View>
    );
  }

  if (playlists.length === 0 && !letter) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Text className='text-neutral-500 mb-4'>{t("music.no_playlists")}</Text>
        <TouchableOpacity
          onPress={() => setCreateModalOpen(true)}
          className='flex-row items-center bg-purple-600 px-6 py-3 rounded-full'
        >
          <Ionicons name='add' size={20} color='white' />
          <Text className='text-white font-semibold ml-2'>
            {t("music.playlists.create_playlist")}
          </Text>
        </TouchableOpacity>
        <CreatePlaylistModal
          open={createModalOpen}
          setOpen={setCreateModalOpen}
        />
      </View>
    );
  }

  return (
    <View className='flex-1 bg-black'>
      <MusicLetterList
        {...listProps}
        letters={letters}
        topInset={paddingTop}
        // A list does not change its number of columns once it is drawn.
        key={columns}
        numColumns={columns}
        data={playlists}
        // By default the list stays with the rows it shows when others come in
        // above them: a playlist just played would move to the top unseen.
        maintainVisibleContentPosition={{ disabled: true }}
        contentContainerStyle={{
          paddingBottom,
          paddingTop: paddingTop + 8,
          paddingLeft: PAGE_PADDING - sideGap + insets.left,
          paddingRight:
            PAGE_PADDING -
            sideGap +
            insets.right +
            (letters && !covers ? LETTERS_GAP : 0),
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
        onEndReached={handleEndReached}
        onEndReachedThreshold={0.5}
        ListHeaderComponent={
          <View className='mb-2' style={{ paddingHorizontal: sideGap }}>
            <View className='flex-row items-center justify-between'>
              <TouchableOpacity
                accessibilityRole='button'
                accessibilityLabel={t(playlistSortChoice(sort.by).label)}
                accessibilityValue={{
                  text: hasDirection(sort.by)
                    ? t(
                        sort.order === "Ascending"
                          ? "library.filters.asc"
                          : "library.filters.desc",
                      )
                    : "",
                }}
                accessibilityHint={t("music.sort.title")}
                onPress={() => setSortSheetOpen(true)}
                hitSlop={HEADER_HIT_SLOP}
                className='flex-row items-center py-1'
              >
                <Ionicons
                  name='swap-vertical'
                  size={18}
                  color={Colors.primaryLightRGB}
                />
                <Text className='text-purple-400 text-sm ml-1.5'>
                  {t(playlistSortChoice(sort.by).label)}
                </Text>
                {hasDirection(sort.by) && (
                  <Ionicons
                    name={
                      sort.order === "Ascending" ? "arrow-up" : "arrow-down"
                    }
                    size={14}
                    color={Colors.primaryLightRGB}
                    style={{ marginLeft: 4 }}
                  />
                )}
              </TouchableOpacity>
              <TouchableOpacity
                accessibilityRole='button'
                accessibilityLabel={t(
                  covers
                    ? "music.playlists.show_as_list"
                    : "music.playlists.show_as_covers",
                )}
                onPress={() => update({ covers: !covers })}
                hitSlop={HEADER_HIT_SLOP}
              >
                <Ionicons
                  name={covers ? "list" : "grid-outline"}
                  size={20}
                  color='#a3a3a3'
                />
              </TouchableOpacity>
            </View>
            {isStandIn && (
              <Text className='text-neutral-400 text-sm mt-1'>
                {t("music.playlists.sort_not_loaded")}
              </Text>
            )}
          </View>
        }
        renderItem={({ item }) => (
          <View
            style={
              covers && {
                paddingHorizontal: sideGap,
                marginBottom: PAGE_PADDING,
              }
            }
          >
            <MusicPlaylistCard
              playlist={item}
              width={covers ? coverWidth : undefined}
              onOptionsPress={handleOptionsPress}
            />
          </View>
        )}
        keyExtractor={(item) => item.Id!}
        ListFooterComponent={
          isFetchingNextPage ? (
            <View className='py-4'>
              <Loader />
            </View>
          ) : null
        }
      />
      <CreatePlaylistModal
        open={createModalOpen}
        setOpen={setCreateModalOpen}
      />
      <PlaylistSortSheet
        open={sortSheetOpen}
        setOpen={setSortSheetOpen}
        sort={sort}
        onSortChange={(next) => update({ sort: next })}
      />
      <PlaylistOptionsSheet
        open={optionsOpen}
        setOpen={setOptionsOpen}
        playlist={optionsPlaylist}
        onDeleted={() => setOptionsOpen(false)}
      />
    </View>
  );
}
