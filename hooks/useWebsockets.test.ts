import { renderHook } from "@testing-library/react-native";
import { Alert, AppState } from "react-native";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import { useWebSocket } from "./useWebsockets";

let mockMessage: { MessageType: string; Data: unknown } | null = null;
const mockClear = jest.fn(() => {
  mockMessage = null;
});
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
const mockRouter = { canGoBack: () => true, back: jest.fn(), push: jest.fn() };

jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => mockRouter,
}));
jest.mock("@/providers/WebSocketProvider", () => ({
  useWebSocketContext: () => ({
    lastMessage: mockMessage,
    clearLastMessage: mockClear,
    retainInBackground: mockRetain,
  }),
}));

const props = {
  isPlaying: true,
  isPlaybackStopped: false,
  handedOver: false,
  togglePlay: jest.fn(),
  stopPlayback: jest.fn(),
  seekPlayback: jest.fn(),
  offline: false,
};

beforeEach(() => {
  mockMessage = null;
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
  "DisplayMessage",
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
      isPlaying: Name !== "Unpause",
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
        mockMessage = {
          MessageType: "GeneralCommand",
          Data: {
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
          },
        };
        const view = await renderHook(() =>
          useWebSocket({ ...commands, offline: state === "offline" }),
        );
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
  mockMessage = { MessageType: "Playstate", Data: { Command: "Stop" } };
  const view = await renderHook(
    (offline: boolean) => useWebSocket({ ...props, offline }),
    { initialProps: true },
  );
  await view.rerender(false);
  expect(props.stopPlayback).not.toHaveBeenCalled();
});

test.each(["Pause", "Unpause", "Seek", "Stop"])(
  "leaves SyncPlay %s commands to the scheduled coordinator",
  async (Command) => {
    mockMessage = {
      MessageType: "SyncPlayCommand",
      Data: { Command, PositionTicks: 420000000 },
    };
    await renderHook(() => useWebSocket(props));
    expect(props.togglePlay).not.toHaveBeenCalled();
    expect(props.seekPlayback).not.toHaveBeenCalled();
    expect(props.stopPlayback).not.toHaveBeenCalled();
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(mockClear).not.toHaveBeenCalled();
  },
);

test("ordinary GeneralCommand pause still controls the player", async () => {
  mockMessage = { MessageType: "GeneralCommand", Data: { Name: "Pause" } };
  await renderHook(() => useWebSocket(props));
  expect(props.togglePlay).toHaveBeenCalledTimes(1);
  expect(mockClear).toHaveBeenCalledTimes(1);
});

// The film on screen gives way to a play from another client: a Stop sent
// right after it was taken by the old page, and the new film played on.
test("a page on its way out leaves a Stop to the one that takes its place", async () => {
  mockMessage = { MessageType: "Playstate", Data: { Command: "Stop" } };
  await renderHook(() =>
    useWebSocket({ ...props, isPlaybackStopped: true, handedOver: true }),
  );
  expect(mockMessage).not.toBeNull();

  await renderHook(() => useWebSocket(props));
  expect(props.stopPlayback).toHaveBeenCalledTimes(1);
  expect(mockMessage).toBeNull();
});

test("a foreground Stop still returns to the previous page", async () => {
  mockMessage = { MessageType: "Playstate", Data: { Command: "Stop" } };
  await renderHook(() => useWebSocket(props));
  expect(props.stopPlayback).toHaveBeenCalledTimes(1);
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
});

test.each([0, 420000000])(
  "ordinary Playstate seek reads %i ticks from the flat payload",
  async (SeekPositionTicks) => {
    mockMessage = {
      MessageType: "Playstate",
      Data: { Command: "Seek", SeekPositionTicks },
    };
    await renderHook(() => useWebSocket(props));
    expect(props.seekPlayback).toHaveBeenCalledWith(SeekPositionTicks);
  },
);

describe("GoToSettings", () => {
  test("opens the settings page in More on a phone", async () => {
    mockMessage = {
      MessageType: "GeneralCommand",
      Data: { Name: "GoToSettings" },
    };
    await renderHook(() => useWebSocket(props));
    expect(mockRouter.push).toHaveBeenCalledWith("/settings");
  });

  // TV has no More tab: Settings is a tab of its own there, and the settings
  // page in More cannot be reached.
  test("opens the Settings tab on TV", async () => {
    stubReactNative({ isTV: true });
    mockMessage = {
      MessageType: "GeneralCommand",
      Data: { Name: "GoToSettings" },
    };
    await renderHook(() => useWebSocket(props));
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
    "consumes %s without acting on it now or on return",
    async (Name) => {
      const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      mockMessage = {
        MessageType: "GeneralCommand",
        Data: { Name, Arguments: { Header: "Server", Text: "Message" } },
      };
      const view = await renderHook(() => useWebSocket(props));
      expect(mockClear).toHaveBeenCalledTimes(1);
      AppState.currentState = "active";
      await view.rerender(undefined);
      expect(mockRouter.back).not.toHaveBeenCalled();
      expect(mockRouter.push).not.toHaveBeenCalled();
      expect(alert).not.toHaveBeenCalled();
    },
  );

  test("stops immediately and dismisses the stopped page once on return", async () => {
    mockMessage = { MessageType: "Playstate", Data: { Command: "Stop" } };
    const view = await renderHook(
      (isPlaybackStopped: boolean) =>
        useWebSocket({ ...props, isPlaybackStopped }),
      { initialProps: false },
    );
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
    mockMessage = { MessageType: "Playstate", Data: { Command: "Stop" } };
    const view = await renderHook(() => useWebSocket(props));
    await view.unmount();
    emitAppState("active");
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  test("a paused player can resume, a stopped player releases its hold", async () => {
    mockMessage = { MessageType: "GeneralCommand", Data: { Name: "Unpause" } };
    const view = await renderHook(
      (isPlaybackStopped: boolean) =>
        useWebSocket({ ...props, isPlaying: false, isPlaybackStopped }),
      { initialProps: false },
    );
    expect(mockHeld).toBe(1);
    expect(props.togglePlay).toHaveBeenCalledTimes(1);
    mockMessage = { MessageType: "Playstate", Data: { Command: "PlayPause" } };
    await view.rerender(true);
    expect(mockHeld).toBe(0);
    expect(props.togglePlay).toHaveBeenCalledTimes(1);
    expect(mockMessage).toBeNull();
  });

  test("keeps the socket while the player is up", async () => {
    mockHeld = 0;
    const view = await renderHook(() => useWebSocket(props));
    expect(mockHeld).toBe(1);
    await view.unmount();
    expect(mockHeld).toBe(0);
  });

  test("takes no hold for offline playback", async () => {
    mockHeld = 0;
    await renderHook(() => useWebSocket({ ...props, offline: true }));
    expect(mockHeld).toBe(0);
  });
});
