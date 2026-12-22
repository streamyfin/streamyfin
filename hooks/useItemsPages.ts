import type { LibraryApiGetItemsRequest } from "@jellyfin/sdk/lib/generated-client/api/library-api";
import {
  type InfiniteData,
  type QueryKey,
  useInfiniteQuery,
} from "@tanstack/react-query";
import type { RawAxiosRequestConfig } from "axios";
import { useAtomValue } from "jotai";
import { useEffect } from "react";
import { apiAtom } from "@/providers/JellyfinProvider";
import {
  fetchItemsPage,
  type ItemsCursor,
  type ItemsPage,
} from "@/utils/library/itemsPage";
import type { ItemsRequest } from "@/utils/library/libraryItemsQuery";

type Pages = InfiniteData<ItemsPage | null, ItemsCursor | null>;

/**
 * The pages of a library's or a collection's grid, "match all" included. The
 * key has to name everything the request depends on, its `matchAll` as well.
 */
export const useItemsPages = ({
  queryKey,
  request,
  options,
  enabled,
  placeholderData,
}: {
  queryKey: QueryKey;
  /** `limit` is the size of a page the server can answer by itself. */
  request: ItemsRequest & Required<Pick<LibraryApiGetItemsRequest, "limit">>;
  /** The language filters, see `libraryLanguageOptions`. */
  options?: RawAxiosRequestConfig;
  enabled: boolean;
  placeholderData?: (previous: Pages | undefined) => Pages | undefined;
}) => {
  const api = useAtomValue(apiAtom);
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ client, pageParam, signal }) =>
      api &&
      fetchItemsPage({
        api,
        client,
        request,
        options,
        cursor: pageParam,
        signal,
      }),
    initialPageParam: null as ItemsCursor | null,
    getNextPageParam: (page) => page?.next,
    enabled: enabled && !!api,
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
