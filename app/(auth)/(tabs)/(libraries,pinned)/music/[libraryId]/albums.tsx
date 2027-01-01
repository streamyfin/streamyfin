import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl } from "react-native";
import { View } from "react-native-css/components";
import { LoadError } from "@/components/common/LoadError";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { MusicAlbumRowCard } from "@/components/music/MusicAlbumRowCard";
import { MusicLetterList } from "@/components/music/MusicLetterList";
import { useMusicLibraryId } from "@/components/music/MusicLibraryContext";
import { Colors } from "@/constants/Colors";
import { useChipTabsList } from "@/hooks/useChipTabsList";
import { useLetterJump } from "@/hooks/useLetterJump";
import { useMusicLetters } from "@/hooks/useMusicLetters";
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
  const { listProps, paddingTop, paddingBottom } = useChipTabsList();
  const { t } = useTranslation();

  // The letters down the side. Where the letter was not cut at, "#" included,
  // the list is the one it opened with, and shares its cache.
  const serverVersion = useServerVersion();
  const canJump = supportsNameBounds(serverVersion);
  const jump = useLetterJump(libraryId);
  const { letter } = jump;
  const bounds = useMemo(() => alphabetJumpParams(letter, false), [letter]);

  const list = useInfiniteQuery({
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
    // The whole list is what is kept for browsing offline, not each letter.
    meta: { persist: Object.keys(bounds).length === 0 },
    enabled: !!api && !!user?.Id && !!libraryId,
  });
  const {
    data,
    isLoading,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    refetch,
  } = list;
  const letters = useMusicLetters(jump, canJump, list);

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

  // Covered by components/common/LoadError.test.tsx.
  if (!data) return <LoadError onRetry={refetch} />;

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
        {...listProps}
        letters={letters}
        topInset={paddingTop}
        data={albums}
        contentContainerStyle={{
          paddingBottom,
          paddingTop: paddingTop + 8,
          paddingLeft: 16,
          paddingRight: 16 + (letters ? insets.right : 0),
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
        renderItem={({ item }) => <MusicAlbumRowCard album={item} />}
        keyExtractor={(item) => item.Id!}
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
