import { act, render, screen } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import { createContext, useEffect } from "react";
import { Dimensions, Platform, StyleSheet, Text } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { MINI_PLAYER_PLACE_WAIT_MS } from "@/constants/MiniPlayer";
import {
  useSafeAreaInsets,
  WindowBottomInsetContext,
} from "@/hooks/useSafeAreaInsets";
import { loadTrack, resetPlayers } from "@/test-utils/miniPlayer";
import { requireOnPlatform, stubReactNative } from "@/test-utils/reactNative";
import { audioPanelUpAtom } from "@/utils/atoms/playerPanel";
import { tabLabelsCutWidthsAtom } from "@/utils/atoms/tabBar";
import { writeErrorLog } from "@/utils/log";
import { MiniPlayerTabContent } from "./MiniPlayerTabContent";

// The insets are the subject here: the real package, not the zero insets.
jest.mock("@/providers/NativePlayerProvider", () => ({
  useNativePlayer: () => ({ closePictureInPicture: async () => {} }),
}));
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
/** Whether the tab around it is the one on screen. */
const mockOnScreen = createContext(true);
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useIsFocused: () => require("react").useContext(mockOnScreen),
}));
jest.mock("@/utils/remotePlayer/openRemotePlayer", () => ({
  openRemotePlayer: jest.fn(async () => "known"),
}));
jest.mock("@/modules/system-volume/TabBottomInset", () => ({
  TabBottomInset: "TabBottomInset",
}));
/** iPadOS 27 and later, as playerPanel.test.ts holds. */
let mockCapsule = false;
jest.mock("@/utils/player/playerPanel", () =>
  // Not a getter beside a spread: Babel would read it once, on load.
  Object.defineProperty(
    { ...jest.requireActual("@/utils/player/playerPanel") },
    "tabsAreCapsule",
    { get: () => mockCapsule },
  ),
);
/** Null off an iPad, as TabBarPlacement.test.ts holds. */
let mockPlacement: string | null = null;
jest.mock("@/modules/system-volume/TabBarPlacement", () => ({
  get TabBarPlacement() {
    return mockPlacement;
  },
}));
let mockBarLoads = 0;
jest.mock("./MiniPlayerBar", () => {
  mockBarLoads += 1;
  const { Text: Label } = require("react-native");
  return {
    MiniPlayerBar: ({ rowHeight }: { rowHeight?: number }) => (
      <Label testID='bar' accessibilityHint={String(rowHeight)}>
        bar
      </Label>
    ),
  };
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

/** The window turned or resized, as `useWindowDimensions` reads it. */
const turnWindow = (width: number, height: number) => {
  const size = { width, height, scale: 3, fontScale: 1 };
  Dimensions.set({ window: size, screen: size });
};

/** What iOS sends the tab on screen: its size and its insets, together. */
const measure = async (
  testID: string,
  width: number,
  height: number,
  bottom: number,
) =>
  act(async () => {
    screen.getByTestId(testID).props.onInsetsChange({
      nativeEvent: {
        frame: { x: 0, y: 0, width, height },
        insets: { top: 0, left: 0, right: 0, bottom },
      },
    });
  });

const raisedInsets = () =>
  screen.queryAllByTestId("mini-player-inset").map((node) => node.props.inset);
const pages = () => screen.getByTestId("mini-player-pages");
const marginBottom = () => StyleSheet.flatten(pages().props.style).marginBottom;
const box = () => screen.getByTestId("mini-player-box");

beforeEach(() => {
  stubReactNative({ OS: "ios" });
  resetPlayers();
  mockPlacement = null;
  mockCapsule = false;
  pageMounts = 0;
  turnWindow(402, 874);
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
  expect(raisedInsets()).toEqual([]);
  expect(StyleSheet.flatten(box().props.style)).toMatchObject({
    position: "absolute",
    bottom: 0,
    height: 150,
  });
});

// The panel shows what plays: the bar would show it twice, over the tabs.
test("the player's panel takes the bar's place while it is up", async () => {
  const store = createStore();
  store.set(audioPanelUpAtom, true);
  loadTrack();
  await render(<Provider store={store}>{tab()}</Provider>);
  expect(screen.queryByTestId("mini-player-box")).toBeNull();
  expect(marginBottom()).toBe(0);

  await act(async () => store.set(audioPanelUpAtom, false));
  expect(box()).toBeTruthy();
  expect(marginBottom()).toBe(150);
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

describe("a tab that is not on screen", () => {
  // iOS counts the tabs in a tab's inset only once it is on screen: 34 until
  // then. The bar took that for the first 165 ms, 49 points too low.
  const UNOPENED = { ...TAB, insets: { ...TAB.insets, bottom: 34 } };
  let store = createStore();
  const twoTabs = (hidden = UNOPENED, hiddenOnScreen = false) => (
    <Provider store={store}>
      <mockOnScreen.Provider value={!hiddenOnScreen}>
        <SafeAreaProvider testID='open' initialMetrics={TAB}>
          <MiniPlayerTabContent>{null}</MiniPlayerTabContent>
        </SafeAreaProvider>
      </mockOnScreen.Provider>
      <mockOnScreen.Provider value={hiddenOnScreen}>
        <SafeAreaProvider testID='hidden' initialMetrics={hidden}>
          <MiniPlayerTabContent>{null}</MiniPlayerTabContent>
        </SafeAreaProvider>
      </mockOnScreen.Provider>
    </Provider>
  );
  const heights = () =>
    screen
      .getAllByTestId("mini-player-box")
      .map((node) => StyleSheet.flatten(node.props.style).height);

  beforeEach(() => {
    store = createStore();
    loadTrack();
  });

  test("has the bar where the open one has it", async () => {
    const { rerender } = await render(twoTabs());
    expect(heights()).toEqual([150, 150]);

    // Opened, it still reads 34 until iOS measures it.
    await rerender(twoTabs(UNOPENED, true));
    expect(heights()).toEqual([150, 150]);
  });

  test("follows a rotation and back, each way with its own inset", async () => {
    await render(twoTabs());

    await act(async () => turnWindow(874, 402));
    await measure("open", 874, 402, 70);
    expect(heights()).toEqual([137, 137]);

    await act(async () => turnWindow(402, 874));
    await measure("open", 402, 874, 83);
    expect(heights()).toEqual([150, 150]);
  });

  // iOS measures a tab again only once it is back on screen.
  test("drops the inset it read before the phone turned", async () => {
    await render(twoTabs(TAB));

    await act(async () => turnWindow(874, 402));
    await measure("open", 874, 402, 64);

    expect(heights()).toEqual([131, 131]);
  });

  // The window turns before iOS measures the tab again.
  test("never keeps the upright inset for the window on its side", async () => {
    await render(twoTabs());

    await act(async () => turnWindow(874, 402));
    await measure("open", 874, 402, 21);

    expect(heights()).toEqual([88, 88]);
  });

  // iOS sends the tabs not on screen their new size with their old inset.
  test("does not speak for the one that is", async () => {
    await render(twoTabs(TAB));

    await act(async () => turnWindow(874, 402));
    await measure("open", 874, 402, 64);
    await measure("hidden", 874, 402, 83);

    expect(heights()).toEqual([131, 131]);
  });

  // iOS can send the new size a moment before the new inset.
  test("lets go of an inset measured halfway through a rotation", async () => {
    await render(twoTabs());

    await act(async () => turnWindow(874, 402));
    await measure("open", 874, 402, 83);
    await measure("open", 874, 402, 64);

    expect(heights()).toEqual([131, 131]);
  });

  test("changes nothing on an iPad, its tabs being at the top", async () => {
    Object.defineProperty(Platform, "isPad", {
      value: true,
      configurable: true,
    });
    turnWindow(834, 1210);
    await render(twoTabs());
    await measure("open", 834, 1210, 20);

    // The bar floats: the pages go on under it, down to the screen's edge, and
    // iOS keeps what it covers clear at the end of their lists.
    expect(raisedInsets()).toEqual([95, 95]);
    for (const node of screen.getAllByTestId("mini-player-pages")) {
      expect(StyleSheet.flatten(node.props.style).marginBottom).toBe(0);
    }
    for (const node of screen.getAllByTestId("mini-player-box")) {
      expect(StyleSheet.flatten(node.props.style)).toMatchObject({
        bottom: 28,
        height: 67,
        width: 560,
      });
    }
    Object.defineProperty(Platform, "isPad", {
      value: false,
      configurable: true,
    });
  });
});

// iOS moves an iPad's tabs to the bottom once its window is narrow, over the
// place the bar floats at.
describe("an iPad window", () => {
  const onPad = (value: boolean) =>
    Object.defineProperty(Platform, "isPad", { value, configurable: true });
  const inWindow = (windowBottom: number) => (
    <WindowBottomInsetContext.Provider value={windowBottom}>
      <SafeAreaProvider
        testID='tab'
        initialMetrics={{
          frame: { x: 0, y: 0, width: 834, height: 1210 },
          insets: { top: 32, left: 0, right: 0, bottom: 20 },
        }}
      >
        <MiniPlayerTabContent>{null}</MiniPlayerTabContent>
      </SafeAreaProvider>
    </WindowBottomInsetContext.Provider>
  );
  const shape = () => {
    const { bottom, height, width } = StyleSheet.flatten(box().props.style);
    return { bottom, height, width, pages: marginBottom() };
  };
  const FLOATING = { bottom: 28, height: 67, width: 560, pages: 0 };

  beforeEach(() => {
    onPad(true);
    turnWindow(834, 1210);
    loadTrack();
  });
  afterEach(() => onPad(false));

  test("docks the bar to its tabs once narrow, and floats it again", async () => {
    const { rerender } = await render(inWindow(20));
    // iOS counts what the floating bar adds in the tab's own inset.
    await measure("tab", 834, 1210, 95);
    expect(shape()).toEqual(FLOATING);
    expect(raisedInsets()).toEqual([95]);

    await act(async () => turnWindow(375, 725));
    await rerender(inWindow(0));
    await measure("tab", 375, 725, 157);
    expect(shape()).toEqual({ bottom: 0, height: 129, width: 375, pages: 129 });
    expect(raisedInsets()).toEqual([]);
    // Nothing is added any more: the tabs alone.
    await measure("tab", 375, 725, 62);
    expect(shape()).toEqual({ bottom: 0, height: 129, width: 375, pages: 129 });

    await act(async () => turnWindow(834, 1210));
    await rerender(inWindow(20));
    await measure("tab", 834, 1210, 20);
    expect(shape()).toEqual(FLOATING);
    await measure("tab", 834, 1210, 95);
    expect(shape()).toEqual(FLOATING);
    expect(raisedInsets()).toEqual([95]);
  });
});

describe("an iPad's tabs, held at the bottom", () => {
  const reserves = () =>
    screen
      .queryAllByTestId("tab-bar-placement")
      .map((node) => node.props.reserve);

  beforeEach(() => {
    Object.defineProperty(Platform, "isPad", {
      value: true,
      configurable: true,
    });
    mockPlacement = "TabBarPlacement";
  });
  afterEach(() =>
    Object.defineProperty(Platform, "isPad", {
      value: false,
      configurable: true,
    }),
  );

  // Nothing plays in either: the tabs are at the bottom without music too.
  test("leave the panel its room couched, and take it all upright", async () => {
    mockCapsule = true;
    turnWindow(1210, 834);
    await render(tab());
    expect(reserves()).toEqual([410]);

    await act(async () => turnWindow(834, 1210));
    expect(reserves()).toEqual([0]);
  });

  // iPadOS 26 lays the tabs out forever once their bar is shorter than the window.
  test("take all of the width couched too, before iPadOS 27", async () => {
    turnWindow(1210, 834);
    await render(tab());
    expect(reserves()).toEqual([0]);
  });

  test("stay where they are while a track plays", async () => {
    mockCapsule = true;
    turnWindow(1210, 834);
    loadTrack();
    await render(tab());
    expect(reserves()).toEqual([410]);
  });

  describe("with a track playing", () => {
    const couched = (
      <WindowBottomInsetContext.Provider value={20}>
        <SafeAreaProvider
          initialMetrics={{
            frame: { x: 0, y: 0, width: 1210, height: 834 },
            insets: { top: 32, left: 0, right: 0, bottom: 77 },
          }}
        >
          <MiniPlayerTabContent>{null}</MiniPlayerTabContent>
        </SafeAreaProvider>
      </WindowBottomInsetContext.Provider>
    );
    beforeEach(() => {
      turnWindow(1210, 834);
      loadTrack();
    });

    test("have the bar beside their capsule, over the pages", async () => {
      mockCapsule = true;
      await render(couched);

      expect(StyleSheet.flatten(box().props.style)).toMatchObject({
        left: 800,
        width: 400,
        height: 62,
        bottom: 15,
      });
      expect(marginBottom()).toBe(0);
      expect(raisedInsets()).toEqual([]);
      // The progress line takes 3 of the 62.
      expect(screen.getByTestId("bar").props.accessibilityHint).toBe("59");
    });

    test("have it docked on all of the width before iPadOS 27", async () => {
      await render(couched);

      expect(StyleSheet.flatten(box().props.style)).toMatchObject({
        left: 0,
        width: 1210,
        height: 144,
        bottom: 0,
      });
      expect(marginBottom()).toBe(144);
      expect(screen.getByTestId("bar").props.accessibilityHint).toBe(
        "undefined",
      );
    });
  });

  // A tab mounts with the window's inset: iOS counts the tabs in it a few
  // images later.
  describe("before iOS counts them in the tab's inset", () => {
    // A store of its own, as at launch: no inset measured yet.
    const early = (width: number, height: number) => (
      <Provider store={createStore()}>
        <WindowBottomInsetContext.Provider value={20}>
          <SafeAreaProvider
            testID='tab'
            initialMetrics={{
              frame: { x: 0, y: 0, width, height },
              insets: { top: 32, left: 0, right: 0, bottom: 20 },
            }}
          >
            <MiniPlayerTabContent>{null}</MiniPlayerTabContent>
          </SafeAreaProvider>
        </WindowBottomInsetContext.Provider>
      </Provider>
    );
    const boxes = () => screen.queryAllByTestId("mini-player-box");
    const CENTERED = { left: 325, width: 560, bottom: 28 };

    beforeEach(() => {
      mockCapsule = true;
      turnWindow(1210, 834);
      loadTrack();
    });
    afterEach(() => jest.useRealTimers());

    test("the bar waits, and adds nothing to the inset", async () => {
      await render(early(1210, 834));

      expect(boxes()).toEqual([]);
      expect(raisedInsets()).toEqual([]);
    });

    test.each([
      ["couched", 1210, 834, { left: 800, width: 400, height: 62 }],
      ["upright", 834, 1210, { left: 0, width: 834, height: 144 }],
    ])("it comes at its place at once, %s", async (_, width, height, place) => {
      turnWindow(width, height);
      await render(early(width, height));
      expect(boxes()).toEqual([]);

      await measure("tab", width, height, 77);
      expect(StyleSheet.flatten(box().props.style)).toMatchObject(place);
      expect(raisedInsets()).toEqual([]);
    });

    test("it floats after a while should iOS never count them", async () => {
      jest.useFakeTimers();
      await render(early(1210, 834));
      await act(async () => {
        jest.advanceTimersByTime(MINI_PLAYER_PLACE_WAIT_MS - 1);
      });
      expect(boxes()).toEqual([]);

      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(StyleSheet.flatten(box().props.style)).toMatchObject(CENTERED);
      expect(raisedInsets()).toEqual([95]);
    });

    test("it floats at once where nothing holds the tabs", async () => {
      mockPlacement = null;
      await render(early(1210, 834));

      expect(StyleSheet.flatten(box().props.style)).toMatchObject(CENTERED);
    });
  });

  test("fall back to their short labels at the width one is cut at, and say it once", async () => {
    turnWindow(1210, 834);
    const store = createStore();
    await render(
      <Provider store={store}>
        {tab()}
        {tab()}
      </Provider>,
    );
    const report = (cut: boolean) =>
      act(async () => {
        for (const node of screen.getAllByTestId("tab-bar-placement")) {
          node.props.onLabelsFit({ nativeEvent: { cut } });
        }
      });

    await report(false);
    expect(store.get(tabLabelsCutWidthsAtom)).toEqual([]);
    expect(writeErrorLog).not.toHaveBeenCalled();

    await report(true);
    expect(store.get(tabLabelsCutWidthsAtom)).toEqual([1210]);
    // The short labels fit: the spaces would come back, then the cut.
    await report(false);
    expect(store.get(tabLabelsCutWidthsAtom)).toEqual([1210]);
    expect(writeErrorLog).toHaveBeenCalledTimes(1);

    await act(async () => turnWindow(1130, 834));
    await report(true);
    expect(store.get(tabLabelsCutWidthsAtom)).toEqual([1210, 1130]);
  });

  test("are the system's own where there is no such view", async () => {
    mockPlacement = null;
    turnWindow(1210, 834);
    await render(tab());
    expect(reserves()).toEqual([]);
  });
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
