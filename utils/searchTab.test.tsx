import { render } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import type { ReactNode } from "react";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { userAtom } from "@/utils/atoms/api";

jest.mock("@/components/tv/TVNavBar", () => ({ TVNavBar: () => null }));
// The unit config maps expo-router to a stub with no navigators. The layout
// renders a Stack on TV and a Redirect, which none of these tests look at, and
// redirects from the group's own route: these tests sit on the Home tab.
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouterModule"),
  Redirect: () => null,
  Stack: () => null,
  useSegments: () => ["(auth)", "(tabs)", "(home)"],
}));
jest.mock("@/utils/atoms/settings", () => ({
  // selectAtom needs a real atom (used internally as a WeakMap key).
  effectiveSettingsAtom: jest.requireActual("jotai").atom({}),
  pluginSettlingAtom: jest.requireActual("jotai").atom(false),
}));

// It reads the navigator above the tabs, which is not here either.
jest.mock("@/hooks/usePinnedLibraryRoot", () => ({
  usePinnedLibraryRoot: () => {},
}));

// The native tab bar is not in Jest: a stand-in that keeps the props each
// trigger was given.
const mockTriggers: Record<string, Record<string, unknown>> = {};
jest.mock("expo-router/native-tabs", () => {
  const Trigger = ({
    children,
    ...props
  }: {
    name: string;
    children?: ReactNode;
  }) => {
    mockTriggers[props.name] = props;
    return null;
  };
  Trigger.Label = () => null;
  Trigger.Icon = () => null;
  Trigger.VectorIcon = () => null;
  const NativeTabs = ({ children }: { children?: ReactNode }) => children;
  NativeTabs.Trigger = Trigger;
  return { NativeTabs };
});

const renderTabs = async () => {
  const TabsLayout = jest.requireActual("@/app/(auth)/(tabs)/_layout").default;
  await render(<TabsLayout />, { wrapper: QueryWrapper });
  return mockTriggers["(search)"];
};

beforeEach(() => {
  for (const name of Object.keys(mockTriggers)) delete mockTriggers[name];
  stubReactNative();
  getDefaultStore().set(userAtom, { Id: "user-1" });
});

describe("the Search tab", () => {
  // Selecting a search tab that activates its field turns closing the field
  // into leaving the tab: iOS goes back to the tab you came from.
  test("does not activate its field when selected, so closing it stays on Search", async () => {
    const search = await renderTabs();
    expect(search.role).toBe("search");
    expect(search.disableAutomaticSearchActivation).toBe(true);
  });

  // On iOS 27 a search tab that is not activated on selection loses its own
  // place in the bar; prominent puts it back on its own surface.
  test("keeps its own surface in the phone bar", async () => {
    const search = await renderTabs();
    expect(search.prominent).toBe(true);
  });

  test("stays a plain labelled tab on TV", async () => {
    stubReactNative({ isTV: true });
    const search = await renderTabs();
    expect(search.role).toBeUndefined();
    expect(search.prominent).toBe(false);
  });
});
