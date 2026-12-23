import {
  SortByOption,
  type SortOption,
  SortOrderOption,
} from "@/utils/atoms/filters";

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
 * The same for a sort and its order. The order goes with the sort it was picked
 * for: a date kept newest first would list the names from Z to A. The selection
 * comes back as it is when the list offers its sort.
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
