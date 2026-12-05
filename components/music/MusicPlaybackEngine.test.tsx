import { render } from "@testing-library/react-native";
import { writeErrorLog } from "@/utils/log";
import { MusicPlaybackEngine } from "./MusicPlaybackEngine";

const mockContext = {
  isPlayerReady: false,
  setProgress: () => undefined,
  setDuration: () => undefined,
  setIsPlaying: () => undefined,
  reportProgress: () => undefined,
  onTrackEnd: () => undefined,
  syncFromTrackPlayer: () => undefined,
  triggerLookahead: () => undefined,
};

const mockHooks = {
  useProgress: jest.fn(() => ({ position: 0, duration: 0 })),
  usePlaybackState: jest.fn(() => ({ state: "none" })),
  useActiveTrack: jest.fn(() => undefined),
  subscribed: [] as string[],
  handlers: {} as Record<string, (event: unknown) => Promise<void>>,
  activeTrack: undefined as { id: string; url: string } | undefined,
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
        mockHooks.handlers[event] = handler;
        return { remove: () => undefined };
      },
      getActiveTrack: async () => mockHooks.activeTrack,
      getPlayWhenReady: () => mockHooks.getPlayWhenReady(),
      play: () => mockHooks.play(),
      retry: () => mockHooks.retry(),
    },
  }),
  { virtual: true },
);
jest.mock("@/providers/AudioStorage", () => ({
  audioStorageEvents: { on: () => undefined, off: () => undefined },
  deleteTrack: async () => undefined,
  getLocalPath: () => null,
}));
jest.mock("@/providers/MusicPlayerProvider", () => ({
  useMusicPlayer: () => mockContext,
}));

beforeEach(() => {
  mockContext.isPlayerReady = false;
  mockHooks.useProgress.mockClear();
  mockHooks.usePlaybackState.mockClear();
  mockHooks.useActiveTrack.mockClear();
  mockHooks.subscribed = [];
  mockHooks.handlers = {};
  mockHooks.activeTrack = undefined;
  mockHooks.playWhenReady = true;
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
    mockHooks.handlers[event](payload);
  const failPlayback = () =>
    emit("playback-error", {
      code: "playback-failed",
      message: "Cannot Decode",
    });

  beforeEach(async () => {
    mockHooks.activeTrack = stream;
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
    mockHooks.activeTrack = next;
    await emit("playback-active-track-changed", { track: next });
    await failPlayback();
    readPlayWhenReady(true);
    await previousError;

    expect(mockHooks.retry).toHaveBeenCalledTimes(1);
  });
});
