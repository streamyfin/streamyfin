import {
  router,
  Stack,
  useLocalSearchParams,
  usePreventRemove,
} from "expo-router";
import { act, renderRouter, screen } from "expo-router/testing-library";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Text } from "react-native";
import { openPlayerPage, registerPlayerPage } from "./playerPage";

// Which pages stay mounted is the router's answer: the unit config's stub of
// it would pass whatever is called.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));

/** What the player pages did, in order. */
const log: string[] = [];
let stopPage: () => void;

/** Stops and leaves as the player page does (app/(auth)/player/direct-player.tsx). */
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
  const [leaving, setLeaving] = useState(false);
  const allowRemoval = usePreventRemove(!leaving, ({ repeat }) => {
    stop();
    setLeaving(true);
    repeat();
  });
  useLayoutEffect(
    () =>
      registerPlayerPage(() => {
        if (stopped.current) return false;
        stop();
        setLeaving(true);
        allowRemoval();
        return true;
      }),
    [allowRemoval],
  );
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

test("never takes the screen behind a film that is closing", async () => {
  await start();
  await act(async () => play("a"));
  await act(async () => {
    stopPage();
    router.back();
    play("b");
  });
  if (!screen.queryByText("Home")) await back();
  expect(screen.getByText("Home")).toBeTruthy();
});

// A remote Stop with no screen to go back to leaves the page up.
test("opens over a stopped page that stayed up", async () => {
  await start("/player/direct-player?itemId=a&playbackPosition=0");
  await act(async () => stopPage());
  await act(async () => play("b"));
  expect(screen.getByText("b@0")).toBeTruthy();
  expect(log).toEqual(["open a@0", "stop a@0", "open b@0"]);
});
