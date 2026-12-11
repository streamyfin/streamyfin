import { fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo } from "react-native";
import { TVSettingsToggle } from "./TVSettingsToggle";

jest.mock("@/providers/InactivityProvider", () => ({
  useInactivity: () => ({ resetInactivityTimer: jest.fn() }),
}));

describe("TVSettingsToggle", () => {
  let announce: jest.SpyInstance;
  beforeEach(() => {
    announce = jest
      .spyOn(AccessibilityInfo, "announceForAccessibility")
      .mockImplementation(() => {});
  });
  afterEach(() => announce.mockRestore());

  // tvOS reads the state when focus lands but stays silent when the state
  // flips under a stationary focus, unlike the phone's native Switch; the row
  // has to speak the new state itself.
  test("announces the new state when toggled on", async () => {
    const onToggle = jest.fn();
    await render(
      <TVSettingsToggle label='Autoplay' value={false} onToggle={onToggle} />,
    );

    fireEvent.press(screen.getByRole("switch"));

    expect(onToggle).toHaveBeenCalledWith(true);
    expect(announce).toHaveBeenCalledWith("accessibility.on");
  });

  test("announces the new state when toggled off", async () => {
    const onToggle = jest.fn();
    await render(
      <TVSettingsToggle label='Autoplay' value={true} onToggle={onToggle} />,
    );

    fireEvent.press(screen.getByRole("switch"));

    expect(onToggle).toHaveBeenCalledWith(false);
    expect(announce).toHaveBeenCalledWith("accessibility.off");
  });

  // A disabled row is not focusable and must not speak on a stray press.
  test("stays silent while disabled", async () => {
    const onToggle = jest.fn();
    await render(
      <TVSettingsToggle
        label='Autoplay'
        value={false}
        onToggle={onToggle}
        disabled
      />,
    );

    fireEvent.press(screen.getByRole("switch"));

    expect(onToggle).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
  });
});
