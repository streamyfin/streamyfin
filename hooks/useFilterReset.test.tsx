import { act, renderHook } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import { clearMmkv } from "@/test-utils/mmkv";
import {
  audioLanguageFilterAtom,
  audioLanguagePreferenceAtom,
  officialRatingFilterAtom,
  officialRatingPreferenceAtom,
  SortByOption,
  SortOrderOption,
  sortByAtom,
  sortOrderAtom,
  subtitleLanguageFilterAtom,
  subtitleLanguagePreferenceAtom,
} from "@/utils/atoms/filters";
import { sortOptionsFor } from "@/utils/library/librarySortOptions";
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
  defaultSortBy?: SortByOption,
  savedId = "movies",
) => {
  const { result } = await renderHook(
    () => useFilterReset(savedId, sortOptionsFor("movies"), defaultSortBy),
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

test("a reset in a tab forgets what was saved before each tab had its own", async () => {
  const store = libraryStore();
  store.set(officialRatingFilterAtom, ["PG-13"]);
  store.set(officialRatingPreferenceAtom, {
    movies: ["R"],
    "(libraries)/movies": ["PG-13"],
    "(pinned)/movies": ["G"],
  });
  const result = await renderReset(store, undefined, "(libraries)/movies");

  await act(async () => result.current.resetAllFilters());

  expect(store.get(officialRatingPreferenceAtom)).toEqual({
    "(pinned)/movies": ["G"],
  });
});

// A playlist opens on its own order, so that is the baseline for it: Name
// would show a reset with nothing selected, and a reset that lands on Default
// again would never clear it.
describe("a playlist's baseline sort", () => {
  const playlistStore = () => {
    const store = createStore();
    store.set(sortByAtom, [SortByOption.Default]);
    return store;
  };

  test("shows no reset while the playlist sits on Default", async () => {
    const result = await renderReset(playlistStore(), SortByOption.Default);
    expect(result.current.hasActiveFilters).toBe(false);
  });

  test("a library baseline still counts Default as a changed sort", async () => {
    const result = await renderReset(playlistStore());
    expect(result.current.hasActiveFilters).toBe(true);
  });

  // Default sends no sort order, so a Descending saved earlier changes nothing
  // there and must not light the reset up.
  test("ignores a saved Descending while the playlist sits on Default", async () => {
    const store = playlistStore();
    store.set(sortOrderAtom, [SortOrderOption.Descending]);
    const result = await renderReset(store, SortByOption.Default);
    expect(result.current.hasActiveFilters).toBe(false);
  });

  test("counts Descending again once the playlist is sorted by name", async () => {
    const store = playlistStore();
    store.set(sortOrderAtom, [SortOrderOption.Descending]);
    const result = await renderReset(store, SortByOption.Default);
    await act(async () => store.set(sortByAtom, [SortByOption.SortName]));
    expect(result.current.hasActiveFilters).toBe(true);
  });

  test("shows the reset once the playlist is sorted by name", async () => {
    const store = playlistStore();
    const result = await renderReset(store, SortByOption.Default);
    await act(async () => store.set(sortByAtom, [SortByOption.SortName]));
    expect(result.current.hasActiveFilters).toBe(true);
  });

  test("a reset returns the playlist to Default and clears the button", async () => {
    const store = playlistStore();
    store.set(sortByAtom, [SortByOption.Runtime]);
    const result = await renderReset(store, SortByOption.Default);
    expect(result.current.hasActiveFilters).toBe(true);

    await act(async () => result.current.resetAllFilters());

    expect(store.get(sortByAtom)).toEqual([SortByOption.Default]);
    expect(result.current.hasActiveFilters).toBe(false);
  });
});

test.each([
  // The list falls back to Name, A to Z: there is nothing on screen to reset.
  [SortByOption.Studio, false],
  [SortByOption.PremiereDate, true],
])("a descending %s sort shows the reset: %s", async (sortBy, shown) => {
  const store = libraryStore();
  store.set(sortByAtom, [sortBy]);
  store.set(sortOrderAtom, [SortOrderOption.Descending]);
  const result = await renderReset(store);

  expect(result.current.hasActiveFilters).toBe(shown);
});
