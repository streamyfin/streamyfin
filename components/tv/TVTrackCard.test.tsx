import { render, screen } from "@testing-library/react-native";
import { TVTrackCard } from "./TVTrackCard";

jest.mock("@/providers/InactivityProvider", () => ({
  useInactivity: () => ({ resetInactivityTimer: jest.fn() }),
}));

// tvOS does not read a focusable card's inner text on its own, so the track
// row has to carry the track name (and its sublabel) as an explicit label.
test("names the track from its label and sublabel", async () => {
  await render(
    <TVTrackCard
      label='English'
      sublabel='Stereo'
      selected={false}
      onPress={() => {}}
    />,
  );

  expect(screen.getByLabelText("English, Stereo")).toBeTruthy();
});
