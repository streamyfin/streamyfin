import { act, fireEvent, screen } from "@testing-library/react-native";
import { measureRenders } from "reassure";
import HomePage from "@/app/(auth)/(tabs)/(more)/settings/home/index";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";

// A settings page asks whether SyncPlay is there, which reaches the player's native module.
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: false }),
}));
// The carousel's filters are menus, which open a sheet on Android.
jest.mock(
  "@/providers/GlobalModalProvider",
  () => jest.requireActual("@/test-utils/appProviders").globalModalModule,
);

describe("Settings Performance", () => {
  test("toggling a setting re-renders the home settings page", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<HomePage />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
      scenario: async () => {
        // A row is pressed where the user presses it: the whole row toggles.
        const switches = await screen.findAllByRole("switch");
        for (const toggle of switches) {
          await fireEvent.press(toggle);
        }
        for (const toggle of switches) {
          await fireEvent.press(toggle);
        }
        await act(async () => {
          jest.advanceTimersByTime(500);
        });
      },
    });
  });
});
