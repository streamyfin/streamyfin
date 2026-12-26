import type { TFunction } from "i18next";
import type { AudiobookChapter } from "@/utils/audiobooks/books";
import { bookNote, bookPositionOf, chapterBar } from "./chapterBar";

/** The key and its values, so a case reads both. */
const t = ((key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key) as unknown as TFunction;

const BOOK_SEC = 1_800;
const chapters: AudiobookChapter[] = [
  { title: "One", start: 0, end: 600, partIndex: 0 },
  { title: "Two", start: 600, end: 1_500, partIndex: 0 },
  { title: "Three", start: 1_500, end: BOOK_SEC, partIndex: 1 },
];

const second = { startSec: 600, durationSec: 900 };

describe("chapterBar", () => {
  it.each([
    ["in the second chapter", 1, 1_047, { ...second, positionSec: 447 }],
    ["at its start", 1, 600, { ...second, positionSec: 0 }],
    ["a hair before it", 1, 599.9, { ...second, positionSec: 0 }],
    ["past its end", 1, 1_600, { ...second, positionSec: 900 }],
    [
      "at the end of the first",
      0,
      600,
      { startSec: 0, positionSec: 600, durationSec: 600 },
    ],
    [
      "in no chapter",
      -1,
      1_047,
      { startSec: 0, positionSec: 1_047, durationSec: BOOK_SEC },
    ],
  ])("%s", (_, index, position, expected) => {
    expect(chapterBar(chapters, index, position, BOOK_SEC)).toEqual(expected);
  });

  it("is the whole book when it has no chapter", () => {
    expect(chapterBar([], -1, 1_047, BOOK_SEC)).toEqual({
      startSec: 0,
      positionSec: 1_047,
      durationSec: BOOK_SEC,
    });
    expect(chapterBar([], -1, 0, 0)).toEqual({
      startSec: 0,
      positionSec: 0,
      durationSec: 0,
    });
  });
});

describe("bookPositionOf", () => {
  const bar = { ...second, positionSec: 447 };

  it.each([
    [447, 1_047],
    [0, 600],
    [900, 1_500],
    [-5, 600],
    [999, 1_500],
  ])("%d on the bar is %d in the book", (onTheBar, inTheBook) => {
    expect(bookPositionOf(bar, onTheBar)).toBe(inTheBook);
  });

  it.each([
    [1, 1_047, 1_047],
    [1, 599.9, 600],
    [0, 600, 600],
    [1, 1_600, 1_500],
    [-1, 1_047, 1_047],
  ])("chapter %d, %d there and back is %d", (index, position, back) => {
    const there = chapterBar(chapters, index, position, BOOK_SEC);

    expect(bookPositionOf(there, there.positionSec)).toBe(back);
  });
});

describe("bookNote", () => {
  const playing = {
    bookPositionSec: 1_047,
    bookDurationSec: BOOK_SEC,
    rate: 1,
    finished: false,
    t,
  };
  const left = (minutes: number, percent: number) =>
    `audiobooks.book_left_percent ${JSON.stringify({
      left: `audiobooks.time_left_minutes ${JSON.stringify({ minutes })}`,
      percent,
    })}`;

  it.each([
    ["says what is left of the book", {}, left(13, 58)],
    ["counts it at the speed played", { rate: 1.5 }, left(8, 58)],
    ["reads a speed of 0 as 1", { rate: 0 }, left(13, 58)],
    ["reads a speed that is none as 1", { rate: Number.NaN }, left(13, 58)],
    ["is at 0 % of a book of no length", { bookDurationSec: 0 }, left(1, 0)],
    ["says a finished book is", { finished: true }, "audiobooks.finished"],
  ])("%s", (_, change, expected) => {
    expect(bookNote({ ...playing, ...change })).toBe(expected);
  });
});
