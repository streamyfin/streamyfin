import { render, screen } from "@testing-library/react-native";
import { Platform, StyleSheet } from "react-native";
import { Colors } from "@/constants/Colors";
import { HeaderIcon } from "./HeaderIcon";

/** The bundled glyphs drawn in place of a platform symbol. */
const mockGlyphs: string[] = [];
jest.mock("@expo/vector-icons", () => ({
  Feather: () => null,
  Ionicons: ({ name }: { name: string }) => {
    mockGlyphs.push(name);
    return null;
  },
}));

const onPlatform = (os: typeof Platform.OS) =>
  jest.replaceProperty(Platform, "OS", os);

beforeEach(() => {
  mockGlyphs.length = 0;
});
afterEach(() => jest.restoreAllMocks());

// Android's own check_circle is an outline, too thin to see on a dark picture.
test("fills the watched check on Android", async () => {
  onPlatform("android");
  await render(<HeaderIcon name='played' tintColor={Colors.primary} />);
  const disc = StyleSheet.flatten(
    screen.getByTestId("played-disc").props.style,
  );
  expect(disc.backgroundColor).toBe(Colors.primary);
  // As wide as the other icons, so the row does not move when it is toggled.
  expect(disc.width + 2 * disc.margin).toBe(24);
});

test("leaves the unwatched check and iOS to the platform's symbol", async () => {
  onPlatform("android");
  await render(<HeaderIcon name='unplayed' />);
  expect(screen.queryByTestId("played-disc")).toBeNull();
  await screen.unmount();

  onPlatform("ios");
  await render(<HeaderIcon name='played' tintColor={Colors.primary} />);
  expect(screen.queryByTestId("played-disc")).toBeNull();
});

// The bundled font has the outline only, which says nothing of a favorite.
test("fills the heart of a favorite on Android", async () => {
  onPlatform("android");
  await render(<HeaderIcon name='favorited' />);
  expect(mockGlyphs).toEqual(["heart"]);
  await screen.unmount();
  mockGlyphs.length = 0;

  onPlatform("ios");
  await render(<HeaderIcon name='favorited' />);
  expect(mockGlyphs).toEqual([]);
});

/** The purple of an icon that is on, as the module picks it at load. */
const onTint = (os: typeof Platform.OS, isTV = false) => {
  let tint: string | undefined;
  jest.isolateModules(() => {
    const native = require("react-native") as typeof import("react-native");
    jest.replaceProperty(native.Platform, "OS", os);
    jest.spyOn(native.Platform, "isTV", "get").mockReturnValue(isTV);
    tint = (require("./HeaderIcon") as typeof import("./HeaderIcon"))
      .HEADER_ON_TINT;
  });
  return tint;
};

// The brand purple has 2.8 to 1 on Android's grey buttons, Material asks for 3.
test("lights the purple up on Android's buttons only", () => {
  expect(onTint("android")).toBe(Colors.accent);
  expect(onTint("android", true)).toBe(Colors.primary);
  expect(onTint("ios")).toBe(Colors.primary);
});
