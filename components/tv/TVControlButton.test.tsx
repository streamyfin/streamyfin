import { fireEvent, render, screen } from "@testing-library/react-native";
import { TVControlButton } from "./TVControlButton";

jest.mock("@/providers/InactivityProvider", () => ({
  useInactivity: () => ({ resetInactivityTimer: jest.fn() }),
}));

// An icon-only button with no label reads its raw glyph name to VoiceOver
// ("speedometer", "volume-high"); each one has to carry a spoken label.
test("names the icon button for VoiceOver", async () => {
  await render(
    <TVControlButton
      icon='speedometer'
      accessibilityLabel='Quality'
      onPress={() => {}}
    />,
  );

  expect(screen.getByLabelText("Quality")).toBeTruthy();
});

test("presses when the label is activated", async () => {
  const onPress = jest.fn();
  await render(
    <TVControlButton
      icon='volume-high'
      accessibilityLabel='Audio'
      onPress={onPress}
    />,
  );

  fireEvent.press(screen.getByLabelText("Audio"));

  expect(onPress).toHaveBeenCalled();
});
