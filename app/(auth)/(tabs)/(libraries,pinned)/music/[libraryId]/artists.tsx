import { getArtistApi } from "@jellyfin/sdk/lib/utils/api";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl, View } from "react-native";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { MusicArtistCard } from "@/components/music/MusicArtistCard";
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

// Web uses Limit=100
const ITEMS_PER_PAGE = 100;

export default function ArtistsScreen() {
  const libraryId = useMusicLibraryId();
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const insets = useSafeAreaInsets();
  const { listProps, paddingTop, paddingBottom } = useChipTabsList();
  const { t } = useTranslation();

  const isReady = Boolean(api && user?.Id && libraryId);

  // The letters down the side. Where the letter was not cut at, "#" included,
  // the list is the one it opened with, and shares its cache.
  const serverVersion = useServerVersion();
  const canJump = supportsNameBounds(serverVersion);
  const jump = useLetterJump(libraryId);
  const { letter } = jump;
  const bounds = useMemo(() => alphabetJumpParams(letter, false), [letter]);

  const list = useInfiniteQuery({
    queryKey: ["music-artists", libraryId, user?.Id, ...Object.values(bounds)],
    queryFn: async ({ pageParam = 0 }) => {
      const response = await getArtistApi(api!).getArtists({
        userId: user?.Id,
        parentId: libraryId,
        sortBy: ["SortName"],
        sortOrder: ["Ascending"],
        fields: ["PrimaryImageAspectRatio", "SortName"],
        imageTypeLimit: 1,
        enableImageTypes: ["Primary", "Backdrop", "Banner", "Thumb"],
        limit: ITEMS_PER_PAGE,
        startIndex: pageParam,
        ...bounds,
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
    enabled: isReady,
  });
  const {
    data,
    isLoading,
    isError,
    error,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    refetch,
  } = list;
  const letters = useMusicLetters(jump, canJump, list);

  const artists = useMemo(() => {
    return data?.pages.flatMap((page) => page.items) || [];
  }, [data]);

  const handleEndReached = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) {
      fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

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
  if (isLoading && artists.length === 0) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Loader />
      </View>
    );
  }

  // Only show error if we have no cached data to display
  // This allows offline access to previously cached artists
  if (isError && artists.length === 0 && !letter) {
    return (
      <View className='flex-1 justify-center items-center bg-black px-6'>
        <Text className='text-neutral-500 text-center'>
          {t("music.failed_to_load_artists", {
            error: (error as Error)?.message || t("common.unknown_error"),
          })}
        </Text>
      </View>
    );
  }

  if (artists.length === 0 && !letter) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Text className='text-neutral-500'>{t("music.no_artists")}</Text>
      </View>
    );
  }

  return (
    <View className='flex-1 bg-black'>
      <MusicLetterList
        {...listProps}
        letters={letters}
        topInset={paddingTop}
        data={artists}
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
        renderItem={({ item }) => <MusicArtistCard artist={item} />}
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
