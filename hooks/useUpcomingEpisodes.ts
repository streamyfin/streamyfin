import { useInfiniteQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { UPCOMING_PAGE_SIZE } from "@/constants/Upcoming";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import {
  fetchUpcomingEpisodes,
  groupByAirDay,
  nextUpcomingStartIndex,
} from "@/utils/upcomingEpisodes";

/** Upcoming episodes of a library, or of every library, grouped by air day. */
export const useUpcomingEpisodes = (parentId?: string) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const userId = user?.Id;

  const query = useInfiniteQuery({
    queryKey: ["upcoming", api?.basePath, userId, parentId ?? null],
    queryFn: ({ pageParam }) =>
      fetchUpcomingEpisodes(api!, {
        userId: userId!,
        parentId,
        startIndex: pageParam,
        limit: UPCOMING_PAGE_SIZE,
      }),
    initialPageParam: 0,
    getNextPageParam: (_lastPage, pages) =>
      nextUpcomingStartIndex(pages, UPCOMING_PAGE_SIZE),
    enabled: !!api && !!userId,
    staleTime: 60 * 1000,
  });

  const groups = useMemo(
    () => groupByAirDay(query.data?.pages.flat() ?? []),
    [query.data],
  );
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;

  return {
    groups,
    isLoading: query.isLoading,
    isError: query.isError,
    isFetchingNextPage,
    loadMore: () => {
      if (hasNextPage && !isFetchingNextPage) fetchNextPage();
    },
  };
};
