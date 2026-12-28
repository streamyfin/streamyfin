import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useCallback, useMemo } from "react";
import { Platform } from "react-native";
import { STUDIO_PAGE_SIZE, STUDIO_TV_PAGE_SIZE } from "@/constants/Search";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { getStudioItems, nextStartIndex } from "@/utils/jellyfin/search";
import { refetchMissing } from "@/utils/query/refetchMissing";

const STUDIO_STALE_TIME_MS = 60 * 1000;

/**
 * A studio and the movies and series it produced, a page at a time. Shared by
 * the phone's and the TV's studio page, which only differ in how they lay the
 * posters out.
 */
export const useStudioItems = (studioId: string) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const enabled = !!api && !!user?.Id && !!studioId;
  const queryClient = useQueryClient();

  const { data: studio } = useQuery({
    // Both are asked as the user, so both are cached as theirs.
    queryKey: ["studio", studioId, user?.Id],
    queryFn: async ({ signal }) => {
      if (!api) return null;
      const response = await getLibraryApi(api).getItem(
        { itemId: studioId, userId: user?.Id },
        { signal },
      );
      return response.data;
    },
    enabled,
    staleTime: STUDIO_STALE_TIME_MS,
  });

  const { data, isLoading, hasNextPage, isFetchingNextPage, fetchNextPage } =
    useInfiniteQuery({
      queryKey: ["studio-items", studioId, user?.Id],
      queryFn: ({ pageParam, signal }) => {
        if (!api) return null;
        return getStudioItems({
          api,
          userId: user?.Id,
          studioId,
          startIndex: pageParam,
          limit: Platform.isTV ? STUDIO_TV_PAGE_SIZE : STUDIO_PAGE_SIZE,
          signal,
        });
      },
      initialPageParam: 0,
      getNextPageParam: (_lastPage, pages) => nextStartIndex(pages),
      enabled,
    });

  const items = useMemo(
    () =>
      (data?.pages.flatMap((page) => page?.Items ?? []) ?? []) as BaseItemDto[],
    [data],
  );

  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  // Set when the first page could not be loaded.
  const retryLoad =
    !data && !isLoading
      ? () =>
          refetchMissing(queryClient, [
            ["studio", studioId],
            ["studio-items", studioId],
          ])
      : undefined;

  return { studio, items, isLoading, loadMore, retryLoad };
};
