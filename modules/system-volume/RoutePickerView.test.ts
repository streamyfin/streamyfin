import { requireOnPlatform } from "@/test-utils/reactNative";

// The native module and its view, as a build with both has them.
jest.mock("expo", () => ({
  ...jest.requireActual("expo"),
  requireOptionalNativeModule: () => ({}),
  requireNativeView: () => "SystemVolumeView",
}));

const pickerOn = (OS: "ios" | "android", isTV: boolean) =>
  requireOnPlatform(
    { OS, isTV },
    () =>
      (require("./RoutePickerView") as typeof import("./RoutePickerView"))
        .RoutePickerView,
  );

// The book player draws it on an iPhone: its output sheet's Cast receivers do
// not play a book.
test("finds the system AirPlay picker on an iPhone", () => {
  expect(pickerOn("ios", false)).toBe("SystemVolumeView");
});

test.each([
  ["an Apple TV", "ios", true],
  ["Android", "android", false],
] as const)("has none on %s", (_label, OS, isTV) => {
  expect(pickerOn(OS, isTV)).toBeNull();
});
