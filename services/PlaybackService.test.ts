type Listener = (
  event?: {
    position?: number;
    interval?: number;
    state?: string;
  } | null,
) => unknown;

const mockListeners: Record<string, Listener> = {};
const mockSeekTo = jest.fn(async (_position: number) => {});
const mockNative = {
  play: jest.fn(async () => {}),
  pause: jest.fn(async () => {}),
  reset: jest.fn(async () => {}),
  seekBy: jest.fn(async (_seconds: number) => {}),
};

/** The phone's player at the end of its queue, the calls that reached it, and its listeners. */
const mockPlayer = {
  state: "ended",
  position: 30,
  calls: [] as string[],
  listeners: mockListeners,
  // Holds the read of the player's state until a test lets it go.
  hold: undefined as Promise<void> | undefined,
  /** Runs inside a seek, once it reached the player. */
  onSeek: undefined as (() => void) | undefined,
};

// Virtual: the package is installed from git without its built entry point,
// which Metro never needs and Jest cannot resolve.
jest.mock(
  "react-native-track-player",
  () => ({
    __esModule: true,
    default: {
      getPlaybackState: async () => {
        await mockPlayer.hold;
        return { state: mockPlayer.state };
      },
      getProgress: async () => ({
        position: mockPlayer.position,
        duration: 30,
        buffered: 0,
      }),
      seekTo: async (position: number) => {
        mockPlayer.calls.push(`seekTo ${position}`);
        mockPlayer.onSeek?.();
        await mockSeekTo(position);
      },
      play: async () => {
        mockPlayer.calls.push("play");
        await mockNative.play();
      },
      pause: async () => {
        mockPlayer.calls.push("pause");
        await mockNative.pause();
      },
      reset: () => mockNative.reset(),
      seekBy: (seconds: number) => mockNative.seekBy(seconds),
      addEventListener: (event: string, listener: Listener) => {
        mockListeners[event] = listener;
        return { remove: () => {} };
      },
    },
    Event: {
      RemoteSeek: "remote-seek",
      RemotePlay: "remote-play",
      RemotePause: "remote-pause",
      RemoteStop: "remote-stop",
      RemoteJumpForward: "remote-jump-forward",
      RemoteJumpBackward: "remote-jump-backward",
      PlaybackState: "playback-state",
    },
    State: {
      Ended: "ended",
      Playing: "playing",
      Buffering: "buffering",
      Loading: "loading",
    },
  }),
  { virtual: true },
);

import {
  getPlayerPausedAt,
  setAudiobookJumpSeconds,
  setAudiobookRemoteHandlers,
} from "@/services/AudiobookPlayback";
import {
  type AudioOwner,
  claimAudioOwner,
  releaseAudioOwner,
} from "@/services/audioOwner";
import { PlaybackService } from "@/services/PlaybackService";

beforeEach(() => {
  // The owner is module state: a spec that left a book on the player hands it on.
  releaseAudioOwner("audiobook");
  mockPlayer.hold = undefined;
  mockPlayer.onSeek = undefined;
  mockPlayer.calls = [];
  mockSeekTo.mockClear();
  for (const call of Object.values(mockNative)) call.mockClear();
});

// The lock screen's and the notification's Play reach the player here, not
// through the app: after the queue ran out it played nothing either (D-M9).
test("Play from the lock screen after the queue ran out plays the last track from its start", async () => {
  await PlaybackService();

  await mockPlayer.listeners["remote-play"]?.();

  expect(mockPlayer.calls).toEqual(["seekTo 0", "play"]);
});

// The Play read where the player stood before playing, and a Pause pressed meanwhile was undone by the play() that
// followed (review of 4b95829ae).
test("Pause from the lock screen while its Play reads the player keeps it paused", async () => {
  await PlaybackService();
  let release = () => {};
  mockPlayer.hold = new Promise((resolve) => {
    release = resolve;
  });
  mockPlayer.calls = [];

  const playing = mockPlayer.listeners["remote-play"]?.();
  await mockPlayer.listeners["remote-pause"]?.();
  release();
  await playing;
  mockPlayer.hold = undefined;

  expect(mockPlayer.calls).toEqual(["pause"]);
});

// Reported on #2581 by CodeRabbit: the owner was read before Play read where the player stood, and a book that took
// the player meanwhile got music's seek and play; then a book that took it and stopped, giving it up to no one.
const bookTakesThePlayer = () => {
  claimAudioOwner("audiobook");
};
const bookTakesThePlayerAndStops = () => {
  claimAudioOwner("audiobook");
  releaseAudioOwner("audiobook");
};
test.each([
  ["reads where the player stands", "read", bookTakesThePlayer, []],
  [
    "reads where the player stands, and stops",
    "read",
    bookTakesThePlayerAndStops,
    [],
  ],
  [
    "takes the track back to its start",
    "seek",
    bookTakesThePlayer,
    ["seekTo 0"],
  ],
])(
  "a book that takes the player while a lock screen Play %s gets nothing of it",
  async (_, moment, book, calls) => {
    await PlaybackService();
    claimAudioOwner("music");
    let release = () => {};
    if (moment === "read") {
      mockPlayer.hold = new Promise((resolve) => {
        release = resolve;
      });
    } else {
      mockPlayer.onSeek = book;
    }

    const playing = mockListeners["remote-play"]();
    if (moment === "read") book();
    release();
    await playing;

    expect(mockPlayer.calls).toEqual(calls);
  },
);

const bookHandlers = () => ({
  jump: jest.fn(),
  nextChapter: jest.fn(),
  previousChapter: jest.fn(),
  seek: jest.fn(),
  play: jest.fn(),
  pause: jest.fn(),
  stop: jest.fn(),
});

// Reported on #2532 (D14): dragging the lock screen's bar went straight to
// the native player, past the book's chapter end and its sleep timer.
test.each<[AudioOwner, number[], number[]]>([
  ["audiobook", [900], []],
  ["music", [], [900]],
])(
  "a lock screen seek while %s plays",
  async (owner, bookSeeks, nativeSeeks) => {
    const handlers = bookHandlers();
    const { seek } = handlers;
    setAudiobookRemoteHandlers(handlers);
    claimAudioOwner(owner);
    await PlaybackService();

    mockListeners["remote-seek"]({ position: 900 });

    expect(seek.mock.calls.flat()).toEqual(bookSeeks);
    expect(mockSeekTo.mock.calls.flat()).toEqual(nativeSeeks);
  },
);

// Reported on #2532 by CodeRabbit: play and stop went to the native player
// past the book's resume and stop, and jumps reached the book under music.
// Checked after each event: counts at the end alone pass swapped branches.
// Awaited: music's Play reads where the player stands before it plays.
test.each<
  [string, Record<string, unknown>, keyof typeof mockNative, string, number[]]
>([
  ["remote-play", {}, "play", "play", []],
  ["remote-pause", {}, "pause", "pause", []],
  ["remote-stop", {}, "reset", "stop", []],
  ["remote-jump-forward", { interval: 30 }, "seekBy", "jump", [30]],
])(
  "%s goes to the book while one plays, to the player under music",
  async (event, payload, native, handler, args) => {
    const handlers = bookHandlers();
    const toBook = handlers[handler as keyof typeof handlers];
    const toPlayer = mockNative[native];
    setAudiobookRemoteHandlers(handlers);
    await PlaybackService();

    claimAudioOwner("audiobook");
    await mockListeners[event](payload);
    expect(toBook.mock.calls).toEqual([args]);
    expect(toPlayer).not.toHaveBeenCalled();

    claimAudioOwner("music");
    await mockListeners[event](payload);
    expect(toBook).toHaveBeenCalledTimes(1);
    expect(toPlayer.mock.calls).toEqual([args]);
  },
);

// Reported by the Android bench of #2532 (X1): a headset or car key sends its
// jump with no event, and reading the interval off it killed the app.
test("a key's jump, which has no interval, moves a book by its own and leaves music", async () => {
  const handlers = bookHandlers();
  setAudiobookRemoteHandlers(handlers);
  await PlaybackService();

  claimAudioOwner("audiobook");
  mockListeners["remote-jump-forward"](null);
  mockListeners["remote-jump-backward"](null);
  // The jumps a listener set for the book's buttons.
  setAudiobookJumpSeconds(10, 45);
  mockListeners["remote-jump-forward"](null);
  mockListeners["remote-jump-backward"](null);
  expect(handlers.jump.mock.calls).toEqual([[30], [-15], [45], [-10]]);

  claimAudioOwner("music");
  mockListeners["remote-jump-forward"](null);
  mockListeners["remote-jump-backward"](null);
  expect(mockNative.seekBy).not.toHaveBeenCalled();
});

// Reported on #2532 by CodeRabbit: a stall counted as the pause, so the app
// joining the book after a pause made during one rewound too far.
test("a pause made while the book stalls is dated when it comes", async () => {
  await PlaybackService();
  const now = jest.spyOn(Date, "now").mockReturnValue(1_000);
  mockListeners["playback-state"]({ state: "playing" });
  mockListeners["playback-state"]({ state: "buffering" });
  now.mockReturnValue(91_000);
  mockListeners["playback-state"]({ state: "paused" });

  expect(getPlayerPausedAt()).toBe(91_000);
  now.mockRestore();
});
