import partition from "lodash/partition";

/**
 * A filter list's opening order: the selected entries, then the others, each
 * in the order they came in. Take it once, when the list opens, so no row moves
 * under the finger or the focus while entries are picked.
 */
export const selectedFirst = <T>(
  entries: T[],
  isSelected: (entry: T) => boolean,
): T[] => {
  const [selected, others] = partition(entries, isSelected);
  return [...selected, ...others];
};
