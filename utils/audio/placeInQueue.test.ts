import { placeInQueue } from "./placeInQueue";

const queue = ["a", "b", "a", "c"];

test.each([
  ["the place it is thought at", "a", 2, 2],
  ["the next copy after it", "a", 1, 2],
  ["the last copy before it when none follows", "a", 3, 2],
  ["the first when nothing played yet", "a", -1, 0],
  ["nowhere for another item", "z", 0, -1],
])("an item is at %s", (_name, id, near, expected) => {
  expect(placeInQueue(queue, id, near)).toBe(expected);
});

test("nothing is nowhere", () => {
  expect(placeInQueue([null, undefined], null, 0)).toBe(-1);
});
