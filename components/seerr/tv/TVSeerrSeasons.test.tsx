import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { SEERR_BLOCKED_OPACITY } from "@/constants/Seerr";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { cardAround } from "@/test-utils/tvModalRoutes";
import type { TvDetails } from "@/utils/seerr/types";
import { TVSeerrSeasons } from "./TVSeerrSeasons";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ heading: 30, body: 20, callout: 18 }),
  useTVTextGrowth: () => 1,
}));
jest.mock("@/components/tv", () => ({
  TVButton: jest.requireActual("@/components/tv/TVButton").TVButton,
}));
jest.mock("@/components/tv/TVPosterCard", () => ({ TVPosterCard: () => null }));
jest.mock("@/hooks/useSeerrPublicSettings", () => ({
  useSeerrPublicSettings: () => ({ partialRequestsEnabled: true }),
}));
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: () => ({ seerrApi: { tvSeason: () => new Promise(() => {}) } }),
}));

const details = {
  id: 7,
  seasons: [{ id: 1, seasonNumber: 1, episodeCount: 8, name: "Season 1" }],
} as unknown as TvDetails;

// The page ignores the press meanwhile, but the focus may be on the button.
test.each([
  [true, SEERR_BLOCKED_OPACITY],
  [false, undefined],
])(
  "a season's request, page reloading: %s, keeps the focus at opacity %s",
  async (reloading, opacity) => {
    stubReactNative({ OS: "ios", isTV: true });
    const onRequestSeason = jest.fn();
    await render(
      <QueryWrapper>
        <TVSeerrSeasons
          details={details}
          offersRequest
          reloading={reloading}
          onRequestSeason={onRequestSeason}
        />
      </QueryWrapper>,
    );
    const button = cardAround("seerr.request_button");
    expect(button.props.focusable).toBe(true);
    const opacities = button
      .queryAll((node) => StyleSheet.flatten(node.props.style)?.opacity != null)
      .map((node) => StyleSheet.flatten(node.props.style).opacity);
    expect(opacities).toEqual(opacity === undefined ? [] : [opacity]);

    await fireEvent.press(screen.getByText("seerr.request_button"));
    expect(onRequestSeason).toHaveBeenCalledWith(1);
  },
);
