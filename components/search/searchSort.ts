import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import orderBy from "lodash/orderBy";
import { textCollator } from "@/utils/collation";

/** Which way a sort runs. */
export type SortOrder = "asc" | "desc";

/** How the Discover search orders Seerr's results. */
export enum SeerrSearchSort {
  DEFAULT = 0,
  VOTE_COUNT_AND_AVERAGE = 1,
  POPULARITY = 2,
}

/**
 * The fields a Seerr sort orders by. The screens hold the sort by its name
 * ("POPULARITY"), so the name is read back here. None for the default.
 */
const seerrSortFields = (sort: SeerrSearchSort | string | undefined) => {
  if (sort === undefined) return undefined;
  switch (Number(SeerrSearchSort[sort as keyof typeof SeerrSearchSort])) {
    case SeerrSearchSort.VOTE_COUNT_AND_AVERAGE:
      return ["voteCount", "voteAverage"];
    case SeerrSearchSort.POPULARITY:
      return ["popularity"];
    default:
      return undefined;
  }
};

/**
 * Whether a Seerr sort runs either way. The default does not: it puts the
 * exact title first and keeps Seerr's order for the rest.
 */
export const seerrSortHasOrder = (sort: SeerrSearchSort | string | undefined) =>
  seerrSortFields(sort) !== undefined;

/**
 * Orders Seerr's results the way the Discover search shows them, on the
 * phone and on TV: by the fields of the sort picked, or by default with the
 * exact title first.
 */
export const sortSeerrResults = <T>(
  results: T[] | undefined,
  sort: SeerrSearchSort | string | undefined,
  order: SortOrder | undefined,
  title: (result: T) => string | undefined,
  query: string,
): T[] => {
  const fields = seerrSortFields(sort);
  if (!fields) {
    return orderBy(
      results,
      (result: T) => title(result)?.toLowerCase() === query.toLowerCase(),
      "desc",
    );
  }
  // One order per field: lodash sorts a field it gets none for ascending.
  return orderBy(
    results,
    fields,
    fields.map(() => order || "desc"),
  );
};

/** The sorts the Library search offers. Relevance is the server's order. */
export const LIBRARY_SORTS = [
  "Relevance",
  "Name",
  "CommunityRating",
  "ProductionYear",
  "DateCreated",
] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number];

const libraryValue: Record<
  Exclude<LibrarySort, "Relevance">,
  (item: BaseItemDto) => string | number | undefined
> = {
  // The name as shown, in the app's language: the server's SortName puts a
  // song's track number and an episode's numbers before the name.
  Name: (item) => item.Name ?? undefined,
  CommunityRating: (item) => item.CommunityRating ?? undefined,
  ProductionYear: (item) => item.ProductionYear ?? undefined,
  DateCreated: (item) =>
    item.DateCreated ? Date.parse(item.DateCreated) : undefined,
};

/**
 * Orders the Library search's results in the app, so the same ten most
 * relevant results come back whatever the search engine, only in another
 * order. Names go in `language`'s order. What has no value for the sort goes
 * last, in either order.
 */
export const sortLibraryResults = (
  items: BaseItemDto[] | undefined,
  sort: LibrarySort,
  order: SortOrder,
  language: string | undefined,
): BaseItemDto[] | undefined => {
  if (!items || sort === "Relevance") return items;
  const value = libraryValue[sort];
  const direction = order === "asc" ? 1 : -1;
  const collator = textCollator(language);
  // Each item's key is derived once: DateCreated parses inside the comparator
  // ran O(n log n) times instead of O(n).
  return items
    .map((item) => ({ item, value: value(item) }))
    .sort((a, b) => {
      const x = a.value;
      const y = b.value;
      if (x === undefined) return y === undefined ? 0 : 1;
      if (y === undefined) return -1;
      if (typeof x === "string" && typeof y === "string") {
        return collator.compare(x, y) * direction;
      }
      return ((x as number) - (y as number)) * direction;
    })
    .map(({ item }) => item);
};
