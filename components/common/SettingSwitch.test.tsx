import { render, screen } from "@testing-library/react-native";
import { Platform } from "react-native";
import { Colors, SwitchColors } from "@/constants/Colors";
import { InertSwitch, SettingSwitch } from "./SettingSwitch";

afterEach(() => jest.restoreAllMocks());

// #1017: Android drew the knob in the system's accent, a blue that read
// poorly against the app's purple and dark rows. The knob is white and the
// track the app's purple, on both platforms, whatever the switch shows.
describe("the settings switch", () => {
  it.each([true, false])(
    "draws a white knob on Android, on or off (%s)",
    async (value) => {
      jest.replaceProperty(Platform, "OS", "android");
      await render(<SettingSwitch testID='switch' value={value} />);

      expect(screen.getByTestId("switch").props).toMatchObject({
        thumbTintColor: SwitchColors.thumb,
        trackColorForTrue: Colors.primary,
        trackColorForFalse: SwitchColors.trackOff,
      });
    },
  );

  it("draws the same colours on iOS", async () => {
    await render(<SettingSwitch testID='switch' value={true} />);

    expect(screen.getByTestId("switch").props).toMatchObject({
      thumbTintColor: SwitchColors.thumb,
      onTintColor: Colors.primary,
      tintColor: SwitchColors.trackOff,
    });
  });

  it("lets a caller pick its own colours", async () => {
    await render(
      <SettingSwitch testID='switch' value={true} thumbColor='#000000' />,
    );

    expect(screen.getByTestId("switch").props.thumbTintColor).toBe("#000000");
  });
});

// Each platform reads its own prop, and the testing library accepts either one
// as hidden, so a query cannot tell that one of them went missing.
describe("the inert switch", () => {
  it("takes no touch or focus and is hidden on both platforms", async () => {
    await render(<InertSwitch testID='switch' value={true} />);

    let parent = screen.getByTestId("switch", {
      includeHiddenElements: true,
    }).parent;
    while (parent && parent.props.pointerEvents === undefined) {
      parent = parent.parent;
    }

    expect(parent?.props).toMatchObject({
      pointerEvents: "none",
      tvFocusable: false,
      accessibilityElementsHidden: true,
      importantForAccessibility: "no-hide-descendants",
    });
  });
});
