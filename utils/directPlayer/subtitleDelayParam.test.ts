import { readSubtitleDelay, subtitleDelayQuery } from "./subtitleDelayParam";

test.each([
  ["-0.5", -0.5],
  ["2", 2],
  ["", 0],
  [undefined, 0],
  ["abc", 0],
  ["Infinity", 0],
])("reads the delay %p from the route as %p seconds", (param, seconds) => {
  expect(readSubtitleDelay({ subtitleDelay: param })).toBe(seconds);
});

// A reload with no delay keeps the route it always had.
test("adds nothing to the route at no delay", () => {
  expect(subtitleDelayQuery(0)).toEqual({});
  expect(subtitleDelayQuery(-0.25)).toEqual({ subtitleDelay: "-0.25" });
});
