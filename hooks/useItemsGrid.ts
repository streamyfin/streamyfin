import type { LibraryApiGetItemsRequest } from "@jellyfin/sdk/lib/generated-client/api/library-api";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import {
  hashKey,
  type Query,
  type QueryKey,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { RawAxiosRequestConfig } from "axios";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { AlphabetJumpParams } from "@/utils/jellyfin/alphabetJump";

/** What a grid lists. `limit` is how many items one request reads of it. */
export type GridRequest = LibraryApiGetItemsRequest &
  Required<Pick<LibraryApiGetItemsRequest, "limit">>;

/** A tap on a letter. */
export interface GridJump {
  /** What the list holds before the letter, see `beforeLetterParams`. */
  before: AlphabetJumpParams;
  /** Tells one tap from the next, on the same letter too. */
  serial: number;
}

/** A page of a list, and how long the list was as it was read. */
interface ListPage {
  items: BaseItemDto[];
  total: number;
}

/** The first and the last of the pages that hold some part of the list. */
type Span = readonly [first: number, last: number];

const pagesIn = ([first, last]: Span) =>
  Array.from({ length: last - first + 1 }, (_, offset) => first + offset);

/** Where the grid stands in its list. */
interface Standing {
  /** The list, and the jump in it, that the grid was opened with last. */
  list: string;
  serial: number;
  /** The place it was opened at. */
  openAt: number;
  /** The pages on the screen. */
  seen: Span;
  /** Those, and the ones a screenful further up and down. */
  near: Span;
  /** How many places the screen holds, once it has told. */
  screenful?: number;
}

/**
 * The places of a grid that is as long as its list: each has its item, or is
 * empty until its page is read. How long the list is, the page read last knows
 * best.
 */
const layOut = (pages: Query[], limit: number) => {
  const read = new Map<number, BaseItemDto[]>();
  let latest = { total: 0, at: 0 };
  for (const { queryKey, state } of pages) {
    const page = state.data as ListPage | undefined;
    if (!page) continue;
    read.set(queryKey.at(-1) as number, page.items);
    if (state.dataUpdatedAt >= latest.at)
      latest = { total: page.total, at: state.dataUpdatedAt };
  }

  const places: (BaseItemDto | undefined)[] = [];
  /** The page each place belongs to. */
  const pageOf: number[] = [];
  for (let page = 0; page * limit < latest.total; page++) {
    const items = read.get(page);
    const size = Math.min(limit, latest.total - page * limit);
    // A page can hold less than its share: the server drops the items it cannot
    // read, and the list may have been shorter then. No place stands for those.
    const filled = Math.min(items?.length ?? size, size);
    for (let offset = 0; offset < filled; offset++) {
      places.push(items?.[offset]);
      pageOf.push(page);
    }
  }
  return { read, places, pageOf };
};

/**
 * A grid as long as its list from the start, where every item has its place
 * and the places not read yet are empty. The list is read in pages, each a
 * query of its own, and only those near the screen are asked for: at the top,
 * at the letter of a jump, or wherever the screen was scrolled to. The others
 * stay in the cache as they were read, and are asked again, if they have to be,
 * once the screen comes back to them.
 */
export const useItemsGrid = ({
  queryKey,
  request,
  options,
  jump,
}: {
  /** Names the list: everything the request depends on. */
  queryKey: QueryKey;
  /** Null while the page cannot tell yet: nothing is asked for before that. */
  request: GridRequest | null;
  /** The language filters, see `libraryLanguageOptions`. */
  options?: RawAxiosRequestConfig;
  jump: GridJump | null;
}) => {
  const api = useAtomValue(apiAtom);
  const client = useQueryClient();
  const limit = request?.limit ?? 1;
  const enabled = !!api && !!request;
  /** Every request of the grid, for a page as for a count. */
  const ask = async (
    part: LibraryApiGetItemsRequest,
    signal: AbortSignal,
  ): Promise<ListPage> => {
    const { data } = await getLibraryApi(api!).getItems(
      { ...request, ...part },
      { ...options, signal },
    );
    return { items: data.Items ?? [], total: data.TotalRecordCount ?? 0 };
  };

  const list = hashKey(queryKey);
  // A key also matches those that have more in one of its arrays: without the
  // hash, the list without a genre would find the pages of every genre's.
  const listKey = [...queryKey, list];
  // What was read since the list was opened is current until it is invalidated:
  // scrolling back asks for nothing. What is left of an earlier visit is shown
  // and read again.
  const openedAt = useMemo(() => Date.now(), [list]);
  const staleTime = () => Date.now() - openedAt + 1;

  const [standing, setStanding] = useState<Standing>({
    list: "",
    serial: 0,
    openAt: 0,
    seen: [0, 0],
    near: [0, 0],
  });
  const { screenful = limit } = standing;
  const isShown = standing.list === list;
  const serial = jump?.serial ?? 0;
  const isOpening = enabled && (!isShown || standing.serial !== serial);

  // How many items come before the letter is where its first one stands. No
  // bounds: nothing does.
  const before = jump?.before ?? {};
  const isCounted = isOpening && Object.keys(before).length > 0;
  const count = useQuery({
    queryKey: [...listKey, "before", before],
    // One item is enough, as only the total is read. Asked for none, a server
    // that pages in memory answers with all of them.
    queryFn: async ({ signal }) =>
      (await ask({ ...before, limit: 1 }, signal)).total,
    enabled: isCounted,
    staleTime,
  });
  // An outdated count is not gone by while the new one is on its way.
  const counted = count.isFetching ? undefined : count.data;
  const target = isCounted ? counted : 0;
  const pageAt = (index: number) => Math.floor(Math.max(0, index) / limit);
  // The grid is opened once it has a screenful from there on. What is above can
  // still be on its way then.
  const opening =
    isOpening && target !== undefined
      ? {
          target,
          seen: [pageAt(target), pageAt(target + screenful - 1)] as const,
          near: [
            pageAt(target - screenful),
            pageAt(target + screenful - 1),
          ] as const,
        }
      : null;

  const asked = [
    ...new Set([
      ...(isShown ? pagesIn(standing.near) : []),
      ...(opening ? pagesIn(opening.near) : []),
    ]),
  ];
  const pagesKey = [...listKey, "page"];
  const pages = useQueries({
    queries: asked.map((page) => ({
      queryKey: [...pagesKey, page],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        ask({ startIndex: page * limit }, signal),
      enabled,
      staleTime,
      // The list can have changed while the network was gone.
      refetchOnReconnect: "always" as const,
    })),
    combine: (results) => ({
      data: results.map(({ data }) => data),
      isLoading: results.some(({ isLoading }) => isLoading),
      failures: results.flatMap(
        ({ isLoadingError, errorUpdatedAt, refetch }, index) =>
          isLoadingError
            ? [{ page: asked[index], at: errorUpdatedAt, refetch }]
            : [],
      ),
    }),
  });

  // The pages further away are in the cache only, and change there only while
  // they are near.
  const layout = useMemo(
    () => layOut(client.getQueryCache().findAll({ queryKey: pagesKey }), limit),
    [pages.data, list, limit],
  );

  // Until what was asked for is there, or when it failed, the grid stays as it
  // is.
  if (opening && pagesIn(opening.seen).every((page) => layout.read.has(page))) {
    const { target, seen, near } = opening;
    const last = layout.places.length - 1;
    const first = layout.pageOf.indexOf(seen[0]);
    // A letter behind the last item has nothing at its place.
    const place = first < 0 ? last : first + (target % limit);
    setStanding({
      ...standing,
      list,
      serial,
      openAt: Math.max(0, Math.min(place, last)),
      seen,
      near,
    });
  }

  const missing = [
    ...(isShown ? pagesIn(standing.seen) : []),
    ...(opening ? pagesIn(opening.seen) : []),
  ];
  const failedAt = Math.max(
    count.isLoadingError ? count.errorUpdatedAt : 0,
    ...pages.failures.map(({ page, at }) => (missing.includes(page) ? at : 0)),
  );

  const askAgain = () => {
    if (count.isLoadingError) void count.refetch();
    for (const { refetch } of pages.failures) void refetch();
  };
  const latest = useRef({ askAgain, pageOf: layout.pageOf, isShown });
  latest.current = { askAgain, pageOf: layout.pageOf, isShown };

  const retry = useCallback(() => latest.current.askAgain(), []);
  // The same letter tapped again asks again for what it did not get.
  useEffect(() => {
    if (serial > 0) retry();
  }, [serial, retry]);

  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: { index: number | null }[] }) => {
      const from = viewableItems[0]?.index;
      const to = viewableItems.at(-1)?.index;
      const { pageOf, isShown } = latest.current;
      if (from == null || to == null || !isShown || pageOf.length === 0) return;
      const screenful = to - from + 1;
      const pageAt = (place: number) =>
        pageOf[Math.max(0, Math.min(place, pageOf.length - 1))];
      const seen: Span = [pageAt(from), pageAt(to)];
      const near: Span = [pageAt(from - screenful), pageAt(to + screenful)];
      // Most of the way is within the same pages.
      setStanding((standing) =>
        standing.screenful &&
        String([standing.seen, standing.near]) === String([seen, near])
          ? standing
          : { ...standing, seen, near, screenful },
      );
      // What failed is only asked for again as the grid is scrolled, or by hand.
      retry();
    },
    [retry],
  );

  return {
    /** What the grid shows, and the place it was opened at. */
    shown: isShown
      ? {
          list,
          serial: standing.serial,
          openAt: standing.openAt,
          places: layout.places,
        }
      : null,
    /** Nothing to show yet: not the same as a list without items. */
    isLoading: !isShown && (count.isLoading || pages.isLoading),
    /** A letter was tapped, and the grid still shows what it leaves. */
    isJumping: isShown && isOpening && failedAt === 0,
    /**
     * When something the grid is missing on the screen failed last, or 0.
     * Scrolling asks for it again, as `retry` does.
     */
    failedAt: isShown ? failedAt : 0,
    retry,
    onViewableItemsChanged,
  };
};
