import {
  filterSummary,
  toggled,
  tvLibrarySheetPlacement,
} from "./librarySheet";

const labels = { all: "All", count: (count: number) => `${count} selected` };
const option = (label: string, selected: boolean) => ({
  label,
  value: label,
  selected,
});

describe("tvLibrarySheetPlacement", () => {
  test("a sheet is at the bottom on Apple TV and on the right on Android TV", () => {
    expect(tvLibrarySheetPlacement("ios")).toBe("bottom");
    expect(tvLibrarySheetPlacement("android")).toBe("right");
  });
});

test("a press adds a value to the picks, and the next one takes it out", () => {
  const picks = toggled(["Drama"], "Comedy");

  expect(picks).toEqual(["Drama", "Comedy"]);
  expect(toggled(picks, "Drama")).toEqual(["Comedy"]);
});

describe("filterSummary", () => {
  test("nothing picked reads as all", () => {
    expect(filterSummary([option("Drama", false)], labels)).toBe("All");
    expect(filterSummary([], labels)).toBe("All");
  });

  test("one pick is named", () => {
    expect(
      filterSummary(
        [option("Drama", false), option("Japanese (jpn)", true)],
        labels,
      ),
    ).toBe("Japanese (jpn)");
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
