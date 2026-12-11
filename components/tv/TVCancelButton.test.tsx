import { render, screen } from "@testing-library/react-native";
import { TVCancelButton } from "./TVCancelButton";

jest.mock("@/providers/InactivityProvider", () => ({
  useInactivity: () => ({ resetInactivityTimer: jest.fn() }),
}));

test("exposes its label to VoiceOver", async () => {
  await render(<TVCancelButton label='Cancel' onPress={() => {}} />);

  expect(screen.getByLabelText("Cancel")).toBeTruthy();
});
