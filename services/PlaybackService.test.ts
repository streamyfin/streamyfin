type Listener = (
  event: {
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

// Virtual: the package is installed from git without its built entry point,
// which Metro never needs and Jest cannot resolve.
jest.mock(
  "react-native-track-player",
  () => ({
    __esModule: true,
    default: {
      seekTo: (position: number) => mockSeekTo(position),
      play: () => mockNative.play(),
      pause: () => mockNative.pause(),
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
    State: { Playing: "playing", Buffering: "buffering", Loading: "loading" },
  }),
  { virtual: true },
);

import {
  getPlayerPausedAt,
  setAudiobookJumpSeconds,
  setAudiobookRemoteHandlers,
} from "@/services/AudiobookPlayback";
import { type AudioOwner, claimAudioOwner } from "@/services/audioOwner";
import { PlaybackService } from "@/services/PlaybackService";

beforeEach(() => {
  mockSeekTo.mockClear();
  for (const call of Object.values(mockNative)) call.mockClear();
});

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
    mockListeners[event](payload);
    expect(toBook.mock.calls).toEqual([args]);
    expect(toPlayer).not.toHaveBeenCalled();

    claimAudioOwner("music");
    mockListeners[event](payload);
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
