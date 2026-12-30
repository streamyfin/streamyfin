import { SortByOption, SortOrderOption } from "@/utils/atoms/filters";
import { sortOptionsFor } from "./librarySortOptions";
import { defaultSortFor, resolveSort, resolveSortKey } from "./sortOption";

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
