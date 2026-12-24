import { pausedQuery, readPaused } from "./pausedParam";

test("a paused film carries its pause into the reload", () => {
  expect(readPaused(pausedQuery(true))).toBe(true);
});

test("a film that plays adds nothing to its route", () => {
  expect(pausedQuery(false)).toEqual({});
});

test.each([undefined, "", "false", "1"])(
  "a route saying %p plays",
  (paused) => {
    expect(readPaused({ paused })).toBe(false);
  },
);
