import { act, render, screen } from "@testing-library/react-native";
import { useEffect } from "react";
import { StyleSheet, Text } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { loadTrack, resetPlayers } from "@/test-utils/miniPlayer";
import { requireOnPlatform, stubReactNative } from "@/test-utils/reactNative";
import { MiniPlayerTabContent } from "./MiniPlayerTabContent";

// The insets are the subject here: the real package, not the zero insets.
jest.mock("react-native-safe-area-context", () =>
  jest.requireActual("@/node_modules/react-native-safe-area-context"),
);
jest.mock(
  "@/providers/JellyfinProvider",
  () => jest.requireActual("@/test-utils/miniPlayer").jellyfinModule,
);
jest.mock(
  "@/providers/MusicPlayerProvider",
  () => jest.requireActual("@/test-utils/miniPlayer").musicPlayerModule,
);
jest.mock(
  "@/providers/AudiobookPlayerProvider",
  () => jest.requireActual("@/test-utils/miniPlayer").audiobookPlayerModule,
);
jest.mock(
  "@/services/audio/AudioSession",
  () => jest.requireActual("@/test-utils/miniPlayer").audioSessionModule,
);
jest.mock(
  "@/modules/mpv-player/src/cast/CastModule",
  () => jest.requireActual("@/test-utils/miniPlayer").castNativeModule,
);
jest.mock("@/utils/remotePlayer/openRemotePlayer", () => ({
  openRemotePlayer: jest.fn(async () => "known"),
}));
let mockBarLoads = 0;
jest.mock("./MiniPlayerBar", () => {
  mockBarLoads += 1;
  const { Text: Label } = require("react-native");
  return { MiniPlayerBar: () => <Label>bar</Label> };
});

/** The tab as iOS measures it: the floating tabs count in the bottom inset. */
const TAB = {
  frame: { x: 0, y: 0, width: 402, height: 874 },
  insets: { top: 62, left: 0, right: 0, bottom: 83 },
};

let pageMounts = 0;
/** A page that sizes its own bottom margin, as the ones reading insets do. */
const Page = () => {
  const { top, bottom } = useSafeAreaInsets();
  useEffect(() => {
    pageMounts += 1;
  }, []);
  return <Text>{`page ${top} ${bottom}`}</Text>;
};

const tab = () => (
  <SafeAreaProvider initialMetrics={TAB}>
    <MiniPlayerTabContent>
      <Page />
    </MiniPlayerTabContent>
  </SafeAreaProvider>
);

const pages = () => screen.getByTestId("mini-player-pages");
const marginBottom = () => StyleSheet.flatten(pages().props.style).marginBottom;
const box = () => screen.getByTestId("mini-player-box");

beforeEach(() => {
  stubReactNative({ OS: "ios" });
  resetPlayers();
  pageMounts = 0;
});

test("nothing playing leaves the pages the whole tab", async () => {
  await render(tab());

  expect(screen.queryByText("bar")).toBeNull();
  expect(marginBottom()).toBe(0);
  expect(screen.getByText("page 62 83")).toBeTruthy();
});

test("a track ends the pages at the top of the bar", async () => {
  loadTrack();
  await render(tab());

  expect(screen.getByText("bar")).toBeTruthy();
  expect(marginBottom()).toBe(150);
  expect(StyleSheet.flatten(box().props.style)).toMatchObject({
    position: "absolute",
    bottom: 0,
    height: 150,
  });
});

// The pages end above the tabs once the bar is there. The tab's own inset
// still counts the tabs, so a page adding it left that much empty on top of
// the bar; the pages get the inset of the place they are given.
test("a page reads the inset of what is left to it, the bar the tab's", async () => {
  loadTrack();
  await render(tab());

  await act(async () => {
    pages().props.onInsetsChange({
      nativeEvent: {
        frame: { x: 0, y: 0, width: 402, height: 724 },
        insets: { ...TAB.insets, bottom: 0 },
      },
    });
  });

  expect(screen.getByText("page 62 0")).toBeTruthy();
  expect(marginBottom()).toBe(150);
});

test("the bar coming and going keeps the pages mounted", async () => {
  const { rerender } = await render(tab());
  loadTrack();
  await rerender(tab());
  expect(screen.getByText("bar")).toBeTruthy();
  resetPlayers();
  await rerender(tab());

  expect(screen.queryByText("bar")).toBeNull();
  expect(pageMounts).toBe(1);
});

test("Android's tabs already stop the pages above them", async () => {
  stubReactNative({ OS: "android" });
  loadTrack();
  await render(tab());

  expect(marginBottom()).toBe(67);
  // No provider of their own: the inset they read stays the window's.
  expect(pages().props.onInsetsChange).toBeUndefined();
});

test("a TV has the pages alone and never loads the bar", async () => {
  mockBarLoads = 0;
  loadTrack();
  const OnTV = requireOnPlatform(
    { OS: "ios", isTV: true },
    () => require("./MiniPlayerTabContent").MiniPlayerTabContent,
  );
  await render(
    <OnTV>
      <Text>page</Text>
    </OnTV>,
  );

  expect(screen.getByText("page")).toBeTruthy();
  expect(screen.queryByTestId("mini-player-pages")).toBeNull();
  expect(mockBarLoads).toBe(0);
});
