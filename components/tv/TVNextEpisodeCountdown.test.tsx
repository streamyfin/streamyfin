import { render, screen } from "@testing-library/react-native";
import { TVNextEpisodeCountdown } from "./TVNextEpisodeCountdown";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock(
  "@/constants/TVTypography",
  () => jest.requireActual("@/test-utils/stubModules").emptyTVTypographyModule,
);
// The focus animation reaches the inactivity chain, which has no say in the
// text of the card.
jest.mock("./hooks/useTVFocusAnimation", () => ({
  useTVFocusAnimation: () => ({
    focused: false,
    handleFocus: () => {},
    handleBlur: () => {},
    animatedStyle: {},
  }),
}));

// An episode of a "Season Unknown" has no season number: the card read
// "SE1100 - The Episode".
test.each([
  ["both numbers", 1, 2, "S1E2 - The Episode"],
  ["a special", 0, 2, "S0E2 - The Episode"],
  ["no season", undefined, 1100, "E1100 - The Episode"],
  ["a null season", null, 1100, "E1100 - The Episode"],
  ["no episode", 1, undefined, "The Episode"],
  ["neither", undefined, undefined, "The Episode"],
])(
  "names the next episode with %s",
  async (_name, ParentIndexNumber, IndexNumber, expected) => {
    await render(
      <TVNextEpisodeCountdown
        nextItem={{
          Id: "episode-1",
          Type: "Episode",
          Name: "The Episode",
          SeriesName: "Example Show",
          ParentIndexNumber,
          IndexNumber,
        }}
        api={null}
        show
        isPlaying={false}
        onFinish={() => {}}
      />,
    );

    expect(screen.getByText(expected)).toBeTruthy();
  },
);
