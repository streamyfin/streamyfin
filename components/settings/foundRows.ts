import { createContext, useContext } from "react";
import type { SearchEntry } from "@/utils/settings/search";

/**
 * What the search found on a page. A page drawn under it gives those rows
 * alone, in that order and without its groups: the same rows, with what the
 * page hands them, so a result sets a setting the way its page does. A piece
 * drawn by hand gives a link to the page instead.
 */
export const FoundRowsContext = createContext<readonly SearchEntry[] | null>(
  null,
);

/** False while the page only gives its rows to the search. */
export const useIsOwnScreen = (): boolean =>
  useContext(FoundRowsContext) === null;
