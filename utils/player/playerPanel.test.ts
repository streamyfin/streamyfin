import { renderHook } from "@testing-library/react-native";
import { Dimensions, Platform } from "react-native";
import { requireOnPlatform } from "@/test-utils/reactNative";
import {
  opensByItself,
  playerPanelFits,
  playerScreenPlace,
  usePlayerPanelFits,
} from "./playerPanel";

let mockPlacement: string | null = null;
jest.mock("@/modules/system-volume/TabBarPlacement", () => ({
  get TabBarPlacement() {
    return mockPlacement;
  },
}));

test.each([
  ["a couched iPad Pro 11", true, 1210, 834, true],
  ["the same one upright", true, 834, 1210, false],
  ["a couched iPad mini", true, 1133, 744, true],
  ["the narrowest window with room for both", true, 1110, 800, true],
  ["a window that leaves the page 590", true, 1000, 700, false],
  ["a couched iPhone", false, 874, 402, false],
  ["a couched Android tablet", false, 1280, 800, false],
])("the panel in %s", (_label, isPad, width, height, fits) => {
  expect(playerPanelFits({ isPad, width, height })).toBe(fits);
});

// Catalyst says it is an iPad, and its native side refuses the screens the panel holds.
test.each([
  ["an iPad", false, true],
  ["a Mac running Catalyst", true, false],
])("a wide window of %s", async (_label, mac, fits) => {
  const size = { width: 1210, height: 834, scale: 2, fontScale: 1 };
  Dimensions.set({ window: size, screen: size });
  const ios = Platform as { isPad: boolean; isMacCatalyst: boolean };
  jest.spyOn(ios, "isPad", "get").mockReturnValue(true);
  jest.spyOn(ios, "isMacCatalyst", "get").mockReturnValue(mac);

  const { result } = await renderHook(() => usePlayerPanelFits());
  expect(result.current).toBe(fits);
});

test.each([
  [true, false, "panel"],
  [true, true, "fullScreen"],
  [false, false, "fullScreen"],
  [false, true, "fullScreen"],
])(
  "a screen where the panel fits: %s, asked full screen: %s, stands as %s",
  (fits, expanded, place) => {
    expect(playerScreenPlace({ fits, expanded })).toBe(place);
  },
);

test.each([
  [false, false, true],
  [false, true, true],
  [true, true, true],
  [true, false, false],
])(
  "where the panel fits: %s, kept open: %s, a screen opens without a press: %s",
  (fits, pinned, opens) => {
    expect(opensByItself({ fits, pinned })).toBe(opens);
  },
);

describe("the tabs are a capsule the app can shorten", () => {
  const capsuleOn = (version: string) =>
    requireOnPlatform({ OS: "ios" }, () => {
      const { Platform } = require("react-native");
      Object.defineProperty(Platform, "Version", {
        value: version,
        configurable: true,
      });
      return (require("./playerPanel") as typeof import("./playerPanel"))
        .tabsAreCapsule;
    });

  test.each([
    ["27.3", true],
    ["27.0", true],
    // Shortened there, the bar never comes to rest and the app hangs.
    ["26.7.3", false],
    ["26.0", false],
    ["18.6", false],
    ["17.7", false],
  ])("on an iPad with iPadOS %s: %s", (version, capsule) => {
    mockPlacement = "TabBarPlacement";
    expect(capsuleOn(version)).toBe(capsule);
  });

  test("nowhere the app leaves the tabs to the system", () => {
    mockPlacement = null;
    expect(capsuleOn("27.3")).toBe(false);
  });
});
