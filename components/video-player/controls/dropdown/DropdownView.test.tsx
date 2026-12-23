import { act, render } from "@testing-library/react-native";
import type { OptionGroup } from "@/components/PlatformDropdown";
import { router } from "@/test-utils/expoRouter";
import DropdownView from "./DropdownView";

let mockParams: Record<string, string> = {};
let mockOffline = false;
let mockGroups: OptionGroup[] = [];
let mockSubtitleDelay = 0;

jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useLocalSearchParams: () => mockParams,
}));
jest.mock(
  "expo-router/react-navigation",
  () => jest.requireActual("@/test-utils/expoRouter").reactNavigationModule,
);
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
    getSubtitleDelay: () => mockSubtitleDelay,
    getSessionPositionTicks: () => 0,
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
  mockSubtitleDelay = 0;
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
  // A downloaded file has one quality: nothing to ask the server for.
  expect(mockGroups.map((g) => g.title)).not.toContain("player.menu.quality");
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
test("carries a delay picked before the retained quality choice runs in the same batch", async () => {
  mockOffline = false;
  mockParams = { itemId: "item-1", audioIndex: "1", subtitleIndex: "-1" };
  await render(
    <DropdownView
      subtitleDelay={0}
      onSubtitleDelayChange={(seconds) => {
        mockSubtitleDelay = seconds;
      }}
    />,
  );
  const quality = mockGroups.find((g) => g.title === "player.menu.quality");
  const option = quality?.options[0];
  if (!option || !("onPress" in option)) throw new Error("no quality option");
  const delay = mockGroups
    .find((g) => g.title === "player.subtitle_sync")
    ?.options.find((o) => o.label === "-0.5 s");
  if (!delay || !("onPress" in delay)) throw new Error("no delay option");

  await act(async () => {
    delay.onPress?.();
    option.onPress?.();
  });

  expect(router.replace).toHaveBeenCalledTimes(1);
  const [href] = router.replace.mock.calls[0];
  expect(
    new URLSearchParams(String(href).split("?")[1]).get("subtitleDelay"),
  ).toBe("-0.5");
});
