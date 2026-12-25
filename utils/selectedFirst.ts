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

/**
 * A library's options plus any selected one the server no longer reports, so a
 * saved selection can always be seen and taken back, as the language filters
 * do with withSelectedLanguages.
 */
export const withSelected = (
  options: string[],
  selected: string[],
): string[] => {
  const missing = selected.filter((value) => !options.includes(value));
  return missing.length === 0 ? options : [...options, ...missing];
};
