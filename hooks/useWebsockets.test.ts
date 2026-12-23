import { renderHook } from "@testing-library/react-native";
import { Alert, AppState } from "react-native";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import { useWebSocket } from "./useWebsockets";

// What the hook subscribed to, by message type — the subscription replaces
// the old lastMessage slot, so the test dispatches through these mockHandlers.
type Receipt = { Data: unknown; receivedInBackground: boolean };
type Handler = (data: unknown, message: Receipt) => void;
const mockHandlers = new Map<string, Handler>();
/** Background holds taken on the socket and not yet given back. */
let mockHeld = 0;
const mockRetain = () => {
  mockHeld += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    mockHeld -= 1;
  };
};
const mockHoldStop = jest.fn();
const mockRouter = { canGoBack: () => true, back: jest.fn(), push: jest.fn() };

jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => mockRouter,
}));
jest.mock("@/providers/WebSocketProvider", () => ({
  useWebSocketContext: () => ({
    holdStop: mockHoldStop,
    consumePendingStop: () => null,
    retainInBackground: mockRetain,
    subscribe: (type: string, handler: Handler) => {
      mockHandlers.set(type, handler);
      return () => {
        if (mockHandlers.get(type) === handler) mockHandlers.delete(type);
      };
    },
  }),
}));

/** What the page's stop() records at once, before it renders. */
let hasStopped = false;
const props = {
  isPlaying: () => true,
  isPlaybackStopped: false,
  hasStopped: () => hasStopped,
  togglePlay: jest.fn(),
  stopPlayback: jest.fn(() => {
    hasStopped = true;
  }),
  seekPlayback: jest.fn(),
  offline: false,
};

// The handlers call props/router mocks only — no React state, no act needed.
const dispatch = (type: string, data: unknown) =>
  mockHandlers.get(type)?.(data, {
    Data: data,
    receivedInBackground: AppState.currentState !== "active",
  });

beforeEach(() => {
  mockHandlers.clear();
  mockHeld = 0;
  hasStopped = false;
  AppState.currentState = "active";
  stubReactNative({ isTV: false });
});

const transport = [
  "PlayPause",
  "Pause",
  "Unpause",
  "Stop",
  "Seek",
  "Rewind",
  "FastForward",
  "VolumeUp",
  "VolumeDown",
  "ToggleMute",
  "SetVolume",
];
const foreground = [
  "NextTrack",
  "PreviousTrack",
  "Back",
  "GoHome",
  "GoToSettings",
  "ToggleOsd",
  "ToggleFullscreen",
  "SetAudioStreamIndex",
  "SetSubtitleStreamIndex",
  "MoveUp",
  "MoveDown",
  "MoveLeft",
  "MoveRight",
  "Select",
  "PageUp",
  "PageDown",
  "SetRepeatMode",
  "SetShuffleMode",
  "TogglePictureInPicture",
  "TakeScreenshot",
  "SendString",
  "SendKey",
  "PlayMediaSource",
  "PlayTrailers",
];

// Supply even the optional handlers the page leaves unwired. A new command
// must opt into background transport before it can reach any callback.
test.each([...transport, ...foreground])(
  "%s obeys the player command policy",
  async (Name) => {
    const run = jest.fn();
    const alert = jest.spyOn(Alert, "alert").mockImplementation(run);
    const commands = {
      ...props,
      isPlaying: () => Name !== "Unpause",
      togglePlay: run,
      stopPlayback: run,
      seekPlayback: run,
      nextTrack: run,
      previousTrack: run,
      rewindPlayback: run,
      fastForwardPlayback: run,
      volumeUp: run,
      volumeDown: run,
      toggleMute: run,
      toggleOsd: run,
      toggleFullscreen: run,
      setAudioStreamIndex: run,
      setSubtitleStreamIndex: run,
      moveUp: run,
      moveDown: run,
      moveLeft: run,
      moveRight: run,
      select: run,
      pageUp: run,
      pageDown: run,
      setVolume: run,
      setRepeatMode: run,
      setShuffleMode: run,
      togglePictureInPicture: run,
      takeScreenshot: run,
      sendString: run,
      sendKey: run,
      playMediaSource: run,
      playTrailers: run,
      goHome: run,
      goToSettings: run,
    } satisfies Required<Parameters<typeof useWebSocket>[0]>;
    try {
      for (const state of [
        "active",
        "inactive",
        "background",
        "offline",
      ] as const) {
        AppState.currentState = state === "offline" ? "active" : state;
        const view = await renderHook(() =>
          useWebSocket({ ...commands, offline: state === "offline" }),
        );
        dispatch("GeneralCommand", {
          Name,
          Arguments: {
            Index: "2",
            Volume: "25",
            SeekPositionTicks: "10",
            Mode: "on",
            Key: "a",
            Text: "text",
            ItemIds: "item",
            ItemId: "item",
          },
        });
        const allowed =
          state === "active" ||
          (state !== "offline" && transport.includes(Name));
        expect(run).toHaveBeenCalledTimes(allowed && Name !== "Back" ? 1 : 0);
        expect(mockRouter.back).toHaveBeenCalledTimes(
          state === "active" && ["Back", "Stop"].includes(Name) ? 1 : 0,
        );
        expect(mockRouter.push).not.toHaveBeenCalled();
        await view.unmount();
        run.mockClear();
        mockRouter.back.mockClear();
      }
    } finally {
      alert.mockRestore();
    }
  },
);

test("a command received during a download cannot replay on an online player", async () => {
  const view = await renderHook(
    (offline: boolean) => useWebSocket({ ...props, offline }),
    { initialProps: true },
  );
  dispatch("Playstate", { Command: "Stop" });
  await view.rerender(false);
  expect(props.stopPlayback).not.toHaveBeenCalled();
});

test("only GeneralCommand and Playstate are subscribed — SyncPlay commands stay with the coordinator", async () => {
  await renderHook(() => useWebSocket(props));
  expect([...mockHandlers.keys()].sort()).toEqual([
    "GeneralCommand",
    "Playstate",
  ]);
});

test.each(["Pause", "Unpause", "Seek", "Stop"])(
  "a SyncPlayCommand %s frame is never delivered here",
  async (Command) => {
    await renderHook(() => useWebSocket(props));
    dispatch("SyncPlayCommand", { Command, PositionTicks: 420000000 });
    expect(props.togglePlay).not.toHaveBeenCalled();
    expect(props.seekPlayback).not.toHaveBeenCalled();
    expect(props.stopPlayback).not.toHaveBeenCalled();
    expect(mockRouter.back).not.toHaveBeenCalled();
  },
);

test("ordinary GeneralCommand pause still controls the player", async () => {
  await renderHook(() => useWebSocket(props));
  dispatch("GeneralCommand", { Name: "Pause" });
  expect(props.togglePlay).toHaveBeenCalledTimes(1);
});

// The film on screen gives way to a play from another client: the Stop sent
// right after is for the film that opens.
test.each([
  ["Playstate", { Command: "Stop" }],
  ["GeneralCommand", { Name: "Stop" }],
])("a stopped page keeps a %s Stop for the next player", async (type, data) => {
  hasStopped = true;
  await renderHook(() => useWebSocket({ ...props, offline: true }));
  dispatch(type, data);
  dispatch("Playstate", { Command: "PlayPause" });
  expect(mockHoldStop).toHaveBeenCalledTimes(1);
  expect(mockHoldStop.mock.calls[0][0]).toMatchObject({ Data: data });
  expect(props.stopPlayback).not.toHaveBeenCalled();
  expect(mockRouter.back).not.toHaveBeenCalled();
});

test.each(["Pause", "Unpause"])(
  "two %s frames before a render toggle only once",
  async (Command) => {
    let playing = Command === "Pause";
    const togglePlay = jest.fn(() => {
      playing = !playing;
    });
    await renderHook(() =>
      useWebSocket({ ...props, isPlaying: () => playing, togglePlay }),
    );
    dispatch("Playstate", { Command });
    dispatch("Playstate", { Command });
    expect(togglePlay).toHaveBeenCalledTimes(1);
    expect(playing).toBe(Command === "Unpause");
  },
);

test("a foreground Stop still returns to the previous page", async () => {
  await renderHook(() => useWebSocket(props));
  dispatch("Playstate", { Command: "Stop" });
  expect(props.stopPlayback).toHaveBeenCalledTimes(1);
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
});

// Frames are handled as they arrive: a second Stop would pop the page under
// the player, and a PlayPause would reach the player that was just destroyed.
test("frames after a Stop, before a render, leave the stopped player alone", async () => {
  await renderHook(() => useWebSocket(props));
  dispatch("Playstate", { Command: "Stop" });
  dispatch("Playstate", { Command: "Stop" });
  dispatch("Playstate", { Command: "PlayPause" });
  expect(props.stopPlayback).toHaveBeenCalledTimes(1);
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
  expect(props.togglePlay).not.toHaveBeenCalled();
});

// SeekPositionTicks is a nullable number; 0 means back to the start, not missing.
test.each([0, 420000000])(
  "ordinary Playstate seek reads %i ticks from the flat payload",
  async (SeekPositionTicks) => {
    await renderHook(() => useWebSocket(props));
    dispatch("Playstate", { Command: "Seek", SeekPositionTicks });
    expect(props.seekPlayback).toHaveBeenCalledWith(SeekPositionTicks);
  },
);

describe("GoToSettings", () => {
  test("opens the settings page in More on a phone", async () => {
    await renderHook(() => useWebSocket(props));
    dispatch("GeneralCommand", { Name: "GoToSettings" });
    expect(mockRouter.push).toHaveBeenCalledWith("/settings");
  });

  // TV has no More tab: Settings is a tab of its own there, and the settings
  // page in More cannot be reached.
  test("opens the Settings tab on TV", async () => {
    stubReactNative({ isTV: true });
    await renderHook(() => useWebSocket(props));
    dispatch("GeneralCommand", { Name: "GoToSettings" });
    expect(mockRouter.push).toHaveBeenCalledWith(
      "/(auth)/(tabs)/(tv-settings)",
    );
  });
});

// Picture in picture puts the app in the background, where the socket closes
// unless something holds it: a remote Stop, Pause or Play never reached the
// player and the PiP window kept playing.
describe("remote control in the background", () => {
  beforeEach(() => {
    AppState.currentState = "background";
  });

  afterEach(() => jest.restoreAllMocks());

  test.each(["Back", "GoHome", "GoToSettings", "DisplayMessage"])(
    "drops %s without acting on it now or on return",
    async (Name) => {
      const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      const view = await renderHook(() => useWebSocket(props));
      dispatch("GeneralCommand", {
        Name,
        Arguments: { Header: "Server", Text: "Message" },
      });
      AppState.currentState = "active";
      await view.rerender(undefined);
      expect(mockRouter.back).not.toHaveBeenCalled();
      expect(mockRouter.push).not.toHaveBeenCalled();
      expect(alert).not.toHaveBeenCalled();
    },
  );

  test("stops immediately and dismisses the stopped page once on return", async () => {
    const view = await renderHook(
      (isPlaybackStopped: boolean) =>
        useWebSocket({ ...props, isPlaybackStopped }),
      { initialProps: false },
    );
    dispatch("Playstate", { Command: "Stop" });
    expect(props.stopPlayback).toHaveBeenCalledTimes(1);
    await view.rerender(true);
    emitAppState("inactive");
    expect(mockRouter.back).not.toHaveBeenCalled();
    AppState.currentState = "active";
    emitAppState("active");
    emitAppState("active");
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });

  test("does not pop another page if the stopped player already unmounted", async () => {
    const view = await renderHook(() => useWebSocket(props));
    dispatch("Playstate", { Command: "Stop" });
    await view.unmount();
    emitAppState("active");
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  test("a paused player can resume, a stopped player releases its hold", async () => {
    const view = await renderHook(
      (isPlaybackStopped: boolean) =>
        useWebSocket({ ...props, isPlaying: () => false, isPlaybackStopped }),
      { initialProps: false },
    );
    expect(mockHeld).toBe(1);
    dispatch("GeneralCommand", { Name: "Unpause" });
    expect(props.togglePlay).toHaveBeenCalledTimes(1);
    hasStopped = true;
    await view.rerender(true);
    expect(mockHeld).toBe(0);
    dispatch("Playstate", { Command: "PlayPause" });
    expect(props.togglePlay).toHaveBeenCalledTimes(1);
  });

  test("keeps the socket while the player is up", async () => {
    const view = await renderHook(() => useWebSocket(props));
    expect(mockHeld).toBe(1);
    await view.unmount();
    expect(mockHeld).toBe(0);
  });

  test("takes no hold for offline playback", async () => {
    await renderHook(() => useWebSocket({ ...props, offline: true }));
    expect(mockHeld).toBe(0);
  });
});
