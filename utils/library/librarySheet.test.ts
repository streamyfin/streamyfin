import {
  ALL_OPTION,
  filterSummary,
  leadsFilterList,
  MATCH_ALL_OPTION,
  tvLibrarySheetPlacement,
} from "./librarySheet";

const labels = { all: "All", count: (count: number) => `${count} selected` };
const option = (label: string, selected: boolean, value = label) => ({
  label,
  value,
  selected,
});

describe("tvLibrarySheetPlacement", () => {
  test("a sheet is at the bottom on Apple TV and on the right on Android TV", () => {
    expect(tvLibrarySheetPlacement("ios")).toBe("bottom");
    expect(tvLibrarySheetPlacement("android")).toBe("right");
  });
});

describe("leadsFilterList", () => {
  test("all and the picks lead a filter's list", () => {
    expect(leadsFilterList(option("All", false, ALL_OPTION))).toBe(true);
    expect(
      leadsFilterList(option("Match all", false, MATCH_ALL_OPTION)),
    ).toBe(true);
    expect(leadsFilterList(option("Drama", true))).toBe(true);
    expect(leadsFilterList(option("Comedy", false))).toBe(false);
  });
});

describe("filterSummary", () => {
  test("nothing picked reads as all", () => {
    expect(
      filterSummary(
        [option("All", true, ALL_OPTION), option("Drama", false)],
        labels,
      ),
    ).toBe("All");
    expect(filterSummary([], labels)).toBe("All");
  });

  test("one pick is named", () => {
    expect(
      filterSummary(
        [option("All", false, ALL_OPTION), option("Japanese (jpn)", true)],
        labels,
      ),
    ).toBe("Japanese (jpn)");
  });

  // It says how the picks combine, it is not one of them.
  test("match all is no pick", () => {
    const matchAll = option("Match all", true, MATCH_ALL_OPTION);

    expect(filterSummary([matchAll, option("Drama", false)], labels)).toBe(
      "All",
    );
    expect(filterSummary([matchAll, option("Drama", true)], labels)).toBe(
      "Drama",
    );
  });

  test("several picks are counted", () => {
    expect(
      filterSummary(
        [option("Drama", true), option("Comedy", true), option("War", false)],
        labels,
      ),
    ).toBe("2 selected");
  });
});
