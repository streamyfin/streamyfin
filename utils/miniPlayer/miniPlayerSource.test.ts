import {
  type MiniPlayerSource,
  type MiniPlayerSourceInput,
  miniPlayerSource,
} from "./miniPlayerSource";

const input = (
  overrides: Partial<MiniPlayerSourceInput>,
): MiniPlayerSourceInput => ({
  hasBook: false,
  hasTrack: false,
  audio: { output: "phone", live: true },
  ...overrides,
});
const onCast = { output: "cast", live: true } as const;
// A cross or a swipe down would stop what a whole room listens to.
const onTv = { onTv: true, showsClose: false, swipeDownStops: false };

const source = (overrides: Partial<MiniPlayerSource>): MiniPlayerSource => ({
  kind: "music",
  secondButton: "next",
  onTv: false,
  showsClose: true,
  swipeDownStops: true,
  ...overrides,
});
const book = { kind: "book", secondButton: "skipBack" } as const;

test.each<[string, Partial<MiniPlayerSourceInput>, MiniPlayerSource | null]>([
  ["nothing loaded shows no bar", {}, null],
  ["a track skips to the next one", { hasTrack: true }, source({})],
  ["a book skips back", { hasBook: true }, source(book)],
  [
    "a book comes before a track, both restored",
    { hasBook: true, hasTrack: true },
    source(book),
  ],
  [
    "a track on a TV says so, and cannot be closed from here",
    { hasTrack: true, audio: onCast },
    source(onTv),
  ],
  [
    "a book on a TV says so, and cannot be closed from here",
    { hasBook: true, audio: onCast },
    source({ ...book, ...onTv }),
  ],
])("%s", (_label, overrides, expected) => {
  expect(miniPlayerSource(input(overrides))).toEqual(expected);
});
