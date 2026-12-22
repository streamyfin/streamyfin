import { fireEvent, render, screen } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { tvSeriesSeasonModalAtom } from "@/utils/atoms/tvSeriesSeasonModal";
import { TVSeriesPage } from "./TVSeriesPage";

let mockRequestMore: (() => void) | undefined;
jest.mock("@/hooks/useSeerrSeriesRequest", () => ({
  useSeerrSeriesRequest: () => mockRequestMore,
}));

jest.mock("expo-router", () => ({
  useSegments: () => ["(auth)", "(tabs)", "(home)"],
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/jellyfinProvider").makeJellyfinAtomsModule(),
);
jest.mock("@/providers/OfflineModeProvider", () => ({
  useOfflineMode: () => false,
}));
jest.mock(
  "@/providers/NetworkStatusProvider",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({
    refreshKey: 0,
    getDownloadedItems: () => [],
  }),
}));
jest.mock(
  "@/constants/TVTypography",
  () => jest.requireActual("@/test-utils/stubModules").emptyTVTypographyModule,
);
jest.mock("@/hooks/useTVThemeMusic", () => ({ useTVThemeMusic: () => {} }));
jest.mock("@/hooks/useShuffleQueue", () => ({
  useShuffleQueue: () => ({ startShuffle: jest.fn() }),
}));

// The TV button's focus animation reaches the inactivity chain; the press
// and the disabled prop are what is under test.
jest.mock("@/components/tv/hooks/useTVFocusAnimation", () => ({
  useTVFocusAnimation: () => ({
    focused: false,
    handleFocus: () => {},
    handleBlur: () => {},
    animatedStyle: {},
  }),
}));
jest.mock("@/components/series/TVSeriesHeader", () => ({
  TVSeriesHeader: () => null,
}));
jest.mock("@/components/series/TVEpisodeList", () => ({
  TVEpisodeList: () => null,
}));
jest.mock("@/components/TVSimilarItems", () => ({
  TVSimilarItems: () => null,
}));
jest.mock("@/components/tv/TVCastCrewText", () => ({
  TVCastCrewText: () => null,
}));
jest.mock("@/components/tv/TVFavoriteButton", () => ({
  TVFavoriteButton: () => null,
}));
jest.mock("@/components/common/ItemImage", () => ({ ItemImage: () => null }));
// SeasonPicker is imported for its seasonIndexAtom only; its syncplay button
// reaches the native player module.
jest.mock("@/components/syncplay/SyncPlayQueueButton", () => ({
  SyncPlayQueueButton: () => null,
}));
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);

// react-test-renderer has no native view behind TVFocusGuideView.
const RN = jest.requireActual("react-native");
Object.defineProperty(RN, "TVFocusGuideView", {
  value: RN.View,
  configurable: true,
});

const SERIES = {
  Id: "series-1",
  Type: "Series",
  Name: "Show",
} as never;

const renderPage = async (store: ReturnType<typeof createStore>) =>
  render(
    <QueryWrapper>
      <JotaiProvider store={store}>
        <TVSeriesPage item={SERIES} allEpisodes={[]} />
      </JotaiProvider>
    </QueryWrapper>,
  );

beforeEach(() => {
  mockRequestMore = undefined;
});

describe("TVSeriesPage Request more", () => {
  test("renders the action and forwards its press", async () => {
    mockRequestMore = jest.fn();
    const store = createStore();

    await renderPage(store);
    await fireEvent.press(await screen.findByText("seerr.request_more"));

    expect(mockRequestMore).toHaveBeenCalledTimes(1);
  });

  test("renders no action while the hook offers none", async () => {
    const store = createStore();

    await renderPage(store);

    expect(screen.queryByText("seerr.request_more")).toBeNull();
  });

  // A season modal sits on top: pressing anything under it must not reach
  // the page's buttons.
  test("is disabled while the season modal is open", async () => {
    mockRequestMore = jest.fn();
    const store = createStore();
    store.set(tvSeriesSeasonModalAtom, {
      seasons: [],
      selectedSeasonIndex: 1,
      itemId: "series-1",
      onSeasonSelect: () => {},
    });

    await renderPage(store);
    await fireEvent.press(await screen.findByText("seerr.request_more"));

    expect(mockRequestMore).not.toHaveBeenCalled();
  });
});

// An episode of a "Season Unknown" read "Play Sundefined:E1100".
describe("TVSeriesPage play button", () => {
  test.each([
    ["both numbers", 1, 2, " S1:E2"],
    ["a special", 0, 2, " S0:E2"],
    ["no season", undefined, 1100, " E1100"],
    ["a null season", null, 1100, " E1100"],
    ["no episode", 1, undefined, ""],
    ["neither", undefined, undefined, ""],
  ])(
    "names an episode with %s",
    async (_name, ParentIndexNumber, IndexNumber, suffix) => {
      const page = (PlaybackPositionTicks: number) => (
        <QueryWrapper>
          <JotaiProvider store={createStore()}>
            <TVSeriesPage
              item={SERIES}
              allEpisodes={[
                {
                  Id: "episode-1",
                  Type: "Episode",
                  Name: "The Episode",
                  ParentIndexNumber,
                  IndexNumber,
                  UserData: { Key: "episode-1", PlaybackPositionTicks },
                },
              ]}
            />
          </JotaiProvider>
        </QueryWrapper>
      );

      const { unmount } = await render(page(0));
      expect(await screen.findByText(`common.play${suffix}`)).toBeTruthy();
      await unmount();

      await render(page(600_000_000));
      expect(await screen.findByText(`home.continue${suffix}`)).toBeTruthy();
    },
  );
});
