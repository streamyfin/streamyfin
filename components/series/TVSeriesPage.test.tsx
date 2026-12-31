import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { tvSeriesSeasonModalAtom } from "@/utils/atoms/tvSeriesSeasonModal";
import { store as appStore } from "@/utils/store";
import { TVSeriesPage } from "./TVSeriesPage";

let mockRequestMore: (() => void) | undefined;
jest.mock("@/hooks/useSeerrSeriesRequest", () => ({
  useSeerrSeriesRequest: () => mockRequestMore,
}));

let mockScreenFocus: (() => void) | undefined;
let mockIsFocused = true;
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useIsFocused: () => mockIsFocused,
  useSegments: () => ["(auth)", "(tabs)", "(home)"],
  useFocusEffect: (callback: () => void) => {
    mockScreenFocus = callback;
  },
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
// Says which of its three states the page put it in.
jest.mock("@/components/series/TVEpisodeList", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    TVEpisodeList: ({
      episodes,
      isLoading,
      emptyText,
    }: {
      episodes: BaseItemDto[];
      isLoading: boolean;
      emptyText: string;
    }) => (
      <Text>
        {isLoading
          ? "episodes loading"
          : episodes.map(({ Id }) => Id).join() || emptyText}
      </Text>
    ),
  };
});
jest.mock("@/components/TVSimilarItems", () => ({
  TVSimilarItems: () => null,
}));
jest.mock("@/components/tv/TVCastCrewText", () => ({
  TVCastCrewText: () => null,
}));
jest.mock("@/components/tv/TVFavoriteButton", () => {
  const { View } = jest.requireActual("react-native");
  return {
    TVFavoriteButton: (props: object) => <View testID='favorite' {...props} />,
  };
});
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

const SEASONS = [1, 2].map((n) => ({
  Id: `season-${n}`,
  Name: `Season ${n}`,
  Type: "Season",
  IndexNumber: n,
})) as BaseItemDto[];
const EPISODES = [1, 2].map((n) => ({
  Id: `episode-${n}`,
  Type: "Episode",
  ParentIndexNumber: n,
  IndexNumber: 1,
})) as BaseItemDto[];

const renderPage = async (
  store: ReturnType<typeof createStore>,
  allEpisodes: BaseItemDto[] = [],
) =>
  render(
    <QueryWrapper>
      <JotaiProvider store={store}>
        <TVSeriesPage item={SERIES} allEpisodes={allEpisodes} />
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

describe("TVSeriesPage Shuffle", () => {
  afterEach(() => jest.useRealTimers());

  test("takes the focus back once its option sheet has closed on Android TV", async () => {
    stubReactNative({ OS: "android", isTV: true });
    const store = createStore();
    store.set(apiAtom, makeApi({ Items: SEASONS }));
    store.set(userAtom, { Id: "user-1" });
    await renderPage(store, EPISODES);
    // Shuffle only opens its sheet once there are two seasons to choose from.
    await screen.findByRole("button", { name: "Season 1" });
    const shuffleButton = () =>
      screen.getByRole("button", { name: /player\.shuffle/ });
    expect(shuffleButton().props.hasTVPreferredFocus).toBe(false);

    jest.useFakeTimers();
    await fireEvent.press(shuffleButton());
    await act(async () => {
      mockScreenFocus?.();
      jest.advanceTimersByTime(1000);
    });

    expect(shuffleButton().props.hasTVPreferredFocus).toBe(true);
  });
});

// The season modal applies the pick before it closes: the page changes season
// while it has no route focus, and must not call the new season empty.
describe("TVSeriesPage season change", () => {
  afterEach(() => {
    mockIsFocused = true;
  });

  test("shows the new season loading while the season modal still covers the page", async () => {
    const api = makeApi();
    const { promise: season2Answered, resolve: answerSeason2 } =
      Promise.withResolvers<void>();
    api.mock.onGet(/\/Seasons/).reply(200, { Items: SEASONS });
    api.mock.onGet(/seasonId=season-1/).reply(200, { Items: [EPISODES[0]] });
    api.mock.onGet(/seasonId=season-2/).reply(async () => {
      await season2Answered;
      return [200, { Items: [EPISODES[1]] }];
    });
    const store = createStore();
    store.set(apiAtom, api);
    store.set(userAtom, { Id: "user-1" });
    const page = () => (
      <QueryWrapper>
        <JotaiProvider store={store}>
          <TVSeriesPage item={SERIES} allEpisodes={EPISODES} />
        </JotaiProvider>
      </QueryWrapper>
    );
    const { rerender } = await render(page());
    await screen.findByText("episode-1");

    await fireEvent.press(screen.getByRole("button", { name: "Season 1" }));
    mockIsFocused = false;
    await rerender(page());
    await act(async () => {
      appStore.get(tvSeriesSeasonModalAtom)?.onSeasonSelect(2);
    });

    expect(screen.getByText("episodes loading")).toBeTruthy();

    await act(async () => {
      answerSeason2();
    });
    expect(await screen.findByText("episode-2")).toBeTruthy();
    appStore.set(tvSeriesSeasonModalAtom, null);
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

  // It had the first focus, and a press did nothing.
  test("is gone when no episode has a file, and leaves its focus", async () => {
    await renderPage(createStore(), [
      { ...EPISODES[0], LocationType: "Virtual" },
    ]);
    expect(screen.queryByText("common.play")).toBeNull();
    expect(screen.getByTestId("favorite").props).toMatchObject({
      hasTVPreferredFocus: true,
      refSetter: expect.any(Function),
    });
  });

  describe("while the episodes are not there", () => {
    const store = createStore();
    const page = (isLoading: boolean, allEpisodes?: BaseItemDto[]) => (
      <QueryWrapper>
        <JotaiProvider store={store}>
          <TVSeriesPage
            item={SERIES}
            allEpisodes={allEpisodes}
            isLoading={isLoading}
          />
        </JotaiProvider>
      </QueryWrapper>
    );
    const play = () => screen.queryByRole("button", { name: /common\.play/ });
    const favorite = () => screen.getByTestId("favorite").props;

    test("keeps its place and its focus while they load", async () => {
      const { rerender } = await render(page(true));
      expect(play()?.props.hasTVPreferredFocus).toBe(true);
      expect(favorite().hasTVPreferredFocus).toBe(false);

      await rerender(page(false, EPISODES));
      expect(play()?.props.hasTVPreferredFocus).toBe(true);
      expect(favorite().hasTVPreferredFocus).toBe(false);
    });

    // An empty series, or a request that failed: the page gets no list.
    test.each([
      ["there are none", []],
      ["they could not be loaded", undefined],
    ])("is gone when %s, and leaves its focus", async (_name, episodes) => {
      const { rerender } = await render(page(true));
      await rerender(page(false, episodes));
      expect(play()).toBeNull();
      expect(favorite()).toMatchObject({
        hasTVPreferredFocus: true,
        refSetter: expect.any(Function),
      });
    });

    // A button that mounts asking for the focus takes it from wherever the
    // user is by then, and a failed request is tried again on a timer.
    test("comes back with the episodes, without taking the focus", async () => {
      const { rerender } = await render(page(true));
      await rerender(page(false));
      await rerender(page(true));
      expect(play()).toBeNull();

      await rerender(page(false, EPISODES));
      expect(play()?.props.hasTVPreferredFocus).toBe(false);
      expect(favorite().hasTVPreferredFocus).toBe(false);
      expect(favorite().refSetter).toBeUndefined();
    });
  });

  test("is for the next episode, not for an unwatched special", async () => {
    const episode = (season: number): BaseItemDto => ({
      Id: `s${season}e1`,
      Type: "Episode",
      ParentIndexNumber: season,
      IndexNumber: 1,
    });
    await render(
      <QueryWrapper>
        <JotaiProvider store={createStore()}>
          <TVSeriesPage item={SERIES} allEpisodes={[episode(0), episode(1)]} />
        </JotaiProvider>
      </QueryWrapper>,
    );
    expect(await screen.findByText("common.play S1:E1")).toBeTruthy();
  });
});
