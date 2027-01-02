import type { LibraryApiGetItemsRequest } from "@jellyfin/sdk/lib/generated-client/api/library-api";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  hashKey,
  notifyManager,
  QueriesObserver,
  type Query,
  type QueryKey,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { RawAxiosRequestConfig } from "axios";
import { useAtomValue } from "jotai";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { AlphabetJumpParams } from "@/utils/jellyfin/alphabetJump";
import { fetchLibraryItems } from "@/utils/library/fetchLibraryItems";
import type { ItemsRequest } from "@/utils/library/libraryItemsQuery";

/** What a grid lists. `limit` is how many items one request reads of it. */
export type GridRequest = ItemsRequest &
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

type Places = (BaseItemDto | undefined)[];

/** What the grid shows of a list, and the place a jump opened it at. */
interface Shown {
  list: string;
  serial: number;
  openAt: number;
  places: Places;
}

/** What the page renders for. */
interface View {
  shown: Shown | null;
  /** When a page the screen is missing failed last, or 0. */
  failedAt: number;
  /** The list that has nothing to show, and nothing on its way. */
  idleList?: string;
}

const NO_VIEW: View = { shown: null, failedAt: 0 };

/** Where the grid stands in a list, and what was read of it. */
interface Standing {
  list: string;
  pages: Map<number, ListPage>;
  /** How long the list is, as the page read last knows best, and since when. */
  total: number;
  toldAt: number;
  /** What `pages` add up to: every place, and the page it belongs to. */
  places: Places;
  pageOf: number[];
  /** The pages on the screen. */
  seen: Span;
  /** Those, and the ones a screenful further up and down. */
  near: Span;
  /** Where to open the grid next, once the pages `seen` there are read. */
  opening?: { serial: number; target: number; seen: Span; near: Span };
  shown: Shown | null;
}

const standingIn = (list: string): Standing => ({
  list,
  pages: new Map(),
  total: 0,
  toldAt: 0,
  places: [],
  pageOf: [],
  seen: [0, 0],
  near: [0, 0],
  shown: null,
});

/** Takes in what these queries for pages have read. */
const takeIn = (standing: Standing, queries: Query[], limit: number) => {
  const { pages } = standing;
  let isNews = false;
  for (const { queryKey, state } of queries) {
    const read = state.data as ListPage | undefined;
    if (!read) continue;
    const page = queryKey.at(-1) as number;
    if (pages.get(page) !== read) isNews = true;
    pages.set(page, read);
    if (state.dataUpdatedAt < standing.toldAt) continue;
    if (standing.total !== read.total) isNews = true;
    standing.total = read.total;
    standing.toldAt = state.dataUpdatedAt;
  }
  if (!isNews) return;

  // As many places as the list has items, empty until their page is read.
  const places: Places = [];
  const pageOf: number[] = [];
  for (let page = 0; page * limit < standing.total; page++) {
    const items = pages.get(page)?.items;
    const size = Math.min(limit, standing.total - page * limit);
    // A page can hold less than its share: the server drops the items it cannot
    // read, and the list may have been shorter then. No place stands for those.
    const filled = Math.min(items?.length ?? size, size);
    for (let offset = 0; offset < filled; offset++) {
      places.push(items?.[offset]);
      pageOf.push(page);
    }
  }
  standing.places = places;
  standing.pageOf = pageOf;
};

/**
 * A grid as long as its list from the start, where every item has its place
 * and the places not read yet are empty. The list is read in pages, each a
 * query of its own, and only those near the screen are asked for: at the top,
 * at the letter of a jump, or wherever the screen was scrolled to. The others
 * stay as they were read, and are asked again, if they have to be, once the
 * screen comes back to them.
 *
 * The screen moves over the pages all the time. So they are watched without
 * React, and the page renders for what they bring, not for where the screen is.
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
    const data = await fetchLibraryItems({
      api: api!,
      client,
      request: { ...request, ...part },
      options,
      signal,
    });
    return { items: data.Items ?? [], total: data.TotalRecordCount ?? 0 };
  };

  const list = hashKey(queryKey);
  // A key also matches those that have more in one of its arrays: without the
  // hash, the list without a genre would find the pages of every genre's.
  const listKey = [...queryKey, list];
  const pagesKey = [...listKey, "page"];
  // What was read since the list was opened is current until it is invalidated:
  // scrolling back asks for nothing. What is left of an earlier visit is shown
  // and read again.
  // biome-ignore lint/correctness/useExhaustiveDependencies(list): another list is opened anew
  const openedAt = useMemo(() => Date.now(), [list]);
  const staleTime = () => Date.now() - openedAt + 1;

  const [view, setView] = useState<View>(NO_VIEW);
  const shown = view.shown?.list === list ? view.shown : null;
  const serial = jump?.serial ?? 0;
  const isOpening = enabled && shown?.serial !== serial;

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
  const target = isCounted ? counted : isOpening ? 0 : undefined;

  const [watcher] = useState(() => new QueriesObserver(client, []));
  const standing = useRef(standingIn(""));
  const drawn = useRef(NO_VIEW);
  const screenful = useRef<number>(undefined);

  /** Has the pages read that are near the screen, or will be. */
  const watch = () => {
    if (!enabled) return;
    const { near, opening, shown } = standing.current;
    const asked = new Set([
      ...(shown ? pagesIn(near) : []),
      ...(opening ? pagesIn(opening.near) : []),
    ]);
    watcher.setQueries(
      [...asked].map((page) => ({
        queryKey: [...pagesKey, page],
        queryFn: ({ signal }) =>
          latest.current.ask({ startIndex: page * limit }, signal),
        staleTime,
        // The list can have changed while the network was gone.
        refetchOnReconnect: "always",
      })),
    );
    show();
  };

  /** Has the page render if there is anything new to draw. */
  const show = () => {
    const now = standing.current;
    const queries = watcher.getQueries();
    takeIn(now, queries, limit);
    const { places, opening } = now;
    if (now.shown && now.shown.places !== places)
      now.shown = { ...now.shown, places };
    if (opening && now.pages.has(opening.seen[0])) {
      // The page of the place tells how long the list is. The screenful from
      // there on can reach past its end, where there is nothing to wait for.
      const [from, to] = opening.seen;
      const end = Math.ceil(now.total / limit) - 1;
      opening.seen = [from, Math.max(from, Math.min(to, end))];
    }
    // Until what was asked for is there, or when it failed, the grid stays as
    // it is.
    if (opening && pagesIn(opening.seen).every((page) => now.pages.has(page))) {
      const { serial, target, seen, near } = opening;
      const last = places.length - 1;
      const first = now.pageOf.indexOf(seen[0]);
      // A letter behind the last item has nothing at its place.
      const place = first < 0 ? last : first + (target % limit);
      const openAt = Math.max(0, Math.min(place, last));
      now.shown = { list: now.list, serial, openAt, places };
      now.seen = seen;
      now.near = near;
      now.opening = undefined;
    }

    const missing = [
      ...(now.shown ? pagesIn(now.seen) : []),
      ...(now.opening ? pagesIn(now.opening.seen) : []),
    ];
    const failures = queries.filter(
      ({ queryKey, state }) =>
        state.status === "error" &&
        !state.data &&
        missing.includes(queryKey.at(-1) as number),
    );
    const isIdle =
      !now.shown &&
      queries.length > 0 &&
      queries.every(({ state }) => state.fetchStatus !== "fetching");
    const last = drawn.current;
    const next: View = {
      // One of another list is not shown anyway.
      shown: now.shown ?? last.shown,
      failedAt: Math.max(
        0,
        ...failures.map(({ state }) => state.errorUpdatedAt),
      ),
      idleList: isIdle ? now.list : undefined,
    };
    const isNews =
      next.shown !== last.shown ||
      next.failedAt !== last.failedAt ||
      next.idleList !== last.idleList;
    if (!isNews) return;
    drawn.current = next;
    setView(next);
  };

  const askAgain = () => {
    if (count.isLoadingError) void count.refetch();
    for (const { isLoadingError, refetch } of watcher.getCurrentResult())
      if (isLoadingError) void refetch();
  };
  const latest = useRef({ ask, watch, show, askAgain });
  latest.current = { ask, watch, show, askAgain };

  useLayoutEffect(
    () =>
      watcher.subscribe(notifyManager.batchCalls(() => latest.current.show())),
    [watcher],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies(pagesKey): a new array at each render, list stands for it
  // biome-ignore lint/correctness/useExhaustiveDependencies(shown): read as the list changes, and what is shown must not open it again
  useLayoutEffect(() => {
    if (!enabled) {
      watcher.setQueries([]);
      return;
    }
    if (standing.current.list !== list) {
      // Gone back to before the other list had anything, it is still there.
      standing.current = { ...standingIn(list), shown };
      const cached = client.getQueryCache().findAll({ queryKey: pagesKey });
      takeIn(standing.current, cached, limit);
    }
    const { current: size = limit } = screenful;
    const pageAt = (index: number) => Math.floor(Math.max(0, index) / limit);
    // The grid is opened once it has a screenful from there on. What is above
    // can still be on its way then.
    standing.current.opening =
      target === undefined
        ? undefined
        : {
            serial,
            target,
            seen: [pageAt(target), pageAt(target + size - 1)],
            near: [pageAt(target - size), pageAt(target + size - 1)],
          };
    latest.current.watch();
  }, [enabled, list, serial, target, limit, client, watcher]);

  const retry = useCallback(() => latest.current.askAgain(), []);
  // The same letter tapped again asks again for what it did not get.
  useEffect(() => {
    if (serial > 0) retry();
  }, [serial, retry]);

  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: { index: number | null }[] }) => {
      const from = viewableItems[0]?.index;
      const to = viewableItems.at(-1)?.index;
      const now = standing.current;
      const { pageOf } = now;
      if (from == null || to == null || !now.shown || pageOf.length === 0)
        return;
      const size = to - from + 1;
      const pageAt = (place: number) =>
        pageOf[Math.max(0, Math.min(place, pageOf.length - 1))];
      screenful.current = size;
      now.seen = [pageAt(from), pageAt(to)];
      now.near = [pageAt(from - size), pageAt(to + size)];
      latest.current.watch();
      // What failed is only asked for again as the grid is scrolled, or by hand.
      retry();
    },
    [retry],
  );

  const failedAt = Math.max(
    count.isLoadingError ? count.errorUpdatedAt : 0,
    view.failedAt,
  );
  return {
    shown,
    /** Nothing to show yet: not the same as a list without items. */
    isLoading:
      enabled &&
      !shown &&
      (target === undefined ? count.isFetching : view.idleList !== list),
    /** A letter was tapped, and the grid still shows what it leaves. */
    isJumping: !!shown && isOpening && failedAt === 0,
    /**
     * When something the grid is missing on the screen failed last, or 0.
     * Scrolling asks for it again, as `retry` does.
     */
    failedAt: shown ? failedAt : 0,
    retry,
    onViewableItemsChanged,
  };
};
