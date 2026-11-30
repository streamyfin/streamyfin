import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  type QueryFunction,
  type QueryKey,
  useInfiniteQuery,
} from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { ViewProps } from "react-native";
import { CardRow } from "@/components/cards/CardRow";
import { useSettings } from "@/utils/atoms/settings";

interface Props extends ViewProps {
  title?: string | null;
  orientation?: "horizontal" | "vertical";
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
    isRefetchError,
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
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
    enabled,
  });

  const queryKeyString = JSON.stringify(queryKey);
  const canNotifyLoaded = isSuccess || (isRefetchError && data !== undefined);

  // Reset loaded tracking when queryKey changes or a fetch updates data/error
  // (even if isFetching flipped true -> false within a single React commit batch).
  useEffect(() => {
    hasCalledOnLoaded.current = false;
  }, [queryKeyString, dataUpdatedAt, errorUpdatedAt, errorUpdateCount]);

  // Reset loaded tracking while fetching (e.g. pull-to-refresh / invalidation)
  // and notify parent once data has settled (including failed refetches that
  // retain cached data so downstream gated sections still unlock).
  useEffect(() => {
    if (isFetching) {
      hasCalledOnLoaded.current = false;
    } else if (canNotifyLoaded && !hasCalledOnLoaded.current && onLoaded) {
      hasCalledOnLoaded.current = true;
      onLoaded();
    }
  }, [
    queryKeyString,
    dataUpdatedAt,
    errorUpdatedAt,
    errorUpdateCount,
    isFetching,
    canNotifyLoaded,
    onLoaded,
  ]);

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

  if (disabled || !title) return null;

  const loadMore = () => {
    if (hasNextPage && !isFetchingNextPage) {
      fetchNextPage();
    }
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
      loadingMore={isFetchingNextPage}
      onEndReached={loadMore}
      hideIfEmpty={hideIfEmpty}
      emptyText={t("home.no_items")}
      onPressSeeAll={onPressSeeAll}
      seeAllLabel={t("common.seeAll", { defaultValue: "See all" })}
    />
  );
};
