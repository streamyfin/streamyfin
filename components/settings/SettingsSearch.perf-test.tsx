import { act, fireEvent, screen } from "@testing-library/react-native";
import { measureRenders } from "reassure";
import { SETTINGS_SEARCH_DEBOUNCE_MS } from "@/constants/Settings";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { SettingsHome } from "./SettingsHome";

// It reaches the player's native module.
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: false }),
}));
// The rows' menus open a sheet on Android.
jest.mock(
  "@/providers/GlobalModalProvider",
  () => jest.requireActual("@/test-utils/appProviders").globalModalModule,
);
// Asks the server's plugin, whose answer only adds the Notifications page.
jest.mock("@/hooks/useMyNotifications", () => ({
  useMyNotifications: () => ({ supported: false, mine: undefined }),
}));
// Reached at import by pages the results only link to.
jest.mock("@/components/settings/SubtitlePreview", () => ({}));
jest.mock("@/utils/jellyfin/bitrateTest", () => ({
  lastDetection: () => ({}),
  ensureNetworkKnown: async () => undefined,
  onDetectionChanged: () => () => undefined,
}));
jest.mock("@/providers/AudioStorage", () => ({
  audioStorageEvents: { on: () => undefined },
}));
jest.mock("@/providers/DownloadProvider", () => ({ useDownload: () => ({}) }));
jest.mock("@/providers/IntroSheetProvider", () => ({
  useIntroSheet: () => ({}),
}));

describe("Settings search Performance", () => {
  test("typing in the search of the settings, then clearing it", async () => {
    const { Wrapper } = createPerfWrapper();
    // Each letter rests long enough to search: the slowest way to type it.
    const WORD = "subtitle";

    await measureRenders(<SettingsHome />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
      scenario: async () => {
        const field = screen.getByTestId("settings-search");
        for (let end = 1; end <= WORD.length; end++) {
          await fireEvent.changeText(field, WORD.slice(0, end));
          await act(async () => {
            jest.advanceTimersByTime(SETTINGS_SEARCH_DEBOUNCE_MS);
          });
        }
        await screen.findByTestId("setting-row-subtitleSize");
        await fireEvent.press(screen.getByTestId("settings-search-clear"));
      },
    });
  });
});
