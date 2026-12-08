import { render, screen } from "@testing-library/react-native";
import { TVLanguageCard } from "./TVLanguageCard";

jest.mock("@/providers/InactivityProvider", () => ({
  useInactivity: () => ({ resetInactivityTimer: jest.fn() }),
}));

// The code (EN) is redundant with the name once spoken, so the label is just
// the language name; the card was otherwise silent on focus.
test("names the language for VoiceOver", async () => {
  await render(
    <TVLanguageCard
      code='en'
      name='English'
      selected={false}
      onPress={() => {}}
    />,
  );

  expect(screen.getByLabelText("English")).toBeTruthy();
});
