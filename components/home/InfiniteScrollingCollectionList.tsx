import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  hashKey,
  onlineManager,
  type QueryFunction,
  type QueryKey,
  useInfiniteQuery,
} from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ViewProps } from "react-native";
import { CardRow } from "@/components/cards/CardRow";
import { useSettings } from "@/utils/atoms/settings";

interface Props extends ViewProps {
  title?: string | null;
  orientation?: "horizontal" | "vertical";
  /** Shape of the placeholders while the row loads, see `CardRow`. */
  skeletonAspectRatio?: number;
  disabled?: boolean;
  queryKey: QueryKey;
  queryFn: QueryFunction<BaseItemDto[], QueryKey, number>;
  hideIfEmpty?: boolean;
  pageSize?: number;
  onPressSeeAll?: () => void;
  /** Show a TV child's series name before its own name. */
  showParentTitle?: boolean;
  enabled?: boolean;
  onLoaded?: () => void;
}

export const InfiniteScrollingCollectionList: React.FC<Props> = ({
  title,
  orientation = "vertical",
  skeletonAspectRatio,
  disabled = false,
  queryFn,
  queryKey,
  hideIfEmpty = false,
  pageSize = 10,
  onPressSeeAll,
  showParentTitle = false,
  enabled = true,
  onLoaded,
  ...props
}) => {
  const effectivePageSize = Math.max(1, pageSize);
  const hasCalledOnLoaded = useRef(false);
  const {
    data,
    dataUpdatedAt,
    errorUpdatedAt,
    errorUpdateCount,
    isLoading,
    isFetching,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    isSuccess,
    isError,
  } = useInfiniteQuery({
    queryKey: queryKey,
    queryFn: ({ pageParam = 0, ...context }) =>
      queryFn({ ...context, queryKey, pageParam }),
    getNextPageParam: (lastPage, allPages) => {
      // If the last page has fewer items than pageSize, we've reached the end
      if (lastPage.length < effectivePageSize) {
        return undefined;
      }
      // Otherwise, return the next start index based on how many items we already loaded.
      // This avoids overlaps if the server/page size differs from our configured page size.
      return allPages.reduce((acc, page) => acc + page.length, 0);
    },
    initialPageParam: 0,
    staleTime: 60 * 1000, // 1 minute
    // What was watched or added elsewhere while the app was away reaches it no
    // other way: the socket that would tell is closed in the background.
    // Offline the request only fails.
    refetchOnWindowFocus: () => onlineManager.isOnline(),
    refetchOnReconnect: true,
    enabled,
  });

  const loadGeneration = `${hashKey(queryKey)}:${dataUpdatedAt}:${errorUpdatedAt}:${errorUpdateCount}`;
  const lastGeneration = useRef(loadGeneration);
  const isSettled = isSuccess || isError;

  // Reset loaded tracking when queryKey/fetch generation changes or while
  // fetching (e.g. pull-to-refresh / invalidation), and notify parent once
  // the query settles (success or error) so downstream gated sections still
  // unlock even if a high-priority section fails.
  useEffect(() => {
    if (lastGeneration.current !== loadGeneration) {
      lastGeneration.current = loadGeneration;
      hasCalledOnLoaded.current = false;
    }

    if (isFetching) {
      hasCalledOnLoaded.current = false;
    } else if (isSettled && !hasCalledOnLoaded.current && onLoaded) {
      hasCalledOnLoaded.current = true;
      onLoaded();
    }
  }, [loadGeneration, isFetching, isSettled, onLoaded]);

  const { t } = useTranslation();
  const { settings } = useSettings();

  // Flatten all pages into a single array (and de-dupe by Id to avoid UI duplicates)
  const allItems = useMemo(() => {
    const items = data?.pages.flat() ?? [];
    const seen = new Set<string>();
    const deduped: BaseItemDto[] = [];

    for (const item of items) {
      const id = item.Id;
      if (!id) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      deduped.push(item);
    }

    return deduped;
  }, [data]);

  // The next page waits for a refresh that is running: asked for at once, it
  // would cancel it, and the old pages would count as fresh.
  const [wantsNextPage, setWantsNextPage] = useState(false);
  useEffect(() => {
    if (!wantsNextPage || isFetching) return;
    setWantsNextPage(false);
    if (hasNextPage) fetchNextPage();
  }, [wantsNextPage, isFetching, hasNextPage, fetchNextPage]);

  if (disabled || !title) return null;

  const loadMore = () => {
    if (hasNextPage && !isFetchingNextPage) setWantsNextPage(true);
  };

  return (
    <CardRow
      enableActionSheet
      {...props}
      title={title}
      kind={orientation === "horizontal" ? "wide" : "portrait"}
      items={allItems}
      useEpisodePoster={settings?.useEpisodeImagesForNextUp}
      showParentTitle={showParentTitle}
      loading={isLoading}
      skeletonAspectRatio={skeletonAspectRatio}
      loadingMore={isFetchingNextPage}
      onEndReached={loadMore}
      hideIfEmpty={hideIfEmpty}
      emptyText={t("home.no_items")}
      onPressSeeAll={onPressSeeAll}
      seeAllLabel={t("common.seeAll", { defaultValue: "See all" })}
    />
  );
};
