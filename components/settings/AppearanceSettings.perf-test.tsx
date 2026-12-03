import { act, fireEvent, screen } from "@testing-library/react-native";
import { measureRenders } from "reassure";
import AppearancePage from "@/app/(auth)/(tabs)/(more)/settings/appearance/page";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";

jest.mock(
  "@/providers/GlobalModalProvider",
  () => jest.requireActual("@/test-utils/appProviders").globalModalModule,
);

describe("Settings Performance", () => {
  test("toggling a setting re-renders the appearance page", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<AppearancePage />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
      scenario: async () => {
        const switches = await screen.findAllByRole("switch");
        for (const toggle of switches) {
          await fireEvent(toggle, "valueChange", true);
        }
        for (const toggle of switches) {
          await fireEvent(toggle, "valueChange", false);
        }
        await act(async () => {
          jest.advanceTimersByTime(500);
        });
      },
    });
  });
});
