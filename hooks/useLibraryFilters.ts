import { type PrimitiveAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import {
  type SetStateAction,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  audioLanguageFilterAtom,
  type FilterByOption,
  filterByAtom,
  filterOwnerAtom,
  genreFilterAtom,
  matchAllAtom,
  officialRatingFilterAtom,
  type SortByOption,
  type SortOrderOption,
  sortByAtom,
  sortOrderAtom,
  subtitleLanguageFilterAtom,
  tagsFilterAtom,
  yearFilterAtom,
} from "@/utils/atoms/filters";
import {
  type MatchList,
  matchAllLists,
} from "@/utils/library/libraryItemsQuery";

export interface LibraryFilters {
  genres: string[];
  officialRatings: string[];
  years: string[];
  tags: string[];
  /** Which of genres and tags must match with every pick. */
  matchAll: MatchList[];
  /** The same as the viewer set it, so also of a list with fewer than two picks. */
  matchAllChosen: MatchList[];
  audioLanguages: string[];
  subtitleLanguages: string[];
  sortBy: SortByOption[];
  sortOrder: SortOrderOption[];
  filterBy: FilterByOption[];
}

/**
 * The name a screen puts in filterOwnerAtom. The id of its library or
 * collection is not enough: two tabs can keep the same one mounted, and each
 * has its own selection.
 */
export const useFilterScreenId = (id: string): string => `${id}:${useId()}`;

/**
 * One of the shared filter atoms, as useAtom gives it to the screen `screenId`.
 * The setter does nothing while another screen holds the atoms: the phone's
 * filter lists are drawn over the whole app, so one can outlive its page and
 * apply, as it closes, with another library or collection in front.
 */
export const useScreenFilter = <T>(
  filterAtom: PrimitiveAtom<T>,
  screenId: string,
) => {
  const store = useStore();
  const value = useAtomValue(filterAtom);
  const setValue = useCallback(
    (next: SetStateAction<T>) => {
      if (store.get(filterOwnerAtom) === screenId) store.set(filterAtom, next);
    },
    [store, filterAtom, screenId],
  );
  return [value, setValue] as const;
};

/**
 * The filters a library or collection screen queries with, or null while it
 * has none of its own yet.
 *
 * The filter atoms are global, and a screen only writes its selection into
 * them in its focus effect. Read directly, they hand a screen whatever was
 * there before that effect ran: the atoms' initial values on the first library
 * of a session, the previous library's genres, years and sort after that. The
 * screen queried with those, then again with its own a moment later, so every
 * library opened cost the server two item queries, one of them for another
 * library's filters. The same happened to a library left mounted under the
 * one opened on top of it.
 *
 * So the atoms are only followed while filterOwnerAtom names this screen. When
 * another screen takes them over, the last selection this one held is kept.
 *
 * The screen puts its name there itself, in the focus effect that writes its
 * selection. It comes off again here when the screen unmounts: a later visit
 * to the same library is a new screen, and has to wait for its own focus
 * effect like any other.
 */
export const useLibraryFilters = (screenId: string): LibraryFilters | null => {
  const owner = useAtomValue(filterOwnerAtom);
  const setOwner = useSetAtom(filterOwnerAtom);
  const genres = useAtomValue(genreFilterAtom);
  const officialRatings = useAtomValue(officialRatingFilterAtom);
  const years = useAtomValue(yearFilterAtom);
  const tags = useAtomValue(tagsFilterAtom);
  const matchAll = useAtomValue(matchAllAtom);
  const audioLanguages = useAtomValue(audioLanguageFilterAtom);
  const subtitleLanguages = useAtomValue(subtitleLanguageFilterAtom);
  const sortBy = useAtomValue(sortByAtom);
  const sortOrder = useAtomValue(sortOrderAtom);
  const filterBy = useAtomValue(filterByAtom);

  const shared = useMemo(
    () => ({
      genres,
      officialRatings,
      years,
      tags,
      matchAll: matchAllLists(matchAll, { genres, tags }),
      matchAllChosen: matchAll,
      audioLanguages,
      subtitleLanguages,
      sortBy,
      sortOrder,
      filterBy,
    }),
    [
      genres,
      officialRatings,
      years,
      tags,
      matchAll,
      audioLanguages,
      subtitleLanguages,
      sortBy,
      sortOrder,
      filterBy,
    ],
  );

  const [own, setOwn] = useState<{
    screenId: string;
    filters: LibraryFilters;
  } | null>(null);

  useEffect(
    () => () =>
      // Only its own name: by now another screen may hold the atoms.
      setOwner((current) => (current === screenId ? null : current)),
    [screenId, setOwner],
  );

  // Set while rendering rather than in an effect: an effect would leave one
  // render where the screen holds the atoms and still queries with the
  // selection it kept from before.
  if (owner === screenId) {
    if (own?.screenId !== screenId || own.filters !== shared) {
      setOwn({ screenId, filters: shared });
    }
    return shared;
  }

  return own?.screenId === screenId ? own.filters : null;
};

/**
 * The filters a screen puts back into the shared atoms when it gains focus: the
 * ones useLibraryFilters gave it last. In a ref, since the focus effect that
 * reads them writes them too, and must not depend on them.
 *
 * `keepPick` adds a pick. A phone's filter list can close once another screen
 * holds the atoms, which then do not take it (useScreenFilter): it is kept here
 * for the way back.
 */
export const useKeptFilters = (filters: LibraryFilters | null) => {
  const keptFiltersRef = useRef(filters);
  useEffect(() => {
    keptFiltersRef.current = filters;
  }, [filters]);

  const keepPick = useCallback((picked: Partial<LibraryFilters>) => {
    const kept = keptFiltersRef.current;
    if (kept) keptFiltersRef.current = { ...kept, ...picked };
  }, []);

  return { keptFiltersRef, keepPick };
};
