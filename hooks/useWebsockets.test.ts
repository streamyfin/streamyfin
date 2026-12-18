import { renderHook } from "@testing-library/react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { useWebSocket } from "./useWebsockets";

// What the hook subscribed to, by message type — the subscription replaces
// the old lastMessage slot, so the test dispatches through these mockHandlers.
const mockHandlers = new Map<string, (data: unknown) => void>();
const mockRouter = { canGoBack: () => true, back: jest.fn(), push: jest.fn() };

jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => mockRouter,
}));
jest.mock("@/providers/WebSocketProvider", () => ({
  useWebSocketContext: () => ({
    consumePendingStop: () => null,
    subscribe: (type: string, handler: (data: unknown) => void) => {
      mockHandlers.set(type, handler);
      return () => {
        if (mockHandlers.get(type) === handler) mockHandlers.delete(type);
      };
    },
  }),
}));

const props = {
  isPlaying: () => true,
  togglePlay: jest.fn(),
  stopPlayback: jest.fn(),
  seekPlayback: jest.fn(),
  offline: false,
};

// The handlers call props/router mocks only — no React state, no act needed.
const dispatch = (type: string, data: unknown) =>
  mockHandlers.get(type)?.(data);

beforeEach(() => {
  mockHandlers.clear();
  stubReactNative({ isTV: false });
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

test("ordinary Playstate seek reads the flat payload", async () => {
  await renderHook(() => useWebSocket(props));
  dispatch("Playstate", { Command: "Seek", SeekPositionTicks: 420000000 });
  expect(props.seekPlayback).toHaveBeenCalledWith(420000000);
});

// SeekPositionTicks is a nullable number; 0 means back to the start, not missing.
test("ordinary Playstate seek of 0 still seeks", async () => {
  await renderHook(() => useWebSocket(props));
  dispatch("Playstate", { Command: "Seek", SeekPositionTicks: 0 });
  expect(props.seekPlayback).toHaveBeenCalledWith(0);
});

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
