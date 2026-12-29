import { render, renderHook } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { createElement } from "react";
import { TVOS_TAB_BAR_TOP_INSET } from "@/constants/Values";
import { UnderNativeTabs } from "@/test-utils/nativeTabs";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { userAtom } from "@/utils/atoms/api";
import { scaleSize } from "@/utils/scaleSize";
import {
  useAdjustedListBottomInset,
  useSafeAreaInsets,
} from "./useSafeAreaInsets";

let mockTopInset = 0;
const mockOtherInsets = { left: 80, right: 80, bottom: 60 };

// One object per top inset, as the safe area provider keeps its value.
const mockInsetsByTop = new Map<number, object>();
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => {
    if (!mockInsetsByTop.has(mockTopInset)) {
      mockInsetsByTop.set(mockTopInset, {
        top: mockTopInset,
        ...mockOtherInsets,
      });
    }
    return mockInsetsByTop.get(mockTopInset);
  },
}));

// The tabs layout, required for real below, around a stand-in navigator that
// renders one screen reading the insets in place of the native tabs.
jest.mock("@/components/tv/TVNavBar", () => ({ TVNavBar: () => null }));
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
let mockTabScreenTop: number | undefined;
jest.mock("expo-router/native-tabs", () => {
  const { useSafeAreaInsets: useInsets } = jest.requireActual(
    "@/hooks/useSafeAreaInsets",
  );
  const TabScreen = () => {
    mockTabScreenTop = useInsets().top;
    return null;
  };
  const Trigger = () => null;
  Trigger.Label = () => null;
  Trigger.Icon = () => null;
  const NativeTabs = () => TabScreen();
  NativeTabs.Trigger = Trigger;
  return { NativeTabs };
});

const tabInsets = async () =>
  (await renderHook(useSafeAreaInsets, { wrapper: UnderNativeTabs })).result
    .current;

const offTabInsets = async () =>
  (await renderHook(useSafeAreaInsets)).result.current;

beforeEach(() => {
  mockTabScreenTop = undefined;
});

test.each([0, 60])(
  "floors an Apple TV inset of %i under the native tabs to the tab bar",
  async (topInset) => {
    stubReactNative({ OS: "ios", isTV: true });
    mockTopInset = topInset;

    expect(await tabInsets()).toEqual({
      ...mockOtherInsets,
      top: scaleSize(TVOS_TAB_BAR_TOP_INSET),
    });
  },
);

test("preserves an Apple TV inset beyond the native tab bar floor", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  mockTopInset = 200;

  expect(await tabInsets()).toEqual({ ...mockOtherInsets, top: 200 });
});

test("preserves all Apple TV insets outside the native tabs", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  mockTopInset = 60;

  expect(await offTabInsets()).toEqual({ ...mockOtherInsets, top: 60 });
});

test("returns the same insets across renders", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  mockTopInset = 60;
  const { result, rerender } = await renderHook(useSafeAreaInsets, {
    wrapper: UnderNativeTabs,
  });
  const first = result.current;
  await rerender(undefined);

  expect(result.current).toBe(first);
});

// Six pages counted it twice on iOS: once by the list, once in their padding.
test.each([
  ["ios", 0],
  ["android", mockOtherInsets.bottom],
] as const)(
  "leaves a list that adjusts itself %s's bottom inset once",
  async (OS, left) => {
    stubReactNative({ OS });
    const { result } = await renderHook(useAdjustedListBottomInset);

    expect(result.current).toBe(left);
  },
);

test("floors a tab screen of the real tabs layout on Apple TV", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  mockTopInset = 60;
  getDefaultStore().set(userAtom, { Id: "user-1" });
  const TabsLayout = jest.requireActual("@/app/(auth)/(tabs)/_layout").default;
  await render(createElement(TabsLayout), { wrapper: QueryWrapper });

  expect(mockTabScreenTop).toBe(scaleSize(TVOS_TAB_BAR_TOP_INSET));
});

test.each([20, 0])(
  "leaves an Android TV inset of %i unchanged",
  async (topInset) => {
    stubReactNative({ OS: "android", isTV: true });
    mockTopInset = topInset;

    expect(await tabInsets()).toEqual({
      ...mockOtherInsets,
      top: topInset,
    });
  },
);

test.each([47, 0])(
  "leaves a non-TV iOS inset of %i unchanged",
  async (topInset) => {
    stubReactNative({ OS: "ios", isTV: false });
    mockTopInset = topInset;

    expect(await tabInsets()).toEqual({
      ...mockOtherInsets,
      top: topInset,
    });
  },
);
