import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { act, render, renderHook } from "@testing-library/react-native";
import { type PropsWithChildren, useRef } from "react";
import { AppState, type AppStateStatus, Platform, View } from "react-native";
import { PENDING_STOP_TTL_MS } from "@/constants/Playback";
import { useWebSocket } from "@/hooks/useWebsockets";
import { choosePlay } from "@/utils/cast/playTarget";
import { retainInBackground } from "@/utils/jellyfin/socketLifecycle";
import { enterVideoSession, useVideoSession } from "@/utils/videoSession";
import { useWebSocketContext, WebSocketProvider } from "./WebSocketProvider";

let mockApi: { basePath: string; accessToken: string } | null;
let mockHeaders: Record<string, string> = {};
let mockNetwork: { isConnected: boolean; serverConnected: boolean };
const mockCapabilities = jest.fn().mockResolvedValue(undefined);
const mockRetryExhaustion = jest.fn();
const mockQueryClient = {
  invalidateQueries: jest.fn(),
  cancelQueries: jest.fn().mockResolvedValue(undefined),
};
const mockRouter = { canGoBack: () => true, back: jest.fn(), push: jest.fn() };

jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => mockRouter,
}));

jest.mock("jotai", () => ({ useAtomValue: () => mockApi }));
jest.mock("@/providers/JellyfinProvider", () => ({ apiAtom: {} }));
jest.mock("@/providers/NetworkStatusProvider", () => ({
  useNetworkStatus: () => mockNetwork,
}));
jest.mock("@/hooks/useNetworkAwareQueryClient", () => ({
  useNetworkAwareQueryClient: () => mockQueryClient,
}));
jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  getSessionApi: () => ({ postFullCapabilities: mockCapabilities }),
}));
jest.mock("@/utils/customHeaders", () => ({
  ...jest.requireActual("@/utils/customHeaders/optionalHeaders"),
  getJellyfinHeaders: () => mockHeaders,
}));
jest.mock("@/utils/errors", () => ({ describeHttpResponse: () => undefined }));
jest.mock("@/utils/jellyfin/socketFailure", () => ({
  ...jest.requireActual("@/utils/jellyfin/socketFailure"),
  reportSocketFastRetriesExhausted: (...args: unknown[]) =>
    mockRetryExhaustion(...args),
}));

class TestSocket {
  static instances: TestSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  send = jest.fn();
  close = jest.fn(() => {
    this.readyState = 3;
    this.onclose?.({ code: 1000 });
  });

  constructor(
    readonly url: string,
    _protocols?: string[],
    readonly options?: { headers: Record<string, string> },
  ) {
    TestSocket.instances.push(this);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(MessageType: string, Data: unknown) {
    this.onmessage?.({ data: JSON.stringify({ MessageType, Data }) });
  }
  fail() {
    this.readyState = 3;
    // Native platforms commonly emit both for one failed connection.
    this.onerror?.({ message: "connection refused" });
    this.onclose?.({ code: 1006 });
  }
}

const originalWebSocket = globalThis.WebSocket;
const originalAppState = Object.getOwnPropertyDescriptor(
  AppState,
  "currentState",
);
const appStateListeners = new Set<(state: AppStateStatus) => void>();
const latestSocket = () =>
  TestSocket.instances[TestSocket.instances.length - 1];
const wrapper = ({ children }: PropsWithChildren) => (
  <WebSocketProvider>{children}</WebSocketProvider>
);
const advance = (milliseconds: number) =>
  act(async () => {
    jest.advanceTimersByTime(milliseconds);
  });
const failLatest = () => act(async () => latestSocket().fail());
const transition = (state: AppStateStatus) =>
  act(async () => {
    AppState.currentState = state;
    for (const listener of appStateListeners) listener(state);
  });

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockApi = {
    basePath: "https://jellyfin.example.com",
    accessToken: "test-token",
  };
  mockHeaders = {};
  mockNetwork = { isConnected: true, serverConnected: false };
  TestSocket.instances = [];
  appStateListeners.clear();
  globalThis.WebSocket = TestSocket as unknown as typeof WebSocket;
  Object.defineProperty(AppState, "currentState", {
    value: "active",
    writable: true,
    configurable: true,
  });
  jest.spyOn(AppState, "addEventListener").mockImplementation((_, listener) => {
    appStateListeners.add(listener);
    return { remove: () => appStateListeners.delete(listener) };
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});
afterAll(() => {
  globalThis.WebSocket = originalWebSocket;
  if (originalAppState)
    Object.defineProperty(AppState, "currentState", originalAppState);
});

const stopPlayback = jest.fn();
function Player() {
  const stopped = useRef(false);
  useVideoSession();
  useWebSocket({
    isPlaying: () => true,
    isPlaybackStopped: false,
    hasStopped: () => stopped.current,
    togglePlay: jest.fn(),
    stopPlayback: () => {
      stopped.current = true;
      stopPlayback();
    },
    offline: false,
  });
  return null;
}

// iOS sends no User-Agent with a WebSocket handshake unless the app gives one,
// and a gateway can take a request without it for a bot (#1428).
test("says which app opens the socket", async () => {
  await render(<View />, { wrapper });

  expect(latestSocket().options?.headers["User-Agent"]).toMatch(
    /^Streamyfin\//,
  );
});

test.each(["Playstate", "GeneralCommand"])(
  "delivers a %s Stop during launch once when the player mounts",
  async (type) => {
    const view = await render(<View />, { wrapper });
    latestSocket().receive("Play", { ItemIds: ["movie"] });
    latestSocket().receive(
      type,
      type === "Playstate" ? { Command: "Stop" } : { Name: "Stop" },
    );
    latestSocket().receive("KeepAlive", {});
    await view.rerender(<Player />);
    expect(stopPlayback).toHaveBeenCalledTimes(1);
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    await view.rerender(<Player key='next' />);
    expect(stopPlayback).toHaveBeenCalledTimes(1);
  },
);

test("a background listener does not swallow a Stop before the JS player mounts", async () => {
  const { result } = await renderHook(useWebSocketContext, { wrapper });
  const listener = jest.fn();
  result.current.subscribe("Playstate", listener);
  latestSocket().receive("Play", { ItemIds: ["movie"] });
  latestSocket().receive("Playstate", { Command: "Stop" });
  expect(listener).toHaveBeenCalledTimes(1);
  expect(result.current.consumePendingStop()?.Data).toEqual({
    Command: "Stop",
  });
});

test("expired, superseded and SyncPlay Stops never reach a new player", async () => {
  const { result } = await renderHook(useWebSocketContext, { wrapper });
  latestSocket().receive("Playstate", { Command: "Stop" });
  await advance(PENDING_STOP_TTL_MS + 1);
  expect(result.current.consumePendingStop()).toBeNull();
  latestSocket().receive("Playstate", { Command: "Stop" });
  latestSocket().receive("Play", { ItemIds: ["next"] });
  latestSocket().receive("SyncPlayCommand", { Command: "Stop" });
  expect(result.current.consumePendingStop()).toBeNull();
});

test("a pending Stop stays with the launch it cancelled", async () => {
  const { result } = await renderHook(useWebSocketContext, { wrapper });
  latestSocket().receive("Play", { ItemIds: ["movie"] });
  latestSocket().receive("Playstate", { Command: "Stop" });
  // A newer play since the Stop starts a different launch: it must not
  // inherit the first one's cancel.
  choosePlay();
  expect(result.current.consumePendingStop()).toBeNull();
});

test("a live Stop never stops the next player", async () => {
  const view = await render(<Player />, { wrapper });
  latestSocket().receive("Playstate", { Command: "Stop" });
  expect(stopPlayback).toHaveBeenCalledTimes(1);
  await view.rerender(<Player key='next' />);
  expect(stopPlayback).toHaveBeenCalledTimes(1);
});

// The native player holds a video session with no useWebSocket of its own.
test("a Stop sent to an open player is not kept for the next one", async () => {
  const { result } = await renderHook(useWebSocketContext, { wrapper });
  latestSocket().receive("Play", { ItemIds: ["movie"] });
  const leave = enterVideoSession();
  latestSocket().receive("Playstate", { Command: "Stop" });
  leave();
  expect(result.current.consumePendingStop()).toBeNull();
});

// A local play sends no Play frame, and the native coordinator subscribes to
// both Stop types even when the JS player is the one opening.
test.each([
  ["Playstate", { Command: "Stop" }],
  ["GeneralCommand", { Name: "Stop" }],
])(
  "keeps a %s Stop for the local play it follows, not for a later one",
  async (type, stop) => {
    const { result } = await renderHook(useWebSocketContext, { wrapper });
    const listener = jest.fn();
    result.current.subscribe(type, listener);

    choosePlay();
    latestSocket().receive(type, stop);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(result.current.consumePendingStop()?.Data).toEqual(stop);

    latestSocket().receive(type, stop);
    choosePlay();
    expect(result.current.consumePendingStop()).toBeNull();
  },
);

// The player on its way opens all the same, whatever happens to the socket.
test("a Stop outlives a network change, and still never stops a later play", async () => {
  const view = await renderHook(useWebSocketContext, { wrapper });
  const changeNetwork = async () => {
    for (const isConnected of [false, true]) {
      mockNetwork = { ...mockNetwork, isConnected };
      await view.rerender({});
    }
  };

  choosePlay();
  latestSocket().receive("Playstate", { Command: "Stop" });
  await changeNetwork();
  expect(TestSocket.instances).toHaveLength(2);
  expect(view.result.current.consumePendingStop()?.Data).toEqual({
    Command: "Stop",
  });

  latestSocket().receive("Playstate", { Command: "Stop" });
  await changeNetwork();
  choosePlay();
  expect(view.result.current.consumePendingStop()).toBeNull();
});

const exhaustFastRetries = async () => {
  for (let i = 0; i < 5; i++) {
    await failLatest();
    await advance(10000);
  }
  await failLatest();
};

test("a twenty-minute outage keeps capped slow retries and recovers without relaunch", async () => {
  const view = await renderHook(useWebSocketContext, { wrapper });
  await exhaustFastRetries();
  expect(TestSocket.instances).toHaveLength(6);
  await advance(59999);
  expect(TestSocket.instances).toHaveLength(6);
  await advance(1);
  for (let i = 1; i < 20; i++) {
    await failLatest();
    await advance(60000);
  }
  expect(TestSocket.instances).toHaveLength(26);
  await act(async () => latestSocket().open());
  expect(view.result.current.isConnected).toBe(true);
  expect(mockRetryExhaustion).not.toHaveBeenCalled();
  // Opening a socket restores the fast window for its next interruption.
  await failLatest();
  await advance(10000);
  expect(TestSocket.instances).toHaveLength(27);
});

test("HTTP Retry recovery cancels a slow deadline and opens immediately with a fresh retry window", async () => {
  const view = await renderHook(useWebSocketContext, { wrapper });
  await exhaustFastRetries();
  const oldSocket = latestSocket();
  mockNetwork = { ...mockNetwork, serverConnected: true };
  await view.rerender(undefined);
  expect(TestSocket.instances).toHaveLength(7);
  // The server can still be finishing startup. Retry quickly after this miss.
  await failLatest();
  await advance(10000);
  expect(TestSocket.instances).toHaveLength(8);
  await act(async () => latestSocket().open());
  await advance(60000);
  expect(TestSocket.instances).toHaveLength(8);
  await act(async () => oldSocket.fail());
  expect(view.result.current.isConnected).toBe(true);
});

test.each([0, 1])(
  "HTTP recovery preserves a healthy socket in state %s",
  async (state) => {
    const view = await renderHook(useWebSocketContext, { wrapper });
    const socket = latestSocket();
    if (state === 1) await act(async () => socket.open());
    mockNetwork = { ...mockNetwork, serverConnected: true };
    await view.rerender(undefined);
    expect(TestSocket.instances).toHaveLength(1);
    expect(socket.close).not.toHaveBeenCalled();
    expect(view.result.current.isConnected).toBe(state === 1);
  },
);

test("logout cancels recovery and stale socket events cannot reconnect old credentials", async () => {
  const view = await renderHook(useWebSocketContext, { wrapper });
  await exhaustFastRetries();
  const oldSocket = latestSocket();
  mockApi = null;
  await view.rerender(undefined);
  mockNetwork = { ...mockNetwork, serverConnected: true };
  await view.rerender(undefined);
  await act(async () => oldSocket.fail());
  await advance(120000);
  expect(TestSocket.instances).toHaveLength(6);
  expect(view.result.current.isConnected).toBe(false);
});

test("provider teardown cancels slow retries and ignores late failures", async () => {
  const view = await renderHook(useWebSocketContext, { wrapper });
  await exhaustFastRetries();
  const oldSocket = latestSocket();
  await view.unmount();
  await act(async () => oldSocket.fail());
  await advance(120000);
  expect(TestSocket.instances).toHaveLength(6);
});

test("background without native playback cancels slow retries until foreground", async () => {
  const view = await renderHook(useWebSocketContext, { wrapper });
  await exhaustFastRetries();
  await transition("background");
  mockNetwork = { ...mockNetwork, serverConnected: true };
  await view.rerender(undefined);
  await advance(120000);
  expect(TestSocket.instances).toHaveLength(6);
  await transition("active");
  expect(TestSocket.instances).toHaveLength(7);
  await act(async () => latestSocket().open());
  expect(view.result.current.isConnected).toBe(true);
});

test("Play subscribers receive the app state recorded at receipt", async () => {
  const view = await renderHook(useWebSocketContext, { wrapper });
  const release = view.result.current.retainInBackground();
  const handler = jest.fn();
  view.result.current.subscribe("Play", handler);
  const data = { ItemIds: ["item-2"] };
  try {
    await transition("background");
    await act(async () => {
      latestSocket().onmessage?.({
        data: JSON.stringify({ MessageType: "Play", Data: data }),
      });
    });
  } finally {
    await transition("active");
    release();
  }
  expect(handler).toHaveBeenCalledWith(
    data,
    expect.objectContaining({ receivedInBackground: true }),
  );
});

test.each(["inactive", "background"] as const)(
  "a command received while %s cannot navigate, then or on return",
  async (state) => {
    await render(<Player />, { wrapper });
    await transition(state);
    await act(async () => {
      latestSocket().receive("GeneralCommand", { Name: "GoHome" });
    });
    await transition("active");
    expect(mockRouter.push).not.toHaveBeenCalled();
  },
);

test("retained native PiP permits slow recovery, and releasing the lease stops it", async () => {
  const view = await renderHook(useWebSocketContext, { wrapper });
  const release = view.result.current.retainInBackground();
  await transition("background");
  await exhaustFastRetries();
  await advance(60000);
  expect(TestSocket.instances).toHaveLength(7);
  await failLatest();
  await act(async () => release());
  await advance(120000);
  expect(TestSocket.instances).toHaveLength(7);
  expect(view.result.current.isConnected).toBe(false);
});

// The audio session plays outside React and takes the same lease through the
// module, which the provider must have registered its socket into.
test("a lease taken outside React holds the socket in the background like native PiP", async () => {
  await renderHook(useWebSocketContext, { wrapper });
  const release = retainInBackground();
  await transition("background");
  await exhaustFastRetries();
  await advance(60000);
  expect(TestSocket.instances).toHaveLength(7);
  await failLatest();
  await act(async () => release());
  await advance(120000);
  expect(TestSocket.instances).toHaveLength(7);
});

// The audio paused while the app was away, and the socket closed with its
// lease. Resumed from the lock screen, it played on out of the server's reach.
test("a lease taken again outside React in the background opens the socket again", async () => {
  const view = await renderHook(useWebSocketContext, { wrapper });
  await act(async () => latestSocket().open());
  let release = retainInBackground();
  await transition("background");
  expect(view.result.current.isConnected).toBe(true);
  await act(async () => release());
  expect(view.result.current.isConnected).toBe(false);

  await act(async () => {
    release = retainInBackground();
  });
  expect(TestSocket.instances).toHaveLength(2);
  await act(async () => latestSocket().open());
  expect(view.result.current.isConnected).toBe(true);
  await act(async () => release());
  expect(view.result.current.isConnected).toBe(false);
});

test("a reachable server rejecting upgrades is reported once while slow retries continue", async () => {
  mockNetwork = { ...mockNetwork, serverConnected: true };
  await renderHook(useWebSocketContext, { wrapper });
  await exhaustFastRetries();
  await advance(0);
  expect(mockRetryExhaustion).toHaveBeenCalledTimes(1);
  await advance(60000);
  await failLatest();
  await advance(60000);
  expect(TestSocket.instances).toHaveLength(8);
  expect(mockRetryExhaustion).toHaveBeenCalledTimes(1);
});

// A download holds no lease, so the socket closes behind it. An online video
// swapped in while the app was away then played on out of reach.
test("a lease taken in the background reopens the socket closed on the way there", async () => {
  const view = await renderHook(useWebSocketContext, { wrapper });
  await act(async () => latestSocket().open());
  await transition("background");
  expect(view.result.current.isConnected).toBe(false);

  let release!: () => void;
  await act(async () => {
    release = view.result.current.retainInBackground();
  });
  expect(TestSocket.instances).toHaveLength(2);
  await act(async () => latestSocket().open());
  expect(view.result.current.isConnected).toBe(true);

  // A second lease shares the socket, and the last one out closes it.
  await act(async () => view.result.current.retainInBackground()());
  expect(TestSocket.instances).toHaveLength(2);
  await act(async () => release());
  expect(view.result.current.isConnected).toBe(false);
});

test("LibraryChanged invalidates shared filter queries alongside library items", async () => {
  await renderHook(useWebSocketContext, { wrapper });
  const socket = latestSocket();
  await act(async () => socket.open());
  await act(async () => {
    socket.onmessage?.({
      data: JSON.stringify({
        MessageType: "LibraryChanged",
        Data: { ItemsAdded: ["item-1"] },
      }),
    });
  });
  await advance(1000);
  expect(mockQueryClient.invalidateQueries).toHaveBeenCalledWith({
    queryKey: ["filters"],
  });
  expect(mockQueryClient.invalidateQueries).toHaveBeenCalledWith({
    queryKey: ["library-items"],
  });
});

// Jellyfin sends it when a song starts. Without this the album just played was
// missing from the start tab's shortcuts until a pull to refresh.
test("UserDataChanged refreshes what a music library last played", async () => {
  await render(<View />, { wrapper });
  await act(async () => {
    latestSocket().open();
    latestSocket().receive("UserDataChanged", {
      UserDataList: [{ ItemId: "song-1" }],
    });
  });
  await advance(800);

  for (const queryKey of [
    ["music-recently-played"],
    ["music-frequently-played"],
  ]) {
    expect(mockQueryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey,
    });
  }
});

// React Query reuses a first load that is still running, and that one may have
// left the server before the song was played.
test("UserDataChanged asks again when the start tab was still loading", async () => {
  const queryClient = new QueryClient();
  const answers: ((albums: string[]) => void)[] = [];
  const observer = new QueryObserver(queryClient, {
    queryKey: ["music-recently-played", "library-1", "user-1"],
    queryFn: () =>
      new Promise<string[]>((resolve) => {
        answers.push(resolve);
      }),
  });
  const leave = observer.subscribe(() => {});
  mockQueryClient.cancelQueries.mockImplementation((filters) =>
    queryClient.cancelQueries(filters),
  );
  mockQueryClient.invalidateQueries.mockImplementation((filters) =>
    queryClient.invalidateQueries(filters),
  );
  try {
    await render(<View />, { wrapper });
    await act(async () => {
      latestSocket().open();
      latestSocket().receive("UserDataChanged", {
        UserDataList: [{ ItemId: "song-1" }],
      });
    });
    await advance(800);

    expect(answers).toHaveLength(2);
    await act(async () => {
      answers[0](["before the play"]);
      answers[1](["after the play"]);
    });
    await advance(0);
    expect(observer.getCurrentResult().data).toEqual(["after the play"]);
  } finally {
    leave();
    queryClient.clear();
    mockQueryClient.cancelQueries.mockReset().mockResolvedValue(undefined);
    mockQueryClient.invalidateQueries.mockReset();
  }
});

// OkHttp throws on such a value inside a native method that has no promise to
// reject: the app would stop, and the crash report would quote the value.
test("Android opens the socket without a header value OkHttp refuses", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  mockHeaders = { "X-Gateway": "clé", "X-Plain": "invented" };

  await render(<View />, { wrapper });

  const sent = latestSocket().options?.headers;
  expect(sent).toMatchObject({ "X-Plain": "invented" });
  expect(sent).not.toHaveProperty("X-Gateway");
});
