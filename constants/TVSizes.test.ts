import { Platform } from "react-native";
import * as scaleSizeModule from "@/utils/scaleSize";
import { TV_DETAIL_POSTER_WIDTH_RATIO } from "./TVDetailLayout";
import {
  getTVContentTop,
  getTVDetailSidePadding,
  getTVDetailTop,
} from "./TVSizes";

const { scaleSize } = scaleSizeModule;

afterEach(() => {
  jest.restoreAllMocks();
});

test("adds the standard gap on Apple TV even when Android has its own offset", () => {
  jest.replaceProperty(Platform, "OS", "ios");
  jest.spyOn(Platform, "isTV", "get").mockReturnValue(true);

  expect(getTVContentTop(157, scaleSize(80))).toBe(157 + scaleSize(24));
});

test("uses the caller's scaled offset on Android TV", () => {
  jest.replaceProperty(Platform, "OS", "android");
  jest.spyOn(Platform, "isTV", "get").mockReturnValue(true);

  expect(getTVContentTop(17, scaleSize(80))).toBe(17 + scaleSize(80));
  expect(getTVContentTop(17, scaleSize(100))).toBe(17 + scaleSize(100));
});

test.each(["ios", "android"] as const)(
  "adds no TV spacing when called on non-TV %s",
  (platform) => {
    jest.replaceProperty(Platform, "OS", platform);
    jest.spyOn(Platform, "isTV", "get").mockReturnValue(false);

    expect(getTVContentTop(47)).toBe(47);
  },
);

describe("a detail page on a 1920x1080 TV", () => {
  beforeEach(() => {
    jest.spyOn(scaleSizeModule, "scaleSize").mockImplementation((size) => size);
  });

  test.each([
    ["ios", 157],
    ["android", 0],
  ] as const)("centers the poster on the screen on %s", (platform, inset) => {
    jest.replaceProperty(Platform, "OS", platform);
    const posterHeight = 1920 * TV_DETAIL_POSTER_WIDTH_RATIO * 1.5;

    const top = getTVDetailTop(inset, 1920, 1080);

    expect(Math.abs(top - (1080 - top - posterHeight))).toBeLessThanOrEqual(1);
  });

  test("starts under the tab bar when a centered poster would not", () => {
    jest.replaceProperty(Platform, "OS", "ios");

    expect(getTVDetailTop(300, 1920, 1080)).toBeGreaterThan(300);
  });

  test("does not add its side margin to the one of the screen", () => {
    expect(getTVDetailSidePadding(0)).toBe(80);
    expect(getTVDetailSidePadding(80)).toBe(80);
    expect(getTVDetailSidePadding(96)).toBe(96);
  });
});
