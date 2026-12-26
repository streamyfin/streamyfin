import {
  type AudiobookPlayerContextType,
  initialState,
} from "@/providers/audiobooks/AudiobookPlayerContext";
import type { Audiobook, AudiobookChapter } from "@/utils/audiobooks/books";
import type { AudiobookBookmark } from "@/utils/audiobooks/storage";

/** The book the native audio probes play too: twelve chapters of ten minutes, two authors. */
export const CHAPTER_SEC = 600;
export const BOOK_SEC = 12 * CHAPTER_SEC;

export const makeAudiobook = (
  id: string,
  overrides: Partial<Audiobook> = {},
): Audiobook => ({
  id,
  title: `Book ${id}`,
  authors: ["A", "B"],
  narrators: [],
  imageItemId: `cover-${id}`,
  folderId: null,
  parts: [{ Id: id }],
  ...overrides,
});

/** "Chapter A" first. */
export const tenMinuteChapters = (count = 12): AudiobookChapter[] =>
  Array.from({ length: count }, (_, index) => ({
    title: `Chapter ${String.fromCharCode(65 + index)}`,
    start: index * CHAPTER_SEC,
    end: (index + 1) * CHAPTER_SEC,
    partIndex: 0,
  }));

/** Where `position` is in the book above. */
export const placeAt = (position: number) => ({
  position,
  duration: BOOK_SEC,
  chapterIndex: Math.floor(position / CHAPTER_SEC),
});

export const makeBookmark = (
  id: string,
  position: number,
): AudiobookBookmark => ({ id, position, createdAt: 0 });

const COMMANDS = [
  "playBook",
  "play",
  "pause",
  "togglePlayPause",
  "seekTo",
  "skipBy",
  "skipBackward",
  "skipForward",
  "nextChapter",
  "previousChapter",
  "jumpToChapter",
  "setRate",
  "setSleepTimer",
  "stop",
  "addToQueue",
  "playNext",
  "removeFromQueue",
  "moveInQueue",
  "clearQueue",
  "playFromQueue",
  "markFinished",
  "markUnfinished",
  "addBookmark",
  "removeBookmark",
  "getBookmarks",
] as const satisfies readonly (keyof AudiobookPlayerContextType)[];

/** The books' player, holding nothing until a spec gives it a book; its commands are recorded. */
export const makeAudiobookPlayer = (
  overrides: Partial<AudiobookPlayerContextType> = {},
) =>
  ({
    ...initialState,
    rateRange: { min: 0.5, max: 3 },
    ...Object.fromEntries(COMMANDS.map((name) => [name, jest.fn()])),
    ...overrides,
  }) as AudiobookPlayerContextType;
