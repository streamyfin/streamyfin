import type { TVLibrarySheetOption } from "@/utils/atoms/tvLibrarySheet";

/** Where a TV library sheet stands on screen. */
export type TVLibrarySheetPlacement = "bottom" | "right";

/**
 * A sheet rises from the bottom on Apple TV and slides in from the right on
 * Android TV, where the platform's own panels do.
 */
export const tvLibrarySheetPlacement = (os: string): TVLibrarySheetPlacement =>
  os === "android" ? "right" : "bottom";

/** The option that stands for "nothing picked" in a filter's list. */
export const ALL_OPTION = "__all__";

/** The option that says whether a filter's picks must all match. */
export const MATCH_ALL_OPTION = "__match_all__";

const isSetting = (value: string): boolean =>
  value === ALL_OPTION || value === MATCH_ALL_OPTION;

/** Whether an option is one of the values picked, and not a setting of the list. */
export const isPicked = (option: {
  value: string;
  selected: boolean;
}): boolean => option.selected && !isSetting(option.value);

/**
 * What a TV filter list starts with, see selectedFirst: "all", "match all"
 * where it is offered, then the picks.
 */
export const leadsFilterList = (option: {
  value: string;
  selected: boolean;
}): boolean => isSetting(option.value) || option.selected;

/**
 * What a filter is set to, in a few words: nothing, the one pick by name, or
 * how many.
 */
export const filterSummary = (
  options: TVLibrarySheetOption[],
  labels: { all: string; count: (count: number) => string },
): string => {
  const picked = options.filter(isPicked);
  if (picked.length === 0) return labels.all;
  if (picked.length === 1) return picked[0].label;
  return labels.count(picked.length);
};
