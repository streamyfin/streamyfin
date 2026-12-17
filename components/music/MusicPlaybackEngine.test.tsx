import { act, render } from "@testing-library/react-native";
import {
  NO_REMOTE_TARGET,
  type RemoteTargetState,
} from "@/modules/mpv-player/src/cast/Cast.types";
import { audioStorageEvents } from "@/providers/AudioStorage";
import { claimAudioOwner, releaseAudioOwner } from "@/services/audioOwner";
import { writeErrorLog } from "@/utils/log";
import { editNativeQueue } from "@/utils/music/nativeQueue";
import { MusicPlaybackEngine } from "./MusicPlaybackEngine";

const mockContext = {
  isPlayerReady: false,
  setProgress: (_progress: number): void => undefined,
  setDuration: () => undefined,
  setIsPlaying: () => undefined,
  reportProgress: (): void => undefined,
  onTrackEnd: () => undefined,
  syncFromTrackPlayer: () => undefined,
  triggerLookahead: () => undefined,
};

const mockHooks = {
  useProgress: jest.fn(() => ({ position: 0, duration: 0 })),
  usePlaybackState: jest.fn((): { state: string | undefined } => ({
    state: "none",
  })),
  usePlayWhenReady: jest.fn((): boolean | undefined => false),
  useActiveTrack: jest.fn(
    (): { id: string; audiobookId?: string } | undefined => undefined,
  ),
  subscribed: [] as string[],
  handlers: new Map<string, (event: unknown) => Promise<void>>(),
  playWhenReady: true,
  getPlayWhenReady: jest.fn(
    async (): Promise<boolean> => mockHooks.playWhenReady,
  ),
  // As the native player: play() also asks it to play, retry() only reloads.
  play: jest.fn(async () => {
    mockHooks.playWhenReady = true;
  }),
  retry: jest.fn(async () => undefined),
};

interface NativeTrack {
  id: string;
  url: string;
  audiobookId?: string;
}

/** The native queue, and what changed it or drove the player. */
const mockNative = {
  queue: [] as NativeTrack[],
  activeIndex: 0,
  calls: [] as string[],
  /** Runs once a read has answered, before the caller sees the answer. */
  afterRead: undefined as (() => void) | undefined,
};
const mockCached = new Map<string, string>();

const mockRead = async <T,>(answer: T): Promise<T> => {
  mockNative.afterRead?.();
  return answer;
};

jest.mock(
  "react-native-track-player",
  () => ({
    __esModule: true,
    Event: {
      PlaybackActiveTrackChanged: "playback-active-track-changed",
      PlaybackError: "playback-error",
    },
    State: { Playing: "playing" },
    useProgress: (...args: unknown[]) =>
      (mockHooks.useProgress as (...a: unknown[]) => unknown)(...args),
    usePlaybackState: () => mockHooks.usePlaybackState(),
    // As the library derives it (src/hooks/useIsPlaying.ts): playing while the
    // player wants to play, unless it ended, failed or holds nothing; unknown
    // until both are known.
    useIsPlaying: () => {
      const { state } = mockHooks.usePlaybackState();
      const playWhenReady = mockHooks.usePlayWhenReady();
      if (state === undefined || playWhenReady === undefined) {
        return { playing: undefined };
      }
      return {
        playing: playWhenReady && !["error", "ended", "none"].includes(state),
      };
    },
    useActiveTrack: () => mockHooks.useActiveTrack(),
    default: {
      addEventListener: (
        event: string,
        handler: (event: unknown) => Promise<void>,
      ) => {
        mockHooks.subscribed.push(event);
        mockHooks.handlers.set(event, handler);
        return { remove: () => undefined };
      },
      getQueue: () => mockRead([...mockNative.queue]),
      getActiveTrackIndex: () => mockRead(mockNative.activeIndex),
      getActiveTrack: () => mockRead(mockNative.queue[mockNative.activeIndex]),
      getPlayWhenReady: () => mockHooks.getPlayWhenReady(),
      remove: async (index: number) => {
        mockNative.calls.push("remove");
        mockNative.queue.splice(index, 1);
      },
      add: async (track: NativeTrack, index: number) => {
        mockNative.calls.push("add");
        mockNative.queue.splice(index, 0, track);
      },
      skip: async () => {
        mockNative.calls.push("skip");
      },
      play: async () => {
        mockNative.calls.push("play");
        await mockHooks.play();
      },
      retry: () => mockHooks.retry(),
      skipToNext: async () => {
        mockNative.calls.push("skipToNext");
      },
      stop: async () => {
        mockNative.calls.push("stop");
      },
    },
  }),
  { virtual: true },
);
jest.mock("@/providers/AudioStorage", () => {
  const { EventEmitter } = jest.requireActual("eventemitter3");
  return {
    audioStorageEvents: new EventEmitter(),
    deleteTrack: async () => {
      mockNative.calls.push("deleteTrack");
    },
    getLocalPath: (id: string) => mockCached.get(id) ?? null,
  };
});
jest.mock("@/providers/MusicPlayerProvider", () => ({
  useMusicPlayer: () => mockContext,
}));
// Where playback goes, as the native module holds it.
let mockTarget: RemoteTargetState = NO_REMOTE_TARGET;
jest.mock("@/modules/mpv-player/src/cast", () => ({
  ...jest.requireActual("@/modules/mpv-player/src/cast"),
  remoteTarget: () => mockTarget,
}));

beforeEach(() => {
  mockTarget = NO_REMOTE_TARGET;
  mockContext.isPlayerReady = false;
  mockContext.setIsPlaying = () => undefined;
  mockContext.setProgress = () => undefined;
  mockContext.reportProgress = () => undefined;
  // Reset, not cleared: a return value set by one test stays for the next.
  mockHooks.useProgress.mockReset();
  mockHooks.useProgress.mockReturnValue({ position: 0, duration: 0 });
  mockHooks.usePlaybackState.mockReset();
  mockHooks.usePlaybackState.mockReturnValue({ state: "none" });
  mockHooks.usePlayWhenReady.mockReset();
  mockHooks.usePlayWhenReady.mockReturnValue(false);
  mockHooks.useActiveTrack.mockReset();
  mockHooks.useActiveTrack.mockImplementation(() => undefined);
  mockHooks.subscribed = [];
  mockHooks.handlers.clear();
  mockHooks.playWhenReady = true;
  mockNative.queue = [];
  mockNative.activeIndex = 0;
  mockNative.calls = [];
  mockNative.afterRead = undefined;
  mockCached.clear();
});

describe("MusicPlaybackEngine", () => {
  // The hooks read the native state once on mount and swallow the rejection
  // when there is no player, so mounting them early leaves a player that was
  // reattached later showing as paused.
  test("polls the native player only once it is ready", async () => {
    const screen = await render(<MusicPlaybackEngine />);

    expect(mockHooks.useProgress).not.toHaveBeenCalled();
    expect(mockHooks.usePlaybackState).not.toHaveBeenCalled();
    expect(mockHooks.useActiveTrack).not.toHaveBeenCalled();

    mockContext.isPlayerReady = true;
    await screen.rerender(<MusicPlaybackEngine />);

    expect(mockHooks.useProgress).toHaveBeenCalled();
    expect(mockHooks.usePlaybackState).toHaveBeenCalled();
    expect(mockHooks.useActiveTrack).toHaveBeenCalled();
  });

  // Seen on an Android emulator (06/12): after the player moved on to the next
  // track by itself, no heartbeat went out for it, since its position stayed
  // behind the last one reported, and the server kept the track before.
  test("counts the heartbeat's 10 s again once the position goes back", async () => {
    const reportProgress = jest.fn().mockReturnValue(true);
    mockContext.reportProgress = reportProgress;
    mockContext.isPlayerReady = true;
    const screen = await render(<MusicPlaybackEngine />);

    // One track to 29 s, then the next one from its start.
    for (const position of [10, 20, 29, 1, 11]) {
      mockHooks.useProgress.mockReturnValue({ position, duration: 30 });
      await screen.rerender(<MusicPlaybackEngine />);
    }

    expect(reportProgress).toHaveBeenCalledTimes(3);
  });

  // Seen on an Android emulator (06/12, once in three): the provider dropped a
  // heartbeat that came 9.9 s after the last one, the engine counted it as
  // sent all the same, and the next one waited past the end of the track.
  test("offers a dropped heartbeat again at the next read", async () => {
    const reportProgress = jest
      .fn()
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false)
      .mockReturnValue(true);
    mockContext.reportProgress = reportProgress;
    mockContext.isPlayerReady = true;
    const screen = await render(<MusicPlaybackEngine />);

    for (const position of [10, 20, 21, 29]) {
      mockHooks.useProgress.mockReturnValue({ position, duration: 30 });
      await screen.rerender(<MusicPlaybackEngine />);
    }

    expect(reportProgress).toHaveBeenCalledTimes(3);
  });

  // Seen on an iPhone simulator (06/12): the wrap of a repeated queue reloads
  // the player, whose state goes through loading. Read as a pause, it reached
  // the server as one, which nobody made (D-M5).
  test("a track the player loads while it wants to play reads as playing", async () => {
    const setIsPlaying = jest.fn();
    mockContext.setIsPlaying = setIsPlaying;
    mockContext.isPlayerReady = true;
    // Not known yet on mount: nothing is written.
    mockHooks.usePlaybackState.mockReturnValue({ state: undefined });
    mockHooks.usePlayWhenReady.mockReturnValue(undefined);
    const screen = await render(<MusicPlaybackEngine />);

    mockHooks.usePlayWhenReady.mockReturnValue(true);
    for (const state of [
      "playing",
      "loading",
      "ready",
      "buffering",
      "playing",
    ]) {
      mockHooks.usePlaybackState.mockReturnValue({ state });
      await screen.rerender(<MusicPlaybackEngine />);
    }

    expect(setIsPlaying).toHaveBeenCalledWith(true);
    expect(setIsPlaying).not.toHaveBeenCalledWith(false);
  });

  // A pause from the lock screen stops the player wanting to play (n° 14); the
  // end of the queue leaves it wanting to, on a track that is over.
  test.each([
    ["a pause", false, "paused"],
    ["the end of the queue", true, "ended"],
  ])("%s reads as not playing", async (_, playWhenReady, state) => {
    const setIsPlaying = jest.fn();
    mockContext.setIsPlaying = setIsPlaying;
    mockContext.isPlayerReady = true;
    mockHooks.usePlayWhenReady.mockReturnValue(true);
    mockHooks.usePlaybackState.mockReturnValue({ state: "playing" });
    const screen = await render(<MusicPlaybackEngine />);

    mockHooks.usePlayWhenReady.mockReturnValue(playWhenReady);
    mockHooks.usePlaybackState.mockReturnValue({ state });
    await screen.rerender(<MusicPlaybackEngine />);

    expect(setIsPlaying).toHaveBeenLastCalledWith(false);
  });

  // The first track change comes right after the first add, before the player
  // is reported ready.
  test("listens for track changes and errors from the start", async () => {
    await render(<MusicPlaybackEngine />);

    expect(mockHooks.subscribed).toEqual([
      "playback-active-track-changed",
      "playback-error",
    ]);
  });

  // Behind the development gate the audio session plays music: the old
  // engine must not answer track-player's events on top of it.
  test("renders nothing and listens to nothing with the audio session gate open", async () => {
    const previous = process.env.EXPO_PUBLIC_AUDIO_SESSION;
    process.env.EXPO_PUBLIC_AUDIO_SESSION = "1";
    try {
      mockContext.isPlayerReady = true;
      await render(<MusicPlaybackEngine />);
      expect(mockHooks.subscribed).toEqual([]);
      expect(mockHooks.useProgress).not.toHaveBeenCalled();
    } finally {
      process.env.EXPO_PUBLIC_AUDIO_SESSION = previous;
    }
  });

  test("keeps the listeners when the polling hooks mount", async () => {
    const screen = await render(<MusicPlaybackEngine />);
    mockContext.isPlayerReady = true;
    await screen.rerender(<MusicPlaybackEngine />);

    expect(mockHooks.subscribed).toHaveLength(2);
  });
});

// A seek right after loading a stream (a restored queue, the end of a cast)
// can fail its decoding: the error was dropped and the track stayed paused
// until a second tap played it again.
describe("a playback error on a stream", () => {
  const stream = { id: "track-1", url: "https://server/Audio/track-1/stream" };
  const emit = (event: string, payload: unknown = {}) =>
    mockHooks.handlers.get(event)?.(payload);
  const failPlayback = () =>
    emit("playback-error", {
      code: "playback-failed",
      message: "Cannot Decode",
    });

  beforeEach(async () => {
    mockNative.queue = [stream];
    await render(<MusicPlaybackEngine />);
  });

  test("is written to the log and the track is played again once", async () => {
    await failPlayback();

    expect(jest.mocked(writeErrorLog)).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ trackId: "track-1" }),
    );
    expect(mockHooks.retry).toHaveBeenCalledTimes(1);
  });

  test("leaves a track that plays without an error alone", async () => {
    await emit("playback-active-track-changed", { track: stream });

    expect(mockHooks.retry).not.toHaveBeenCalled();
    expect(jest.mocked(writeErrorLog)).not.toHaveBeenCalled();
  });

  // A seek while paused can fail the same way.
  test("leaves a paused track paused", async () => {
    mockHooks.playWhenReady = false;
    await failPlayback();

    expect(jest.mocked(writeErrorLog)).toHaveBeenCalledTimes(1);
    expect(mockHooks.retry).not.toHaveBeenCalled();
  });

  test("does not loop when the track fails again", async () => {
    await failPlayback();
    await failPlayback();

    expect(jest.mocked(writeErrorLog)).toHaveBeenCalledTimes(2);
    expect(mockHooks.retry).toHaveBeenCalledTimes(1);
  });

  // iOS reports a FailedToPlayToEnd twice (react-native-track-player 4.1.1),
  // so both errors are read before either has played.
  test("plays again once for two errors of the same failure", async () => {
    await Promise.all([failPlayback(), failPlayback()]);

    expect(mockHooks.retry).toHaveBeenCalledTimes(1);
  });

  // A hand-off to Cast pauses the phone: a pause that reaches the player while
  // the error is read wins, or the phone plays beside the receiver.
  test("leaves the phone paused when a pause lands while the error is read", async () => {
    let readPlayWhenReady: (value: boolean) => void = () => undefined;
    mockHooks.getPlayWhenReady.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          readPlayWhenReady = resolve;
        }),
    );
    const error = failPlayback();
    await new Promise((resolve) => setTimeout(resolve, 0));

    mockHooks.playWhenReady = false;
    readPlayWhenReady(true);
    await error;

    expect(mockHooks.playWhenReady).toBe(false);
  });

  // A book can take the player while the error is read, before its own track
  // has loaded: the player is the book's, music does not replay on it.
  test("leaves the player to a book that takes it while the error is read", async () => {
    let readPlayWhenReady: (value: boolean) => void = () => undefined;
    mockHooks.getPlayWhenReady.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          readPlayWhenReady = resolve;
        }),
    );
    const error = failPlayback();
    await new Promise((resolve) => setTimeout(resolve, 0));

    claimAudioOwner("audiobook");
    readPlayWhenReady(true);
    await error;
    releaseAudioOwner("audiobook");

    expect(mockHooks.retry).not.toHaveBeenCalled();
  });

  // Reported on #2551 by CodeRabbit: music claims the player before its queue
  // replaces the book's, so the native track can still be a part of the book.
  test("leaves a book's track that fails once music has the player", async () => {
    claimAudioOwner("music");
    mockNative.queue = [
      { id: "p1", url: "https://server/Audio/p1/stream", audiobookId: "book" },
    ];

    await failPlayback();
    releaseAudioOwner("music");

    expect(mockHooks.retry).not.toHaveBeenCalled();
  });

  // Reported by the Android bench of #2551: an error, then a Chromecast picked
  // in the output sheet as the network comes back. The phone played again for
  // 1.5 to 2 s before the hand-off paused it.
  test.each(["connecting", "connected"] as const)(
    "leaves the phone silent for a Cast session %s while the error is read",
    async (phase) => {
      let readPlayWhenReady: (value: boolean) => void = () => undefined;
      mockHooks.getPlayWhenReady.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            readPlayWhenReady = resolve;
          }),
      );
      const error = failPlayback();
      await new Promise((resolve) => setTimeout(resolve, 0));

      mockTarget = {
        ...NO_REMOTE_TARGET,
        state: phase,
        target: {
          kind: "cast",
          id: "receiver",
          name: "Living room",
          capabilities: { volume: true },
        },
      };
      readPlayWhenReady(true);
      await error;

      expect(jest.mocked(writeErrorLog)).toHaveBeenCalledTimes(1);
      expect(mockHooks.retry).not.toHaveBeenCalled();
    },
  );

  // The end of a cast reloads the same track each time.
  test("plays again once per load of the track", async () => {
    await failPlayback();
    await emit("playback-active-track-changed", { track: stream });
    await failPlayback();

    expect(mockHooks.retry).toHaveBeenCalledTimes(2);
  });

  // The error of a track can still be read when the next one loads, and play()
  // acts on whatever track is loaded.
  test("does not play the next track again for the error of the previous one", async () => {
    let readPlayWhenReady: (value: boolean) => void = () => undefined;
    mockHooks.getPlayWhenReady.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          readPlayWhenReady = resolve;
        }),
    );
    const previousError = failPlayback();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const next = { ...stream, id: "track-2" };
    mockNative.queue = [next];
    await emit("playback-active-track-changed", { track: next });
    await failPlayback();
    readPlayWhenReady(true);
    await previousError;

    expect(mockHooks.retry).toHaveBeenCalledTimes(1);
  });
});

// Reported by the iPhone and Android benches of #2532 (M1): a track played
// after a book was reported at the book's place, then never again: until its
// next read the hook still held the book's position. The iPhone bench then
// saw a read come in after music claimed the player, while it still played
// the book: a later place of the book, as much the track's as the last one.
// CodeRabbit then: that read can come in with music's track, in one render.
test.each([
  ["the hook still holds the book's last read", [], false],
  ["the player still plays the book when the hook reads it", [1226.9], false],
  ["the hook reads the book as music's track comes up", [1226.9], true],
])(
  "a track after a book is reported from its own position: %s",
  async (_case, bookReads: number[], withTrack: boolean) => {
    const report = jest.fn();
    const progress = jest.fn();
    const at = (position: number) =>
      mockHooks.useProgress.mockReturnValue({ position, duration: 150 });
    const nativeTrack = (track: { id: string; audiobookId?: string }) =>
      mockHooks.useActiveTrack.mockReturnValue(track);
    // The context's callbacks change as music starts: the effects run again.
    const musicStarts = () => {
      mockContext.reportProgress = () => report();
      mockContext.setProgress = (value) => progress(value);
    };
    mockContext.isPlayerReady = true;
    claimAudioOwner("audiobook");
    nativeTrack({ id: "p1", audiobookId: "book" });
    at(1225.9);
    const screen = await render(<MusicPlaybackEngine />);

    claimAudioOwner("music");
    musicStarts();
    await screen.rerender(<MusicPlaybackEngine />);
    for (const position of bookReads) {
      at(position);
      if (!withTrack) await screen.rerender(<MusicPlaybackEngine />);
    }
    // Music's track comes up before the hook reads it.
    nativeTrack({ id: "m0" });
    await screen.rerender(<MusicPlaybackEngine />);
    at(0.4);
    await screen.rerender(<MusicPlaybackEngine />);
    expect(report).not.toHaveBeenCalled();
    expect(progress.mock.calls).toEqual([[0.4]]);

    at(10.5);
    await screen.rerender(<MusicPlaybackEngine />);
    expect(report).toHaveBeenCalledTimes(1);
  },
);

// Reported on #2532 by CodeRabbit: a handler that read the music queue, then
// waited, went on to change the queue of a book that took the player meanwhile.
describe("a book that takes the player while a handler reads the queue", () => {
  const BOOK = [
    { id: "b0", url: "https://server/b0" },
    { id: "b1", url: "https://server/b1" },
  ];
  beforeEach(() => {
    claimAudioOwner("music");
    mockNative.queue = [
      { id: "m0", url: "https://server/m0" },
      { id: "m1", url: "https://server/m1" },
    ];
    // The book loads its own queue as soon as a read has answered.
    mockNative.afterRead = () => {
      mockNative.afterRead = undefined;
      claimAudioOwner("audiobook");
      mockNative.queue = BOOK.map((track) => ({ ...track }));
    };
  });
  afterEach(() => {
    releaseAudioOwner("audiobook");
  });

  test.each([
    [
      "a cached track",
      async () => {
        audioStorageEvents.emit("complete", {
          itemId: "m1",
          localPath: "/cache/m1",
          permanent: false,
        });
      },
    ],
    [
      "a track change",
      async () => {
        mockCached.set("m0", "file:///cache/m0");
        await mockHooks.handlers.get("playback-active-track-changed")?.({
          track: { id: "m0", url: "https://server/m0" },
        });
      },
    ],
    [
      "a playback error",
      async () => {
        mockNative.queue[0].url = "file:///cache/m0";
        await mockHooks.handlers.get("playback-error")?.({});
      },
    ],
  ])("leaves the book's queue to it after %s", async (_, happen) => {
    await render(<MusicPlaybackEngine />);

    await act(async () => {
      await happen();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mockNative.queue).toEqual(BOOK);
    expect(mockNative.calls).toEqual([]);
  });
});

// Reported on #2532 by CodeRabbit: the cached file of the track a change was
// for went on the track playing once the swap had its turn, another one.
describe("a cached track's file swapped in on a track change", () => {
  const REMOTE = [
    { id: "m0", url: "https://server/m0" },
    { id: "m1", url: "https://server/m1" },
  ];
  beforeEach(() => {
    claimAudioOwner("music");
    mockNative.queue = REMOTE.map((track) => ({ ...track }));
    mockCached.set("m0", "file:///cache/m0");
  });
  afterEach(() => {
    releaseAudioOwner("music");
  });

  test.each([
    [
      "the track it is for",
      0,
      [{ id: "m0", url: "file:///cache/m0" }, REMOTE[1]],
      ["remove", "add", "skip", "play"],
    ],
    ["not another one the player moved on to", 1, REMOTE, []],
  ])("goes on %s", async (_, activeOnTurn, queue, calls) => {
    // Another edit holds the native queue: the swap waits its turn.
    let release = () => {};
    const held = editNativeQueue(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await render(<MusicPlaybackEngine />);
    let change: Promise<void> | undefined;
    await act(async () => {
      change = mockHooks.handlers.get("playback-active-track-changed")?.({
        track: { id: "m0", url: "https://server/m0" },
      });
    });

    mockNative.activeIndex = activeOnTurn;
    await act(async () => {
      release();
      await held;
      await change;
    });

    expect(mockNative.queue).toEqual(queue);
    expect(mockNative.calls).toEqual(calls);
  });
});
