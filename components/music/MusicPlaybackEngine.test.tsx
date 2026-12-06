import { render } from "@testing-library/react-native";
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
      addEventListener: (event: string) => {
        mockHooks.subscribed.push(event);
        return { remove: () => undefined };
      },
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
