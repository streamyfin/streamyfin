import { render, screen } from "@testing-library/react-native";
import { TVFilterButton } from "./TVFilterButton";

jest.mock("@/providers/InactivityProvider", () => ({
  useInactivity: () => ({ resetInactivityTimer: jest.fn() }),
}));

// The visible button shows a quiet label plus the current value; VoiceOver
// needs both so the user knows which filter and what it is set to.
test("names the filter by its label and current value", async () => {
  await render(
    <TVFilterButton label='Genre' value='Comedy' onPress={() => {}} />,
  );

  expect(screen.getByLabelText("Genre, Comedy")).toBeTruthy();
});
