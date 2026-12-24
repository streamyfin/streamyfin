import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { hashKey, type QueryKey, useQueries } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MATCH_ALL_MAX_COUNTS } from "@/constants/Library";
import { type GridSource, useItemsPages } from "@/hooks/useItemsPages";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { AlphabetJumpParams } from "@/utils/jellyfin/alphabetJump";
import {
  countQuery,
  itemCountTerms,
  type ListStart,
} from "@/utils/library/itemsPage";
import type { ItemsRequest } from "@/utils/library/libraryItemsQuery";

/**
 * Whether the server can tell how long a list is in a few counts. Worked out
 * without the counts themselves: twenty picks have a million.
 */
export const isCountable = ({ matchAll = [], ...request }: ItemsRequest) =>
  matchAll.reduce(
    (counts, list) => counts * (2 ** (request[list]?.length ?? 0) - 1),
    1,
  ) <= MATCH_ALL_MAX_COUNTS;

/** How many items a list has. Undefined until that is known. */
const useItemCount = ({ request, options }: GridSource) => {
  const api = useAtomValue(apiAtom);
  const terms = request && isCountable(request) ? itemCountTerms(request) : [];
  const { isSettled, ...counted } = useQueries({
    queries: terms.map((term) => ({
      ...countQuery({ api: api!, request: term.request, options }),
      enabled: !!api,
    })),
    combine: (counts) => {
      // One that is known and could not be refreshed is still known.
      const failed = counts.filter(({ isLoadingError }) => isLoadingError);
      return {
        count:
          counts.length > 0 && counts.every(({ data }) => data !== undefined)
            ? counts.reduce(
                (sum, { data = 0 }, index) => sum + terms[index].sign * data,
                0,
              )
            : undefined,
        isSettled: counts.every(
          ({ isSuccess, isFetching }) => isSuccess && !isFetching,
        ),
        failedAt: Math.max(
          0,
          ...failed.map(({ errorUpdatedAt }) => errorUpdatedAt),
        ),
        retries: failed.map(({ refetch }) => refetch),
      };
    },
  });
  // Each count is refreshed by itself, and new ones do not add up with old
  // ones: the grid would move and come back. So the last sum of counts that
  // belong together stays until all of them are new.
  const asked = hashKey([request, options?.params]);
  const settled = useRef({ asked: "", count: counted.count });
  if (isSettled) settled.current = { asked, count: counted.count };
  return settled.current.asked === asked
    ? { ...counted, count: settled.current.count }
    : counted;
};

/** A tap on a letter. */
export interface GridJump {
  /** What the list holds before the letter, see `beforeLetterParams`. */
  before: AlphabetJumpParams;
  /** Tells one tap from the next, on the same letter too. */
  serial: number;
}

/** What the grid shows of a list: the items it has, and where they stand. */
interface Shown {
  listKey: string;
  serial: number;
  /** Where reading started, which is where the grid opens: a place it has. */
  openAt: number;
  items: BaseItemDto[];
  /** The place of the first of `items`. */
  first: number;
  length: number;
  /** Whether `length` is that of the whole list, read or not. */
  isWhole: boolean;
}

/** A grid keeps its place on the screen for as long as this is the same. */
const gridOf = ({ listKey, serial }: Pick<Shown, "listKey" | "serial">) =>
  `${listKey}|${serial}`;

const itemsOf = (pages: ({ Items: BaseItemDto[] } | null | undefined)[]) =>
  pages.flatMap((page) => page?.Items ?? []);

/**
 * A grid as long as its list from the start, where every item has its place
 * and the places not read yet are empty. Reading starts at the top, at the
 * letter of a jump, or wherever the screen has been scrolled to, and goes on
 * from there both ways as the screen comes near what is still empty. Nothing
 * that is on the screen ever moves for it.
 */
export const useItemsGrid = ({
  queryKey,
  listKey,
  request,
  options,
  jump,
}: GridSource & {
  /** Names everything the request depends on, its `matchAll` as well. */
  queryKey: QueryKey;
  /** Changes with the list: what is shown of another one is dropped. */
  listKey: string;
  jump: GridJump | null;
}) => {
  const serial = jump?.serial ?? 0;
  const scope = gridOf({ listKey, serial });
  // Where the screen was scrolled to, far from everything read so far.
  const [spot, setSpot] = useState<{ scope: string; index: number }>();
  const index = spot?.scope === scope ? spot.index : 0;
  const before =
    spot?.scope !== scope && jump && Object.keys(jump.before).length > 0
      ? jump.before
      : undefined;
  const start: ListStart = before ? { before } : { index };

  const jumpedTo = useItemCount({
    request: request && before ? { ...request, ...before } : null,
    options,
  });
  const position = before ? jumpedTo.count : index;

  const below = useItemsPages({
    queryKey: [...queryKey, start, "below"],
    request,
    options,
    start,
  });
  const above = useItemsPages({
    queryKey: [...queryKey, start, "above"],
    request: before || index > 0 ? request : null,
    options,
    start,
    backwards: true,
  });

  // The first page of a list tells how long it is, unless the app has to find
  // the items that have every pick. Without a page after it, that is known.
  const isMatchAll = !!request?.matchAll?.length;
  const counted = useItemCount({
    request: isMatchAll ? request : null,
    options,
  }).count;
  const total = isMatchAll ? counted : below.data?.pages[0]?.next?.total;

  const landed = useMemo((): Shown | null => {
    if (!below.data || position === undefined) return null;
    // Read backwards, the nearest page comes first.
    const itemsAbove = itemsOf([...(above.data?.pages ?? [])].reverse());
    const itemsBelow = itemsOf(below.data.pages);
    // A count can be a few off: a server may tell apart two spellings of a
    // genre that the app does not. Once an end is reached it is known better,
    // and no empty place is left there.
    const isTopRead = !!above.data && !above.hasNextPage;
    const first = isTopRead ? 0 : Math.max(0, position - itemsAbove.length);
    const seam = first + itemsAbove.length;
    const end = seam + itemsBelow.length;
    const length = below.hasNextPage ? Math.max(total ?? 0, end) : end;
    return {
      listKey,
      serial,
      // A letter behind the last item has nothing at its place.
      openAt: Math.max(0, Math.min(seam, length - 1)),
      items: [...itemsAbove, ...itemsBelow],
      first,
      length,
      isWhole: !below.hasNextPage || total !== undefined,
    };
  }, [
    above.data,
    above.hasNextPage,
    below.data,
    below.hasNextPage,
    position,
    total,
    listKey,
    serial,
  ]);
  // Until what was asked for is there, or when it failed, the grid stays as it
  // is.
  const last = useRef(landed);
  if (landed) last.current = landed;
  const shown = last.current?.listKey === listKey ? last.current : null;

  const screen = useRef<{ grid: string; from: number; to: number }>(undefined);
  const fill = (isAsked: boolean) => {
    // What failed is only asked for again as the grid is scrolled, or by hand.
    if (isAsked) {
      for (const countAgain of jumpedTo.retries) void countAgain();
      for (const pages of [below, above])
        if (pages.isLoadingError) void pages.refetch();
    }
    // The places on the screen are those of the grid that was there then.
    if (!landed || !request || screen.current?.grid !== gridOf(landed)) return;
    const { from, to } = screen.current;
    const end = landed.first + landed.items.length;
    // Too far to read everything in between. Any place of a list can be asked
    // for, but of one whose picks must all match only its top.
    const gap = Math.max(from - end, landed.first - to);
    const nearest = isMatchAll ? 0 : from;
    if (gap > request.limit && from - nearest < gap) {
      setSpot({ scope, index: nearest });
      return;
    }
    const screenful = to - from + 1;
    for (const [pages, isNear] of [
      [below, to + screenful >= end],
      [above, from - screenful < landed.first],
    ] as const) {
      // A refresh is let through first: asked for more, it would be dropped.
      if (!isNear || !pages.hasNextPage || pages.isFetching) continue;
      if (!pages.isFetchNextPageError || isAsked) void pages.fetchNextPage();
    }
  };
  const latestFill = useRef(fill);
  latestFill.current = fill;
  // What has just been read may not reach the end of the screen yet.
  const isReading = below.isFetching || above.isFetching;
  useEffect(() => {
    if (landed && !isReading) latestFill.current(false);
  }, [landed, isReading]);

  const retry = useCallback(() => latestFill.current(true), []);
  // The same letter tapped again asks again for what it did not get.
  useEffect(() => {
    if (serial > 0) retry();
  }, [serial, retry]);
  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: { index: number | null }[] }) => {
      const from = viewableItems[0]?.index;
      const to = viewableItems.at(-1)?.index;
      if (from == null || to == null || !last.current) return;
      screen.current = { grid: gridOf(last.current), from, to };
      latestFill.current(true);
    },
    [],
  );

  const failedAt = Math.max(
    jumpedTo.failedAt,
    ...[below, above].map((pages) =>
      pages.isFetchNextPageError || pages.isLoadingError
        ? pages.errorUpdatedAt
        : 0,
    ),
  );

  return {
    shown,
    /** Nothing to show yet: not the same as a list without items. */
    isLoading: !shown && below.isLoading,
    /** A letter was tapped, and the grid still shows what it leaves. */
    isJumping: !!shown && shown.serial !== serial && failedAt === 0,
    /**
     * When something the grid is missing failed last, or 0. Scrolling asks for
     * it again, as `retry` does.
     */
    failedAt: shown ? failedAt : 0,
    retry,
    onViewableItemsChanged,
  };
};
