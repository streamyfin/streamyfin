import { render, screen } from "@testing-library/react-native";
import { Platform, StyleSheet } from "react-native";
import { Colors } from "@/constants/Colors";
import { HeaderIcon } from "./HeaderIcon";

const onPlatform = (os: typeof Platform.OS) =>
  jest.replaceProperty(Platform, "OS", os);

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
