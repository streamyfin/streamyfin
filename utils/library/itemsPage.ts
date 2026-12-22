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
import type { AlphabetJumpParams } from "@/utils/jellyfin/alphabetJump";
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
  /** Undefined when it failed: whoever needs the page asks for it again. */
  page: Promise<BaseItemDto[] | undefined>;
  cancel: () => void;
}

/** Where in a list reading starts. Without either, at its first item. */
export interface ListStart {
  /**
   * This many items in. A list whose picks must all match has no such place on
   * the server, so there it can only be 0.
   */
  index?: number;
  /** After everything within these name bounds, see `beforeLetterParams`. */
  before?: AlphabetJumpParams;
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
  /**
   * The server's own offset, which counts the items the app dropped too. A
   * list read backwards goes on with what is before it.
   */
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
 * How Jellyfin 12 compares genres and tags (`GetCleanValue`): without case,
 * diacritics or punctuation. The picker offers one spelling of such names, so
 * an item with another one still has to match.
 */
const cleanName = (name: string): string =>
  deburr(name.normalize("NFD"))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const hasEveryPick = (item: BaseItemDto, toCheck: PicksToCheck[]): boolean =>
  toCheck.every(({ field, names }) => {
    const own = new Set(item[field]?.map(cleanName));
    return names.every((name) => own.has(name));
  });

/**
 * How many items the server finds for a request. It reads the picks of a list
 * as "any of these", whatever `matchAll` says.
 */
export const countQuery = ({ api, request, options }: ListSource) => {
  // Only what decides which items there are, so the count is shared by every
  // order and page size of the list.
  const {
    matchAll: _matchAll,
    sortBy: _sortBy,
    sortOrder: _sortOrder,
    fields: _fields,
    enableImageTypes: _enableImageTypes,
    imageTypeLimit: _imageTypeLimit,
    ...filter
  } = request;
  const counted: LibraryApiGetItemsRequest = {
    ...filter,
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
    staleTime: PICK_COUNT_STALE_TIME,
    // The list that waits for it is what gets tried again.
    retry: false,
  });
};

/**
 * How many items of a list one genre or tag has, with the rest of the list's
 * filter applied. Prefetch it when a pick is ticked: the list waits for these
 * counts before it can ask for anything.
 */
export const pickCountQuery = (
  source: ListSource,
  list: MatchList,
  pick: string,
) => countQuery({ ...source, request: { ...source.request, [list]: [pick] } });

/** Every way to choose at least one of the picks. */
const choicesOf = (picks: string[]): string[][] =>
  picks
    .reduce<string[][]>(
      (choices, pick) => [
        ...choices,
        ...choices.map((choice) => [...choice, pick]),
      ],
      [[]],
    )
    .slice(1);

/**
 * The counts that add up to the number of items in a list. The server cannot
 * count the items that have every pick, but it can count those that have any,
 * and one follows from the other: with both A and B are those with A, plus
 * those with B, less those with A or B. More picks go on in the same way,
 * taking turns to add and take away.
 */
export const itemCountTerms = ({
  matchAll = [],
  ...request
}: ItemsRequest): { request: ItemsRequest; sign: 1 | -1 }[] =>
  matchAll.reduce<{ request: ItemsRequest; sign: 1 | -1 }[]>(
    (terms, list) =>
      terms.flatMap((term) =>
        choicesOf(request[list] ?? []).map((picks) => ({
          request: { ...term.request, [list]: picks },
          sign: (picks.length % 2 === 1 ? term.sign : -term.sign) as 1 | -1,
        })),
      ),
    [{ request, sign: 1 }],
  );

/**
 * What to ask the server for a list, or null when it cannot hold anything. Of
 * picks that must all match, the server gets the one with the fewest items.
 */
const startList = async (
  source: ListSource,
  client: QueryClient,
  { index = 0, before = {} }: ListStart,
  signal?: AbortSignal,
): Promise<ItemsCursor | null> => {
  const { matchAll = [], ...request } = source.request;
  const count = (counted: ItemsRequest) => {
    const query = countQuery({ ...source, request: counted });
    // Unless the grid shows that count as well: it still wants it.
    signal?.addEventListener("abort", () => {
      void client.cancelQueries({
        queryKey: query.queryKey,
        exact: true,
        type: "inactive",
      });
    });
    return client.fetchQuery(query);
  };
  const startAt = async (sent: ItemsCursor["request"]) => ({
    request: sent,
    startIndex:
      Object.keys(before).length > 0
        ? await count({ ...sent, ...before })
        : index,
    total: Number.POSITIVE_INFINITY,
  });
  if (matchAll.length === 0) {
    const limit = request.limit ?? MATCH_ALL_SCAN_PAGE_SIZE;
    return { ...(await startAt({ ...request, limit })), toCheck: [] };
  }

  const lists = await Promise.all(
    matchAll.map(async (list) => {
      const picks = request[list] ?? [];
      const counts = await Promise.all(
        picks.map((pick) => count({ ...request, [list]: [pick] })),
      );
      const fewest = Math.min(...counts);
      return { list, picks, fewest, sent: counts.indexOf(fewest) };
    }),
  );
  if (lists.some(({ fewest }) => fewest === 0)) return null;

  return {
    ...(await startAt({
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
    })),
    toCheck: lists.map(({ list, picks, sent }) => ({
      field: ITEM_FIELD[list],
      names: picks.filter((_, index) => index !== sent).map(cleanName),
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
 *
 * A list can be read from anywhere in it, see `ListStart`. Read `backwards`,
 * its pages are what comes before that place, the nearest first, each one in
 * the order of the list.
 */
export const fetchItemsPage = async ({
  client,
  cursor,
  start = {},
  backwards = false,
  signal,
  ...source
}: ListSource & {
  client: QueryClient;
  cursor?: ItemsCursor | null;
  start?: ListStart;
  backwards?: boolean;
  signal?: AbortSignal;
}): Promise<ItemsPage> => {
  const list = cursor ?? (await startList(source, client, start, signal));
  if (!list) return { Items: [] };

  const { request, toCheck } = list;
  let { startIndex, total, ahead } = list;
  const hasMore = () => (backwards ? startIndex > 0 : startIndex < total);
  const read = async (from: number, signal?: AbortSignal) => {
    // Counting is a good part of what a page costs the server, and a list read
    // backwards ends at its first item, however many there are.
    const counts = !backwards && total === Number.POSITIVE_INFINITY;
    const response = await getLibraryApi(source.api).getItems(
      {
        ...request,
        ...(backwards
          ? {
              startIndex: Math.max(0, from - request.limit),
              limit: Math.min(from, request.limit),
            }
          : { startIndex: from }),
        enableTotalRecordCount: counts,
      },
      { ...source.options, signal },
    );
    if (counts) total = response.data.TotalRecordCount ?? 0;
    return response.data.Items ?? [];
  };
  const readAhead = (from: number): PageAhead => {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal?.aborted) cancel();
    signal?.addEventListener("abort", cancel);
    return {
      page: read(from, controller.signal).catch(() => undefined),
      cancel,
    };
  };

  // Every request draws a new random order, which cannot be read in pages:
  // the whole list is read in a fixed one and shuffled here.
  const readsAll = toCheck.length > 0 && isRandom(source.request);
  let items: BaseItemDto[] = [];
  while (hasMore() && (items.length === 0 || readsAll)) {
    const page = (await ahead?.page) ?? (await read(startIndex, signal));
    // By what was asked for when less came back: the server drops items it
    // cannot read after it cut the page. More than that was not dropped.
    startIndex = backwards
      ? Math.max(0, startIndex - request.limit)
      : startIndex + Math.max(request.limit, page.length);
    ahead = toCheck.length > 0 && hasMore() ? readAhead(startIndex) : undefined;
    const found = page.filter((item) => hasEveryPick(item, toCheck));
    items = backwards ? [...found, ...items] : [...items, ...found];
  }

  return {
    Items: readsAll ? shuffled(items) : items,
    ...(hasMore() && {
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
