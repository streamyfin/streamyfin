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
  duration: 30,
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
        const { state } = mockPlayer;
        await mockPlayer.hold;
        return { state };
      },
      getProgress: async () => ({
        position: mockPlayer.position,
        duration: mockPlayer.duration,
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
      PlaybackQueueEnded: "playback-queue-ended",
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
  resumeAudioOwner,
} from "@/services/audioOwner";
import { PlaybackService } from "@/services/PlaybackService";
import { enterVideoSession } from "@/utils/videoSession";

beforeEach(() => {
  // The owner is module state: a spec that left a book on the player hands it on.
  releaseAudioOwner("audiobook");
  mockPlayer.hold = undefined;
  mockPlayer.onSeek = undefined;
  Object.assign(mockPlayer, { state: "ended", position: 30, duration: 30 });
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

// iPhone bench of #2581 (E4, 08/12): after seeks and a pause, the track ended 0.1 s short of its duration. iOS took
// that end for a pause from outside and said paused, not ended, and each Play went on from the end, which ended again.
// Its end of the queue came before the paused state (89.894 s of 90 s), or after it (89.979 s).
const endQueuePaused = async (order: string[], position: number) => {
  Object.assign(mockPlayer, { state: "paused", position, duration: 90 });
  for (const step of order) {
    if (step === "queue-ended") {
      await mockListeners["playback-queue-ended"]?.({ position });
    } else await mockListeners["playback-state"]({ state: step });
  }
};
const QUEUE_ENDED_FIRST = ["ended", "queue-ended", "paused"];
test.each([
  ["before", QUEUE_ENDED_FIRST, 89.894],
  ["after", ["ended", "paused", "queue-ended"], 89.979],
])(
  "Play from the lock screen after a queue iOS says paused at its end, ended %s that state, plays the last track from its start",
  async (_, order, position) => {
    await PlaybackService();
    await endQueuePaused(order, position);

    await mockListeners["remote-play"]?.();

    expect(mockPlayer.calls).toEqual(["seekTo 0", "play"]);
  },
);

// The end of the queue holds until the player plays again: a pause near the end of the replay is a pause.
test("Play from the lock screen after a pause near the end of that replay plays on", async () => {
  await PlaybackService();
  await endQueuePaused(QUEUE_ENDED_FIRST, 89.894);
  await mockListeners["playback-state"]({ state: "playing" });
  await mockListeners["playback-state"]({ state: "paused" });
  mockPlayer.position = 89.5;

  await mockListeners["remote-play"]?.();

  expect(mockPlayer.calls).toEqual(["play"]);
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

// L116 (#2584): a film started while music played left both playing, and the
// mini player, hidden for the film's length, had nothing left to stop it.
// Music or a book stays where it paused, for the mini player to resume.
// A paused book is left alone: its Pause reports to the server, which would
// put the book in place of the film there.
test.each<[AudioOwner, string, string[], number]>([
  ["music", "playing", ["pause"], 0],
  ["music", "buffering", ["pause"], 0],
  ["audiobook", "playing", [], 1],
  ["audiobook", "paused", [], 0],
  ["music", "paused", [], 0],
])(
  "a film starting while the %s player is %s",
  async (owner, state, nativeCalls, bookPauses) => {
    const handlers = bookHandlers();
    setAudiobookRemoteHandlers(handlers);
    claimAudioOwner(owner);
    Object.assign(mockPlayer, { state, calls: [] });

    const leave = enterVideoSession();
    await new Promise((resolve) => setTimeout(resolve, 0));
    leave();

    expect(mockPlayer.calls).toEqual(nativeCalls);
    expect(handlers.pause).toHaveBeenCalledTimes(bookPauses);
  },
);

// Reported by the review of a7cdc9a77: the player's state is read before the
// pause, and a film closed during that read must not pause what plays then.
test("a film closed before the player's state is read pauses nothing", async () => {
  claimAudioOwner("music");
  let release = () => {};
  mockPlayer.hold = new Promise((resolve) => {
    release = resolve;
  });
  Object.assign(mockPlayer, { state: "playing", calls: [] });

  enterVideoSession()();
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(mockPlayer.calls).toEqual([]);
});

// #2584: the state belongs to the queue that played when the film entered.
// Even the same owner can start a new queue or resume before the read returns.
test.each([
  ["a book takes over", bookTakesThePlayer],
  ["music replaces its queue", () => claimAudioOwner("music")],
  ["music resumes", () => resumeAudioOwner("music")],
  ["music gives up the player", () => releaseAudioOwner("music")],
])("a film's pending pause expires when %s", async (_, change) => {
  const handlers = bookHandlers();
  setAudiobookRemoteHandlers(handlers);
  claimAudioOwner("music");
  mockPlayer.state = "playing";

  const leave = enterVideoSession();
  change();
  await new Promise((resolve) => setTimeout(resolve, 0));
  leave();

  expect(handlers.pause).not.toHaveBeenCalled();
  expect(mockPlayer.calls).toEqual([]);
});

test("a film's pending pause leaves a newer lock screen Play alone", async () => {
  await PlaybackService();
  claimAudioOwner("music");
  mockPlayer.state = "playing";

  const leave = enterVideoSession();
  mockPlayer.state = "paused";
  await mockListeners["remote-play"]();
  leave();

  expect(mockPlayer.calls).toEqual(["play"]);
});

test("a successor film cannot pause a song using the first film's state", async () => {
  claimAudioOwner("music");
  mockPlayer.state = "playing";
  enterVideoSession()();
  mockPlayer.state = "paused";
  const leave = enterVideoSession();
  await new Promise((resolve) => setTimeout(resolve, 0));
  leave();

  expect(mockPlayer.calls).toEqual([]);
});

test("a video cancels a lock screen Play still reading a paused song", async () => {
  await PlaybackService();
  claimAudioOwner("music");
  let release = () => {};
  mockPlayer.hold = new Promise((resolve) => {
    release = resolve;
  });
  Object.assign(mockPlayer, { state: "paused", calls: [] });
  const playing = mockPlayer.listeners["remote-play"]?.();
  const leave = enterVideoSession();
  release();
  await playing;
  leave();
  expect(mockPlayer.calls).toEqual([]);
});

// The video sees a paused player until the native Play takes effect.
test("a film entering during lock screen Play pauses the song once Play lands", async () => {
  await PlaybackService();
  claimAudioOwner("music");
  mockPlayer.state = "paused";
  let leave = () => {};
  mockNative.play.mockImplementationOnce(async () => {
    leave = enterVideoSession();
  });
  try {
    await expect(mockListeners["remote-play"]()).resolves.toBe("cancelled");
    expect(mockPlayer.calls).toEqual(["play", "pause"]);
  } finally {
    leave();
  }
});
