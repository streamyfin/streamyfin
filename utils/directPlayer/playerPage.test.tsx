import { router, Stack, useLocalSearchParams } from "expo-router";
import { act, renderRouter, screen } from "expo-router/testing-library";
import { useEffect, useRef, useState } from "react";
import { Text } from "react-native";
import { openPlayerPage, useStopBeforeLeaving } from "./playerPage";

// Which pages stay mounted is the router's answer: the unit config's stub of
// it would pass whatever is called.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));

/** What the player pages did, in order. */
const log: string[] = [];
let stopPage: () => void;

/** The player page (app/(auth)/player/direct-player.tsx), down to how it leaves. */
function PlayerPage() {
  const params = useLocalSearchParams<{
    itemId: string;
    playbackPosition: string;
  }>();
  const film = `${params.itemId}@${params.playbackPosition}`;
  const [openedOn] = useState(film);
  const stopped = useRef(false);
  const stop = () => {
    if (!stopped.current) log.push(`stop ${openedOn}`);
    stopped.current = true;
  };
  useStopBeforeLeaving(useRef(stop), stopped);
  useEffect(() => {
    stopPage = stop;
    log.push(`open ${openedOn}`);
    return () => {
      log.push(`close ${openedOn}`);
    };
  }, [openedOn]);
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
