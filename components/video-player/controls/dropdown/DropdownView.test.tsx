import { render } from "@testing-library/react-native";
import type { OptionGroup } from "@/components/PlatformDropdown";
import DropdownView from "./DropdownView";

let mockParams: Record<string, string> = {};
let mockOffline = false;
let mockGroups: OptionGroup[] = [];

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => mockParams,
}));
jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: ({ groups }: { groups: OptionGroup[] }) => {
    mockGroups = groups;
    return null;
  },
}));
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock("react-native-awesome-slider", () => ({ Slider: () => null }));
jest.mock("@gorhom/bottom-sheet", () => ({
  BottomSheetBackdrop: () => null,
  BottomSheetModal: () => null,
}));
jest.mock("../contexts/VideoContext", () => ({
  useVideoContext: () => ({
    subtitleTracks: [
      { name: "Disable", index: -1 },
      { name: "English", index: 2 },
    ],
    audioTracks: [{ name: "AAC", index: 1 }],
  }),
}));
jest.mock("../contexts/PlayerContext", () => ({
  usePlayerContext: () => ({
    item: { Id: "item-1" },
    mediaSource: { Id: "source-1" },
    downloadedItem: {
      userData: {
        audioStreamIndex: 1,
        subtitleStreamIndex: 2,
        isTranscoded: false,
      },
    },
  }),
}));
jest.mock("@/providers/OfflineModeProvider", () => ({
  useOfflineMode: () => mockOffline,
}));
const mockReplace = jest.fn();
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ replace: mockReplace }),
}));
// The real settings atom loads the screens that edit it.
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({ settings: { subtitleSize: 1 }, pluginSettings: {} }),
}));

const checked = (title: string) =>
  mockGroups
    .find((g) => g.title === title)
    ?.options.filter((o) => "selected" in o && o.selected)
    .map((o) => o.label);

beforeEach(() => {
  mockGroups = [];
});

// A download opens with blank track params, so the menu checked no audio row
// and no subtitle row, not even "Disable", while the player played the
// downloaded tracks.
test("checks the tracks a download was made with", async () => {
  mockOffline = true;
  mockParams = { itemId: "item-1", audioIndex: "", subtitleIndex: "" };
  await render(<DropdownView />);

  expect(checked("player.menu.audio")).toEqual(["AAC"]);
  expect(checked("player.menu.subtitles")).toEqual(["English"]);
});

test("checks the tracks the route asks for", async () => {
  mockOffline = false;
  mockParams = { itemId: "item-1", audioIndex: "1", subtitleIndex: "-1" };
  await render(<DropdownView />);

  expect(checked("player.menu.audio")).toEqual(["AAC"]);
  expect(checked("player.menu.subtitles")).toEqual(["Disable"]);
});

// A quality change reloads the same item, which keeps its subtitle delay as in
// the native player.
test("carries the subtitle delay into the stream a quality change asks for", async () => {
  mockOffline = false;
  mockParams = { itemId: "item-1", audioIndex: "1", subtitleIndex: "-1" };
  await render(
    <DropdownView subtitleDelay={-0.5} onSubtitleDelayChange={() => {}} />,
  );
  const quality = mockGroups.find((g) => g.title === "player.menu.quality");
  const option = quality?.options[0];
  if (!option || !("onPress" in option)) throw new Error("no quality option");
  option.onPress?.();

  const [href] = mockReplace.mock.calls[0];
  expect(
    new URLSearchParams(String(href).split("?")[1]).get("subtitleDelay"),
  ).toBe("-0.5");
});
