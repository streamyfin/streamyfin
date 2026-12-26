import { act, fireEvent, screen } from "@testing-library/react-native";
import { measureRenders } from "reassure";
import IntegrationsPage from "@/app/(auth)/(tabs)/(more)/settings/integrations/index";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";

// A settings page asks whether SyncPlay is there, which reaches the player's native module.
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: false }),
}));
// The search engine is a menu, which opens a sheet on Android.
jest.mock(
  "@/providers/GlobalModalProvider",
  () => jest.requireActual("@/test-utils/appProviders").globalModalModule,
);

describe("Integrations settings performance", () => {
  test("toggling a setting re-renders the integrations page", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<IntegrationsPage />, {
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
