import type { LibraryApiGetItemsRequest } from "@jellyfin/sdk/lib/generated-client/api/library-api";
import {
  type InfiniteData,
  type QueryKey,
  useInfiniteQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { RawAxiosRequestConfig } from "axios";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useRef } from "react";
import { apiAtom } from "@/providers/JellyfinProvider";
import {
  fetchItemsPage,
  type ItemsCursor,
  type ItemsPage,
  type ListStart,
  pickCountQuery,
} from "@/utils/library/itemsPage";
import type {
  ItemsRequest,
  MatchList,
} from "@/utils/library/libraryItemsQuery";

type Pages = InfiniteData<ItemsPage | null, ItemsCursor | null>;

/** What a grid lists. `limit` is the size of a page the server answers alone. */
export type GridRequest = ItemsRequest &
  Required<Pick<LibraryApiGetItemsRequest, "limit">>;

export interface GridSource {
  /** Null while the page cannot tell yet: nothing is asked for before that. */
  request: GridRequest | null;
  /** The language filters, see `libraryLanguageOptions`. */
  options?: RawAxiosRequestConfig;
}

/**
 * The pages of a library's or a collection's grid, "match all" included. The
 * key has to name everything the request depends on, its `matchAll` as well,
 * and where the pages start and which way they go.
 */
export const useItemsPages = ({
  queryKey,
  request,
  options,
  start,
  backwards,
  placeholderData,
}: GridSource & {
  queryKey: QueryKey;
  start?: ListStart;
  backwards?: boolean;
  placeholderData?: (previous: Pages | undefined) => Pages | undefined;
}) => {
  const api = useAtomValue(apiAtom);
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ client, pageParam, signal }) =>
      api &&
      request &&
      fetchItemsPage({
        api,
        client,
        request,
        options,
        cursor: pageParam,
        start,
        backwards,
        signal,
      }),
    initialPageParam: null as ItemsCursor | null,
    getNextPageParam: (page) => page?.next,
    enabled: !!api && !!request,
    placeholderData,
  });

  // React Query cancels the requests it is waiting for. The page read ahead is
  // not one of them, so it is ended here: with the list, or once a list that
  // still stands in for the next one has been left.
  const ahead = query.isPlaceholderData
    ? undefined
    : query.data?.pages.at(-1)?.next?.ahead;
  useEffect(() => ahead?.cancel, [ahead]);

  return query;
};

/**
 * Starts the counts a "match all" list waits for while its picks are still
 * being made, so they are usually there when the filter list closes. Pass the
 * grid's request without a letter jump, which ends as the filter changes.
 */
export const usePrefetchPickCounts = ({ request, options }: GridSource) => {
  const api = useAtomValue(apiAtom);
  const client = useQueryClient();
  // Kept stable: the filter bar is a component of its own, and mounts again
  // with every callback that changes.
  const latest = useRef({ request, options });
  latest.current = { request, options };

  return useCallback(
    (list: MatchList, picks: string[]) => {
      const { request, options } = latest.current;
      if (!api || !request) return;
      for (const pick of picks) {
        void client.prefetchQuery(
          pickCountQuery({ api, request, options }, list, pick),
        );
      }
    },
    [api, client],
  );
};
