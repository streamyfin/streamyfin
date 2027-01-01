import { render, renderHook, screen } from "@testing-library/react-native";
import { Platform, StyleSheet, Text } from "react-native";
import { TV_CONTENT_GAP, TV_TOP_TAB_BAR_CLEARANCE } from "@/constants/TVSizes";
import { TVOS_TAB_BAR_TOP_INSET } from "@/constants/Values";
import { UnderNativeTabs } from "@/test-utils/nativeTabs";
import * as scaleSizeModule from "@/utils/scaleSize";
import { TVBelowTabBar, useTVBelowTabBarContentTop } from "./TVBelowTabBar";

let mockTopInset = 60;
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({
    top: mockTopInset,
    bottom: 0,
    left: 0,
    right: 0,
  }),
}));

afterEach(() => {
  mockTopInset = 60;
  jest.restoreAllMocks();
});

const renderArea = () =>
  render(
    <TVBelowTabBar>
      <Text>Settings</Text>
    </TVBelowTabBar>,
  );

// The TV settings scrolled their text under the top tab bar, which has no
// background, and it read through the tab labels (seen on an Android TV,
// 2026-11-03).
test("on Android TV it starts below the tab bar and cuts off what scrolls above it", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  await renderArea();

  const area = screen.getByTestId("tv-below-tab-bar");
  expect(area.props.style).toMatchObject({
    marginTop: 60 + TV_TOP_TAB_BAR_CLEARANCE,
    overflow: "hidden",
  });
  expect(screen.getByText("Settings")).toBeTruthy();
});

// That bar is Android TV's own: Apple TV's native tab bar is opaque and the
// page scrolls under it, so cutting the page there only hid rows.
test("on Apple TV it leaves the page as it was", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  await renderArea();

  const style = StyleSheet.flatten(
    screen.getByTestId("tv-below-tab-bar").props.style,
  );
  expect(style.marginTop).toBeUndefined();
  expect(style.overflow).toBeUndefined();
});

// The area starts where the bar ends: content cannot rest inside the bar, and
// a negative padding would only pull it under the area's top edge.
test("on Android TV content never starts above the area", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  expect(
    (await renderHook(() => useTVBelowTabBarContentTop(40))).result.current,
  ).toBe(0);
});

test("content clears the Android TV bar", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  expect(
    (await renderHook(() => useTVBelowTabBarContentTop(120))).result.current,
  ).toBe(120 - TV_TOP_TAB_BAR_CLEARANCE);
});

test("keeps Apple TV Settings in place as the tab bar settles", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  jest.spyOn(Platform, "isTV", "get").mockReturnValue(true);
  jest.spyOn(scaleSizeModule, "scaleSize").mockImplementation((size) => size);

  const { result, rerender } = await renderHook(
    () => useTVBelowTabBarContentTop(120),
    { wrapper: UnderNativeTabs },
  );
  const initialTop = result.current;
  mockTopInset = TVOS_TAB_BAR_TOP_INSET;
  await rerender(undefined);

  expect(result.current).toBe(TVOS_TAB_BAR_TOP_INSET + TV_CONTENT_GAP);
  expect(initialTop).toBe(result.current);
});
