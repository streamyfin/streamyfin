import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import type { ReactNode, Ref } from "react";
import { Platform } from "react-native";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeItems } from "@/test-utils/baseItems";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import type { Home as HomeLayout } from "@/utils/atoms/settings";
import { eventBus } from "@/utils/eventBus";
import { storage } from "@/utils/mmkv";
import { Home } from "./Home";

jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouterModule"),
  useSegments: () => ["(auth)", "(tabs)", "(home)"],
}));

const mockScrollTo = jest.fn();
jest.mock("react-native/Libraries/Components/ScrollView/ScrollView", () => {
  const { useImperativeHandle } = jest.requireActual("react");
  const { default: ScrollView } = jest.requireActual(
    "react-native/Libraries/Components/ScrollView/ScrollView",
  );
  return {
    __esModule: true,
    default: ({ ref, ...props }: { ref?: Ref<unknown> }) => {
      useImperativeHandle(ref, () => ({ scrollTo: mockScrollTo }));
      return <ScrollView {...props} />;
    },
  };
});

jest.mock("@/modules", () => ({
  HeroCarouselView: () => null,
  isHeroCarouselAvailable: () => false,
}));

// Plain child of Home used only in the re-render guard test to count Home commits.
let mockStreamystatsRenders = 0;
jest.mock("@/components/home/StreamystatsRecommendations", () => {
  const { View } = jest.requireActual("react-native");
  return {
    StreamystatsRecommendations: () => {
      mockStreamystatsRenders += 1;
      return <View testID='streamystats-recommendations' />;
    },
  };
});

jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock(
  "@/providers/DownloadProvider",
  () => jest.requireActual("@/test-utils/appProviders").downloadModule,
);
jest.mock("@/providers/IntroSheetProvider", () => ({
  useIntroSheet: () => ({ showIntro: () => {} }),
}));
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
jest.mock("@/hooks/useRefreshLibraryOnFocus", () => ({
  useRefreshLibraryOnFocus: () => {},
}));
jest.mock("@/hooks/useRemapHiddenLibraries", () => ({
  useRemapHiddenLibraries: () => {},
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);

const mockRefreshPluginSettings = jest.fn(async () => {});
let mockSettingsValue: Record<string, unknown> = {};
const mockSettingsSubscribers = new Set<() => void>();

const setMockSettings = (overrides: Record<string, unknown>) => {
  const { defaultValues } = jest.requireActual("@/utils/atoms/settings");
  mockSettingsValue = {
    ...defaultValues,
    showHeroCarousel: false,
    ...overrides,
  };
  for (const notify of mockSettingsSubscribers) {
    notify();
  }
};

jest.mock("@/utils/atoms/settings", () => {
  const { useEffect, useReducer } = jest.requireActual("react");
  const { defaultValues, TVTypographyScale } = jest.requireActual(
    "@/utils/atoms/settings",
  );
  mockSettingsValue = {
    ...defaultValues,
    showHeroCarousel: false,
  };
  return {
    TVTypographyScale,
    settingsAtom: jest.requireActual("jotai").atom(mockSettingsValue),
    effectiveSettingsAtom: jest.requireActual("jotai").atom(mockSettingsValue),
    useSettings: () => {
      const [, forceUpdate] = useReducer((c: number) => c + 1, 0);
      useEffect(() => {
        mockSettingsSubscribers.add(forceUpdate);
        return () => {
          mockSettingsSubscribers.delete(forceUpdate);
        };
      }, []);
      return {
        settings: mockSettingsValue,
        updateSettings: () => {},
        refreshStreamyfinPluginSettings: mockRefreshPluginSettings,
        pluginSettings: undefined,
      };
    },
  };
});

const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;

const flushQueryUpdates = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

const createClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });

const makeWrapper = (client: QueryClient) => {
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return Wrapper;
};

const threeCustomSections: HomeLayout = {
  sections: [
    {
      title: "Custom Movies",
      orientation: "horizontal",
      items: { includeItemTypes: ["Movie"], limit: 10 },
    },
    {
      title: "Custom Series",
      orientation: "horizontal",
      items: { includeItemTypes: ["Series"], limit: 10 },
    },
    {
      title: "Custom Collections",
      orientation: "horizontal",
      items: { includeItemTypes: ["BoxSet"], limit: 10 },
    },
  ],
};

const stubServer = ({
  section2Items = makeItems(2, "CustomSection2", "Movie"),
  onSection2Request,
  onSection0Request,
}: {
  section2Items?: BaseItemDto[];
  onSection2Request?: () => void;
  onSection0Request?: () => [number, unknown] | undefined;
} = {}) => {
  let currentSection2Items = section2Items;
  api.mock.reset();
  api.mock.onGet(/\/UserViews\?/).reply(200, {
    Items: [{ Id: "movies", Name: "Movies", CollectionType: "movies" }],
  });
  api.mock
    .onGet(/\/UserItems\/Resume/)
    .reply(200, { Items: makeItems(2, "Resume", "Movie") });
  api.mock
    .onGet(/\/Shows\/NextUp/)
    .reply(200, { Items: makeItems(2, "NextUp", "Episode") });
  api.mock
    .onGet(/\/Items\/Latest/)
    .reply(200, makeItems(2, "LatestMovie", "Movie"));
  api.mock
    .onGet(/\/Items\/Suggestions/)
    .reply(200, { Items: makeItems(2, "Suggested", "Movie") });
  api.mock.onGet(/\/Items\?/).reply((config) => {
    const params = new URL(config.url!).searchParams;
    const itemType = params.get("includeItemTypes");
    if (itemType === "Series") {
      return [200, { Items: makeItems(2, "CustomSection1", "Movie") }];
    }
    if (itemType === "BoxSet") {
      onSection2Request?.();
      return [200, { Items: currentSection2Items }];
    }
    return (
      onSection0Request?.() ?? [
        200,
        { Items: makeItems(2, "CustomSection0", "Movie") },
      ]
    );
  });

  return {
    setSection2Items: (nextItems: BaseItemDto[]) => {
      currentSection2Items = nextItems;
    },
  };
};

describe("Home (mobile)", () => {
  beforeEach(() => {
    clearMmkv();
    // Skip the 1s intro-sheet timer so no real timer outlives a test.
    storage.set("hasShownIntro", true);
    mockRefreshPluginSettings.mockImplementation(async () => {});
    setMockSettings({ home: undefined });
  });

  afterEach(() => {
    clearMmkv();
  });

  // Regression: when settings.home.sections arrived asynchronously after
  // defaultSections had loaded, Home reused <View key={index}> containers and
  // InfiniteScrollingCollectionList kept hasCalledOnLoaded=true, leaving
  // priority 2 custom sections (index >= 2) permanently disabled.
  it("unlocks and loads custom section index >= 2 when settings.home.sections arrives after defaultSections", async () => {
    stubServer();
    await render(<Home />, { wrapper: QueryWrapper });

    await screen.findByText("Resume 0");
    await screen.findByText("NextUp 0");
    await screen.findByText("LatestMovie 0");

    await act(async () => {
      setMockSettings({ home: threeCustomSections });
    });

    expect(await screen.findByText("CustomSection0 0")).toBeTruthy();
    expect(await screen.findByText("CustomSection1 0")).toBeTruthy();
    expect(await screen.findByText("CustomSection2 0")).toBeTruthy();
    await flushQueryUpdates();
  });

  it("says why the server is unreachable", async () => {
    stubServer();
    mockServerConnected = false;
    await render(<Home />, { wrapper: QueryWrapper });
    expect(screen.getByText("why it is unreachable")).toBeTruthy();
  });

  // As in the app's own Upcoming row: the show first, then the episode.
  it("names the show of each episode in an upcoming section of the server's layout", async () => {
    stubServer();
    api.mock.onGet(/\/Shows\/Upcoming/).reply(200, {
      Items: [
        {
          Id: "episode",
          Type: "Episode",
          Name: "Cold Harbor",
          SeriesName: "Severance",
          ParentIndexNumber: 2,
          IndexNumber: 10,
        },
      ],
    });
    setMockSettings({
      home: { sections: [{ title: "Airing soon", upcoming: {} }] },
    });

    await render(<Home />, { wrapper: QueryWrapper });

    expect(await screen.findByText("Airing soon")).toBeTruthy();
    const labels = await screen.findAllByText(/Severance|Cold Harbor/);
    expect(labels.map((label) => label.props.children)).toEqual([
      "Severance",
      "S2:E10 - Cold Harbor",
    ]);
    await flushQueryUpdates();
  });

  // A served layout replaces the app's own rows, and used to take this one away.
  it("ends the server's layout with the upcoming row when the setting is on", async () => {
    stubServer();
    api.mock
      .onGet(/\/Shows\/Upcoming/)
      .reply(200, { Items: makeItems(2, "Airing", "Movie") });
    setMockSettings({
      showUpcomingOnHome: true,
      home: { sections: [{ title: "Movies first", items: {} }] },
    });

    await render(<Home />, { wrapper: QueryWrapper });

    expect(await screen.findByText("Airing 0")).toBeTruthy();
    const titles = screen.getAllByText(/^(Movies first|upcoming\.title)$/);
    expect(titles.map((title) => title.props.children)).toEqual([
      "Movies first",
      "upcoming.title",
    ]);
    await flushQueryUpdates();
  });

  // The plugin's limit is a page, not a total: a full page smaller than the
  // home's own must not read as the last one.
  it.each([
    ["an upcoming", /\/Shows\/Upcoming/, { upcoming: { limit: 5 } }],
    ["an items", /\/Items\?/, { items: { limit: 5 } }],
  ])(
    "asks for the next page of %s section whose page is shorter than the home's",
    async (_kind, route, resolver) => {
      stubServer();
      const airing = makeItems(8, "Airing", "Movie");
      api.mock.onGet(route).reply((config) => {
        const params = new URL(config.url!).searchParams;
        const start = Number(params.get("startIndex"));
        const limit = Number(params.get("limit"));
        return [200, { Items: airing.slice(start, start + limit) }];
      });
      setMockSettings({
        home: { sections: [{ title: "Airing soon", ...resolver }] },
      });

      await render(<Home />, { wrapper: QueryWrapper });
      await fireEvent(await screen.findByText("Airing 0"), "endReached");

      expect(await screen.findByText("Airing 7")).toBeTruthy();
      await flushQueryUpdates();
    },
  );

  // Regression: pull-to-refresh clears loadedSections before invalidating
  // queries. Without resetting hasCalledOnLoaded while isFetching is true,
  // priority 1 sections never called markSectionLoaded again and index >= 2
  // sections remained disabled.
  it("re-unlocks and refetches section index >= 2 after pull-to-refresh", async () => {
    let section2Requests = 0;
    const server = stubServer({
      onSection2Request: () => {
        section2Requests += 1;
      },
    });
    // Hold refreshStreamyfinPluginSettings pending across an act boundary so
    // React commits setLoadedSections(new Set()) (disabling index >= 2)
    // before invalidateCache() runs, matching real async network behavior.
    let resolvePluginRefresh!: () => void;
    mockRefreshPluginSettings.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolvePluginRefresh = resolve;
        }),
    );
    setMockSettings({ home: threeCustomSections });

    await render(<Home />, { wrapper: QueryWrapper });

    await screen.findByText("CustomSection0 0");
    await screen.findByText("CustomSection1 0");
    await screen.findByText("CustomSection2 0");
    await flushQueryUpdates();
    expect(section2Requests).toBe(1);

    server.setSection2Items(makeItems(2, "RefreshedSection2", "Movie"));

    const [scrollView] = screen.container.queryAll(
      (node) =>
        node.type === "RCTScrollView" && Boolean(node.props.refreshControl),
    );
    expect(scrollView).toBeTruthy();

    let refreshPromise!: Promise<void>;
    await act(async () => {
      refreshPromise = scrollView.props.refreshControl.props.onRefresh();
    });

    await act(async () => {
      resolvePluginRefresh();
      await refreshPromise;
    });

    await waitFor(() => expect(section2Requests).toBe(2));
    expect(await screen.findByText("RefreshedSection2 0")).toBeTruthy();
    await flushQueryUpdates();
    expect(mockRefreshPluginSettings).toHaveBeenCalledTimes(1);
  });

  it("does not re-render Home when an already-loaded high-priority section refetches", async () => {
    let section0Requests = 0;
    stubServer({
      onSection0Request: () => {
        section0Requests += 1;
        return undefined;
      },
    });

    setMockSettings({
      home: threeCustomSections,
      streamyStatsMovieRecommendations: true,
    });
    mockStreamystatsRenders = 0;

    const client = createClient();

    await render(<Home />, { wrapper: makeWrapper(client) });

    await screen.findByText("CustomSection0 0");
    await screen.findByText("CustomSection1 0");
    await screen.findByText("CustomSection2 0");
    await flushQueryUpdates();
    expect(section0Requests).toBe(1);

    const rendersBefore = mockStreamystatsRenders;

    await act(async () => {
      await client.invalidateQueries({
        queryKey: ["home", "custom", "0", "Custom Movies"],
      });
    });

    await waitFor(() => expect(section0Requests).toBe(2));
    await flushQueryUpdates();
    expect(mockStreamystatsRenders).toBe(rendersBefore);
  });

  // Regression: if Home mounts with stale cached data for a priority-1 section
  // and its background refetch fails, TanStack Query preserves data while setting
  // isSuccess=false / isRefetchError=true. Priority-2 sections must still unlock.
  it("unlocks priority 2 sections when a priority 1 background refetch fails with stale cached data", async () => {
    let section0Requests = 0;
    let section2Requests = 0;
    stubServer({
      onSection0Request: () => {
        section0Requests += 1;
        return [500, { error: "Temporary server error" }];
      },
      onSection2Request: () => {
        section2Requests += 1;
      },
    });

    setMockSettings({ home: threeCustomSections });

    const client = createClient();
    client.setQueryData(
      ["home", "custom", "0", "Custom Movies"],
      {
        pages: [makeItems(2, "StaleSection0", "Movie")],
        pageParams: [0],
      },
      { updatedAt: Date.now() - 120_000 },
    );

    await render(<Home />, { wrapper: makeWrapper(client) });

    await screen.findByText("StaleSection0 0");
    await screen.findByText("CustomSection1 0");
    await waitFor(() => expect(section0Requests).toBe(1));
    await waitFor(() => expect(section2Requests).toBe(1));
    expect(await screen.findByText("CustomSection2 0")).toBeTruthy();
    await flushQueryUpdates();
  });

  // Regression: an uncached priority-1 initial fetch that fails must still
  // count as settled, otherwise priority-2 sections stay disabled forever.
  it("unlocks priority 2 sections when an uncached priority 1 initial fetch fails", async () => {
    let section0Requests = 0;
    let section2Requests = 0;
    stubServer({
      onSection0Request: () => {
        section0Requests += 1;
        return [500, { error: "Temporary server error" }];
      },
      onSection2Request: () => {
        section2Requests += 1;
      },
    });

    setMockSettings({ home: threeCustomSections });

    await render(<Home />, { wrapper: QueryWrapper });

    await screen.findByText("CustomSection1 0");
    await waitFor(() => expect(section0Requests).toBe(1));
    await waitFor(() => expect(section2Requests).toBe(1));
    expect(await screen.findByText("CustomSection2 0")).toBeTruthy();
    await flushQueryUpdates();
  });

  // A refresh during a short server outage replaced the whole home with the
  // error screen, which had no way out but restarting the app.
  it("keeps the home on screen when refreshing the libraries fails", async () => {
    stubServer();
    const client = createClient();
    await render(<Home />, { wrapper: makeWrapper(client) });
    await screen.findByText("Resume 0");

    api.mock.onGet(/\/UserViews\?/).reply(500);
    await act(() => client.refetchQueries({ queryKey: ["home", "userViews"] }));
    await flushQueryUpdates();

    expect(client.getQueryState(["home", "userViews", "user-1"])?.status).toBe(
      "error",
    );
    expect(screen.queryByText("home.oops")).toBeNull();
    expect(screen.getByText("Resume 0")).toBeTruthy();
  });

  it("loads the home from the error screen's retry button", async () => {
    stubServer();
    api.mock.onGet(/\/UserViews\?/).reply(500);
    await render(<Home />, { wrapper: QueryWrapper });
    await screen.findByText("home.oops");
    expect(screen.getByText("why it failed: 500")).toBeTruthy();

    stubServer();
    await fireEvent.press(screen.getByText("home.retry"));

    expect(await screen.findByText("Resume 0")).toBeTruthy();
    expect(screen.queryByText("home.oops")).toBeNull();
    await flushQueryUpdates();
  });

  describe("when the Home tab is pressed", () => {
    afterEach(() => jest.restoreAllMocks());

    const pressHomeTab = async (os: typeof Platform.OS) => {
      stubServer();
      await render(<Home />, { wrapper: QueryWrapper });
      await screen.findByText("Resume 0");
      jest.replaceProperty(Platform, "OS", os);
      await act(async () => eventBus.emit("scrollToTop"));
      await flushQueryUpdates();
    };

    // Regression: the native tab already scrolls to the top below the header.
    // A scrollTo cannot reach that offset, it is negative and React Native
    // clamps it to 0, so it pulled the first section up under the header.
    it("leaves the scrolling to the native tab on iOS", async () => {
      await pressHomeTab("ios");
      expect(mockScrollTo).not.toHaveBeenCalled();
    });

    it("scrolls to the top on Android", async () => {
      await pressHomeTab("android");
      expect(mockScrollTo).toHaveBeenCalledWith({ y: 0, animated: true });
    });
  });
});
