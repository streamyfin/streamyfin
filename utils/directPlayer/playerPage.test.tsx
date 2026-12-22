import { router, Stack, useLocalSearchParams } from "expo-router";
import { act, renderRouter, screen } from "expo-router/testing-library";
import { useEffect, useRef, useState } from "react";
import { Text } from "react-native";
import { useWebSocket } from "@/hooks/useWebsockets";
import { openPlayerPage, useStopBeforeLeaving } from "./playerPage";

// Which pages stay mounted is the router's answer: the unit config's stub of
// it would pass whatever is called.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));

type SocketMessage = { MessageType: string; Data: unknown } | null;
/** The socket's slot: one message, kept until a page takes it. */
const mockSlot = {
  message: null as SocketMessage,
  readers: new Set<() => void>(),
  set(message: SocketMessage) {
    mockSlot.message = message;
    for (const read of mockSlot.readers) read();
  },
};
jest.mock("@/providers/WebSocketProvider", () => {
  const { useSyncExternalStore } = jest.requireActual("react");
  const subscribe = (read: () => void) => {
    mockSlot.readers.add(read);
    return () => mockSlot.readers.delete(read);
  };
  const clearLastMessage = () => mockSlot.set(null);
  const retainInBackground = () => () => {};
  return {
    useWebSocketContext: () => ({
      lastMessage: useSyncExternalStore(subscribe, () => mockSlot.message),
      clearLastMessage,
      retainInBackground,
    }),
  };
});
const sendStop = () =>
  mockSlot.set({ MessageType: "Playstate", Data: { Command: "Stop" } });

/** What the player pages did, in order. */
const log: string[] = [];
let stopPage: () => void;
/** Runs once, as a page stops: it is on its way out and still mounted. */
let onStop: (() => void) | undefined;

/** The player page (app/(auth)/player/direct-player.tsx), down to how it leaves. */
function PlayerPage() {
  const params = useLocalSearchParams<{
    itemId: string;
    playbackPosition: string;
  }>();
  const film = `${params.itemId}@${params.playbackPosition}`;
  const [openedOn] = useState(film);
  const stopped = useRef(false);
  const [isPlaybackStopped, setPlaybackStopped] = useState(false);
  const stop = () => {
    if (!stopped.current) log.push(`stop ${openedOn}`);
    stopped.current = true;
    setPlaybackStopped(true);
    const run = onStop;
    onStop = undefined;
    run?.();
  };
  const handedOver = useStopBeforeLeaving(useRef(stop), stopped);
  useEffect(() => {
    stopPage = stop;
    log.push(`open ${openedOn}`);
    return () => {
      log.push(`close ${openedOn}`);
    };
  }, [openedOn]);
  useWebSocket({
    isPlaying: true,
    isPlaybackStopped,
    handedOver,
    togglePlay: () => {},
    stopPlayback: stop,
    offline: false,
  });
  return <Text>{film}</Text>;
}

const start = (initialUrl = "/") =>
  renderRouter(
    {
      _layout: () => <Stack />,
      "(auth)/(tabs)/index": () => <Text>Home</Text>,
      "(auth)/settings": () => <Text>Settings</Text>,
      "(auth)/player/_layout": () => <Stack />,
      "(auth)/player/direct-player": PlayerPage,
    },
    { initialUrl },
  );
const play = (itemId: string, playbackPositionTicks = 0) =>
  openPlayerPage({ itemId, offline: false, playbackPositionTicks });
const back = () => act(async () => router.back());

beforeEach(() => {
  log.length = 0;
  mockSlot.message = null;
  onStop = undefined;
});

test("opens over the screen in use, and goes back to it", async () => {
  await start();
  await act(async () => play("a"));
  await back();

  expect(log).toEqual(["open a@0", "stop a@0", "close a@0"]);
  expect(screen.getByText("Home")).toBeTruthy();
});

test.each([
  ["another film", "b", 0],
  ["the same film at another position", "a", 900],
  ["the same film at the same position", "a", 0],
])("stops the film on screen for %s", async (_, itemId, position) => {
  await start();
  await act(async () => play("a"));
  await act(async () => play(itemId, position));
  const next = `${itemId}@${position}`;
  expect(log).toEqual(["open a@0", "stop a@0", "close a@0", `open ${next}`]);

  // No player is left behind the new one.
  await back();
  expect(screen.getByText("Home")).toBeTruthy();
});

test.each(["Home", "a film"])(
  "plays the last of two that arrive together over %s",
  async (under) => {
    await start();
    if (under === "a film") await act(async () => play("a"));
    log.length = 0;
    await act(async () => {
      play("b");
      play("c");
    });
    expect(log.filter((entry) => entry.startsWith("open"))).toEqual([
      "open c@0",
    ]);
    expect(screen.getByText("c@0")).toBeTruthy();

    await back();
    expect(screen.getByText("Home")).toBeTruthy();
  },
);

test("stops a film left playing under another screen", async () => {
  await start();
  await act(async () => play("a"));
  await act(async () => router.push("/(auth)/settings" as any));
  await act(async () => play("b"));

  expect(log).toEqual(["open a@0", "stop a@0", "open b@0"]);
  expect(screen.getByText("b@0")).toBeTruthy();

  // The stopped film is not a screen to come back to.
  await back();
  expect(screen.getByText("Home")).toBeTruthy();
});

test("opens nothing when the film on screen is left right after", async () => {
  await start();
  await act(async () => play("a"));
  await act(async () => {
    play("b");
    router.back();
  });

  expect(log).toEqual(["open a@0", "stop a@0", "close a@0"]);
  expect(screen.getByText("Home")).toBeTruthy();
});

test.each([[["b"]], [["b", "c"]]])(
  "never takes the screen behind a film that is closing, for %j",
  async (films) => {
    await start();
    await act(async () => play("a"));
    await act(async () => {
      stopPage();
      router.back();
      for (const film of films) play(film);
    });
    if (!screen.queryByText("Home")) await back();
    expect(screen.getByText("Home")).toBeTruthy();
  },
);

// A remote Stop with no screen to go back to leaves the page up.
test("opens over a stopped page that stayed up", async () => {
  await start("/player/direct-player?itemId=a&playbackPosition=0");
  await act(async () => stopPage());
  await act(async () => play("b"));
  expect(screen.getByText("b@0")).toBeTruthy();
  expect(log).toEqual(["open a@0", "stop a@0", "open b@0"]);

  // Still not one to take once it is on screen again: it would never load.
  await back();
  await act(async () => play("c"));
  expect(log.at(-1)).toBe("open c@0");
});

test.each(["on screen", "under another screen"])(
  "plays the last of two that arrive together over a stopped page %s",
  async (where) => {
    await start("/player/direct-player?itemId=a&playbackPosition=0");
    if (where !== "on screen")
      await act(async () => router.push("/(auth)/settings" as any));
    await act(async () => stopPage());
    log.length = 0;
    await act(async () => {
      play("b");
      play("c");
    });
    expect(log).toEqual(["open c@0"]);
    expect(screen.getByText("c@0")).toBeTruthy();

    // The next one stops it: no other player is left under it.
    await act(async () => play("d"));
    expect(log).toEqual(["open c@0", "stop c@0", "close c@0", "open d@0"]);
  },
);

test("opens over a stopped page after a play that never came up", async () => {
  await start("/player/direct-player?itemId=a&playbackPosition=0");
  await act(async () => stopPage());
  await act(async () => {
    play("b");
    router.back();
  });
  expect(log).toEqual(["open a@0", "stop a@0"]);

  await act(async () => play("c"));
  expect(log.at(-1)).toBe("open c@0");
});

// Who a Stop is for when it comes in between two pages.
test("a Stop sent while Back closes a film is not kept for the next one", async () => {
  await start();
  await act(async () => play("a"));
  onStop = sendStop;
  await back();
  expect(mockSlot.message).toBeNull();

  await act(async () => play("b"));
  expect(log).toEqual(["open a@0", "stop a@0", "close a@0", "open b@0"]);
});

test.each([
  ["a play from another client", () => play("b")],
  [
    "the next episode",
    () =>
      router.replace(
        "/player/direct-player?itemId=b&playbackPosition=0" as any,
      ),
  ],
])("a Stop sent right after %s stops the new film", async (_, openNext) => {
  await start();
  await act(async () => play("a"));
  onStop = sendStop;
  await act(async () => openNext());
  expect(log.filter((entry) => entry.endsWith("b@0"))).toEqual([
    "open b@0",
    "stop b@0",
    "close b@0",
  ]);
  expect(screen.getByText("Home")).toBeTruthy();
});

test("a Stop sent right after a play over a stopped page stops the new film", async () => {
  await start("/player/direct-player?itemId=a&playbackPosition=0");
  await act(async () => stopPage());
  await act(async () => {
    play("b");
    sendStop();
  });
  expect(log).toEqual([
    "open a@0",
    "stop a@0",
    "open b@0",
    "stop b@0",
    "close b@0",
  ]);
});

test("a stopped page under the film on screen does not take the Stop of the next one", async () => {
  await start("/player/direct-player?itemId=a&playbackPosition=0");
  await act(async () => stopPage());
  await act(async () => play("b"));
  await act(async () => {
    play("c");
    sendStop();
  });
  expect(log.slice(-3)).toEqual(["open c@0", "stop c@0", "close c@0"]);
});

test("a Stop for a play that never came up is not kept for the next one", async () => {
  await start("/player/direct-player?itemId=a&playbackPosition=0");
  await act(async () => stopPage());
  await act(async () => {
    play("b");
    sendStop();
    router.back();
  });
  expect(mockSlot.message).toBeNull();

  await act(async () => play("c"));
  expect(log.at(-1)).toBe("open c@0");
});
