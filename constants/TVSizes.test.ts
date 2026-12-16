import { Platform } from "react-native";
import { scaleSize } from "@/utils/scaleSize";
import { getTVContentTop } from "./TVSizes";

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
