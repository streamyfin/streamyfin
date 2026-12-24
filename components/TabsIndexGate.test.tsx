import { act, render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { createContext, type ReactNode, useState } from "react";
import { Dimensions, Platform, StyleSheet, Text } from "react-native";
import TabLayout from "@/app/(auth)/(tabs)/_layout";
import {
  disableTVMenuKeyInterception,
  enableTVMenuKeyInterception,
} from "@/hooks/useTVBackPress";
import { stubReactNative } from "@/test-utils/reactNative";
import { audioPanelUpAtom } from "@/utils/atoms/playerPanel";
import { TabsIndexGate } from "./TabsIndexGate";

// A context stands in for the router's segment store so a test can navigate by
// updating the value, the way Expo Router notifies `useSegments` at runtime:
// consumers re-render, the elements above them do not.
const mockSegmentsContext = createContext<string[]>([
  "(auth)",
  "(tabs)",
  "(home)",
]);
jest.mock("expo-router", () => {
  const { createElement, useContext: readContext } = require("react");
  const { Text: Label } = require("react-native");
  return {
    ...jest.requireActual("@/test-utils/expoRouterModule"),
    useSegments: () => readContext(mockSegmentsContext),
    Redirect: ({ href }: { href: string }) =>
      createElement(Label, null, `redirect:${href}`),
    Stack: () => null,
  };
});

let mockSetSegments: (segments: string[]) => void = () => {};
const SegmentsProvider = ({
  initial,
  children,
}: {
  initial: string[];
  children: ReactNode;
}) => {
  const [segments, setSegments] = useState(initial);
  mockSetSegments = setSegments;
  return (
    <mockSegmentsContext.Provider value={segments}>
      {children}
    </mockSegmentsContext.Provider>
  );
};
const navigate = async (segments: string[]) => {
  await act(async () => {
    mockSetSegments(segments);
  });
};

let mockCapsule = false;
jest.mock("@/utils/player/playerPanel", () =>
  // Not a getter beside a spread: Babel would read it once, on load.
  Object.defineProperty(
    { ...jest.requireActual("@/utils/player/playerPanel") },
    "tabsAreCapsule",
    { get: () => mockCapsule },
  ),
);

jest.mock("@/components/tv/TVNavBar", () => {
  const { createElement } = require("react");
  const { Text: Label } = require("react-native");
  return { TVNavBar: () => createElement(Label, null, "tv-nav-bar") };
});
jest.mock("@/utils/atoms/settings", () =>
  jest.requireActual("@/test-utils/settings").makeSettingsModule(),
);

// The native tab bar is not in Jest: a stand-in that counts how often each
// trigger rendered, since recreating the triggers on every navigation is the
// regression this guards.
const mockTriggerRenders: Record<string, number> = {};
const mockSpokenLabels: Record<string, string | undefined> = {};
jest.mock("expo-router/native-tabs", () => {
  const { createElement } = require("react");
  const { Text: Label } = require("react-native");
  const Trigger = ({
    children,
    name,
    accessibilityLabel,
  }: {
    name: string;
    accessibilityLabel?: string;
    children?: ReactNode;
  }) => {
    mockSpokenLabels[name] = accessibilityLabel;
    mockTriggerRenders[name] = (mockTriggerRenders[name] ?? 0) + 1;
    return children;
  };
  Trigger.Label = ({ children }: { children?: ReactNode }) =>
    createElement(Label, null, children);
  Trigger.Icon = () => null;
  const NativeTabs = ({ children }: { children?: ReactNode }) => children;
  NativeTabs.Trigger = Trigger;
  return { NativeTabs };
});

const renderLayout = async (
  segments: string[] = ["(auth)", "(tabs)", "(home)"],
) => {
  mockSetSegments = () => {};
  await render(
    <SegmentsProvider initial={segments}>
      <TabLayout />
    </SegmentsProvider>,
  );
};

let childRenders = 0;
const Child = () => {
  childRenders++;
  return <Text>tabs</Text>;
};

beforeEach(() => {
  childRenders = 0;
  for (const name of Object.keys(mockTriggerRenders)) {
    delete mockTriggerRenders[name];
  }
  stubReactNative();
});

afterEach(() => {
  stubReactNative();
});

describe("TabsIndexGate", () => {
  test("renders its children on a tab", async () => {
    await render(
      <SegmentsProvider initial={["(auth)", "(tabs)", "(home)"]}>
        <TabsIndexGate>
          <Child />
        </TabsIndexGate>
      </SegmentsProvider>,
    );

    expect(screen.getByText("tabs")).toBeTruthy();
  });

  test("redirects Home from the tabs group's index route", async () => {
    await render(
      <SegmentsProvider initial={["(auth)", "(tabs)"]}>
        <TabsIndexGate>
          <Child />
        </TabsIndexGate>
      </SegmentsProvider>,
    );

    expect(screen.getByText("redirect:/(auth)/(tabs)/(home)")).toBeTruthy();
    expect(screen.queryByText("tabs")).toBeNull();
  });

  // The layout used to subscribe to the segments, so every tab switch rebuilt
  // the tab triggers. The gate re-renders on a navigation; its children do not.
  test("does not re-render its children when the segments change", async () => {
    const children = <Child />;
    await render(
      <SegmentsProvider initial={["(auth)", "(tabs)", "(home)"]}>
        <TabsIndexGate>{children}</TabsIndexGate>
      </SegmentsProvider>,
    );

    await navigate(["(auth)", "(tabs)", "(search)"]);

    expect(screen.getByText("tabs")).toBeTruthy();
    expect(childRenders).toBe(1);
  });
});

describe("TabLayout", () => {
  // Every navigation used to re-render this layout and recreate each trigger.
  test("a tab switch does not re-render the native tab triggers", async () => {
    await renderLayout();
    const rendered = { ...mockTriggerRenders };
    expect(Object.keys(rendered).length).toBeGreaterThan(0);

    await navigate(["(auth)", "(tabs)", "(search)"]);
    await navigate(["(auth)", "(tabs)", "(libraries)"]);

    expect(mockTriggerRenders).toEqual(rendered);
  });

  test("the tabs group's index route redirects Home without mounting the tabs", async () => {
    await renderLayout(["(auth)", "(tabs)"]);

    expect(screen.getByText("redirect:/(auth)/(tabs)/(home)")).toBeTruthy();
    expect(Object.keys(mockTriggerRenders)).toHaveLength(0);
  });

  test("a couched iPad widens the capsule's three labels, not what is read aloud", async () => {
    const window = Dimensions.get("window");
    Object.defineProperty(Platform, "isPad", {
      value: true,
      configurable: true,
    });
    mockCapsule = true;
    const size = { width: 1210, height: 834, scale: 2, fontScale: 1 };
    Dimensions.set({ window: size, screen: size });
    await renderLayout();

    const labels = screen
      .getAllByText(/^\u200e\u00a0+\S+\u00a0+$/, { normalizer: (text) => text })
      .map((node) => String(node.props.children).replace("\u200e", "").trim());
    expect(labels).toEqual(["tabs.home", "tabs.library", "tabs.more"]);
    expect(screen.getByText("tabs.search")).toBeTruthy();
    expect(mockSpokenLabels).toMatchObject({
      "(home)": "tabs.home",
      "(libraries)": "tabs.library",
      "(more)": "tabs.more",
    });

    mockCapsule = false;
    Object.defineProperty(Platform, "isPad", {
      value: false,
      configurable: true,
    });
    Dimensions.set({ window, screen: window });
  });

  test("the page and its tabs leave the player's panel its room", async () => {
    const store = getDefaultStore();
    await renderLayout();
    const margin = () =>
      StyleSheet.flatten(screen.getByTestId("tabs-page").props.style).marginEnd;
    expect(margin()).toBe(0);

    await act(async () => store.set(audioPanelUpAtom, true));
    expect(margin()).toBe(410);

    await act(async () => store.set(audioPanelUpAtom, false));
    expect(margin()).toBe(0);
  });

  test("on TV the Menu key is intercepted only off the home tab root", async () => {
    stubReactNative({ isTV: true });
    await renderLayout();

    const disable = jest.mocked(disableTVMenuKeyInterception);
    const enable = jest.mocked(enableTVMenuKeyInterception);
    expect(disable).toHaveBeenCalledTimes(1);
    expect(enable).not.toHaveBeenCalled();

    await navigate(["(auth)", "(tabs)", "(search)"]);

    expect(enable).toHaveBeenCalledTimes(1);
    expect(disable).toHaveBeenCalledTimes(1);

    await navigate(["(auth)", "(tabs)", "(home)"]);

    expect(disable).toHaveBeenCalledTimes(2);
    expect(enable).toHaveBeenCalledTimes(1);
  });

  test("on Android TV renders the TV tab bar on a tab route", async () => {
    stubReactNative({ OS: "android", isTV: true });
    await renderLayout();

    expect(screen.getByText("tv-nav-bar")).toBeTruthy();
    expect(Object.keys(mockTriggerRenders)).toHaveLength(0);
  });

  test("on Android TV the tabs group's index route redirects Home without mounting the TV tab bar", async () => {
    stubReactNative({ OS: "android", isTV: true });
    await renderLayout(["(auth)", "(tabs)"]);

    expect(screen.getByText("redirect:/(auth)/(tabs)/(home)")).toBeTruthy();
    expect(screen.queryByText("tv-nav-bar")).toBeNull();
  });
});
