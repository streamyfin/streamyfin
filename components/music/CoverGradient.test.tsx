import { render, screen } from "@testing-library/react-native";
import { MUSIC_COVER_TINT_TONES } from "@/constants/Music";
import { contrastRatio, remoteTint } from "@/utils/remotePlayer/remoteTint";
import { CoverGradient } from "./CoverGradient";

jest.mock("react-native-reanimated", () => ({
  ...jest.requireActual("@/test-utils/reanimated").reanimatedModule,
  FadeIn: { duration: () => undefined },
}));

describe("CoverGradient", () => {
  test("waits for the color, so the page does not change from one to another", async () => {
    await render(<CoverGradient color={undefined} />);
    expect(screen.queryByTestId("cover-gradient")).toBeNull();
  });

  test.each([
    ["a color", "#FF8800"],
    ["a cover without one", null],
  ])("is drawn for %s", async (_name, color) => {
    await render(<CoverGradient color={color} />);
    expect(screen.getByTestId("cover-gradient")).toBeTruthy();
  });

  // The name and the count are white on the lightest part.
  test.each([["#FFFF00"], ["#FFFFFF"], ["#00FFFF"], ["#FF0000"], ["#0000FF"]])(
    "white text reads on the tint of %s",
    (color) => {
      const { top } = remoteTint(color, MUSIC_COVER_TINT_TONES);
      expect(contrastRatio(top, "#FFFFFF")).toBeGreaterThan(5);
    },
  );
});
