import { act, render } from "@testing-library/react-native";
import { audioStorageEvents } from "@/providers/AudioStorage";
import { claimAudioOwner, releaseAudioOwner } from "@/services/audioOwner";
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
  usePlaybackState: jest.fn(() => ({ state: "none" })),
  useActiveTrack: jest.fn(
    (): { id: string; audiobookId?: string } | undefined => undefined,
  ),
  subscribed: [] as string[],
  handlers: new Map<string, (event: unknown) => Promise<void>>(),
};

interface NativeTrack {
  id: string;
  url: string;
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
      },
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

beforeEach(() => {
  mockContext.isPlayerReady = false;
  mockContext.setProgress = () => undefined;
  mockContext.reportProgress = () => undefined;
  mockHooks.useProgress.mockReset();
  mockHooks.useProgress.mockImplementation(() => ({
    position: 0,
    duration: 0,
  }));
  mockHooks.usePlaybackState.mockClear();
  mockHooks.useActiveTrack.mockReset();
  mockHooks.useActiveTrack.mockImplementation(() => undefined);
  mockHooks.subscribed = [];
  mockHooks.handlers.clear();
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
