const mockPause = jest.fn(async () => {});
const mockSetVolume = jest.fn(async (_volume: number) => {});
const mockSeekBy = jest.fn(async (_offset: number) => {});
const mockReset = jest.fn(async () => {});
const mockGetActiveTrack = jest.fn(
  async (): Promise<{ id: string; audiobookId?: string } | undefined> =>
    undefined,
);
const mockGetProgress = jest.fn(async () => ({ position: 0 }));
/** What the player was moved to, as `seekTo(s)` or `skip(index,s)`. */
const mockMoves: string[] = [];
const mockGetQueue = jest.fn(
  async (): Promise<{ id: string; audiobookId?: string }[]> => [],
);
const mockGetActiveTrackIndex = jest.fn(
  async (): Promise<number | undefined> => undefined,
);

// Virtual: the package is installed from git without its built entry point,
// which Metro never needs and Jest cannot resolve.
jest.mock(
  "react-native-track-player",
  () => ({
    __esModule: true,
    default: {
      pause: () => mockPause(),
      setVolume: (volume: number) => mockSetVolume(volume),
      seekBy: (offset: number) => mockSeekBy(offset),
      reset: () => mockReset(),
      getActiveTrack: () => mockGetActiveTrack(),
      getProgress: () => mockGetProgress(),
      getQueue: () => mockGetQueue(),
      getActiveTrackIndex: () => mockGetActiveTrackIndex(),
      seekTo: async (seconds: number) => {
        mockMoves.push(`seekTo(${seconds})`);
      },
      skip: async (index: number, seconds: number) => {
        mockMoves.push(`skip(${index},${seconds})`);
      },
    },
  }),
  { virtual: true },
);

import { AUDIOBOOK_SLEEP_MAX_TICK_MS } from "@/constants/Audiobooks";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { bookFromParts } from "@/utils/audiobooks/books";
import { sleepTimerForMinutes } from "@/utils/audiobooks/sleepTimer";
import {
  getLocalProgress,
  loadSession,
  saveSession,
  setLocalProgress,
} from "@/utils/audiobooks/storage";
import {
  cancelSleepTimer,
  getSleepTimer,
  handleAudiobookPlaybackState,
  handleAudiobookProgress,
  handleAudiobookRemoteJump,
  handleAudiobookRemotePause,
  handleAudiobookRemoteSkip,
  handleAudiobookRemoteStop,
  handleAudiobookTrackChanged,
  onSleepTimerExpired,
  resetAudiobookPlaybackForTests,
  setAudiobookRemoteHandlers,
  setSleepChapterEnd,
  setSleepTimer,
} from "./AudiobookPlayback";
import {
  claimAudioOwner,
  getAudioOwner,
  releaseAudioOwner,
} from "./audioOwner";

let now = 1_000_000;

beforeEach(() => {
  resetAudiobookPlaybackForTests();
  jest.clearAllMocks();
  now = 1_000_000;
  jest.spyOn(Date, "now").mockImplementation(() => now);
  claimAudioOwner("audiobook");
});

afterEach(() => {
  jest.restoreAllMocks();
  releaseAudioOwner("audiobook");
});

/** One native progress report, `ms` after the last. */
const tick = (ms: number, event: { position: number; track?: number }) => {
  now += ms;
  handleAudiobookProgress(event);
};

describe("a sleep timer for minutes", () => {
  test("counts down while the book plays and pauses it at the end", async () => {
    const expired = jest.fn();
    onSleepTimerExpired(expired);
    handleAudiobookPlaybackState(true);
    setSleepTimer(sleepTimerForMinutes(1));

    for (let second = 0; second < 59; second++)
      tick(1000, { position: second });
    expect(mockPause).not.toHaveBeenCalled();
    tick(1000, { position: 60 });

    expect(mockPause).toHaveBeenCalledTimes(1);
    expect(expired).toHaveBeenCalledTimes(1);
    expect(getSleepTimer()).toEqual({ mode: "off" });
  });

  test("a pause stops the clock", () => {
    handleAudiobookPlaybackState(true);
    setSleepTimer(sleepTimerForMinutes(1));
    tick(1000, { position: 1 });
    handleAudiobookPlaybackState(false);
    // An hour paused, then playing again.
    now += 60 * 60_000;
    handleAudiobookPlaybackState(true);
    tick(1000, { position: 2 });

    expect(getSleepTimer()).toMatchObject({ remainingMs: 58_000 });
  });

  test("a report that comes late counts for no more than the cap", () => {
    handleAudiobookPlaybackState(true);
    setSleepTimer(sleepTimerForMinutes(10));
    tick(5 * 60_000, { position: 1 });

    expect(getSleepTimer()).toMatchObject({
      remainingMs: 10 * 60_000 - AUDIOBOOK_SLEEP_MAX_TICK_MS,
    });
  });

  test("fades the volume out and puts it back once it paused", async () => {
    handleAudiobookPlaybackState(true);
    setSleepTimer({ mode: "duration", remainingMs: 6000, totalMs: 60_000 });
    tick(1000, { position: 1 });
    expect(mockSetVolume).toHaveBeenLastCalledWith(0.5);

    for (let i = 0; i < 5; i++) tick(1000, { position: 2 + i });
    await Promise.resolve();
    await Promise.resolve();
    expect(mockSetVolume).toHaveBeenLastCalledWith(1);
  });

  test("cancelling puts the volume back at once", () => {
    handleAudiobookPlaybackState(true);
    setSleepTimer({ mode: "duration", remainingMs: 4000, totalMs: 60_000 });
    tick(1000, { position: 1 });
    cancelSleepTimer();

    expect(mockSetVolume).toHaveBeenLastCalledWith(1);
    expect(getSleepTimer()).toEqual({ mode: "off" });
  });

  test("music playing leaves the timer alone", () => {
    claimAudioOwner("music");
    handleAudiobookPlaybackState(true);
    setSleepTimer(sleepTimerForMinutes(1));
    tick(1000, { position: 1 });

    expect(getSleepTimer()).toMatchObject({ remainingMs: 60_000 });
  });
});

describe("a sleep timer for the end of the chapter", () => {
  beforeEach(() => {
    handleAudiobookPlaybackState(true);
    setSleepTimer({ mode: "chapter" });
    setSleepChapterEnd({ nativeIndex: 0, partPosition: 600 });
  });

  test("pauses as the chapter ends", () => {
    tick(1000, { position: 598, track: 0 });
    expect(mockPause).not.toHaveBeenCalled();
    tick(1000, { position: 599.6, track: 0 });
    expect(mockPause).toHaveBeenCalledTimes(1);
  });

  // A chapter that is a whole file ends with the file: the next report is
  // already in the next one.
  test("pauses when the player moved on to the next part", () => {
    handleAudiobookTrackChanged(1);
    expect(mockPause).toHaveBeenCalledTimes(1);
  });

  test("a report from a part before the chapter's waits", () => {
    tick(1000, { position: 900, track: -1 });
    expect(mockPause).not.toHaveBeenCalled();
  });
});

describe("the lock screen's buttons", () => {
  test("jumps go to the player provider while it is mounted", () => {
    const jump = jest.fn();
    setAudiobookRemoteHandlers({
      jump,
      nextChapter: jest.fn(),
      previousChapter: jest.fn(),
      seek: jest.fn(),
    });
    handleAudiobookRemoteJump(-15);

    expect(jump).toHaveBeenCalledWith(-15);
    expect(mockSeekBy).not.toHaveBeenCalled();
  });

  // Android plays on after the app is swiped away, with no React tree.
  test("without the provider a jump moves in the part playing", () => {
    handleAudiobookRemoteJump(30);
    expect(mockSeekBy).toHaveBeenCalledWith(30);
  });

  test("without the provider a pause pauses the player", () => {
    handleAudiobookRemotePause();
    expect(mockPause).toHaveBeenCalledTimes(1);
  });

  // Reported on #2532 by CodeRabbit: the book's timer stayed armed and the
  // player stayed the book's, so a later book was paused by that timer.
  test("without the provider a stop lets go of the book and its timer", async () => {
    setSleepTimer(sleepTimerForMinutes(15));

    await handleAudiobookRemoteStop();

    expect(mockReset).toHaveBeenCalledTimes(1);
    expect(getSleepTimer().mode).toBe("off");
    expect(getAudioOwner()).toBe(null);
  });

  // Reported by the Android bench of #2532 (K1): a book played on with the
  // app swiped away, then stopped from a key, came back where the app had
  // last saved it, minutes before, and the server never heard the stop.
  test("without the provider a stop keeps where the player stopped", async () => {
    const book = bookFromParts(
      ["p1", "p2"].map((id) => ({
        Id: id,
        Name: id,
        RunTimeTicks: 3_600 * JELLYFIN_TICKS_PER_SECOND,
      })),
    );
    saveSession({
      account: "a",
      book,
      partIndex: 1,
      partPosition: 100,
      queue: [],
    });
    setLocalProgress("a", {
      bookId: book.id,
      partIndex: 1,
      partPosition: 100,
      updatedAt: 1,
      told: { partIndex: 1, partPosition: 100 },
    });
    mockGetActiveTrack.mockResolvedValueOnce({
      id: "p2",
      audiobookId: book.id,
    });
    mockGetProgress.mockResolvedValueOnce({ position: 220 });

    await handleAudiobookRemoteStop();

    expect(loadSession()).toMatchObject({ partIndex: 1, partPosition: 220 });
    expect(getLocalProgress("a", book.id)).toMatchObject({
      partIndex: 1,
      partPosition: 220,
      updatedAt: now,
      told: { partIndex: 1, partPosition: 100 },
      pendingSyncItemId: "p2",
    });
    expect(mockReset).toHaveBeenCalledTimes(1);
  });

  test("next and previous move by chapter", () => {
    const nextChapter = jest.fn();
    const previousChapter = jest.fn();
    setAudiobookRemoteHandlers({
      jump: jest.fn(),
      nextChapter,
      previousChapter,
      seek: jest.fn(),
    });
    handleAudiobookRemoteSkip("next");
    handleAudiobookRemoteSkip("previous");

    expect(nextChapter).toHaveBeenCalledTimes(1);
    expect(previousChapter).toHaveBeenCalledTimes(1);
  });

  // CodeRabbit on #2532: Android's notification shows next and previous for
  // a book (A1), which did nothing once the app was swiped away.
  describe("without the provider, next and previous move by chapter", () => {
    // Two chapters in the first part, the second part one of its own.
    const book = bookFromParts([
      {
        Id: "p1",
        Name: "p1",
        RunTimeTicks: 3_600 * JELLYFIN_TICKS_PER_SECOND,
        Chapters: [
          { Name: "A", StartPositionTicks: 0 },
          { Name: "B", StartPositionTicks: 1_800 * JELLYFIN_TICKS_PER_SECOND },
        ],
      },
      { Id: "p2", Name: "p2", RunTimeTicks: 3_600 * JELLYFIN_TICKS_PER_SECOND },
    ]);

    /** The book's session, and the native player holding `held` at `position`. */
    const holdNative = (
      held: readonly string[],
      index: number,
      position: number,
    ) => {
      saveSession({
        account: "a",
        book,
        partIndex: 0,
        partPosition: 0,
        queue: [],
      });
      mockMoves.length = 0;
      mockGetQueue.mockResolvedValue(
        held.map((id) => ({ id, audiobookId: book.id })),
      );
      mockGetActiveTrackIndex.mockResolvedValue(index);
      mockGetProgress.mockResolvedValue({ position });
    };

    // An end of chapter timer waits for the chapter moved to, as it does
    // with the provider: left on the chapter before, next ran it out at once.
    test.each([
      // From chapter A, which ends at 1800, and from B, which ends with p1.
      ["within the part", 600, 1800, { track: 0, position: 1801 }],
      ["to the part after", 2000, 3600, { track: 1, position: 1 }],
    ] as const)(
      "an end of chapter timer moves with next %s",
      async (_label, position, endBefore, stillPlaying) => {
        holdNative(["p1", "p2"], 0, position);
        handleAudiobookPlaybackState(true);
        setSleepTimer({ mode: "chapter" });
        setSleepChapterEnd({ nativeIndex: 0, partPosition: endBefore });

        await handleAudiobookRemoteSkip("next");
        tick(1000, stillPlaying);

        expect(mockPause).not.toHaveBeenCalled();
      },
    );

    test("an end of chapter timer ends with the chapter moved to", async () => {
      holdNative(["p1", "p2"], 0, 1801);
      handleAudiobookPlaybackState(true);
      setSleepTimer({ mode: "chapter" });
      setSleepChapterEnd({ nativeIndex: 0, partPosition: 3600 });

      await handleAudiobookRemoteSkip("previous");
      tick(1000, { track: 0, position: 1800 });

      expect(mockPause).toHaveBeenCalledTimes(1);
    });

    test("an end of chapter timer stays where it was without a move", async () => {
      holdNative(["p2"], 0, 1);
      handleAudiobookPlaybackState(true);
      setSleepTimer({ mode: "chapter" });
      setSleepChapterEnd({ nativeIndex: 0, partPosition: 3600 });

      await handleAudiobookRemoteSkip("previous");
      tick(1000, { track: 0, position: 3600 });

      expect(mockPause).toHaveBeenCalledTimes(1);
    });

    test.each([
      ["within the part", ["p1", "p2"], 0, 600, "next", ["seekTo(1800)"]],
      ["to the part after", ["p1", "p2"], 0, 2000, "next", ["skip(1,0)"]],
      [
        "to the chapter's start",
        ["p1", "p2"],
        0,
        2000,
        "previous",
        ["seekTo(1800)"],
      ],
      [
        "to the chapter before",
        ["p1", "p2"],
        0,
        1801,
        "previous",
        ["seekTo(0)"],
      ],
      [
        "not to a part the player no longer holds",
        ["p2"],
        0,
        1,
        "previous",
        [],
      ],
    ] as const)(
      "%s",
      async (_label, held, index, position, direction, moves) => {
        holdNative(held, index, position);

        await handleAudiobookRemoteSkip(direction);

        expect(mockMoves).toEqual(moves);
      },
    );
  });
});
