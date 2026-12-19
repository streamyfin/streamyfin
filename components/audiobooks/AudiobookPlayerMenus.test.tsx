import { render } from "@testing-library/react-native";
import {
  AudiobookSleepMenu,
  AudiobookSpeedMenu,
} from "@/components/audiobooks/AudiobookPlayerMenus";

// What each menu hands the dropdown: its name for screen readers is the part
// under test (translations are their keys here).
let mockMenu: { accessibilityLabel?: string; accessibilityValue?: string } = {};
jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: (props: typeof mockMenu) => {
    mockMenu = props;
    return null;
  },
}));

const noop = () => {};

// Reported on #2532: VoiceOver read both as bare pop-up buttons, since the
// trigger's text never reaches it through the SwiftUI menu.
describe("the book player's menus", () => {
  test.each([
    [
      "speed",
      <AudiobookSpeedMenu key='speed' rate={1.5} onSelect={noop} />,
      "playback_speed.title",
      "1.5×",
    ],
    [
      "sleep timer, off",
      <AudiobookSleepMenu
        key='off'
        timer={{ mode: "off" }}
        onSelect={noop}
        accent='#a78bfa'
      />,
      "player.sleep_timer",
      "audiobooks.sleep.off",
    ],
    [
      "sleep timer, to the end of the chapter",
      <AudiobookSleepMenu
        key='chapter'
        timer={{ mode: "chapter" }}
        onSelect={noop}
        accent='#a78bfa'
      />,
      "player.sleep_timer",
      "audiobooks.sleep.end_of_chapter",
    ],
  ])("the %s menu is named", async (_label, menu, name, value) => {
    await render(menu);

    expect(mockMenu.accessibilityLabel).toBe(name);
    expect(mockMenu.accessibilityValue).toBe(value);
  });
});
