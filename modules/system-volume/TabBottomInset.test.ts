import { requireOnPlatform } from "@/test-utils/reactNative";

let mockInBuild = true;
jest.mock("expo", () => ({
  ...jest.requireActual("expo"),
  requireOptionalNativeModule: () => (mockInBuild ? {} : null),
  requireNativeView: () => "TabBottomInsetView",
}));

const viewOn = (OS: "ios" | "android", isTV: boolean, isPad: boolean) =>
  requireOnPlatform({ OS, isTV }, () => {
    const { Platform } = require("react-native");
    Object.defineProperty(Platform, "isPad", {
      value: isPad,
      configurable: true,
    });
    return (require("./TabBottomInset") as typeof import("./TabBottomInset"))
      .TabBottomInset;
  });

beforeEach(() => {
  mockInBuild = true;
});

test("is there on an iPad, where the bar floats", () => {
  expect(viewOn("ios", false, true)).toBe("TabBottomInsetView");
});

test.each([
  ["an iPhone", "ios", false, false],
  ["an Apple TV", "ios", true, false],
  ["Android", "android", false, false],
] as const)("is not on %s", (_label, OS, isTV, isPad) => {
  expect(viewOn(OS, isTV, isPad)).toBeNull();
});

test("is not in a build without the module", () => {
  mockInBuild = false;
  expect(viewOn("ios", false, true)).toBeNull();
});
