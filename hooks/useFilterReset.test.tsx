import { act, renderHook } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import { clearMmkv } from "@/test-utils/mmkv";
import {
  audioLanguageFilterAtom,
  audioLanguagePreferenceAtom,
  officialRatingFilterAtom,
  officialRatingPreferenceAtom,
  SortByOption,
  type SortOption,
  sortByAtom,
  subtitleLanguageFilterAtom,
  subtitleLanguagePreferenceAtom,
} from "@/utils/atoms/filters";
import {
  collectionSortOptionsFor,
  type LibraryKind,
} from "@/utils/library/libraryFilterSets";
import { useFilterReset } from "./useFilterReset";

// settings.ts drags in the provider stack and the reset reads none of it.

// A library screen puts its sort on the baseline when it gains focus; the
// atom's own default counts as a changed sort.
const libraryStore = () => {
  const store = createStore();
  store.set(sortByAtom, [SortByOption.SortName]);
  return store;
};

const renderReset = async (
  store: ReturnType<typeof createStore>,
  kind: LibraryKind = "movies",
  sortOptions?: readonly SortOption[],
) => {
  const { result } = await renderHook(
    () => useFilterReset("movies", kind, sortOptions),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <JotaiProvider store={store}>{children}</JotaiProvider>
      ),
    },
  );
  return result;
};

beforeEach(() => {
  clearMmkv();
});

test.each([
  ["an official rating", officialRatingFilterAtom],
  ["an audio language", audioLanguageFilterAtom],
  ["a subtitle language", subtitleLanguageFilterAtom],
])("shows the reset once %s is selected", async (_name, filterAtom) => {
  const store = libraryStore();
  const result = await renderReset(store);
  expect(result.current.hasActiveFilters).toBe(false);

  await act(async () => store.set(filterAtom, ["eng"]));

  expect(result.current.hasActiveFilters).toBe(true);
});

test("a reset clears the language filters and what the library remembered", async () => {
  const store = libraryStore();
  store.set(audioLanguageFilterAtom, ["eng"]);
  store.set(subtitleLanguageFilterAtom, ["swe"]);
  store.set(audioLanguagePreferenceAtom, { movies: ["eng"], shows: ["jpn"] });
  store.set(subtitleLanguagePreferenceAtom, { movies: ["swe"] });
  const result = await renderReset(store);

  await act(async () => result.current.resetAllFilters());

  expect(store.get(audioLanguageFilterAtom)).toEqual([]);
  expect(store.get(subtitleLanguageFilterAtom)).toEqual([]);
  // Otherwise the next visit restores the selection the reset just cleared.
  // Another library's memory is not this reset's to forget.
  expect(store.get(audioLanguagePreferenceAtom)).toEqual({ shows: ["jpn"] });
  expect(store.get(subtitleLanguagePreferenceAtom)).toEqual({});
  expect(result.current.hasActiveFilters).toBe(false);
});

test("a reset clears the official ratings and forgets only this library's memory", async () => {
  const store = libraryStore();
  store.set(officialRatingFilterAtom, ["PG-13"]);
  store.set(officialRatingPreferenceAtom, {
    movies: ["PG-13"],
    shows: ["TV-MA"],
  });
  const result = await renderReset(store);

  await act(async () => result.current.resetAllFilters());

  expect(store.get(officialRatingFilterAtom)).toEqual([]);
  expect(store.get(officialRatingPreferenceAtom)).toEqual({ shows: ["TV-MA"] });
  expect(result.current.hasActiveFilters).toBe(false);
});

// A selection saved in another kind of library is not on screen here, so it
// must not show a reset button nobody can explain.
test("a hidden filter and an unoffered sort do not light the reset", async () => {
  const store = libraryStore();
  store.set(audioLanguageFilterAtom, ["eng"]);
  store.set(sortByAtom, [SortByOption.DateLastContentAdded]);
  const result = await renderReset(store, "boxsets");

  expect(result.current.hasActiveFilters).toBe(false);
});

test("the same selection lights the reset where it is offered", async () => {
  const store = libraryStore();
  store.set(audioLanguageFilterAtom, ["eng"]);
  const result = await renderReset(store, "movies");

  expect(result.current.hasActiveFilters).toBe(true);
});

// A collection's sort list is wider than its kind's library one, so a sort it
// offers must count as set, or the reset hides while the list is re-sorted.
test("a collection's own sort lights the reset, the library list would not", async () => {
  const store = libraryStore();
  store.set(sortByAtom, [SortByOption.PremiereDate]);

  const library = await renderReset(store, "movies");
  expect(library.current.hasActiveFilters).toBe(false);

  const collection = await renderReset(
    store,
    "movies",
    collectionSortOptionsFor("movies"),
  );
  expect(collection.current.hasActiveFilters).toBe(true);
});
