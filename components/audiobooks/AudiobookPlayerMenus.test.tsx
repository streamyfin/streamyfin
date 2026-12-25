import { render } from "@testing-library/react-native";
import {
  AudiobookSleepMenu,
  AudiobookSpeedMenu,
} from "@/components/audiobooks/AudiobookPlayerMenus";

// What each menu hands the dropdown: its name for screen readers is the part
// under test (translations are their keys here).
let mockMenu: {
  accessibilityLabel?: string;
  accessibilityValue?: string;
  groups?: { options: { label: string }[] }[];
} = {};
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

// #2488: music reuses the book's sleep menu, its end is the track's.
describe("the sleep menu on the music player", () => {
  test("offers only the speeds the output can play", async () => {
    await render(
      <AudiobookSpeedMenu
        rate={1}
        onSelect={noop}
        range={{ min: 0.75, max: 2 }}
      />,
    );

    const labels = mockMenu.groups?.[0].options.map((option) => option.label);
    expect(labels?.length).toBeGreaterThan(0);
    expect(labels).not.toContain("0.5×");
    expect(labels).not.toContain("2.5×");
    expect(labels).not.toContain("3.0×");
    expect(labels).toContain("2.0×");
  });

  test("offers the end of the track in place of the end of the chapter", async () => {
    await render(
      <AudiobookSleepMenu
        timer={{ mode: "chapter" }}
        onSelect={noop}
        accent='#a78bfa'
        endOf='track'
      />,
    );

    const labels = mockMenu.groups?.[0].options.map((option) => option.label);
    expect(labels).toContain("audiobooks.sleep.end_of_track");
    expect(labels).not.toContain("audiobooks.sleep.end_of_chapter");
    expect(mockMenu.accessibilityValue).toBe("audiobooks.sleep.end_of_track");
  });
});
