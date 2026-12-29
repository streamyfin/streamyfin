import { act, render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import {
  createContext,
  type ReactNode,
  Suspense,
  startTransition,
  useEffect,
  useState,
} from "react";
import { Dimensions, Platform, StyleSheet, Text } from "react-native";
import TabLayout from "@/app/(auth)/(tabs)/_layout";
import {
  disableTVMenuKeyInterception,
  enableTVMenuKeyInterception,
} from "@/hooks/useTVBackPress";
import { stubReactNative } from "@/test-utils/reactNative";
import { userAtom } from "@/utils/atoms/api";
import { audioPanelUpAtom } from "@/utils/atoms/playerPanel";
import type { TabBarLibrary } from "@/utils/library/tabBarLibrary";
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
  const pending = new Promise(() => {});
  return {
    ...jest.requireActual("@/test-utils/expoRouterModule"),
    useSegments: () => readContext(mockSegmentsContext),
    Redirect: ({ href }: { href: string }) =>
      createElement(Label, null, `redirect:${href}`),
    Stack: () => {
      if (readContext(mockSegmentsContext).at(-1) === "pending") throw pending;
      return null;
    },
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
  return {
    TVNavBar: ({ activeTabKey }: { activeTabKey: string }) =>
      createElement(Label, { accessibilityLabel: activeTabKey }, "tv-nav-bar"),
  };
});
jest.mock("@/utils/atoms/settings", () =>
  jest.requireActual("@/test-utils/settings").makeSettingsModule(),
);

let mockPinned: TabBarLibrary | null = null;
jest.mock("@/hooks/useTabBarLibrary", () => ({
  useTabBarLibrary: () => mockPinned,
}));

// Its own spec: hooks/usePinnedLibraryRoot.test.tsx.
jest.mock("@/hooks/usePinnedLibraryRoot", () => ({
  usePinnedLibraryRoot: () => {},
}));

// The native tab bar is not in Jest: a stand-in that counts how often each
// trigger rendered, since recreating the triggers on every navigation is the
// regression this guards.
const mockTriggerRenders: Record<string, number> = {};
const mockSpokenLabels: Record<string, string | undefined> = {};
const mockPopToTopDisabled: Record<string, boolean> = {};
const mockHidden: Record<string, boolean> = {};
jest.mock("expo-router/native-tabs", () => {
  const { createElement } = require("react");
  const { Text: Label } = require("react-native");
  const Trigger = ({
    children,
    name,
    accessibilityLabel,
    disablePopToTop,
    hidden,
  }: {
    name: string;
    accessibilityLabel?: string;
    children?: ReactNode;
    disablePopToTop?: boolean;
    hidden?: boolean;
  }) => {
    mockHidden[name] = hidden ?? false;
    mockSpokenLabels[name] = accessibilityLabel;
    mockPopToTopDisabled[name] = disablePopToTop ?? false;
    mockTriggerRenders[name] = (mockTriggerRenders[name] ?? 0) + 1;
    return children;
  };
  Trigger.Label = ({ children }: { children?: ReactNode }) =>
    createElement(Label, null, children);
  Trigger.Icon = () => null;
  Trigger.VectorIcon = () => null;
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
      <Suspense fallback={null}>
        <TabLayout />
      </Suspense>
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
  mockPinned = null;
  getDefaultStore().set(userAtom, { Id: "user-1" });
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

  test("another user taking over keeps its children mounted", async () => {
    let mounts = 0;
    const Mounted = () => {
      useEffect(() => {
        mounts++;
      }, []);
      return <Text>tabs</Text>;
    };
    await render(
      <SegmentsProvider initial={["(auth)", "(tabs)", "(home)"]}>
        <TabsIndexGate>
          <Mounted />
        </TabsIndexGate>
      </SegmentsProvider>,
    );

    await act(async () => getDefaultStore().set(userAtom, { Id: "user-2" }));

    expect(screen.getByText("tabs")).toBeTruthy();
    expect(mounts).toBe(1);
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

  // A signed out launch opens on the tabs before the redirect to sign in. Native
  // tabs that mount there queue a preload of each tab, which the redirect leaves
  // with no navigator to handle it. A user with no Id is signed out too, as
  // redirectForAuth reads it.
  test.each([
    ["no user, on the index route", null, ["(auth)", "(tabs)"]],
    ["no user, on a tab", null, ["(auth)", "(tabs)", "(home)"]],
    [
      "no user, on a page inside a tab",
      null,
      ["(auth)", "(tabs)", "(search)", "items", "page"],
    ],
    ["a user with no Id", {}, ["(auth)", "(tabs)", "(home)"]],
  ])("mounts no tab for %s", async (_case, user, segments) => {
    getDefaultStore().set(userAtom, user);
    await renderLayout(segments);

    expect(Object.keys(mockTriggerRenders)).toHaveLength(0);
    expect(screen.queryByText("redirect:/(auth)/(tabs)/(home)")).toBeNull();
  });

  test("signing out takes the tabs away and signing in brings them back", async () => {
    await renderLayout();
    expect(screen.getByText("tabs.home")).toBeTruthy();

    await act(async () => getDefaultStore().set(userAtom, null));
    expect(screen.queryByText("tabs.home")).toBeNull();

    await act(async () => getDefaultStore().set(userAtom, { Id: "user-2" }));
    expect(screen.getByText("tabs.home")).toBeTruthy();
  });

  test("on Android TV, signed out, neither the tab bar nor the Menu key handling mounts", async () => {
    stubReactNative({ OS: "android", isTV: true });
    getDefaultStore().set(userAtom, null);
    jest.mocked(disableTVMenuKeyInterception).mockClear();
    jest.mocked(enableTVMenuKeyInterception).mockClear();
    await renderLayout();

    expect(screen.queryByText("tv-nav-bar")).toBeNull();
    expect(disableTVMenuKeyInterception).not.toHaveBeenCalled();
    expect(enableTVMenuKeyInterception).not.toHaveBeenCalled();
  });

  test("a pinned library gets a tab under its own name", async () => {
    await renderLayout();
    expect(mockHidden["(pinned)"]).toBe(true);
    await screen.unmount();

    mockPinned = { Id: "music-1", Name: "Vinyl", CollectionType: "music" };
    await renderLayout();
    expect(mockHidden["(pinned)"]).toBe(false);
    expect(screen.getByText("Vinyl")).toBeTruthy();
  });

  // iOS moves what is past the fifth tab into a menu of its own, and Android's
  // bar refuses a sixth.
  test("a phone never shows more than five tabs", async () => {
    mockPinned = { Id: "music-1", Name: "Music", CollectionType: "music" };
    await renderLayout();
    const shown = Object.keys(mockHidden).filter((name) => !mockHidden[name]);
    expect(shown).toEqual([
      "(home)",
      "(search)",
      "(libraries)",
      "(pinned)",
      "(more)",
    ]);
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

  // tvOS counts focus moving up to the selected tab as selecting it again, so a
  // tab that pops to its root there closes the page the user swiped up from.
  test("on Apple TV no tab pops its stack when it is selected again", async () => {
    stubReactNative({ isTV: true });
    await renderLayout();

    const popping = Object.keys(mockPopToTopDisabled).filter(
      (name) => !mockPopToTopDisabled[name] && name !== "(more)",
    );
    expect(popping).toEqual([]);
  });

  test("on a phone Home and Search still pop to their root on a second press", async () => {
    await renderLayout();

    expect(mockPopToTopDisabled["(home)"]).toBe(false);
    expect(mockPopToTopDisabled["(search)"]).toBe(false);
    expect(mockPopToTopDisabled["(libraries)"]).toBe(false);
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

  test("on Android TV a modal keeps Settings active when Search never committed", async () => {
    stubReactNative({ OS: "android", isTV: true });
    await renderLayout(["(auth)", "(tabs)", "(tv-settings)"]);

    await act(async () => {
      startTransition(() => {
        mockSetSegments(["(auth)", "(tabs)", "(search)", "pending"]);
      });
    });
    expect(screen.getByLabelText("(tv-settings)")).toBeOnTheScreen();

    await navigate(["(auth)", "tv-option-modal"]);
    expect(screen.getByLabelText("(tv-settings)")).toBeOnTheScreen();
  });

  test("on Android TV the tabs group's index route redirects Home without mounting the TV tab bar", async () => {
    stubReactNative({ OS: "android", isTV: true });
    await renderLayout(["(auth)", "(tabs)"]);

    expect(screen.getByText("redirect:/(auth)/(tabs)/(home)")).toBeTruthy();
    expect(screen.queryByText("tv-nav-bar")).toBeNull();
  });
});
