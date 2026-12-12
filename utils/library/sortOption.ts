import { SortByOption, type SortOption } from "@/utils/atoms/filters";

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

/**
 * Whether a playlist page that has just learned what it is should move the
 * shared sort from Name to Default. Only while the page owns the shared filter
 * atoms: its metadata can arrive after another library took them over, and the
 * sort then belongs to that library. A sort in the link, a saved one, or a
 * choice already made all stay as they are.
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
  !urlSortBy &&
  !savedSort &&
  owner === libraryId &&
  current === SortByOption.SortName;
