import { libraryGridColumns } from "./libraryGridColumns";

describe("libraryGridColumns", () => {
  test.each([
    ["a narrow window", 280, 2],
    ["a phone held upright", 390, 2],
    ["a small tablet upright", 744, 3],
    ["a phone turned to landscape", 844, 4],
    ["a tablet turned to landscape", 1194, 5],
  ])("gives %s (%i wide) %i columns", (_, width, columns) => {
    expect(libraryGridColumns(width)).toBe(columns);
  });
});
