import type { Api } from "@jellyfin/sdk";
import type { LibraryApiGetItemsRequest } from "@jellyfin/sdk/lib/generated-client/api/library-api";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import type { RawAxiosRequestConfig } from "axios";
import deburr from "lodash/deburr";
import {
  MATCH_ALL_SCAN_PAGE_SIZE,
  PICK_COUNT_STALE_TIME,
} from "@/constants/Library";
import { PLAY_QUEUE_MAX_ITEMS } from "@/constants/Playback";
import { ignoresNamePunctuation } from "@/utils/jellyfin/serverVersion";
import {
  buildLibraryQueueQuery,
  type ItemsRequest,
  type LibraryItemsFilter,
  libraryLanguageOptions,
  type MatchList,
} from "@/utils/library/libraryItemsQuery";
import { LIBRARY_TAB_COUNT_KEY } from "@/utils/library/libraryTabs";
import { shuffle as shuffled } from "@/utils/shuffle";

/** Where an item carries the names a list of picks is about. */
const ITEM_FIELD = { genres: "Genres", tags: "Tags" } as const;

/** Picks the server was not sent, for the app to look for on each item. */
interface PicksToCheck {
  field: (typeof ITEM_FIELD)[MatchList];
  names: string[];
}

/** A page of the server requested before anything needs it. */
interface PageAhead {
  /**
   * The page, once. Undefined after that, or when it failed: whoever needs it
   * asks for it again. It is let go of here since most of its items get
   * dropped, while React Query keeps every cursor as long as the list.
   */
  take: () => Promise<BaseItemDto[] | undefined>;
  cancel: () => void;
}

/**
 * Where the next page of a list starts. The page read ahead is a promise, so a
 * cursor lives in memory only: the query families of the grids are not
 * persisted.
 */
export interface ItemsCursor {
  /** The request being paged. Kept, since an offset only means something in it. */
  request: LibraryApiGetItemsRequest & { limit: number };
  toCheck: PicksToCheck[];
  serverVersion?: string | null;
  /** The server's own offset, which counts the items the app dropped too. */
  startIndex: number;
  total: number;
  ahead?: PageAhead;
}

export interface ItemsPage {
  Items: BaseItemDto[];
  /** Absent on the last page. */
  next?: ItemsCursor;
}

interface ListSource {
  api: Api;
  /** The list, with `limit` as the size of a page the server answers alone. */
  request: ItemsRequest;
  /** The language filters, see `libraryLanguageOptions`. */
  options?: RawAxiosRequestConfig;
}

/**
 * How the server compares genres and tags: without case or diacritics, and
 * from Jellyfin 12 on without punctuation. The picker offers one spelling of
 * such names, so an item with another one still has to match.
 */
const cleanName = (name: string, serverVersion?: string | null): string => {
  const folded = deburr(name.normalize("NFD")).toLowerCase().trim();
  if (!ignoresNamePunctuation(serverVersion)) return folded;
  // Nothing but symbols, an emoji tag say: those are told apart as they are.
  return folded.replace(/[^\p{L}\p{N}]+/gu, " ").trim() || name;
};

const hasEveryPick = (
  item: BaseItemDto,
  { toCheck, serverVersion }: ItemsCursor,
): boolean =>
  toCheck.every(({ field, names }) => {
    const own = new Set(
      item[field]?.map((name) => cleanName(name, serverVersion)),
    );
    return names.every((name) => own.has(name));
  });

/**
 * How many items of a list one genre or tag has, with the rest of the list's
 * filter applied. Prefetch it when a pick is ticked: the list waits for these
 * counts before it can ask for anything.
 */
export const pickCountQuery = (
  { api, request, options }: ListSource,
  list: MatchList,
  pick: string,
) => {
  // Only what decides which items there are, so the count is shared by every
  // order and page size of the list.
  const {
    matchAll: _matchAll,
    serverVersion: _serverVersion,
    sortBy: _sortBy,
    sortOrder: _sortOrder,
    fields: _fields,
    enableImageTypes: _enableImageTypes,
    imageTypeLimit: _imageTypeLimit,
    ...filter
  } = request;
  const counted: LibraryApiGetItemsRequest = {
    ...filter,
    [list]: [pick],
    limit: 0,
    enableTotalRecordCount: true,
    enableImages: false,
    enableUserData: false,
  };

  return queryOptions({
    // With the tab counts, so a library change refreshes it with the grid and
    // the grid does not take it for a page of its own.
    queryKey: [
      "library-items",
      request.parentId,
      LIBRARY_TAB_COUNT_KEY,
      "items",
      counted,
      options?.params,
    ],
    queryFn: async ({ signal }): Promise<number> => {
      const response = await getLibraryApi(api).getItems(counted, {
        ...options,
        signal,
      });
      return response.data.TotalRecordCount ?? 0;
    },
    // A count that is off only picks a slower set to read, but a zero ends the
    // list unasked, and an item marked as a favourite meanwhile can match.
    staleTime: ({ state }) => (state.data === 0 ? 0 : PICK_COUNT_STALE_TIME),
    // The list that waits for it is what gets tried again.
    retry: false,
  });
};

/**
 * What to ask the server for a list, or null when it cannot hold anything. Of
 * picks that must all match, the server gets the one with the fewest items.
 */
const startList = async (
  source: ListSource,
  client: QueryClient,
  signal?: AbortSignal,
): Promise<ItemsCursor | null> => {
  const { matchAll = [], serverVersion, ...request } = source.request;
  const start = {
    serverVersion,
    startIndex: 0,
    total: Number.POSITIVE_INFINITY,
  };
  if (matchAll.length === 0) {
    return {
      ...start,
      request: { ...request, limit: request.limit ?? MATCH_ALL_SCAN_PAGE_SIZE },
      toCheck: [],
    };
  }

  const countPick = (list: MatchList, pick: string) => {
    const query = pickCountQuery(source, list, pick);
    signal?.addEventListener("abort", () => {
      void client.cancelQueries({ queryKey: query.queryKey, exact: true });
    });
    return client.fetchQuery(query);
  };
  const lists = await Promise.all(
    matchAll.map(async (list) => {
      const picks = request[list] ?? [];
      const counts = await Promise.all(
        picks.map((pick) => countPick(list, pick)),
      );
      const fewest = Math.min(...counts);
      return { list, picks, fewest, sent: counts.indexOf(fewest) };
    }),
  );
  if (lists.some(({ fewest }) => fewest === 0)) return null;

  return {
    ...start,
    request: {
      ...request,
      ...Object.fromEntries(
        lists.map(({ list, picks, sent }) => [list, [picks[sent]]]),
      ),
      // The matches are shown as they come, so a page also carries what the
      // cards need. Genres are most of its bytes: only what is checked.
      fields: [
        ...(request.fields ?? []),
        ...lists.map(({ list }) => ITEM_FIELD[list]),
      ],
      limit: MATCH_ALL_SCAN_PAGE_SIZE,
      sortBy: isRandom(request) ? ["SortName"] : request.sortBy,
    },
    toCheck: lists.map(({ list, picks, sent }) => ({
      field: ITEM_FIELD[list],
      names: picks
        .filter((_, index) => index !== sent)
        .map((name) => cleanName(name, serverVersion)),
    })),
  };
};

const isRandom = ({ sortBy }: LibraryApiGetItemsRequest) =>
  sortBy?.[0] === "Random";

/**
 * The next page of a list of items: the first one without a `cursor`, then
 * the one each page names as its `next`. Every list whose picks may have to
 * match all at once is read through here, and any other list costs the same
 * requests as asking the server directly.
 *
 * When the server cannot tell the matches by itself, a page is what one or
 * more of its pages hold of them: at least one, unless the list ended. The
 * grid asks for more until its screen is full. The page after is requested
 * before the items of this one are looked at, and handed over in the cursor;
 * whoever drops the cursor cancels it.
 */
export const fetchItemsPage = async ({
  client,
  cursor,
  signal,
  ...source
}: ListSource & {
  client: QueryClient;
  cursor?: ItemsCursor | null;
  signal?: AbortSignal;
}): Promise<ItemsPage> => {
  const list = cursor ?? (await startList(source, client, signal));
  if (!list) return { Items: [] };

  const { request, toCheck } = list;
  let { startIndex, total, ahead } = list;
  const read = async (from: number, signal?: AbortSignal) => {
    const response = await getLibraryApi(source.api).getItems(
      {
        ...request,
        startIndex: from,
        // Counting is a good part of what a page costs the server.
        enableTotalRecordCount: from === 0,
      },
      { ...source.options, signal },
    );
    if (from === 0) total = response.data.TotalRecordCount ?? 0;
    return response.data.Items ?? [];
  };
  const readAhead = (from: number): PageAhead => {
    const controller = new AbortController();
    let page: ReturnType<PageAhead["take"]> | undefined;
    const cancel = () => {
      controller.abort();
      page = undefined;
    };
    if (signal?.aborted) controller.abort();
    signal?.addEventListener("abort", cancel);
    page = read(from, controller.signal).catch(() => undefined);
    return {
      take: async () => {
        const taken = page;
        page = undefined;
        return taken;
      },
      cancel,
    };
  };

  // Every request draws a new random order, which cannot be read in pages:
  // the whole list is read in a fixed one and shuffled here.
  const readsAll = toCheck.length > 0 && isRandom(source.request);
  const items: BaseItemDto[] = [];
  while (startIndex < total && (items.length === 0 || readsAll)) {
    const page = (await ahead?.take()) ?? (await read(startIndex, signal));
    // By what was asked for when less came back: the server drops items it
    // cannot read after it cut the page. More than that was not dropped.
    startIndex += Math.max(request.limit, page.length);
    ahead =
      toCheck.length > 0 && startIndex < total
        ? readAhead(startIndex)
        : undefined;
    items.push(...page.filter((item) => hasEveryPick(item, list)));
  }

  return {
    Items: readsAll ? shuffled(items) : items,
    ...(startIndex < total && {
      next: { ...list, startIndex, total, ahead },
    }),
  };
};

/**
 * The items behind Play All and Shuffle: what the grid shows for the same
 * filter, cut down to what can be played and capped.
 */
export const fetchQueueItems = async ({
  api,
  client,
  filter,
  shuffle,
  signal,
}: {
  api: Api;
  client: QueryClient;
  filter: LibraryItemsFilter;
  shuffle: boolean;
  signal?: AbortSignal;
}): Promise<BaseItemDto[]> => {
  const query = buildLibraryQueueQuery(filter, { shuffle });
  const options = libraryLanguageOptions(filter);
  if (!query.matchAll?.length) {
    const response = await getLibraryApi(api).getItems(query, {
      ...options,
      signal,
    });
    return response.data.Items ?? [];
  }

  // Media sources are expensive and most of what is read here is dropped, so
  // they are asked for once it is known which items are queued.
  const { fields, ...scanned } = query;
  const request = { ...scanned, enableImages: false, enableUserData: false };
  const ids: string[] = [];
  let cursor: ItemsCursor | undefined;
  do {
    const page = await fetchItemsPage({
      api,
      client,
      request,
      options,
      cursor,
      signal,
    });
    ids.push(...page.Items.flatMap(({ Id }) => Id ?? []));
    cursor = page.next;
  } while (cursor && ids.length < PLAY_QUEUE_MAX_ITEMS);
  cursor?.ahead?.cancel();
  if (ids.length === 0) return [];

  const queued = ids.slice(0, PLAY_QUEUE_MAX_ITEMS);
  const response = await getLibraryApi(api).getItems(
    {
      userId: filter.userId,
      ids: queued,
      fields,
      enableTotalRecordCount: false,
    },
    { signal },
  );
  const byId = new Map(response.data.Items?.map((item) => [item.Id, item]));
  return queued.flatMap((id) => byId.get(id) ?? []);
};
