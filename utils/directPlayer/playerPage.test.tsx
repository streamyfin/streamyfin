import { router, Stack, useLocalSearchParams } from "expo-router";
import { act, renderRouter, screen } from "expo-router/testing-library";
import { useEffect, useRef, useState } from "react";
import { AppState, Text } from "react-native";
import { useWebSocket } from "@/hooks/useWebsockets";
import {
  useWebSocketContext,
  WebSocketProvider,
} from "@/providers/WebSocketProvider";
import { choosePlay, chooseRemotePlay } from "@/utils/cast/playTarget";
import { useVideoSession } from "@/utils/videoSession";
import { openPlayerPage, useStopBeforeLeaving } from "./playerPage";

// Which pages stay mounted is the router's answer: the unit config's stub of
// it would pass whatever is called.
jest.mock("expo-router", () => {
  // The router reports a held removal from a layout effect on a device, before
  // the screen takes the focus, and after it in Node, which this tells apart.
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { product: "ReactNative" },
  });
  return jest.requireActual("expo-router/build/index");
});

jest.mock("jotai", () => ({
  ...jest.requireActual("jotai"),
  useAtomValue: () => mockApi,
}));
jest.mock("@/providers/JellyfinProvider", () => ({ apiAtom: {} }));
jest.mock("@/providers/NetworkStatusProvider", () => ({
  useNetworkStatus: () => ({ isConnected: true, serverConnected: true }),
}));
jest.mock("@/hooks/useNetworkAwareQueryClient", () => ({
  useNetworkAwareQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  getSessionApi: () => ({ postFullCapabilities: async () => {} }),
}));
const mockApi = {
  basePath: "https://jellyfin.example.com",
  accessToken: "test-token",
};

/** The socket is the only part of the provider that is not the real one. */
let socket: { onmessage?: (event: { data: string }) => void };
const originalWebSocket = globalThis.WebSocket;
beforeAll(() => {
  globalThis.WebSocket = class {
    onmessage?: (event: { data: string }) => void;
    constructor() {
      socket = this;
    }
    close() {}
  } as unknown as typeof WebSocket;
});
afterAll(() => {
  globalThis.WebSocket = originalWebSocket;
});
const receive = (MessageType: string, Data?: unknown) =>
  socket.onmessage?.({ data: JSON.stringify({ MessageType, Data }) });
const sendStop = () => receive("Playstate", { Command: "Stop" });

/** Opens the page on a Play frame, as NativePlayerProvider does. */
function RemotePlays() {
  const { subscribe } = useWebSocketContext();
  useEffect(
    () =>
      subscribe("Play", (data) => {
        const request = chooseRemotePlay(data);
        if (request) openPlayerPage(request);
      }),
    [subscribe],
  );
  return <Stack />;
}

/** What the player pages did, in order. */
const log: string[] = [];
let stopPage: () => void;
/** Runs once, as a page stops: it is on its way out and still mounted. */
let onStop: (() => void) | undefined;
/** Runs once, as a page is unmounted: the one under it is still there. */
let onClose: (() => void) | undefined;
/** Runs once, as a stopped page renders: the one that replaces it is not up. */
let onStopped: (() => void) | undefined;

/** The player page (app/(auth)/player/direct-player.tsx), down to how it leaves. */
function PlayerPage() {
  const params = useLocalSearchParams<{
    itemId: string;
    playbackPosition: string;
  }>();
  useVideoSession();
  const film = `${params.itemId}@${params.playbackPosition}`;
  const [openedOn] = useState(film);
  const stopped = useRef(false);
  const [isPlaybackStopped, setPlaybackStopped] = useState(false);
  const stop = () => {
    // The page writes where it stopped to the route, as the real one does.
    if (AppState.currentState === "active")
      router.setParams({ playbackPosition: "77" });
    if (!stopped.current) log.push(`stop ${openedOn}`);
    stopped.current = true;
    setPlaybackStopped(true);
    const run = onStop;
    onStop = undefined;
    run?.();
  };
  useEffect(() => {
    if (!isPlaybackStopped) return;
    const run = onStopped;
    onStopped = undefined;
    run?.();
  }, [isPlaybackStopped]);
  const isUnderNextFilm = useStopBeforeLeaving(useRef(stop), stopped);
  // biome-ignore lint/correctness/useExhaustiveDependencies(stop): opens and closes with the film, as the player page does
  useEffect(() => {
    stopPage = stop;
    log.push(`open ${openedOn}`);
    return () => {
      log.push(`close ${openedOn}`);
      const run = onClose;
      onClose = undefined;
      run?.();
    };
  }, [openedOn]);
  useWebSocket({
    isPlaying: () => true,
    isPlaybackStopped,
    hasStopped: () => stopped.current,
    togglePlay: () => {},
    stopPlayback: stop,
    offline: false,
  });
  return (
    <>
      <Text>{film}</Text>
      {!isUnderNextFilm && <Text>{`controls of ${params.itemId}`}</Text>}
    </>
  );
}

const start = (initialUrl = "/") =>
  renderRouter(
    {
      _layout: () => (
        <WebSocketProvider>
          <RemotePlays />
        </WebSocketProvider>
      ),
      "(auth)/(tabs)/index": () => <Text>Home</Text>,
      "(auth)/settings": () => <Text>Settings</Text>,
      "(auth)/player/_layout": () => <Stack />,
      "(auth)/player/direct-player": PlayerPage,
    },
    { initialUrl },
  );
const play = (itemId: string, StartPositionTicks = 0) =>
  receive("Play", { ItemIds: [itemId], StartPositionTicks });
/** A play pressed in the app: no frame says so. */
const playHere = (itemId: string) => {
  choosePlay();
  router.push(
    `/player/direct-player?itemId=${itemId}&playbackPosition=0` as any,
  );
};
const nextEpisode = (itemId: string) =>
  router.replace(
    `/player/direct-player?itemId=${itemId}&playbackPosition=0` as any,
  );
const back = () => act(async () => router.back());
/** The pages whose controls are mounted, on screen or under another page. */
const controls = () =>
  screen
    .queryAllByText(/^controls of /, { includeHiddenElements: true })
    .map((node) => node.props.children);
/** The native screens around a text, the app's own stack first. */
const nativeScreens = (text: string) => {
  const found = [];
  for (let node = screen.getByText(text).parent; node; node = node.parent)
    if (node.type === "RNSScreen") found.unshift(node.props);
  return found;
};
/**
 * iOS starts to bring the player in. From the second film on, the native stack
 * inside the player is a reused one, and it says at once that its page is there.
 */
const startOpening = (text: string, innerStack = "a reused") => {
  const screens = nativeScreens(text);
  for (const props of screens) props.onWillAppear();
  if (innerStack === "a reused") screens.at(-1)?.onAppear();
};
/** iOS has brought a screen in, then starts to take one out. */
const appear = (text: string) => {
  for (const props of nativeScreens(text)) props.onAppear();
};
const disappear = (text: string) => {
  for (const props of nativeScreens(text)) props.onWillDisappear();
};
/** What react-native-screens sends when iOS takes off a page that holds on. */
const takeOff = (text: string) => {
  const screens = nativeScreens(text);
  disappear(text);
  screens[0].onNativeDismissCancelled({ nativeEvent: { dismissCount: 1 } });
  for (const props of screens) props.onDisappear();
  for (const props of screens) props.onWillAppear();
};
const opened = (film: string) =>
  log.filter((entry) => entry.endsWith(` ${film}`));

beforeEach(() => {
  AppState.currentState = "active";
  log.length = 0;
  onStop = undefined;
  onClose = undefined;
  onStopped = undefined;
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
  expect(controls()).toEqual(["controls of b"]);

  // The stopped film is not a screen to come back to.
  await back();
  expect(screen.getByText("Home")).toBeTruthy();
});

test("takes the page of a next episode that is not up yet", async () => {
  await start();
  await act(async () => play("a"));
  onStopped = () => play("c");
  await act(async () => nextEpisode("b"));
  expect(screen.getByText("c@0")).toBeTruthy();

  // The episode is not left playing under it.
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

/** Back on a film that has just stopped: what a remote Stop does. */
const leaveStopped = () => {
  stopPage();
  router.back();
};

// The way back is asked for twice, before and after the page stops: a play that
// comes in between is not the page it closes.
test.each([
  ["a Stop", sendStop, ["b"]],
  ["a Stop", sendStop, ["b", "c"]],
  ["Back on a stopped film", leaveStopped, ["b"]],
  ["Back on a stopped film", leaveStopped, ["b", "c"]],
])("plays the film that comes right after %s", async (_, leave, films) => {
  await start();
  await act(async () => play("a"));
  await act(async () => {
    leave();
    for (const film of films) play(film);
  });
  const last = `${films.at(-1)}@0`;
  expect(log).toEqual(["open a@0", "stop a@0", `open ${last}`]);
  expect(screen.getByText(last)).toBeTruthy();
  expect(controls()).toEqual([`controls of ${films.at(-1)}`]);

  // Neither the stopped film nor another one is left under it.
  await back();
  expect(screen.getByText("Home")).toBeTruthy();
});

test("plays a film that comes in as Back stops the one on screen", async () => {
  await start();
  await act(async () => play("a"));
  onStop = () => play("b");
  await back();
  expect(log).toEqual(["open a@0", "stop a@0", "open b@0"]);
  expect(screen.getByText("b@0")).toBeTruthy();

  await back();
  expect(screen.getByText("Home")).toBeTruthy();
});

test("plays the last of two that arrive together over a film with a stopped page under it", async () => {
  await start();
  await act(async () => play("a"));
  await act(async () => {
    sendStop();
    play("b");
  });
  log.length = 0;
  await act(async () => {
    play("c");
    play("d");
  });
  expect(log).toEqual(["stop b@0", "close b@0", "open d@0"]);
  expect(screen.getByText("d@0")).toBeTruthy();

  await back();
  expect(screen.getByText("Home")).toBeTruthy();
});

// Settings opened from another client over a film, then a film chosen there.
test.each([[["c"]], [["c", "d"]]])(
  "leaves no film playing under the one that comes in, for %j",
  async (films) => {
    await start();
    await act(async () => play("a"));
    await act(async () => router.push("/(auth)/settings" as any));
    await act(async () => playHere("b"));
    log.length = 0;
    await act(async () => {
      for (const film of films) play(film);
    });
    expect(log).toContain("stop a@0");
    expect(log.at(-1)).toBe(`open ${films.at(-1)}@0`);
    expect(controls()).toEqual([`controls of ${films.at(-1)}`]);
  },
);

test("leaves none of two films playing under the one that comes in", async () => {
  await start();
  await act(async () => play("a"));
  await act(async () => router.push("/(auth)/settings" as any));
  await act(async () => playHere("b"));
  await act(async () => router.push("/(auth)/settings" as any));
  await act(async () => playHere("c"));
  await act(async () => play("d"));
  expect(opened("a@0")).toEqual(["open a@0", "stop a@0"]);
  expect(opened("b@0")).toEqual(["open b@0", "stop b@0"]);
  expect(controls()).toEqual(["controls of d"]);
});

test("leaves no film playing under a stopped page the next one opens over", async () => {
  await start();
  await act(async () => play("a"));
  await act(async () => router.push("/(auth)/settings" as any));
  await act(async () => playHere("b"));
  await act(async () => {
    leaveStopped();
    play("c");
  });
  expect(opened("a@0")).toEqual(["open a@0", "stop a@0"]);
  expect(screen.getByText("c@0")).toBeTruthy();
  expect(controls()).toEqual(["controls of c"]);
});

test("closes a film under another screen when both are dismissed", async () => {
  await start();
  await act(async () => play("a"));
  await act(async () => router.push("/(auth)/settings" as any));
  await act(async () => router.dismissAll());
  expect(log).toEqual(["open a@0", "stop a@0", "close a@0"]);
  expect(screen.getByText("Home")).toBeTruthy();
});

// The turn to landscape interrupts the opening of the page on an iPhone, and
// react-native-screens puts it back. A held up JS thread hears of both at once.
test.each([
  ["a new", "later"],
  ["a new", "at once"],
  ["a reused", "later"],
  ["a reused", "at once"],
])(
  "stays up in %s stack when iOS interrupts its opening and the page is back %s",
  async (innerStack, when) => {
    await start();
    await act(async () => playHere("a"));
    await act(async () => startOpening("a@0", innerStack));
    await act(async () => {
      takeOff("a@0");
      if (when === "at once") appear("a@0");
    });
    if (when === "later") await act(async () => appear("a@0"));
    expect(log).toEqual(["open a@0"]);
    expect(controls()).toEqual(["controls of a"]);

    await back();
    expect(log).toEqual(["open a@0", "stop a@0", "close a@0"]);
    expect(screen.getByText("Home")).toBeTruthy();
  },
);

// Only the opening is protected: a later removal goes through.
test("closes when iOS takes it off once it has opened", async () => {
  await start();
  await act(async () => playHere("a"));
  await act(async () => startOpening("a@0"));
  await act(async () => appear("a@0"));
  await act(async () => takeOff("a@0"));
  expect(log).toEqual(["open a@0", "stop a@0", "close a@0"]);
  expect(screen.getByText("Home")).toBeTruthy();
});

// The next episode comes up inside the player, which does not open again for it.
test("closes the next episode when iOS takes it off", async () => {
  await start();
  await act(async () => playHere("a"));
  await act(async () => startOpening("a@0"));
  await act(async () => appear("a@0"));
  await act(async () => nextEpisode("b"));
  await act(async () => {
    const page = nativeScreens("b@0").at(-1);
    page?.onWillAppear();
    page?.onAppear();
  });
  await act(async () => takeOff("b@0"));
  expect(opened("b@0")).toEqual(["open b@0", "stop b@0", "close b@0"]);
  expect(screen.getByText("Home")).toBeTruthy();
});

// The menu of a held back button: iOS has gone home, and the film with it.
test("closes a film under another screen when iOS leaves both", async () => {
  await start();
  await act(async () => play("a"));
  await act(async () => startOpening("a@0"));
  await act(async () => takeOff("a@0"));
  await act(async () => appear("a@0"));
  // Settings comes over the film, which leaves the screen without being removed.
  await act(async () => disappear("a@0"));
  await act(async () => router.push("/(auth)/settings" as any));
  await act(async () =>
    nativeScreens("Settings")[0].onDismissed({
      nativeEvent: { dismissCount: 2 },
    }),
  );
  expect(log).toEqual(["open a@0", "stop a@0", "close a@0"]);
  expect(screen.getByText("Home")).toBeTruthy();
});

test("a Stop, a play and a Stop that arrive together leave nothing playing", async () => {
  await start();
  await act(async () => play("a"));
  await act(async () => {
    sendStop();
    play("b");
    sendStop();
  });
  expect(opened("b@0")).toEqual(["open b@0", "stop b@0", "close b@0"]);
  expect(screen.getByText("Home")).toBeTruthy();
});

// The film is gone before it is up: the stopped page waits for nothing.
test.each([
  ["as Back stops the one on screen", back, "stopping"],
  ["right after a Stop", () => act(async () => sendStop()), "stopped"],
])(
  "goes home when a film comes in and is left at once, %s",
  async (_, leave, when) => {
    await start();
    await act(async () => play("a"));
    const playAndLeave = () => {
      play("b");
      router.back();
    };
    if (when === "stopping") onStop = playAndLeave;
    else onStopped = playAndLeave;
    await leave();
    expect(screen.getByText("Home")).toBeTruthy();
    expect(controls()).toEqual([]);
  },
);

// A TV menu is a screen too: it hands its choice to the controls under it.
test("keeps the controls of a film that plays under another screen", async () => {
  await start();
  await act(async () => play("a"));
  await act(async () => router.push("/(auth)/settings" as any));
  expect(controls()).toEqual(["controls of a"]);
});

// The quality, an audio track or a burned-in subtitle, chosen in a TV sheet: it
// closes, then the player is replaced. Both can land in the same render.
test("plays the stream a TV menu asks for as it closes", async () => {
  await start();
  await act(async () => playHere("a"));
  await act(async () => router.push("/(auth)/settings" as any));
  await act(async () => {
    router.back();
    router.replace(
      "/player/direct-player?itemId=a&playbackPosition=900" as any,
    );
  });
  expect(log).toEqual(["open a@0", "stop a@0", "close a@0", "open a@900"]);
  expect(screen.getByText("a@900")).toBeTruthy();

  await back();
  expect(screen.getByText("Home")).toBeTruthy();
});

test("goes back one screen when a TV menu and the film close together", async () => {
  await start();
  await act(async () => router.push("/(auth)/settings" as any));
  await act(async () => playHere("a"));
  await act(async () => router.push("/(auth)/settings" as any));
  await act(async () => {
    router.back();
    router.back();
  });
  expect(log).toEqual(["open a@0", "stop a@0", "close a@0"]);
  expect(screen.getByText("Settings")).toBeTruthy();
});

// It stays under that screen, and leaves once when it is back on top.
test("goes back one screen from a stopped film another screen came over", async () => {
  await start();
  await act(async () => router.push("/(auth)/settings" as any));
  await act(async () => playHere("a"));
  await act(async () => stopPage());
  await act(async () => {
    router.back();
    router.push("/(auth)/settings" as any);
  });
  await back();
  expect(log).toEqual(["open a@0", "stop a@0", "close a@0"]);
  expect(screen.getByText("Settings")).toBeTruthy();
});

// The page is still the one on screen, with no film coming in.
test("keeps the controls of a stopped page that stays up", async () => {
  await start("/player/direct-player?itemId=a&playbackPosition=0");
  await act(async () => sendStop());
  expect(controls()).toEqual(["controls of a"]);
});

// A remote Stop with no screen to go back to leaves the page up.
test("opens over a stopped page that stayed up", async () => {
  await start("/player/direct-player?itemId=a&playbackPosition=0");
  await act(async () => stopPage());
  await act(async () => play("b"));
  expect(screen.getByText("b@0")).toBeTruthy();
  expect(log).toEqual(["open a@0", "stop a@0", "open b@0"]);

  // Still not one to take once it is on screen again: it would never load.
  await back();
  expect(controls()).toEqual(["controls of a"]);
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
    expect(controls()).toEqual(["controls of c"]);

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
const nextPlays = [
  ["another client", play],
  ["the app", playHere],
] as const;

test.each(nextPlays)(
  "a Stop sent while Back closes a film does not stop the next one, from %s",
  async (_, playNext) => {
    await start();
    await act(async () => play("a"));
    onStop = sendStop;
    await back();

    await act(async () => playNext("b"));
    expect(log).toEqual(["open a@0", "stop a@0", "close a@0", "open b@0"]);
  },
);

test.each([
  ["a play from another client", play],
  ["the next episode", nextEpisode],
])("a Stop sent right after %s stops the new film", async (_, openNext) => {
  await start();
  await act(async () => play("a"));
  onStop = () => {
    sendStop();
    // Another frame does not take its place.
    receive("KeepAlive");
  };
  await act(async () => openNext("b"));
  expect(opened("b@0")).toEqual(["open b@0", "stop b@0", "close b@0"]);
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

test("a Stop sent after two plays that arrive together stops the last film", async () => {
  await start();
  await act(async () => play("a"));
  await act(async () => {
    play("b");
    play("c");
    sendStop();
  });
  expect(opened("b@0")).toEqual([]);
  expect(opened("c@0")).toEqual(["open c@0", "stop c@0", "close c@0"]);
  expect(screen.getByText("Home")).toBeTruthy();
});

test("a Stop between two plays that arrive together leaves the last film playing", async () => {
  await start();
  await act(async () => play("a"));
  await act(async () => {
    play("b");
    sendStop();
    play("c");
  });
  expect(opened("c@0")).toEqual(["open c@0"]);
  expect(screen.getByText("c@0")).toBeTruthy();
});

// The stopped page keeps the Stop too, and an episode is no new play.
test("a Stop is played once with a stopped page under the film", async () => {
  await start("/player/direct-player?itemId=a&playbackPosition=0");
  await act(async () => stopPage());
  await act(async () => play("b"));
  await act(async () => sendStop());
  expect(opened("b@0")).toEqual(["open b@0", "stop b@0", "close b@0"]);

  await act(async () => nextEpisode("c"));
  expect(opened("c@0")).toEqual(["open c@0"]);
});

test.each(nextPlays)(
  "a Stop for a play that never came up does not stop the next one, from %s",
  async (_, playNext) => {
    await start("/player/direct-player?itemId=a&playbackPosition=0");
    await act(async () => stopPage());
    await act(async () => {
      play("b");
      sendStop();
      router.back();
    });

    await act(async () => playNext("c"));
    expect(log.at(-1)).toBe("open c@0");
  },
);

// Settings over a film that plays: the next film replaces Settings, and the
// stopped one is still under it.
test.each(nextPlays)(
  "a Stop sent as Back uncovers a replaced film does not stop the next one, from %s",
  async (_, playNext) => {
    await start();
    await act(async () => play("a"));
    await act(async () => router.push("/(auth)/settings" as any));
    await act(async () => play("b"));
    onClose = sendStop;
    await back();
    expect(screen.getByText("Home")).toBeTruthy();

    await act(async () => playNext("c"));
    expect(log.at(-1)).toBe("open c@0");
  },
);

test("a replaced film with no screen to go back to is not one to take", async () => {
  await start("/player/direct-player?itemId=a&playbackPosition=0");
  await act(async () => router.push("/(auth)/settings" as any));
  await act(async () => play("b"));
  await back();
  await act(async () => sendStop());

  await act(async () => play("c"));
  expect(log.at(-1)).toBe("open c@0");
});
