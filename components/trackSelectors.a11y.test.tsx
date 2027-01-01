import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import { render } from "@testing-library/react-native";
import { AudioTrackSelector } from "./AudioTrackSelector";
import { BitrateSelector } from "./BitrateSelector";
import { MediaSourceSelector } from "./MediaSourceSelector";
import { SubtitleTrackSelector } from "./SubtitleTrackSelector";

const mockDropdown = jest.fn();
jest.mock("./PlatformDropdown", () => ({
  PlatformDropdown: (props: object) => {
    mockDropdown(props);
    return null;
  },
}));

const source: MediaSourceInfo = {
  Id: "source",
  Name: "Remux",
  MediaStreams: [
    { Type: "Video", Index: 0, DisplayTitle: "360p H264 SDR" },
    { Type: "Audio", Index: 1, DisplayTitle: "AAC - Stereo" },
    { Type: "Subtitle", Index: 2, DisplayTitle: "English - SUBRIP" },
  ],
};

// A screen reader cannot tell the dropdowns apart by their trigger.
test.each([
  [
    "item_card.quality",
    "item_card.download.original_quality · 9 GB",
    <BitrateSelector
      key='quality'
      onChange={() => {}}
      selected={{ key: "Max", value: undefined }}
      sizeOf={() => "9 GB"}
      isOffered={() => true}
    />,
  ],
  [
    "item_card.download.version",
    "Remux",
    <MediaSourceSelector
      key='video'
      item={{ MediaSources: [source, { Id: "other" }] }}
      onChange={() => {}}
      selected={source}
    />,
  ],
  [
    "item_card.audio",
    "AAC - Stereo",
    <AudioTrackSelector
      key='audio'
      source={source}
      onChange={() => {}}
      selected={1}
    />,
  ],
  [
    "player.menu.subtitles",
    "English - SUBRIP",
    <SubtitleTrackSelector
      key='subtitles'
      source={source}
      onChange={() => {}}
      selected={2}
    />,
  ],
])("%s tells screen readers its name and %s", async (label, value, element) => {
  await render(element);

  expect(mockDropdown.mock.lastCall[0]).toMatchObject({
    accessibilityLabel: label,
    accessibilityValue: value,
  });
});
