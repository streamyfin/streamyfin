import type {
  MediaSourceInfo,
  PlayMethod,
} from "@jellyfin/sdk/lib/generated-client/models";
import { createContext, useContext } from "react";
import { DEFAULT_AUDIOBOOK_PLAYBACK_RATE } from "@/constants/Audiobooks";
import type { Audiobook, AudiobookChapter } from "@/utils/audiobooks/books";
import {
  SLEEP_TIMER_OFF,
  type SleepTimer,
} from "@/utils/audiobooks/sleepTimer";
import type { AudiobookBookmark } from "@/utils/audiobooks/storage";

/**
 * What the book screens read, whichever player is behind it: the old one or
 * the audio session (`SessionAudiobookPlayerProvider`).
 */
export interface AudiobookPlayerState {
  book: Audiobook | null;
  chapters: AudiobookChapter[];
  /** The part playing. */
  partIndex: number;
  isPlaying: boolean;
  /** A book is being loaded into the native player. */
  isLoading: boolean;
  /** The native player is waiting for data. */
  isBuffering: boolean;
  /**
   * The book is in the native player. A book restored after a restart is
   * only on screen until play loads it.
   */
  isLive: boolean;
  /** The loaded book is finished: played to its end, or marked. */
  isFinished: boolean;
  /** Books to play after this one, in order. */
  queue: Audiobook[];
  rate: number;
  /** The book's sleep timer; null where the player has none (a TV without it). */
  sleepTimer: SleepTimer | null;
  /** Bumped when a book's saved progress changed, for lists that show it. */
  progressRevision: number;
  /** Bumped when bookmarks changed. */
  bookmarksRevision: number;
  /** How the part playing is played, once it is loaded. */
  partMedia: PartMedia | null;
}

/** How a part plays: the file as the server described it, and the method. */
export interface PartMedia {
  /** Null for a file on the device, which needs no server to describe it. */
  mediaSource: MediaSourceInfo | null;
  method: PlayMethod;
}

export interface AudiobookProgressState {
  /** Seconds into the book. */
  position: number;
  /** The book's length in seconds. */
  duration: number;
  chapterIndex: number;
}

export interface PlayBookOptions {
  /** Seconds into the book; the resume point when left out. */
  position?: number;
  /** Start from the beginning even when there is a resume point. */
  fromStart?: boolean;
}

export interface AudiobookPlayerContextType extends AudiobookPlayerState {
  playBook: (book: Audiobook, options?: PlayBookOptions) => Promise<void>;
  play: () => Promise<void>;
  pause: () => Promise<void>;
  togglePlayPause: () => Promise<void>;
  /** Seconds into the book. */
  seekTo: (position: number) => Promise<void>;
  skipBy: (seconds: number) => Promise<void>;
  skipBackward: () => Promise<void>;
  skipForward: () => Promise<void>;
  nextChapter: () => Promise<void>;
  previousChapter: () => Promise<void>;
  jumpToChapter: (index: number) => Promise<void>;
  setRate: (rate: number) => Promise<void>;
  /** The speeds the output can play; null when it plays one speed only (the control is hidden). */
  rateRange?: { min: number; max: number } | null;
  setSleepTimer: (timer: SleepTimer) => void;
  stop: () => Promise<void>;

  addToQueue: (book: Audiobook) => void;
  playNext: (book: Audiobook) => void;
  removeFromQueue: (index: number) => void;
  moveInQueue: (from: number, to: number) => void;
  clearQueue: () => void;
  playFromQueue: (index: number) => void;

  markFinished: (book: Audiobook) => Promise<void>;
  markUnfinished: (book: Audiobook) => Promise<void>;

  addBookmark: (position?: number) => AudiobookBookmark | null;
  removeBookmark: (bookId: string, bookmarkId: string) => void;
  getBookmarks: (bookId: string) => AudiobookBookmark[];
}

export const initialState: AudiobookPlayerState = {
  book: null,
  chapters: [],
  partIndex: 0,
  isPlaying: false,
  isLoading: false,
  isBuffering: false,
  isLive: false,
  isFinished: false,
  queue: [],
  rate: DEFAULT_AUDIOBOOK_PLAYBACK_RATE,
  sleepTimer: SLEEP_TIMER_OFF,
  progressRevision: 0,
  bookmarksRevision: 0,
  partMedia: null,
};

export const initialProgress: AudiobookProgressState = {
  position: 0,
  duration: 0,
  chapterIndex: -1,
};

export const AudiobookPlayerContext = createContext<
  AudiobookPlayerContextType | undefined
>(undefined);
export const AudiobookProgressContext =
  createContext<AudiobookProgressState>(initialProgress);

export const useAudiobookPlayer = () => {
  const context = useContext(AudiobookPlayerContext);
  if (!context) {
    throw new Error(
      "useAudiobookPlayer must be used within AudiobookPlayerProvider",
    );
  }
  return context;
};

/**
 * The position, which changes every second while a book plays. Apart from
 * the player state so a list of books does not draw again each second.
 */
export const useAudiobookProgress = () => useContext(AudiobookProgressContext);
