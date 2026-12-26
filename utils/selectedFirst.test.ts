import { selectedFirst, withSelected } from "./selectedFirst";

test("moves the selected entries up and keeps both halves in order", () => {
  const selected = new Set(["Drama", "Action", "War"]);

  expect(
    selectedFirst(["Action", "Comedy", "Drama", "Horror", "War"], (entry) =>
      selected.has(entry),
    ),
  ).toEqual(["Action", "Drama", "War", "Comedy", "Horror"]);
});

test.each([
  ["nothing", false],
  ["everything", true],
])("leaves the order alone with %s selected", (_, all) => {
  const entries = ["b", "a", "c"];

  expect(selectedFirst(entries, () => all)).toEqual(["b", "a", "c"]);
  expect(entries).toEqual(["b", "a", "c"]);
});

// A saved pick the server stopped listing (a title re-rated or deleted, or on
// Jellyfin 12 a rating the account's parental limit hides) still filters the
// grid, so it has to stay on screen to be taken back.
test("keeps a saved pick the library no longer reports", () => {
  expect(withSelected(["PG", "PG-13"], ["R", "PG"])).toEqual([
    "PG",
    "PG-13",
    "R",
  ]);
});

test("offers the library's own options when every pick is listed", () => {
  const options = ["PG", "PG-13"];

  expect(withSelected(options, ["PG"])).toBe(options);
  expect(withSelected([], ["R"])).toEqual(["R"]);
});
