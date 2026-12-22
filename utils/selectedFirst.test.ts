import { selectedFirst } from "./selectedFirst";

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
