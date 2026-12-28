import type { Api } from "@jellyfin/sdk";
import type { LibraryApiGetItemsRequest } from "@jellyfin/sdk/lib/generated-client/api/library-api";
import type { BaseItemDtoQueryResult } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import type { QueryClient } from "@tanstack/react-query";
import type { RawAxiosRequestConfig } from "axios";
import type { ItemsRequest } from "@/utils/library/libraryItemsQuery";
import { LIBRARY_TAB_COUNT_KEY } from "@/utils/library/libraryTabs";

/**
 * The ids every one of the requests answers, in the order of the first answer,
 * so a random order needs nothing of its own. A request with a genre or a tag
 * never lists a box set in place of its movies, however the server groups them
 * (`AllowBoxSetCollapsing`), so two movies of one set cannot make it match.
 */
const fetchCommonIds = async (
  api: Api,
  requests: LibraryApiGetItemsRequest[],
  options?: RawAxiosRequestConfig,
): Promise<string[]> => {
  const answers = await Promise.all(
    requests.map(async (request) => {
      const { data } = await getLibraryApi(api).getItems(request, options);
      return data.Items?.flatMap(({ Id }) => Id ?? []) ?? [];
    }),
  );
  const [first, ...others] = answers;
  const sets = others.map((ids) => new Set(ids));
  return first.filter((id) => sets.every((set) => set.has(id)));
};

/**
 * `getItems` for a list whose genres or tags may have to match all at once.
 * The server reads several of either as "any of these" and knows no other way,
 * so each pick is then asked for by itself and the answers are intersected.
 * How the picks combine decides which items there are and nothing else: the
 * total, the pages, the order and the name bounds are as for any other list.
 */
export const fetchLibraryItems = async ({
  api,
  client,
  request,
  options,
  signal,
}: {
  api: Api;
  client: QueryClient;
  request: ItemsRequest;
  /** The language filters, see `libraryLanguageOptions`. */
  options?: RawAxiosRequestConfig;
  signal?: AbortSignal;
}): Promise<BaseItemDtoQueryResult> => {
  const { matchAll = [], ...plain } = request;
  // One pick matches the same items either way.
  const lists = matchAll.flatMap((list) => {
    const picks = plain[list] ?? [];
    return picks.length > 1 ? [{ list, picks }] : [];
  });
  if (lists.length === 0) {
    const { data } = await getLibraryApi(api).getItems(plain, {
      ...options,
      signal,
    });
    return data;
  }

  // What is left in `filter` decides which items there are and their order.
  const {
    startIndex = 0,
    limit,
    fields,
    enableImageTypes,
    imageTypeLimit,
    enableImages,
    enableUserData,
    enableTotalRecordCount: _,
    ...filter
  } = plain;
  // One pick of each list to a request, a shorter list repeating its last one.
  const turns = Math.max(...lists.map(({ picks }) => picks.length));
  const requests = Array.from(
    { length: turns },
    (_, turn): LibraryApiGetItemsRequest => ({
      ...filter,
      ...Object.fromEntries(
        lists.map(({ list, picks }) => [
          list,
          [picks[Math.min(turn, picks.length - 1)]],
        ]),
      ),
      enableImages: false,
      enableUserData: false,
      enableTotalRecordCount: false,
    }),
  );
  // Beside the tab counts: a library change refreshes it with the grid, which
  // does not take it for a page of its own.
  const queryKey = [
    "library-items",
    filter.parentId,
    LIBRARY_TAB_COUNT_KEY,
    "ids",
    requests,
    options?.params,
  ];
  // No signal: the ids belong to the list, not to the page that asked first.
  const ids = await client.fetchQuery({
    queryKey,
    queryFn: () => fetchCommonIds(api, requests, options),
    // Reading from the top starts the list over, later pages go on in it.
    staleTime: startIndex === 0 ? 0 : Number.POSITIVE_INFINITY,
    // The page that waits for it is what gets tried again, and reported.
    retry: false,
    meta: { isStep: true },
  });

  const page = ids.slice(
    startIndex,
    limit === undefined ? undefined : startIndex + limit,
  );
  // An empty `ids` would be no filter at all.
  if (page.length === 0) {
    return { Items: [], TotalRecordCount: ids.length, StartIndex: startIndex };
  }
  const { data } = await getLibraryApi(api).getItems(
    {
      userId: filter.userId,
      ids: page,
      fields,
      enableImageTypes,
      imageTypeLimit,
      enableImages,
      enableUserData,
      enableTotalRecordCount: false,
    },
    { signal },
  );
  const byId = new Map(data.Items?.map((item) => [item.Id, item]));
  const gone = page.filter((id) => !byId.has(id));
  // Deleted since the ids were read. The next page starts after the items
  // loaded, so an id without one goes as well, or that page repeats an item.
  if (gone.length > 0) {
    client.setQueryData<string[]>(queryKey, (current) =>
      current?.filter((id) => !gone.includes(id)),
    );
  }
  return {
    Items: page.flatMap((id) => byId.get(id) ?? []),
    TotalRecordCount: ids.length - gone.length,
    StartIndex: startIndex,
  };
};
