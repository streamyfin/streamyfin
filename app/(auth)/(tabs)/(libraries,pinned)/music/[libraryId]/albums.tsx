import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl, View } from "react-native";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { MusicAlbumRowCard } from "@/components/music/MusicAlbumRowCard";
import { MusicLetterList } from "@/components/music/MusicLetterList";
import { useMusicLibraryId } from "@/components/music/MusicLibraryContext";
import { MusicLoadError } from "@/components/music/MusicLoadError";
import { Colors } from "@/constants/Colors";
import { useLetterJump } from "@/hooks/useLetterJump";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useServerVersion } from "@/hooks/useServerVersion";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { alphabetJumpParams } from "@/utils/jellyfin/alphabetJump";
import { supportsNameBounds } from "@/utils/jellyfin/serverVersion";

const ITEMS_PER_PAGE = 40;

export default function AlbumsScreen() {
  const libraryId = useMusicLibraryId();
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const insets = useSafeAreaInsets();
  const { t } = useTranslation();

  // The letters down the side. Where the letter was not cut at, "#" included,
  // the list is the one it opened with, and shares its cache.
  const serverVersion = useServerVersion();
  const canJump = supportsNameBounds(serverVersion);
  const { letter, serial, jumpTo } = useLetterJump();
  const bounds = useMemo(() => alphabetJumpParams(letter, false), [letter]);

  const {
    data,
    isLoading,
    isError,
    fetchNextPage,
    hasNextPage,
    isFetching,
    isFetchingNextPage,
    isPlaceholderData,
    refetch,
  } = useInfiniteQuery({
    queryKey: ["music-albums", libraryId, user?.Id, ...Object.values(bounds)],
    queryFn: async ({ pageParam = 0 }) => {
      const response = await getLibraryApi(api!).getItems({
        userId: user?.Id,
        parentId: libraryId,
        includeItemTypes: ["MusicAlbum"],
        sortBy: ["SortName"],
        sortOrder: ["Ascending"],
        limit: ITEMS_PER_PAGE,
        startIndex: pageParam,
        ...bounds,
        recursive: true,
      });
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
    // The rows on screen stay up until the ones at the letter are here.
    placeholderData: letter ? keepPreviousData : undefined,
    enabled: !!api && !!user?.Id && !!libraryId,
  });

  const albums = useMemo(() => {
    return data?.pages.flatMap((page) => page.items) || [];
  }, [data]);

  const handleEndReached = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) {
      fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  if (isLoading) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Loader />
      </View>
    );
  }

  if (albums.length === 0 && !letter) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Text className='text-neutral-500'>{t("music.no_albums")}</Text>
      </View>
    );
  }

  return (
    <View className='flex-1 bg-black'>
      <MusicLetterList
        letters={
          canJump
            ? {
                active: letter,
                onSelect: jumpTo,
                resultKey: isPlaceholderData ? null : `${serial}`,
                isLanding: letter !== null && isPlaceholderData && isFetching,
              }
            : undefined
        }
        data={albums}
        contentContainerStyle={{
          paddingBottom: insets.bottom + 100,
          paddingTop: 8,
          paddingHorizontal: 16,
        }}
        refreshControl={
          <RefreshControl
            refreshing={false}
            onRefresh={() => {
              refetch();
            }}
            tintColor={Colors.primary}
          />
        }
        onEndReached={handleEndReached}
        onEndReachedThreshold={0.5}
        renderItem={({ item }) => <MusicAlbumRowCard album={item} />}
        keyExtractor={(item) => item.Id!}
        ListEmptyComponent={
          // Only after a jump: a letter with nothing at or after it.
          isError ? (
            <MusicLoadError onRetry={refetch} />
          ) : (
            <Text className='text-neutral-500 text-center mt-10'>
              {t("library.no_results")}
            </Text>
          )
        }
        ListFooterComponent={
          isFetchingNextPage ? (
            <View className='py-4'>
              <Loader />
            </View>
          ) : null
        }
      />
    </View>
  );
}
