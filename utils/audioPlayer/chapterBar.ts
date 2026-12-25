import type { TFunction } from "i18next";
import type { AudiobookChapter } from "@/utils/audiobooks/books";
import { formatTimeLeft } from "@/utils/audiobooks/format";

/** The bar of a book: the chapter playing, or the whole book when there is none. */
export interface ChapterBar {
  /** Where the bar starts, in the book. */
  startSec: number;
  /** In the bar. */
  positionSec: number;
  /** The bar's length. */
  durationSec: number;
}

const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);

/**
 * The index comes from the book's player, never worked out again here: it
 * gives a seek a little tolerance, and never names a chapter of a file that
 * has not started.
 */
export const chapterBar = (
  chapters: AudiobookChapter[],
  chapterIndex: number,
  bookPositionSec: number,
  bookDurationSec: number,
): ChapterBar => {
  const chapter = chapters[chapterIndex];
  const startSec = chapter?.start ?? 0;
  const durationSec = Math.max((chapter?.end ?? bookDurationSec) - startSec, 0);
  return {
    startSec,
    positionSec: clamp(bookPositionSec - startSec, durationSec),
    durationSec,
  };
};

/** Where a place on the bar is in the book. */
export const bookPositionOf = (
  bar: ChapterBar,
  barPositionSec: number,
): number => bar.startSec + clamp(barPositionSec, bar.durationSec);

/** "1 h 15 min left · 44%", counted at the speed played, or that the book is finished. */
export const bookNote = ({
  bookPositionSec,
  bookDurationSec,
  rate,
  finished,
  t,
}: {
  bookPositionSec: number;
  bookDurationSec: number;
  rate: number;
  finished: boolean;
  t: TFunction;
}): string => {
  if (finished) return t("audiobooks.finished");
  const leftSec = Math.max(bookDurationSec - bookPositionSec, 0);
  const percent =
    bookDurationSec > 0
      ? Math.round((bookPositionSec / bookDurationSec) * 100)
      : 0;
  return t("audiobooks.book_left_percent", {
    left: formatTimeLeft(leftSec / (rate > 0 ? rate : 1), t),
    percent,
  });
};
