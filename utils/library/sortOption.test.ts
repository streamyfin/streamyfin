import { SortByOption, SortOrderOption } from "@/utils/atoms/filters";
import { sortOptionsFor } from "./librarySortOptions";
import {
  defaultSortFor,
  resolveSort,
  resolveSortKey,
  shouldSelectPlaylistDefault,
} from "./sortOption";

// settings.ts drags in the provider stack; only the sort constants are used.

describe("resolveSortKey", () => {
  test("keeps a key the shown list offers", () => {
    expect(
      resolveSortKey(SortByOption.PremiereDate, sortOptionsFor(undefined)),
    ).toBe(SortByOption.PremiereDate);
  });

  // The shared sort atom can hold the episode date when another library opens,
  // and a list without it has no label for it (an empty chip on TV).
  test("falls back to Name for a key carried over from a Shows library", () => {
    expect(
      resolveSortKey(
        SortByOption.DateLastContentAdded,
        sortOptionsFor("boxsets"),
      ),
    ).toBe(SortByOption.SortName);
  });

  test("keeps that key when the collection is itself a Shows view", () => {
    expect(
      resolveSortKey(
        SortByOption.DateLastContentAdded,
        sortOptionsFor("tvshows"),
      ),
    ).toBe(SortByOption.DateLastContentAdded);
  });

  test("falls back to Name when nothing is selected", () => {
    expect(resolveSortKey(undefined, sortOptionsFor("movies"))).toBe(
      SortByOption.SortName,
    );
  });
});

describe("defaultSortFor", () => {
  test("a playlist opens in its own order, any other library by name", () => {
    expect(defaultSortFor(true)).toBe(SortByOption.Default);
    expect(defaultSortFor(false)).toBe(SortByOption.SortName);
  });
});

describe("shouldSelectPlaylistDefault", () => {
  const pristine = {
    isPlaylist: true,
    urlSortBy: undefined,
    savedSort: null,
    owner: "playlist-1",
    libraryId: "playlist-1",
    current: SortByOption.SortName,
  };

  test("selects Default on a pristine playlist the screen owns", () => {
    expect(shouldSelectPlaylistDefault(pristine)).toBe(true);
  });

  // The playlist's metadata can arrive after the user moved on: the shared
  // sort then belongs to the library on screen, and must not be touched.
  test("leaves the shared sort alone once another library owns it", () => {
    expect(
      shouldSelectPlaylistDefault({ ...pristine, owner: "movies-library" }),
    ).toBe(false);
    expect(shouldSelectPlaylistDefault({ ...pristine, owner: null })).toBe(
      false,
    );
  });

  // The page rejects a sort in the link that is not one of ours and opens on
  // Name, so such a link must not stop the playlist from moving to Default.
  test("ignores a sort in the link that is not a sort", () => {
    expect(
      shouldSelectPlaylistDefault({ ...pristine, urlSortBy: "not-a-sort" }),
    ).toBe(true);
  });

  test.each([
    ["is not a playlist", { isPlaylist: false }],
    ["has a sort in its link", { urlSortBy: SortByOption.DateCreated }],
    ["has a saved sort", { savedSort: SortByOption.SortName }],
    ["already sorts by something else", { current: SortByOption.Runtime }],
  ])("does nothing when the page %s", (_name, change) => {
    expect(shouldSelectPlaylistDefault({ ...pristine, ...change })).toBe(false);
  });
});

describe("resolveSort", () => {
  const options = sortOptionsFor("movies");

  test("keeps a sort the list offers, with its order", () => {
    const selection = {
      sortBy: [SortByOption.PremiereDate],
      sortOrder: [SortOrderOption.Descending],
    };
    // The same object: the library screen keys its memos on it.
    expect(resolveSort(selection, options)).toBe(selection);
  });

  test("lists by name from A to Z in place of one it does not", () => {
    expect(
      resolveSort(
        {
          sortBy: [SortByOption.Studio],
          sortOrder: [SortOrderOption.Descending],
          genres: ["Drama"],
        },
        options,
      ),
    ).toEqual({
      sortBy: ["SortName"],
      sortOrder: ["Ascending"],
      genres: ["Drama"],
    });
  });
});
