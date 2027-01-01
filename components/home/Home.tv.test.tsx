import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { ItemFilter } from "@jellyfin/sdk/lib/generated-client/models";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
// Installs api.pluginGet, which custom endpoint sections go through.
import "@/augmentations/api";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { getDefaultStore, type PrimitiveAtom } from "jotai";
import { useState } from "react";
import { Animated, Platform } from "react-native";
import { prefetchServerImage } from "@/components/common/ServerImage";
import {
  TV_BACKDROP_CROSSFADE_MS,
  TV_BACKDROP_DEBOUNCE_MS,
  TVPadding,
} from "@/constants/TVSizes";
import { TVOS_TAB_BAR_TOP_INSET } from "@/constants/Values";
import { clearTvRecommendations } from "@/modules";
import {
  apiAtom,
  cacheVersionAtom,
  userAtom,
} from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { UnderNativeTabs } from "@/test-utils/nativeTabs";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import { SortByOption, SortOrderOption } from "@/utils/atoms/filters";
import type { Home as HomeLayout, HomeSection } from "@/utils/atoms/settings";
import { scaleSize } from "@/utils/scaleSize";
import { clearTopShelfCacheSafely } from "@/utils/topshelf/cache";
import { updateTVDiscovery } from "@/utils/tvDiscovery/sync";
import { enterVideoSession } from "@/utils/videoSession";
import { Home } from "./Home.tv";
import { resetHomeInitialFocus } from "./useHomeInitialFocus";

let mockServerConnected = true;
beforeEach(() => {
  mockServerConnected = true;
});
jest.mock("@/hooks/useNetworkStatus", () => {
  const { networkStatusModule } = jest.requireActual(
    "@/test-utils/appProviders",
  );
  return {
    useNetworkStatus: () => ({
      ...networkStatusModule.useNetworkStatus(),
      serverConnected: mockServerConnected,
    }),
  };
});
jest.mock("@/hooks/useServerUnreachableMessage", () => ({
  useServerUnreachableMessage: () => "why it is unreachable",
  useRequestFailedMessage: (error: { response?: { status: number } } | null) =>
    `why it failed: ${error?.response?.status}`,
}));

const defaultSettings = {
  home: null as HomeLayout | null,
  hiddenLibraries: [] as string[],
  mergeNextUpAndContinueWatching: false,
  showUpcomingOnHome: false,
  useEpisodeImagesForNextUp: false,
  streamyStatsMovieRecommendations: false,
  streamyStatsSeriesRecommendations: false,
  streamyStatsPromotedWatchlists: false,
  showHomeBackdrop: true,
  showHeroCarousel: true,
  tvTypographyScale: "default",
};
type HomeSettings = typeof defaultSettings;

let mockSettings: HomeSettings = defaultSettings;

const mockPush = jest.fn();

// Commits per poster card, by item id. A Profiler counts a card's own state
// updates (its focus) as well as re-renders coming down from its row.
const mockCardCommits: Record<string, number> = {};

jest.mock("@/components/tv/TVPosterCard", () => {
  const { Profiler } = jest.requireActual("react");
  const actual = jest.requireActual("@/components/tv/TVPosterCard");
  return {
    ...actual,
    TVPosterCard: (props: { item: BaseItemDto }) => (
      <Profiler
        id={props.item.Id!}
        onRender={(id: string) => {
          mockCardCommits[id] = (mockCardCommits[id] ?? 0) + 1;
        }}
      >
        <actual.TVPosterCard {...props} />
      </Profiler>
    ),
  };
});

jest.mock("@/utils/atoms/settings", () => ({
  TVTypographyScale: {
    Default: "default",
    Large: "large",
    ExtraLarge: "extraLarge",
  },
  // selectAtom needs a real atom (used internally as a WeakMap key); the
  // scale falls back to Default when the key is missing.
  effectiveSettingsAtom: jest.requireActual("jotai").atom({}),
  useSettings: () => ({
    settings: mockSettings,
    updateSettings: () => {},
    pluginSettings: undefined,
  }),
}));

jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  const { makeApi: make } = jest.requireActual("@/test-utils/jellyfinApi");
  return {
    apiAtom: atom(make()),
    userAtom: atom({ Id: "user-1" }),
    cacheVersionAtom: atom(0),
  };
});

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: any) =>
      params?.libraryName ? `${key}:${params.libraryName}` : key,
  }),
}));

jest.mock("@/components/common/TouchableItemRouter", () => ({
  getItemNavigation: (item: BaseItemDto, from: string) =>
    `/items/${item.Id}?from=${from}`,
}));

jest.mock("@/hooks/useAppRouter", () => () => ({
  push: mockPush,
}));

jest.mock(
  "@/hooks/useTVItemActionModal",
  () =>
    jest.requireActual("@/test-utils/tvItemActionModal")
      .tvItemActionModalModule,
);

const { tvItemActionModalMock } = jest.requireActual(
  "@/test-utils/tvItemActionModal",
);

jest.mock("@/hooks/useRefreshLibraryOnFocus", () => ({
  useRefreshLibraryOnFocus: () => {},
}));

jest.mock("@/hooks/useRevalidatePlaybackProgressCache", () => ({
  useInvalidatePlaybackProgressCache: () => () => {},
}));

jest.mock("@/hooks/useRemapHiddenLibraries", () => ({
  useRemapHiddenLibraries: () => {},
}));

jest.mock("@/modules", () => ({
  clearTvRecommendations: jest.fn(),
  syncTvRecommendations: jest.fn(),
}));

jest.mock("@/utils/topshelf/cache", () => ({
  clearTopShelfCacheSafely: jest.fn(),
  writeTopShelfPayload: jest.fn(),
}));

jest.mock("@/utils/tvDiscovery/sync", () => ({
  updateTVDiscovery: jest.fn(),
}));

stubReactNative({ OS: "ios", isTV: true });

const realUpdateTVDiscovery = jest.requireActual<
  typeof import("@/utils/tvDiscovery/sync")
>("@/utils/tvDiscovery/sync").updateTVDiscovery;

// A plain child of Home: it renders exactly when Home does, which makes it
// the test's measure of Home's own renders.
let mockStreamystatsRenders = 0;
jest.mock("@/components/home/StreamystatsRecommendations.tv", () => {
  const { View, Text } = jest.requireActual("react-native");
  return {
    StreamystatsRecommendations: ({ title }: { title: string }) => {
      mockStreamystatsRenders++;
      return (
        <View testID='streamystats-recommendations'>
          <Text>{title}</Text>
        </View>
      );
    },
  };
});

// Past the backdrop debounce and its crossfade; the extra covers the prefetch
// and the short wait before the fade starts.
const PAST_BACKDROP = TV_BACKDROP_DEBOUNCE_MS + TV_BACKDROP_CROSSFADE_MS + 100;

const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;

const ROW_LENGTH = 10;

const items = (prefix: string, type: "Movie" | "Episode"): BaseItemDto[] =>
  Array.from({ length: ROW_LENGTH }, (_, index) => ({
    Id: `${prefix}-${index}`,
    Name: `${prefix} ${index}`,
    Type: type,
    SeriesName: type === "Episode" ? `${prefix} series ${index}` : undefined,
    // Web: 3 (a wide card of a movie falls to its Backdrop without a Thumb)
    ImageTags: {
      Primary: `tag-${prefix}-${index}`,
      Thumb: `tag-own-thumb-${prefix}-${index}`,
    },
    BackdropImageTags: [`backdrop-${prefix}-${index}`],
    ParentThumbItemId:
      type === "Episode" ? `thumb-${prefix}-${index}` : undefined,
    ParentThumbImageTag:
      type === "Episode" ? `tag-thumb-${prefix}-${index}` : undefined,
    ParentIndexNumber: 1,
    IndexNumber: index + 1,
    UserData: { Key: "", PlayedPercentage: 40 },
  }));

/** Answers Home's requests. `first` registers handlers ahead of the rest. */
const stubServer = (first?: (mock: typeof api.mock) => void) => {
  api.mock.reset();
  first?.(api.mock);
  api.mock.onGet(/\/UserViews\?/).reply(200, {
    Items: [
      { Id: "movies", Name: "Movies", CollectionType: "movies" },
      { Id: "shows", Name: "Shows", CollectionType: "tvshows" },
    ],
  });
  api.mock
    .onGet(/\/UserItems\/Resume/)
    .reply(200, { Items: items("Resume", "Movie") });
  api.mock
    .onGet(/\/Shows\/NextUp/)
    .reply(200, { Items: items("NextUp", "Episode") });
  api.mock
    .onGet(/\/Items\/Latest/)
    .reply((config) => [
      200,
      new URL(config.url!).searchParams.get("parentId") === "shows"
        ? items("LatestShow", "Episode")
        : items("LatestMovie", "Movie"),
    ]);
  api.mock
    .onGet(/\/Items\/Suggestions/)
    .reply(200, { Items: items("Suggested", "Movie") });
  api.mock.onGet(/\/Items(?!\/(Latest|Suggestions))/).reply(200, {
    Items: items("CustomItem", "Movie"),
  });
};

const makeQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });

const Wrapper = ({ children }: { children: React.ReactNode }) => {
  const [client] = useState(() => makeQueryClient());
  return (
    <QueryClientProvider client={client}>
      <UnderNativeTabs>{children}</UnderNativeTabs>
    </QueryClientProvider>
  );
};

/**
 * A card's artwork, by the id of its item. The artwork sits inside the card's
 * pressable while the title is drawn below it, so this is where the remote's
 * events land. The backdrop loads the same item's Backdrop image; that one is
 * left out.
 */
const card = (itemId: string) =>
  screen.getByTestId(new RegExp(`/Items/${itemId}/Images/(?!Backdrop)`));

const withSettings = (overrides: Partial<HomeSettings>) => {
  mockSettings = { ...defaultSettings, ...overrides };
};

/** Whether any rendered node asks for the TV focus. */
const hasPreferredFocus = (node: unknown): boolean => {
  if (!node || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some(hasPreferredFocus);
  const { props, children } = node as {
    props?: { hasTVPreferredFocus?: boolean };
    children?: unknown[];
  };
  return (
    props?.hasTVPreferredFocus === true ||
    (children ?? []).some(hasPreferredFocus)
  );
};

type JsonNode = ReturnType<typeof screen.toJSON>;

/** Every rendered node asking for the TV focus. */
const findNodesWithPreferredFocus = (node: JsonNode | string): any[] => {
  if (!node || typeof node === "string") return [];
  if (Array.isArray(node)) {
    return node.flatMap(findNodesWithPreferredFocus);
  }
  const self = node.props?.hasTVPreferredFocus === true ? [node] : [];
  const children = (node.children ?? []).flatMap((c) =>
    findNodesWithPreferredFocus(c as JsonNode | string),
  );
  return [...self, ...children];
};

/** All testIDs on a node and its descendants. */
const testIds = (node: JsonNode | string): string[] => {
  if (!node || typeof node === "string") return [];
  if (Array.isArray(node)) return node.flatMap(testIds);
  const own = typeof node.props?.testID === "string" ? [node.props.testID] : [];
  return [
    ...own,
    ...(node.children ?? []).flatMap((c) => testIds(c as JsonNode | string)),
  ];
};

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return [promise, resolve] as const;
};

const homeVerticalLists = () =>
  screen.container.queryAll(
    (node) =>
      node.type === "RCTScrollView" &&
      !node.props.horizontal &&
      Array.isArray(node.props.data),
  );

const mountAllVerticalRows = async () => {
  const [verticalList] = homeVerticalLists();
  await fireEvent(verticalList, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 1920, height: 1080 } },
  });
  await fireEvent(verticalList, "contentSizeChange", 1920, 1000);
  await act(async () => {
    jest.advanceTimersByTime(100);
  });
};

describe("Home.tv behaviours", () => {
  beforeEach(() => {
    // Each test is a new launch: its first Home may take the initial focus.
    resetHomeInitialFocus();
    jest.useFakeTimers({ doNotFake: ["performance"] });
    mockPush.mockClear();
    tvItemActionModalMock.showItemActions.mockClear();
    jest.mocked(prefetchServerImage).mockClear();
    jest.mocked(updateTVDiscovery).mockClear();
    jest.mocked(clearTopShelfCacheSafely).mockClear();
    jest.mocked(clearTvRecommendations).mockClear();
    stubServer();
    for (const key of Object.keys(mockCardCommits)) {
      delete mockCardCommits[key];
    }
  });

  afterEach(() => {
    jest.mocked(updateTVDiscovery).mockReset();
    jest.useRealTimers();
  });

  test("says why the server is unreachable", async () => {
    mockServerConnected = false;
    await render(<Home />, { wrapper: Wrapper });
    expect(screen.getByText("why it is unreachable")).toBeTruthy();
  });

  // Clearing the cache rebuilds Home's content under the same Home: the new
  // first card asked for the focus again and could pull it off the tab bar.
  test("a cache clear asks for no focus again", async () => {
    withSettings({ showHeroCarousel: false, showHomeBackdrop: true });
    await render(<Home />, { wrapper: Wrapper });
    await screen.findByText("Resume 0");
    expect(hasPreferredFocus(screen.toJSON())).toBe(true);

    await act(async () => {
      getDefaultStore().set(cacheVersionAtom, (version) => version + 1);
    });
    await screen.findByText("Resume 0");

    expect(hasPreferredFocus(screen.toJSON())).toBe(false);
  });

  // Android TV's tab bar replaces the route: Home mounts again on every press
  // of its tab, and each new Home pulled the focus off the bar into its first
  // poster. Only the launch's Home may.
  test("a Home mounted again in the same session asks for no focus", async () => {
    withSettings({ showHeroCarousel: false, showHomeBackdrop: true });
    const first = await render(<Home />, { wrapper: Wrapper });
    await screen.findByText("Resume 0");
    await first.unmount();

    await render(<Home />, { wrapper: Wrapper });
    await screen.findByText("Resume 0");

    expect(hasPreferredFocus(screen.toJSON())).toBe(false);
  });

  // A failed background refresh replaced the whole home with the error screen.
  test("keeps the home on screen when refreshing the libraries fails", async () => {
    withSettings({ showHeroCarousel: false, showHomeBackdrop: true });
    const client = makeQueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    await render(<Home />, { wrapper });
    await screen.findByText("Resume 0");

    api.mock.onGet(/\/UserViews\?/).reply(500);
    await act(() => client.refetchQueries({ queryKey: ["home", "userViews"] }));

    await waitFor(() =>
      expect(
        client.getQueryState(["home", "userViews", "user-1"])?.status,
      ).toBe("error"),
    );
    // The query tells the screen on a timer.
    await act(async () => {
      jest.advanceTimersByTime(100);
    });
    expect(screen.queryByText("home.oops")).toBeNull();
    expect(screen.getByText("Resume 0")).toBeTruthy();
  });

  test("loads the home from the error screen's retry button", async () => {
    withSettings({ showHeroCarousel: false, showHomeBackdrop: true });
    api.mock.onGet(/\/UserViews\?/).reply(500);
    await render(<Home />, { wrapper: Wrapper });
    await screen.findByText("home.oops");
    expect(screen.getByText("why it failed: 500")).toBeTruthy();

    stubServer();
    await fireEvent.press(screen.getByText("home.retry"));

    expect(await screen.findByText("Resume 0")).toBeTruthy();
    expect(screen.queryByText("home.oops")).toBeNull();
  });

  // query-core puts a query with no data back to pending while it is asked for
  // again: the loader took the screen, and the Retry a TV had focused with it.
  test("keeps the focused retry button while the libraries are asked for again", async () => {
    withSettings({ showHeroCarousel: false, showHomeBackdrop: true });
    api.mock.onGet(/\/UserViews\?/).reply(500);
    const client = makeQueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    await render(<Home />, { wrapper });
    await screen.findByText("home.oops");
    const retry = screen.getByRole("button");

    let fail = () => {};
    api.mock.onGet(/\/UserViews\?/).reply(
      () =>
        new Promise((resolve) => {
          fail = () => resolve([500]);
        }),
    );
    // The poll asks again by itself, the same way.
    await act(async () => {
      void client.refetchQueries({ queryKey: ["home", "userViews"] });
      jest.advanceTimersByTime(100);
    });

    expect(client.getQueryState(["home", "userViews", "user-1"])?.status).toBe(
      "pending",
    );
    expect(screen.getByText("home.oops")).toBeTruthy();
    expect(screen.getByRole("button")).toBe(retry);
    expect(retry).toBeEnabled();
    // Out of sight but still there: the spinner in its place made the button
    // taller and moved the text above it.
    expect(screen.getByText("home.retry")).toHaveStyle({ opacity: 0 });
    expect(JSON.stringify(screen.toJSON())).toContain("ActivityIndicator");

    await act(async () => fail());
    await waitFor(() =>
      expect(screen.getByText("home.retry")).toHaveStyle({ opacity: 1 }),
    );
    expect(JSON.stringify(screen.toJSON())).not.toContain("ActivityIndicator");
    expect(screen.getByRole("button")).toBe(retry);
  });

  test("reads a plain-array hero cache from before source coverage flags", async () => {
    withSettings({ showHeroCarousel: true, showHomeBackdrop: true });
    const client = makeQueryClient();
    client.setQueryData(
      ["home", "heroItems", "user-1"],
      items("CachedHero", "Movie"),
    );
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    await render(<Home />, { wrapper });

    expect(await screen.findByText("CachedHero 0")).toBeTruthy();
    expect(screen.queryByText("home.continue_watching")).toBeNull();
  });

  // The hero can turn up after the rows: empty at launch, then filled by its
  // refetch. The first row's card had taken the initial focus, and the new
  // hero asked for it again, out of the tab bar if the user had gone there.
  test("a hero that turns up after the rows asks for no focus", async () => {
    withSettings({ showHeroCarousel: true, showHomeBackdrop: true });
    let heroItems: BaseItemDto[] = [];
    // Only the hero's two requests ask for the overview.
    stubServer((mock) =>
      mock.onGet(/fields=Overview/).reply(() => [200, { Items: heroItems }]),
    );
    await render(<Home />, { wrapper: Wrapper });
    await screen.findByText("Resume 0");
    expect(hasPreferredFocus(screen.toJSON())).toBe(true);

    heroItems = items("Hero", "Movie");
    await act(async () => {
      jest.runOnlyPendingTimers();
    });
    // The hero shows the resumed items itself, so their row goes.
    await waitFor(() => expect(screen.queryByText("Resume 0")).toBeNull());

    expect(hasPreferredFocus(screen.toJSON())).toBe(false);
  });

  // The hero's answer can come after the rows'. The hero skeleton reserves the
  // slot while pending so the rows wait without jumping, then the hero takes
  // initial focus once it answers.
  test("the hero takes the initial focus when it answers after the rows", async () => {
    withSettings({ showHeroCarousel: true, showHomeBackdrop: true });
    const [heroAnswered, answerHero] = deferred();
    stubServer((mock) =>
      mock.onGet(/fields=Overview/).reply(async () => {
        await heroAnswered;
        return [200, { Items: items("Hero", "Movie") }];
      }),
    );
    await render(<Home />, { wrapper: Wrapper });
    await screen.findByText("LatestMovie 0");
    expect(screen.getByTestId("tv-hero-carousel-skeleton")).toBeTruthy();
    expect(screen.queryByText("Resume 0")).toBeNull();
    expect(hasPreferredFocus(screen.toJSON())).toBe(false);

    await act(async () => {
      answerHero();
    });
    await waitFor(() =>
      expect(screen.queryByTestId("tv-hero-carousel-skeleton")).toBeNull(),
    );
    expect(screen.queryByText("Resume 0")).toBeNull();
    expect(hasPreferredFocus(screen.toJSON())).toBe(true);
  });

  test("a cold Home mounted under video gives the first focus to its hero", async () => {
    withSettings({ showHeroCarousel: true, showHomeBackdrop: true });
    const close = enterVideoSession();
    try {
      await render(<Home />, { wrapper: Wrapper });
      await screen.findByText("Resume 0");
      expect(screen.queryByText("home.continue_watching")).toBeNull();
      const preferred = findNodesWithPreferredFocus(screen.toJSON());
      expect(preferred).toHaveLength(1);
      expect(testIds(preferred[0]).join(" ")).toMatch(/\/Items\/Resume-0\//);
    } finally {
      await act(async () => {
        close();
      });
    }
  });

  describe("under a video", () => {
    let close = () => {};
    let heroItems: BaseItemDto[] = [];

    /** A loaded Home with a video over it, and a new answer for its hero. */
    const openVideoOverHome = async (homes = 1) => {
      withSettings({ showHeroCarousel: true, showHomeBackdrop: true });
      heroItems = items("Before", "Movie");
      // Only the hero's two requests ask for the overview.
      stubServer((mock) =>
        mock.onGet(/fields=Overview/).reply(() => [200, { Items: heroItems }]),
      );
      const client = makeQueryClient();
      await render(
        <QueryClientProvider client={client}>
          {Array.from({ length: homes }, (_, index) => (
            <Home key={index} />
          ))}
        </QueryClientProvider>,
      );
      await screen.findAllByText("Before 0");
      await screen.findAllByText("LatestMovie 0");
      await act(async () => {
        close = enterVideoSession();
      });
      heroItems = items("Played", "Movie");
      api.mock.resetHistory();
      jest.mocked(updateTVDiscovery).mockClear();
      return client;
    };

    const launcherItemIds = () =>
      jest
        .mocked(updateTVDiscovery)
        .mock.calls.at(-1)?.[0]
        .sections?.[0]?.items?.map((item) => item.Id);

    afterEach(async () => {
      await act(async () => {
        close();
      });
    });

    // Only the hero's answer reaches the launcher. The invalidation at the end
    // of a playback comes while Home can still be covered: by the item page the
    // film was started from, or for good when the user then leaves the app.
    test("updates the launcher as soon as playback invalidates Home", async () => {
      const client = await openVideoOverHome();

      await act(async () => {
        await client.invalidateQueries({ queryKey: ["home"] });
      });

      await waitFor(() => expect(launcherItemIds()).toContain("Played-0"));
    });

    // Leaving the app only pauses the player: no playback ends, so nothing
    // invalidates Home and the launcher kept the row from before the film.
    test("asks for the hero alone when the user leaves the app mid-film", async () => {
      await openVideoOverHome();

      await act(async () => {
        emitAppState("inactive");
      });
      await act(async () => {
        emitAppState("background");
      });

      const urls = api.mock.history.get.map(({ url }) => url);
      expect(urls).toHaveLength(2);
      expect(urls).toEqual([
        expect.stringMatching(/\/UserItems\/Resume.*fields=Overview/),
        expect.stringMatching(/\/Shows\/NextUp.*fields=Overview/),
      ]);
      await waitFor(() => expect(launcherItemIds()).toContain("Played-0"));
    });

    // A link into the app can stack a second Home, and both hear the app leave.
    test("shares one hero request between two mounted Home screens", async () => {
      await openVideoOverHome(2);

      await act(async () => {
        emitAppState("background");
      });

      expect(api.mock.history.get).toHaveLength(2);
    });
  });

  test("asks for nothing when the user leaves the app with no video open", async () => {
    withSettings({ showHeroCarousel: true, showHomeBackdrop: true });
    await render(<Home />, { wrapper: Wrapper });
    await screen.findByText("LatestMovie 0");
    api.mock.resetHistory();

    await act(async () => {
      emitAppState("background");
    });

    expect(api.mock.history.get).toHaveLength(0);
  });

  // With no signed-in user yet, the queries are disabled rather than loading:
  // nothing is pending and nothing is fetching, so heroLoading is false.
  // Settling then would lock in "rows" before the hero ever starts, and the
  // hero that arrives with the user could never take the initial focus.
  test("initial focus does not settle before the user is ready", async () => {
    withSettings({ showHeroCarousel: true, showHomeBackdrop: true });
    stubServer();
    const store = getDefaultStore();
    const previousUser = store.get(userAtom);
    store.set(userAtom, null);
    try {
      await render(<Home />, { wrapper: Wrapper });

      await act(async () => {
        store.set(userAtom, { Id: "user-1" });
      });

      // The hero shows the Resume items.
      await screen.findByText("Resume 0");
      expect(screen.queryByTestId("tv-hero-carousel-skeleton")).toBeNull();
    } finally {
      await act(async () => {
        store.set(userAtom, previousUser);
      });
    }

    // The focused node belongs to the hero (a Resume item), not to the first
    // row (LatestMovie-0 is the first card once Resume/NextUp are folded
    // into the hero).
    const preferred = findNodesWithPreferredFocus(screen.toJSON())[0];
    expect(preferred).not.toBeNull();
    expect(testIds(preferred).join(" ")).toMatch(/\/Items\/Resume-0\//);
  });

  test("late hero does not steal focus after user focuses a shelf card while loading", async () => {
    withSettings({ showHeroCarousel: true, showHomeBackdrop: true });
    const [heroAnswered, answerHero] = deferred();
    stubServer((mock) =>
      mock.onGet(/fields=Overview/).reply(async () => {
        await heroAnswered;
        return [200, { Items: items("Hero", "Movie") }];
      }),
    );
    await render(<Home />, { wrapper: Wrapper });
    await screen.findByText("LatestMovie 0");
    expect(screen.getByTestId("tv-hero-carousel-skeleton")).toBeTruthy();

    await act(async () => {
      fireEvent(card("LatestMovie-0"), "focus");
    });

    await act(async () => {
      answerHero();
    });
    await waitFor(() =>
      expect(screen.queryByTestId("tv-hero-carousel-skeleton")).toBeNull(),
    );
    expect(await screen.findByText("Hero 0")).toBeTruthy();
    expect(hasPreferredFocus(screen.toJSON())).toBe(false);
  });

  test("hero still renders Resume items when NextUp fails", async () => {
    withSettings({ showHeroCarousel: true, showHomeBackdrop: true });
    stubServer((mock) => {
      mock.onGet(/\/Shows\/NextUp.*fields=Overview/).reply(500);
      mock
        .onGet(/\/UserItems\/Resume.*fields=Overview/)
        .reply(200, { Items: items("HeroResume", "Movie") });
    });

    await render(<Home />, { wrapper: Wrapper });

    expect(await screen.findByText("HeroResume 0")).toBeTruthy();
    expect(screen.queryByTestId("tv-hero-carousel-skeleton")).toBeNull();
    expect(screen.queryByText("home.continue_watching")).toBeNull();
  });

  test("does not publish partial hero results to TV discovery", async () => {
    withSettings({ showHeroCarousel: true, showHomeBackdrop: true });
    stubServer((mock) => {
      mock.onGet(/\/Shows\/NextUp.*fields=Overview/).reply(500);
      mock
        .onGet(/\/UserItems\/Resume.*fields=Overview/)
        .reply(200, { Items: items("HeroResume", "Movie") });
    });

    await render(<Home />, { wrapper: Wrapper });

    expect(await screen.findByText("HeroResume 0")).toBeTruthy();
    expect(updateTVDiscovery).not.toHaveBeenCalled();
  });

  test("falls back to Resume row and does not clear TV discovery when both hero endpoints fail", async () => {
    withSettings({ showHeroCarousel: true, showHomeBackdrop: true });
    jest.mocked(updateTVDiscovery).mockImplementation(realUpdateTVDiscovery);
    const [heroFailed, failHero] = deferred();
    stubServer((mock) =>
      mock.onGet(/fields=Overview/).reply(async () => {
        await heroFailed;
        return [500];
      }),
    );

    await render(<Home />, { wrapper: Wrapper });
    await screen.findByText("LatestMovie 0");
    expect(screen.getByTestId("tv-hero-carousel-skeleton")).toBeTruthy();

    await act(async () => {
      failHero();
    });

    expect(await screen.findByText("Resume 0")).toBeTruthy();
    expect(screen.queryByTestId("tv-hero-carousel-skeleton")).toBeNull();
    expect(updateTVDiscovery).not.toHaveBeenCalled();
    expect(clearTopShelfCacheSafely).not.toHaveBeenCalled();
    expect(clearTvRecommendations).not.toHaveBeenCalled();
  });

  test("keeps the Continue Watching shelf when Resume fails but Next Up populates the hero", async () => {
    withSettings({ showHeroCarousel: true, showHomeBackdrop: true });
    stubServer((mock) => {
      mock.onGet(/\/UserItems\/Resume.*fields=Overview/).reply(500);
      mock
        .onGet(/\/Shows\/NextUp.*fields=Overview/)
        .reply(200, { Items: items("HeroNextUp", "Episode") });
    });

    await render(<Home />, { wrapper: Wrapper });

    expect(await screen.findByText(/HeroNextUp 0/)).toBeTruthy();
    expect(await screen.findByText("home.continue_watching")).toBeTruthy();
    expect(await screen.findByText("Resume 0")).toBeTruthy();
    expect(screen.queryByText("home.next_up")).toBeNull();
  });

  test("does not clear TV discovery when Resume fails and Next Up is empty", async () => {
    withSettings({ showHeroCarousel: true, showHomeBackdrop: true });
    jest.mocked(updateTVDiscovery).mockImplementation(realUpdateTVDiscovery);
    stubServer((mock) => {
      mock.onGet(/\/UserItems\/Resume.*fields=Overview/).reply(500);
      mock.onGet(/\/Shows\/NextUp.*fields=Overview/).reply(200, { Items: [] });
    });

    await render(<Home />, { wrapper: Wrapper });

    expect(await screen.findByText("Resume 0")).toBeTruthy();
    expect(screen.queryByTestId("tv-hero-carousel-skeleton")).toBeNull();
    expect(updateTVDiscovery).not.toHaveBeenCalled();
    expect(clearTopShelfCacheSafely).not.toHaveBeenCalled();
    expect(clearTvRecommendations).not.toHaveBeenCalled();
  });

  test("clears TV discovery when both hero endpoints succeed empty", async () => {
    withSettings({ showHeroCarousel: true, showHomeBackdrop: true });
    jest.mocked(updateTVDiscovery).mockImplementation(realUpdateTVDiscovery);
    stubServer((mock) =>
      mock.onGet(/fields=Overview/).reply(200, { Items: [] }),
    );

    await render(<Home />, { wrapper: Wrapper });

    await screen.findByText("LatestMovie 0");
    await waitFor(() =>
      expect(updateTVDiscovery).toHaveBeenCalledWith(
        expect.objectContaining({
          sections: [expect.objectContaining({ items: [] })],
        }),
      ),
    );
    expect(clearTopShelfCacheSafely).toHaveBeenCalled();
    expect(clearTvRecommendations).not.toHaveBeenCalled();
  });

  test("falls back to Resume row with initial focus when hero resolves empty", async () => {
    withSettings({ showHeroCarousel: true, showHomeBackdrop: true });
    const [heroAnswered, answerHero] = deferred();
    stubServer((mock) =>
      mock.onGet(/fields=Overview/).reply(async () => {
        await heroAnswered;
        return [200, { Items: [] }];
      }),
    );

    await render(<Home />, { wrapper: Wrapper });
    await screen.findByText("LatestMovie 0");
    expect(screen.getByTestId("tv-hero-carousel-skeleton")).toBeTruthy();
    expect(screen.queryByText("Resume 0")).toBeNull();
    expect(homeVerticalLists()[0].props.contentContainerStyle).toMatchObject({
      paddingTop: 0,
    });

    await act(async () => {
      answerHero();
    });

    expect(await screen.findByText("Resume 0")).toBeTruthy();
    expect(screen.queryByTestId("tv-hero-carousel-skeleton")).toBeNull();
    expect(homeVerticalLists()[0].props.contentContainerStyle).toMatchObject({
      paddingTop:
        scaleSize(TVOS_TAB_BAR_TOP_INSET) + scaleSize(TVPadding.vertical),
    });
    expect(hasPreferredFocus(screen.toJSON())).toBe(true);
  });

  test.each([false, true])(
    "custom Home sections are not sliced when hero is shown (mergeNextUpAndContinueWatching=%s)",
    async (mergeNextUpAndContinueWatching) => {
      withSettings({
        showHeroCarousel: true,
        mergeNextUpAndContinueWatching,
        home: {
          sections: [
            { title: "Custom Section One", items: { limit: 10 } },
            { title: "Custom Section Two", items: { limit: 10 } },
          ],
        },
      });

      await render(<Home />, { wrapper: Wrapper });

      await waitFor(() =>
        expect(screen.queryByTestId("tv-hero-carousel-skeleton")).toBeNull(),
      );
      expect(await screen.findByText("Custom Section One")).toBeTruthy();
      expect(await screen.findByText("Custom Section Two")).toBeTruthy();
      expect(await screen.findAllByText("CustomItem 0")).toHaveLength(2);
    },
  );

  // Custom sections that duplicate the hero (Continue Watching via a
  // resumable filter, Next Up, or a custom resume/nextup endpoint) would show
  // the same items the hero features, so they are omitted while the hero
  // slot is active — other custom sections still render.
  test.each([true, false])(
    "custom hero-duplicate rows are omitted only while the hero is shown (showHeroCarousel=%s)",
    async (showHeroCarousel) => {
      withSettings({
        showHeroCarousel,
        home: {
          sections: [
            {
              title: "Custom Continue Watching",
              items: { filters: [ItemFilter.IsResumable], limit: 10 },
            },
            { title: "Custom Next Up", nextUp: { limit: 10 } },
            { title: "Custom Section", items: { limit: 10 } },
          ],
        },
      });

      await render(<Home />, { wrapper: Wrapper });

      await waitFor(() =>
        expect(screen.queryByTestId("tv-hero-carousel-skeleton")).toBeNull(),
      );
      expect(await screen.findByText("Custom Section")).toBeTruthy();
      if (showHeroCarousel) {
        expect(screen.queryByText("Custom Continue Watching")).toBeNull();
        expect(screen.queryByText("Custom Next Up")).toBeNull();
      } else {
        expect(
          await screen.findByText("Custom Continue Watching"),
        ).toBeTruthy();
        expect(await screen.findByText("Custom Next Up")).toBeTruthy();
      }
    },
  );

  test("keeps a custom resumable Video section visible when the hero is shown", async () => {
    withSettings({
      showHeroCarousel: true,
      home: {
        sections: [
          {
            title: "Custom Resumable Video",
            items: {
              filters: [ItemFilter.IsResumable],
              includeItemTypes: ["Video"],
              limit: 10,
            },
          },
          {
            title: "Custom Resumable Movie Episode",
            items: {
              filters: [ItemFilter.IsResumable],
              includeItemTypes: ["Movie", "Episode"],
              limit: 10,
            },
          },
          {
            title: "Custom Resumable Unfiltered",
            items: { filters: [ItemFilter.IsResumable], limit: 10 },
          },
        ],
      },
    });

    await render(<Home />, { wrapper: Wrapper });

    // The hero shows the resumed items itself.
    await screen.findByText("Resume 0");
    expect(await screen.findByText("Custom Resumable Video")).toBeTruthy();
    expect(screen.queryByText("Custom Resumable Movie Episode")).toBeNull();
    expect(screen.queryByText("Custom Resumable Unfiltered")).toBeNull();
  });

  // The hero takes from every library, and may hold none of this one's.
  test("keeps the Next Up section of one library visible when the hero is shown", async () => {
    withSettings({
      showHeroCarousel: true,
      home: {
        sections: [
          {
            title: "One Library's Next Up",
            nextUp: { parentId: "f137a2dd21bbc1b99aa5c0f6bf02a805" },
          },
          { title: "Every Library's Next Up", nextUp: {} },
        ],
      },
    });

    await render(<Home />, { wrapper: Wrapper });

    await waitFor(() =>
      expect(screen.queryByTestId("tv-hero-carousel-skeleton")).toBeNull(),
    );
    expect(await screen.findByText("One Library's Next Up")).toBeTruthy();
    expect(screen.queryByText("Every Library's Next Up")).toBeNull();
  });

  // One case per home: under the hero the list draws only its first few rows.
  const LIBRARY = "f137a2dd21bbc1b99aa5c0f6bf02a805";
  test.each<[string, boolean, HomeSection]>([
    [
      "Continue Watching section of one library",
      true,
      { items: { filters: [ItemFilter.IsResumable], parentId: LIBRARY } },
    ],
    [
      "Next Up endpoint with a library in its address",
      true,
      { custom: { endpoint: `/Shows/NextUp?ParentId=${LIBRARY}` } },
    ],
    [
      "Next Up endpoint with a library in its query",
      true,
      { custom: { endpoint: "/Shows/NextUp", query: { parentId: LIBRARY } } },
    ],
    [
      "resume endpoint with a library in its query",
      true,
      {
        custom: { endpoint: "/UserItems/Resume", query: { parentId: LIBRARY } },
      },
    ],
    [
      "Next Up endpoint with a blank library",
      false,
      { custom: { endpoint: "/Shows/NextUp", query: { parentId: "" } } },
    ],
  ])("a %s is drawn beside the hero: %p", async (_kind, drawn, section) => {
    withSettings({
      showHeroCarousel: true,
      home: {
        sections: [
          { title: "The Section", ...section },
          { title: "Another Section", items: { limit: 10 } },
        ],
      },
    });

    await render(<Home />, { wrapper: Wrapper });

    // Drawn by the hero, and again by the section that resumes.
    await screen.findAllByText("Resume 0");
    expect(await screen.findByText("Another Section")).toBeTruthy();
    expect(screen.queryAllByText("The Section")).toHaveLength(drawn ? 1 : 0);
  });

  test("keeps custom rewatching or resumable Next Up sections visible when the hero is shown", async () => {
    withSettings({
      showHeroCarousel: true,
      home: {
        sections: [
          { title: "Custom Next Up", nextUp: { limit: 10 } },
          {
            title: "Custom Rewatching Next Up",
            nextUp: { limit: 10, enableRewatching: true },
          },
          {
            title: "Custom Resumable Next Up",
            nextUp: { limit: 10, enableResumable: true },
          },
        ],
      },
    });

    await render(<Home />, { wrapper: Wrapper });

    await waitFor(() =>
      expect(screen.queryByTestId("tv-hero-carousel-skeleton")).toBeNull(),
    );
    expect(await screen.findByText("Custom Rewatching Next Up")).toBeTruthy();
    expect(await screen.findByText("Custom Resumable Next Up")).toBeTruthy();
    expect(screen.queryByText("Custom Next Up")).toBeNull();
  });

  test("keeps a section with both items and nextUp visible when the hero is shown", async () => {
    withSettings({
      showHeroCarousel: true,
      home: {
        sections: [
          {
            title: "Items Plus Next Up",
            items: { limit: 10 },
            nextUp: { limit: 10 },
          },
        ],
      },
    });

    await render(<Home />, { wrapper: Wrapper });

    // fetchCustomHomeSection resolves items before nextUp, so the section
    // fetches items and is no Next Up duplicate of the hero.
    expect(await screen.findByText("Items Plus Next Up")).toBeTruthy();
  });

  test("keeps rewatching custom Next Up endpoints visible when the hero is shown", async () => {
    withSettings({
      showHeroCarousel: true,
      home: {
        sections: [
          {
            title: "Rewatching Endpoint Param",
            custom: { endpoint: "/Shows/NextUp?enableRewatching=true" },
          },
          {
            title: "Rewatching Endpoint Query",
            custom: {
              endpoint: "/Shows/NextUp",
              query: { enableRewatching: true },
            },
          },
          { title: "Next Up Endpoint", custom: { endpoint: "/Shows/NextUp" } },
        ],
      },
    });

    await render(<Home />, { wrapper: Wrapper });

    expect(await screen.findByText("Rewatching Endpoint Param")).toBeTruthy();
    expect(await screen.findByText("Rewatching Endpoint Query")).toBeTruthy();
    expect(screen.queryByText("Next Up Endpoint")).toBeNull();
  });

  test.each([true, "true"])(
    "keeps resumable custom Next Up endpoints visible when the query value is %p",
    async (enableResumable) => {
      withSettings({
        showHeroCarousel: true,
        home: {
          sections: [
            {
              title: "Next Up Endpoint",
              custom: { endpoint: "/Shows/NextUp" },
            },
            {
              title: "Resumable Endpoint Param",
              custom: { endpoint: "/Shows/NextUp?enableResumable=true" },
            },
            {
              title: "Resumable Endpoint Query",
              custom: {
                endpoint: "/Shows/NextUp",
                query: { enableResumable },
              },
            },
          ],
        },
      });

      await render(<Home />, { wrapper: Wrapper });

      expect(await screen.findByText("Resumable Endpoint Param")).toBeTruthy();
      expect(await screen.findByText("Resumable Endpoint Query")).toBeTruthy();
      expect(screen.queryByText("Next Up Endpoint")).toBeNull();
    },
  );

  test("initial focus (hasTVPreferredFocus) is given to the first poster when hero is hidden", async () => {
    withSettings({ showHeroCarousel: false, showHomeBackdrop: true });

    await render(<Home />, { wrapper: Wrapper });

    await screen.findByText("Resume 0");

    const preferredNodes = findNodesWithPreferredFocus(screen.toJSON());
    expect(preferredNodes).toHaveLength(1);
    // And it is the first card of the first row, not any one card.
    expect(testIds(preferredNodes[0]).join(" ")).toMatch(
      /\/Items\/Resume-0\/Images\//,
    );
  });

  test("press opens the item", async () => {
    withSettings({ showHeroCarousel: false });

    await render(<Home />, { wrapper: Wrapper });

    await screen.findByText("Resume 0");
    fireEvent.press(card("Resume-0"));

    expect(mockPush).toHaveBeenCalledWith("/items/Resume-0?from=(home)");
  });

  test("long press opens the action modal", async () => {
    withSettings({ showHeroCarousel: false });

    await render(<Home />, { wrapper: Wrapper });

    await screen.findByText("Resume 0");
    fireEvent(card("Resume-0"), "longPress");

    expect(tvItemActionModalMock.showItemActions).toHaveBeenCalledWith(
      expect.objectContaining({ Id: "Resume-0" }),
    );
  });

  test("'See all' at the end of a row navigates to the library detail", async () => {
    withSettings({ showHeroCarousel: false });

    await render(<Home />, { wrapper: Wrapper });

    const seeAllButtons = await screen.findAllByText("common.seeAll");
    expect(seeAllButtons.length).toBeGreaterThan(0);

    await act(async () => {
      fireEvent.press(seeAllButtons[0]);
    });

    expect(mockPush).toHaveBeenCalledWith({
      pathname: "/[libraryId]",
      params: {
        libraryId: "movies",
        sortBy: SortByOption.DateCreated,
        sortOrder: SortOrderOption.Descending,
        fromSeeAll: "true",
      },
    });
  });

  test("custom Home sections render when configured in settings", async () => {
    withSettings({
      showHeroCarousel: false,
      home: {
        sections: [
          {
            title: "Custom Section Title",
            items: { limit: 10 },
          },
        ],
      },
    });

    await render(<Home />, { wrapper: Wrapper });

    expect(await screen.findByText("Custom Section Title")).toBeTruthy();
    expect(await screen.findByText("CustomItem 0")).toBeTruthy();
  });

  // The hero covers the custom resume and next up rows, never this one, a custom
  // endpoint left beside it included: the first kind it names is the one drawn.
  test("an upcoming section of the server's layout stays beside the hero", async () => {
    api.mock
      .onGet(/\/Shows\/Upcoming/)
      .reply(200, { Items: items("Airing", "Episode") });
    withSettings({
      showHeroCarousel: true,
      home: {
        sections: [
          {
            title: "Airing soon",
            upcoming: {},
            custom: { endpoint: "/Shows/NextUp" },
          },
        ],
      },
    });

    await render(<Home />, { wrapper: Wrapper });

    expect(await screen.findByText("Airing soon")).toBeTruthy();
    expect(await screen.findByText("Airing 0")).toBeTruthy();
  });

  // A served layout replaces the app's own rows, and used to take this one away.
  test("the server's layout ends with the upcoming row when the setting is on", async () => {
    api.mock
      .onGet(/\/Shows\/Upcoming/)
      .reply(200, { Items: items("Airing", "Episode") });
    withSettings({
      showHeroCarousel: false,
      showUpcomingOnHome: true,
      home: { sections: [{ title: "Movies first", items: {} }] },
    });

    await render(<Home />, { wrapper: Wrapper });

    expect(await screen.findByText("Airing 0")).toBeTruthy();
    const titles = screen.getAllByText(/^(Movies first|upcoming\.title)$/);
    expect(titles.map((title) => title.props.children)).toEqual([
      "Movies first",
      "upcoming.title",
    ]);
  });

  // The plugin's limit is a page, not a total: a full page smaller than the
  // home's own must not read as the last one.
  test.each([
    ["an upcoming", /\/Shows\/Upcoming/, { upcoming: { limit: 5 } }],
    ["an items", /\/Items(?!\/(Latest|Suggestions))/, { items: { limit: 5 } }],
  ])(
    "%s section whose page is shorter than the home's asks for the next one",
    async (_kind, route, resolver) => {
      const airing = items("Airing", "Episode").slice(0, 8);
      api.mock.onGet(route).reply((config) => {
        const params = new URL(config.url!).searchParams;
        const start = Number(params.get("startIndex"));
        const limit = Number(params.get("limit"));
        return [200, { Items: airing.slice(start, start + limit) }];
      });
      withSettings({
        showHeroCarousel: false,
        home: { sections: [{ title: "Airing soon", ...resolver }] },
      });

      await render(<Home />, { wrapper: Wrapper });
      await fireEvent(await screen.findByText("Airing 0"), "endReached");

      expect(await screen.findByText("Airing 7")).toBeTruthy();
    },
  );

  test("Streamystats rows keep their position after recently added sections", async () => {
    withSettings({
      showHeroCarousel: false,
      streamyStatsMovieRecommendations: true,
    });

    await render(<Home />, { wrapper: Wrapper });

    // Wait for Recently Added rows to appear
    await screen.findByText("home.recently_added_in:Movies");
    await screen.findByText("home.recently_added_in:Shows");

    // Streamystats is the 5th virtualized FlatList entry (beyond initialNumToRender=4),
    // so trigger a layout + scroll pass to mount the remaining row before asserting order.
    await mountAllVerticalRows();

    // Verify streamystats recommendation row is rendered
    expect(
      await screen.findByText(
        "home.settings.plugins.streamystats.recommended_movies",
      ),
    ).toBeTruthy();

    // ... and below both recently added rows, not merely somewhere.
    const texts = (node: unknown): string[] => {
      if (typeof node === "string") return [node];
      if (Array.isArray(node)) return node.flatMap(texts);
      const children = (node as { children?: unknown[] } | null)?.children;
      return children ? children.flatMap(texts) : [];
    };
    const order = texts(screen.toJSON());
    const streamystats = order.indexOf(
      "home.settings.plugins.streamystats.recommended_movies",
    );
    expect(streamystats).toBeGreaterThan(
      order.indexOf("home.recently_added_in:Movies"),
    );
    expect(streamystats).toBeGreaterThan(
      order.indexOf("home.recently_added_in:Shows"),
    );
  });

  test("Streamystats recommendations render before Suggested Movies when all libraries are hidden", async () => {
    withSettings({
      showHeroCarousel: true,
      hiddenLibraries: ["movies", "shows"],
      streamyStatsSeriesRecommendations: true,
    });

    await render(<Home />, { wrapper: Wrapper });

    await waitFor(() =>
      expect(screen.queryByTestId("tv-hero-carousel-skeleton")).toBeNull(),
    );
    expect(
      await screen.findByText(
        "home.settings.plugins.streamystats.recommended_series",
      ),
    ).toBeTruthy();
    expect(await screen.findByText("home.suggested_movies")).toBeTruthy();

    const texts = (node: unknown): string[] => {
      if (typeof node === "string") return [node];
      if (Array.isArray(node)) return node.flatMap(texts);
      const children = (node as { children?: unknown[] } | null)?.children;
      return children ? children.flatMap(texts) : [];
    };
    const order = texts(screen.toJSON());
    expect(
      order.indexOf("home.settings.plugins.streamystats.recommended_series"),
    ).toBeLessThan(order.indexOf("home.suggested_movies"));
  });

  test("Streamystats recommendations render when custom Home contains only hero-duplicate sections", async () => {
    withSettings({
      showHeroCarousel: true,
      streamyStatsMovieRecommendations: true,
      home: {
        sections: [
          {
            title: "Custom Continue Watching",
            items: { filters: [ItemFilter.IsResumable], limit: 10 },
          },
          { title: "Custom Next Up", nextUp: { limit: 10 } },
        ],
      },
    });

    await render(<Home />, { wrapper: Wrapper });

    await waitFor(() =>
      expect(screen.queryByTestId("tv-hero-carousel-skeleton")).toBeNull(),
    );
    expect(screen.queryByText("Custom Continue Watching")).toBeNull();
    expect(screen.queryByText("Custom Next Up")).toBeNull();
    expect(
      await screen.findByText(
        "home.settings.plugins.streamystats.recommended_movies",
      ),
    ).toBeTruthy();
  });

  // The backdrop's focus state used to live in Home, so each focus move
  // re-rendered the whole screen 300 ms later.
  test("a focus move does not re-render the Home screen", async () => {
    withSettings({
      showHeroCarousel: false,
      showHomeBackdrop: true,
      streamyStatsMovieRecommendations: true,
    });

    await render(<Home />, { wrapper: Wrapper });
    await screen.findByText("Resume 0");
    await mountAllVerticalRows();
    await screen.findByText(
      "home.settings.plugins.streamystats.recommended_movies",
    );
    await act(async () => {
      fireEvent(card("Resume-0"), "focus");
    });
    await act(async () => {
      jest.advanceTimersByTime(PAST_BACKDROP);
    });
    const rendersBefore = mockStreamystatsRenders;

    await act(async () => {
      fireEvent(card("Resume-0"), "blur");
      fireEvent(card("Resume-1"), "focus");
    });
    await act(async () => {
      jest.advanceTimersByTime(PAST_BACKDROP);
    });

    expect(mockStreamystatsRenders).toBe(rendersBefore);
    expect(prefetchServerImage).toHaveBeenCalledWith(
      expect.stringContaining("/Items/Resume-1/Images/Backdrop"),
      expect.anything(),
      "disk",
    );
  });

  test("useEpisodeImagesForNextUp preference requests episode primary image instead of parent thumb", async () => {
    withSettings({
      showHeroCarousel: false,
      useEpisodeImagesForNextUp: true,
    });

    await render(<Home />, { wrapper: Wrapper });

    await screen.findByText("NextUp 0");

    // When useEpisodeImagesForNextUp is true, NextUp-0 should request episode primary image with tag-NextUp-0
    const episodeImage = screen.getByTestId(
      /\/Items\/NextUp-0\/Images\/Primary.*tag=tag-NextUp-0/,
    );
    expect(episodeImage).toBeTruthy();
  });

  test("a focus move re-renders only the card losing focus and the card gaining it", async () => {
    withSettings({ showHeroCarousel: false, showHomeBackdrop: true });

    await render(<Home />, { wrapper: Wrapper });
    await screen.findByText("LatestMovie 0");

    await act(async () => {
      fireEvent(card("Resume-0"), "focus");
    });
    await act(async () => {
      jest.advanceTimersByTime(PAST_BACKDROP);
    });
    const before = { ...mockCardCommits };

    await act(async () => {
      fireEvent(card("Resume-0"), "blur");
      fireEvent(card("Resume-1"), "focus");
    });
    await act(async () => {
      jest.advanceTimersByTime(PAST_BACKDROP);
    });

    const recommitted = Object.keys(mockCardCommits).filter(
      (id) => mockCardCommits[id] !== before[id],
    );
    expect(recommitted.sort()).toEqual(["Resume-0", "Resume-1"]);
  });

  test("a focus move loads the backdrop when it is drawn", async () => {
    withSettings({ showHeroCarousel: false, showHomeBackdrop: true });

    await render(<Home />, { wrapper: Wrapper });
    await screen.findByText("Resume 0");
    await act(async () => {
      fireEvent(card("Resume-0"), "focus");
    });
    await act(async () => {
      jest.advanceTimersByTime(PAST_BACKDROP);
    });

    expect(prefetchServerImage).toHaveBeenCalledWith(
      expect.stringContaining("/Items/Resume-0/Images/Backdrop"),
      expect.anything(),
      "disk",
    );
  });

  test.each([
    [
      "the backdrop is off",
      { showHeroCarousel: false, showHomeBackdrop: false },
    ],
    ["the hero is shown", { showHeroCarousel: true, showHomeBackdrop: true }],
  ])(
    "a focus move in a row does no backdrop work when %s",
    async (_, settings) => {
      withSettings(settings);

      await render(<Home />, { wrapper: Wrapper });
      await screen.findByText("LatestMovie 0");
      // The hero loads the backdrop of its own featured item.
      await act(async () => {
        jest.advanceTimersByTime(PAST_BACKDROP);
      });
      const loadsBefore = jest.mocked(prefetchServerImage).mock.calls.length;

      await act(async () => {
        fireEvent(card("LatestMovie-0"), "focus");
      });
      await act(async () => {
        jest.advanceTimersByTime(PAST_BACKDROP);
      });

      expect(jest.mocked(prefetchServerImage).mock.calls).toHaveLength(
        loadsBefore,
      );
    },
  );

  test("virtualizes vertical sections instead of eagerly mounting all 15 custom rows", async () => {
    const sections = Array.from({ length: 15 }, (_, index) => ({
      title: `Custom Section ${index}`,
      items: { limit: 10 },
    }));
    withSettings({
      showHeroCarousel: false,
      home: { sections },
    });

    await render(<Home />, { wrapper: Wrapper });

    await screen.findByText("Custom Section 0");

    const verticalLists = homeVerticalLists();
    expect(verticalLists).toHaveLength(1);
    expect(verticalLists[0].props.initialNumToRender).toBeLessThanOrEqual(4);
    expect(verticalLists[0].props.removeClippedSubviews).toBe(false);
    expect(verticalLists[0].props.data).toHaveLength(15);
    expect(
      screen.queryAllByText(/^Custom Section \d+$/).length,
    ).toBeLessThanOrEqual(4);
    expect(screen.queryByText("Custom Section 14")).toBeNull();
  });

  it("takes the hero's text away as the page scrolls down, in Large", async () => {
    const store = getDefaultStore();
    const scaleAtom = jest.requireMock("@/utils/atoms/settings")
      .effectiveSettingsAtom as PrimitiveAtom<{ tvTypographyScale?: string }>;
    store.set(scaleAtom, { tvTypographyScale: "large" });
    // Jest has no native side to move the value.
    const { event } = Animated;
    const inJs = jest
      .spyOn(Animated, "event")
      .mockImplementation((mapping, config) =>
        event(mapping, { ...config, useNativeDriver: false }),
      );
    try {
      withSettings({ showHeroCarousel: true });
      stubServer();
      await render(<Home />, { wrapper: Wrapper });
      expect(await screen.findByTestId("tv-hero-text")).toHaveStyle({
        opacity: 1,
      });

      await fireEvent.scroll(screen.getByTestId("tv-home-list"), {
        nativeEvent: { contentOffset: { x: 0, y: 200 } },
      });

      expect(screen.getByTestId("tv-hero-text")).toHaveStyle({ opacity: 0 });

      // The same list, still scrolled, though React attaches its ref again.
      await screen.rerender(<Home />);
      expect(screen.getByTestId("tv-hero-text")).toHaveStyle({ opacity: 0 });

      // A new list, back at its top.
      await act(async () => store.set(cacheVersionAtom, (v) => v + 1));
      expect(await screen.findByTestId("tv-hero-text")).toHaveStyle({
        opacity: 1,
      });
    } finally {
      inJs.mockRestore();
      await act(async () => store.set(scaleAtom, {}));
    }
  });

  // Android only scrolls far enough to show the focused poster: with the first
  // one already on screen, the names under the row stayed out of it.
  it.each([
    { size: "large", os: "android", list: "item", hero: "start", row: "end" },
    { size: "default", os: "android" },
    { size: "large", os: "ios" },
  ] as const)(
    "scrolls to whole rows in Large on Android TV only: $size on $os",
    async ({ size, os, ...expected }) => {
      const store = getDefaultStore();
      const scaleAtom = jest.requireMock("@/utils/atoms/settings")
        .effectiveSettingsAtom as PrimitiveAtom<{ tvTypographyScale?: string }>;
      store.set(scaleAtom, { tvTypographyScale: size });
      const platform = jest.replaceProperty(Platform, "OS", os);
      try {
        withSettings({ showHeroCarousel: true });
        stubServer();
        await render(<Home />, { wrapper: Wrapper });

        const align = (from: string) => {
          let node: ReturnType<typeof screen.getByTestId> | null =
            screen.getByTestId(from);
          while (node && !node.props.scrollSnapAlign) node = node.parent;
          return node?.props.scrollSnapAlign;
        };
        await screen.findByTestId("tv-hero-text");
        const list = screen.getByTestId("tv-home-list").props.snapToAlignment;
        expect({
          list,
          hero: align("tv-hero-text"),
          row: align("tv-home-row-0"),
        }).toEqual({
          list: undefined,
          hero: undefined,
          row: undefined,
          ...expected,
        });
      } finally {
        platform.restore();
        await act(async () => store.set(scaleAtom, {}));
      }
    },
  );
});
