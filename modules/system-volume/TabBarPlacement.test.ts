import { requireOnPlatform } from "@/test-utils/reactNative";

let mockModule: { onMac: boolean } | null = null;
jest.mock("expo", () => ({
  ...jest.requireActual("expo"),
  requireOptionalNativeModule: () => mockModule,
  requireNativeView: () => "TabBarPlacementView",
}));

const viewOn = (OS: "ios" | "android", isTV: boolean, isPad: boolean) =>
  requireOnPlatform({ OS, isTV }, () => {
    const { Platform } = require("react-native");
    Object.defineProperty(Platform, "isPad", {
      value: isPad,
      configurable: true,
    });
    return (require("./TabBarPlacement") as typeof import("./TabBarPlacement"))
      .TabBarPlacement;
  });

beforeEach(() => {
  mockModule = { onMac: false };
});

test("is there on an iPad, whose tabs iOS puts at the top", () => {
  expect(viewOn("ios", false, true)).toBe("TabBarPlacementView");
});

test.each([
  ["an iPhone", "ios", false, false],
  ["an Apple TV", "ios", true, false],
  ["Android", "android", false, false],
] as const)("is not on %s", (_label, OS, isTV, isPad) => {
  expect(viewOn(OS, isTV, isPad)).toBeNull();
});

test("is not on a Mac, which runs the iPad's app", () => {
  mockModule = { onMac: true };
  expect(viewOn("ios", false, true)).toBeNull();
});

test("is not in a build without the module", () => {
  mockModule = null;
  expect(viewOn("ios", false, true)).toBeNull();
});
