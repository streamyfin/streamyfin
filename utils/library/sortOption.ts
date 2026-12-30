import {
  SortByOption,
  type SortOption,
  SortOrderOption,
} from "@/utils/atoms/filters";
import { keepsPlaylistOrder } from "@/utils/library/libraryItemsQuery";

/**
 * The sort key a screen should act on: the selected one when the shown list
 * has it, Name otherwise. The sort atoms are shared between screens, so a key
 * picked in another library (Date Episode Added in a Shows library) can reach
 * a screen whose list does not offer it, and would draw an empty label.
 */
export const resolveSortKey = (
  selected: SortByOption | undefined,
  options: readonly SortOption[],
): SortByOption =>
  selected && options.some((option) => option.key === selected)
    ? selected
    : SortByOption.SortName;

/**
 * The sort a library with no saved choice opens on. A playlist keeps the order
 * its owner arranged (see buildLibraryItemsQuery), any other library is listed
 * by name.
 */
export const defaultSortFor = (isPlaylist: boolean): SortByOption =>
  isPlaylist ? SortByOption.Default : SortByOption.SortName;

const isSortByOption = (value: string | undefined): value is SortByOption =>
  Object.values(SortByOption).includes(value as SortByOption);

/**
 * Whether a playlist page that has just learned what it is should move the
 * shared sort from Name to Default. Only while the page owns the shared filter
 * atoms: its metadata can arrive after another library took them over, and the
 * sort then belongs to that library. A sort in the link, a saved one, or a
 * choice already made all stay as they are. A link's sort counts only when
 * the page accepts it, as the focus effect does: any other value leaves the
 * page on Name.
 */
export const shouldSelectPlaylistDefault = ({
  isPlaylist,
  urlSortBy,
  savedSort,
  owner,
  libraryId,
  current,
}: {
  isPlaylist: boolean;
  urlSortBy: string | undefined;
  savedSort: string | null;
  owner: string | null;
  libraryId: string;
  current: SortByOption | undefined;
}): boolean =>
  isPlaylist &&
  !isSortByOption(urlSortBy) &&
  !savedSort &&
  owner === libraryId &&
  current === SortByOption.SortName;

/**
 * The same as resolveSortKey for a sort and its order. The order goes with the
 * sort it was picked for: a date kept newest first would list the names from
 * Z to A. The selection comes back as it is when the list offers its sort.
 */
export const resolveSort = <
  T extends { sortBy: SortByOption[]; sortOrder: SortOrderOption[] },
>(
  selection: T,
  options: readonly SortOption[],
): T => {
  const sortBy = resolveSortKey(selection.sortBy[0], options);
  return sortBy === selection.sortBy[0]
    ? selection
    : {
        ...selection,
        sortBy: [sortBy],
        sortOrder: [SortOrderOption.Ascending],
      };
};

export interface Sort {
  sortBy: SortByOption;
  sortOrder: SortOrderOption;
}

/** Sorts that are asked for from the top: the newest, the best, the most. */
const DESCENDING_FIRST = new Set<SortByOption>([
  SortByOption.CommunityRating,
  SortByOption.CriticRating,
  SortByOption.DateCreated,
  SortByOption.DateLastContentAdded,
  SortByOption.DatePlayed,
  SortByOption.PlayCount,
  SortByOption.ProductionYear,
  SortByOption.PremiereDate,
]);

/** Whether a sort has a direction: a shuffle and a playlist's own order do not. */
export const hasSortOrder = (
  sortBy: SortByOption,
  isPlaylist: boolean,
): boolean =>
  sortBy !== SortByOption.Random && !keepsPlaylistOrder(isPlaylist, sortBy);

/** Whether a page is sorted the way it opens. */
export const isDefaultSort = (
  { sortBy, sortOrder }: Sort,
  defaultSortBy: SortByOption,
  isPlaylist: boolean,
): boolean =>
  sortBy === defaultSortBy &&
  (sortOrder === SortOrderOption.Ascending ||
    !hasSortOrder(sortBy, isPlaylist));

/**
 * What a press in the list of sorts gives: the other direction for the sort
 * that is on, else that sort in the direction it is usually wanted in. The
 * page's own sort comes back as the page opens on it.
 */
export const pickSort = (
  current: Sort,
  picked: SortByOption,
  defaultSortBy: SortByOption,
  isPlaylist: boolean,
): Sort => {
  const flips =
    picked === current.sortBy
      ? current.sortOrder === SortOrderOption.Ascending
      : picked !== defaultSortBy && DESCENDING_FIRST.has(picked);
  return {
    sortBy: picked,
    sortOrder:
      flips && hasSortOrder(picked, isPlaylist)
        ? SortOrderOption.Descending
        : SortOrderOption.Ascending,
  };
};
