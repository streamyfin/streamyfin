import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import type { ReactNode } from "react";
import { Dimensions } from "react-native";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeItems } from "@/test-utils/baseItems";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { shouldRetryQuery } from "@/utils/queryRetry";
import { HomeHeroCarousel } from "./HomeHeroCarousel";

let mockHeroCarouselAvailable = true;

jest.mock("@/modules", () => {
  const { viewStub } = jest.requireActual("@/test-utils/viewStub");
  return {
    HeroCarouselView: viewStub("hero-carousel"),
    isHeroCarouselAvailable: () => mockHeroCarouselAvailable,
  };
});

jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);

jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);

let mockSettingsValue: Record<string, unknown> = {};

const setMockSettings = (overrides: Record<string, unknown> = {}) => {
  const { defaultValues } = jest.requireActual("@/utils/atoms/settings");
  mockSettingsValue = {
    ...defaultValues,
    showHeroCarousel: true,
    ...overrides,
  };
};

jest.mock("@/utils/atoms/settings", () => {
  const { defaultValues, TVTypographyScale } = jest.requireActual(
    "@/utils/atoms/settings",
  );
  mockSettingsValue = {
    ...defaultValues,
    showHeroCarousel: true,
  };
  return {
    TVTypographyScale,
    settingsAtom: jest.requireActual("jotai").atom(mockSettingsValue),
    effectiveSettingsAtom: jest.requireActual("jotai").atom(mockSettingsValue),
    useSettings: () => ({
      settings: mockSettingsValue,
      updateSettings: () => {},
      pluginSettings: undefined,
    }),
  };
});

const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;

const expectedCarouselHeight = () => {
  const windowWidth = Dimensions.get("window").width;
  const cardWidth = Math.max(windowWidth - 72, 1);
  const cardHeight = Math.round(Math.min(cardWidth * 1.15, 440));
  return cardHeight + 24;
};

const makeSeries = (count: number): BaseItemDto[] =>
  Array.from({ length: count }, (_, index) => ({
    Id: `series-${index}`,
    Name: `Latest Series ${index}`,
    Type: "Series",
  }));

const stubServer = ({
  resume = makeItems(2, "Resume", "Movie"),
  nextUp = makeItems(2, "NextUp", "Episode"),
  latestMovies = makeItems(3, "LatestMovie", "Movie"),
  latestTv = makeSeries(3),
  failing,
  gate,
}: {
  resume?: BaseItemDto[];
  nextUp?: BaseItemDto[];
  latestMovies?: BaseItemDto[];
  latestTv?: BaseItemDto[];
  /** Requests the server never answers. */
  failing?: RegExp;
  gate?: Promise<void>;
} = {}) => {
  const replyWith =
    <T,>(body: T) =>
    async (): Promise<[number, T]> => {
      if (gate) await gate;
      return [200, body];
    };

  api.mock.reset();
  // The adapter answers with the first handler that matches, but a later one
  // with the same matcher takes its place: hence the group around this one.
  if (failing) {
    api.mock.onGet(new RegExp(`(?:${failing.source})`)).networkError();
  }
  api.mock
    .onGet(/\/UserItems\/Resume/)
    .reply(replyWith({ Items: resume, TotalRecordCount: resume.length }));
  api.mock
    .onGet(/\/Shows\/NextUp/)
    .reply(replyWith({ Items: nextUp, TotalRecordCount: nextUp.length }));
  api.mock.onGet(/\/Items\/Latest/).reply(async (config) => {
    if (gate) await gate;
    return [
      200,
      config.url?.includes("includeItemTypes=Movie") ? latestMovies : latestTv,
    ];
  });
};

describe("HomeHeroCarousel", () => {
  beforeEach(() => {
    mockHeroCarouselAvailable = true;
    onlineManager.setOnline(true);
    setMockSettings();
  });

  afterEach(() => {
    onlineManager.setOnline(true);
    api.mock.reset();
  });

  it("reserves the carousel height with empty items and filterSections while loading", async () => {
    let releaseRequests!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseRequests = resolve;
    });
    stubServer({ gate });

    await render(<HomeHeroCarousel />, { wrapper: QueryWrapper });

    const hero = screen.getByTestId("hero-carousel");
    expect(hero.props.items).toEqual([]);
    expect(hero.props.filterSections).toEqual([]);
    expect(hero.props.style).toMatchObject({
      height: expectedCarouselHeight(),
    });

    await act(async () => {
      releaseRequests();
    });
    await waitFor(() =>
      expect(
        screen.getByTestId("hero-carousel").props.items.length,
      ).toBeGreaterThan(0),
    );
  });

  it("passes resolved items and filterSections once populated", async () => {
    stubServer();

    await render(<HomeHeroCarousel />, { wrapper: QueryWrapper });

    await waitFor(() =>
      expect(
        screen.getByTestId("hero-carousel").props.items.length,
      ).toBeGreaterThan(0),
    );

    const hero = screen.getByTestId("hero-carousel");
    expect(hero.props.items.length).toBe(10);
    expect(hero.props.filterSections.length).toBeGreaterThan(0);
  });

  it("keeps filterSections while removing the last filter loads its replacement", async () => {
    setMockSettings({ hiddenHomeHeroSections: ["nextUp"] });
    stubServer();
    const { rerender } = await render(<HomeHeroCarousel />, {
      wrapper: QueryWrapper,
    });
    await waitFor(() =>
      expect(
        screen.getByTestId("hero-carousel").props.items.length,
      ).toBeGreaterThan(0),
    );

    let releaseRequests!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseRequests = resolve;
    });
    stubServer({ gate });
    setMockSettings();
    await rerender(<HomeHeroCarousel />);

    expect(
      screen.getByTestId("hero-carousel").props.filterSections.length,
    ).toBeGreaterThan(0);

    await act(async () => {
      releaseRequests();
    });
    await waitFor(() =>
      expect(
        screen.getByTestId("hero-carousel").props.items.length,
      ).toBeGreaterThan(0),
    );
  });

  it("keeps filterSections when the last filter is cleared before the first load ends", async () => {
    setMockSettings({ hiddenHomeHeroSections: ["nextUp"] });
    let releaseRequests!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseRequests = resolve;
    });
    stubServer({ gate });
    const { rerender } = await render(<HomeHeroCarousel />, {
      wrapper: QueryWrapper,
    });

    setMockSettings();
    await rerender(<HomeHeroCarousel />);

    expect(
      screen.getByTestId("hero-carousel").props.filterSections.length,
    ).toBeGreaterThan(0);

    await act(async () => {
      releaseRequests();
    });
    await waitFor(() =>
      expect(
        screen.getByTestId("hero-carousel").props.items.length,
      ).toBeGreaterThan(0),
    );
  });

  it("returns null when settled empty with no active filters", async () => {
    stubServer({
      resume: [],
      nextUp: [],
      latestMovies: [],
      latestTv: [],
    });

    await render(<HomeHeroCarousel />, { wrapper: QueryWrapper });

    await waitFor(() =>
      expect(screen.queryByTestId("hero-carousel")).toBeNull(),
    );
  });

  it("stays mounted with filterSections when settled empty with active filters", async () => {
    setMockSettings({ hiddenHomeHeroSections: ["nextUp"] });
    stubServer({
      resume: [],
      nextUp: [],
      latestMovies: [],
      latestTv: [],
    });

    await render(<HomeHeroCarousel />, { wrapper: QueryWrapper });

    await waitFor(() =>
      expect(
        screen.getByTestId("hero-carousel").props.filterSections.length,
      ).toBeGreaterThan(0),
    );
    expect(screen.getByTestId("hero-carousel").props.items).toEqual([]);
  });

  describe("when requests fail", () => {
    const RESUME = /\/UserItems\/Resume/;
    const NEXT_UP = /\/Shows\/NextUp/;
    const LATEST = /\/Items\/Latest/;

    const renderWithClient = async (
      retry: typeof shouldRetryQuery | false = false,
    ) => {
      const client = new QueryClient({
        defaultOptions: {
          queries: { gcTime: Number.POSITIVE_INFINITY, retry },
        },
      });
      await render(<HomeHeroCarousel />, {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      });
      return client;
    };

    const heroQuery = (client: QueryClient) =>
      client.getQueryCache().find({
        queryKey: ["home", "heroCarousel"],
        exact: false,
      });

    const cardIds = (): string[] =>
      screen
        .queryByTestId("hero-carousel")
        ?.props.items.map((item: { id: string }) => item.id) ?? [];

    // What pulling the home down does.
    const refresh = (client: QueryClient) =>
      act(async () => {
        await client.invalidateQueries({ queryKey: ["home"] });
        // The query tells the component on the next timer.
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

    it("keeps its cards when a refresh reaches nothing, and updates once the server is back", async () => {
      stubServer();
      const client = await renderWithClient();
      await waitFor(() => expect(cardIds()).toHaveLength(10));
      const before = cardIds();

      stubServer({ failing: /./ });
      await refresh(client);
      expect(heroQuery(client)?.state.fetchStatus).toBe("idle");
      expect(cardIds()).toEqual(before);

      stubServer({
        resume: makeItems(1, "Back", "Movie"),
        nextUp: [],
        latestMovies: [],
        latestTv: [],
      });
      await refresh(client);
      await waitFor(() => expect(cardIds()).toHaveLength(1));
      expect(before).not.toContain(cardIds()[0]);
    });

    it("keeps its cards when every section left on fails", async () => {
      setMockSettings({ hiddenHomeHeroSections: ["recentlyAdded"] });
      stubServer();
      const client = await renderWithClient();
      await waitFor(() => expect(cardIds()).toHaveLength(4));
      const before = cardIds();

      stubServer({ failing: /./ });
      await refresh(client);
      expect(cardIds()).toEqual(before);
    });

    it("keeps its cards when one request fails and the others are empty", async () => {
      stubServer({ nextUp: [], latestMovies: [], latestTv: [] });
      const client = await renderWithClient();
      await waitFor(() => expect(cardIds()).toHaveLength(2));
      const before = cardIds();

      stubServer({
        nextUp: [],
        latestMovies: [],
        latestTv: [],
        failing: RESUME,
      });
      await refresh(client);
      expect(cardIds()).toEqual(before);
    });

    it.each([
      ["resume", RESUME, "Resume"],
      ["next up", NEXT_UP, "NextUp"],
      ["recently added", LATEST, "Latest"],
    ])(
      "drops only the cards of a failing %s request",
      async (_name, url, title) => {
        stubServer();
        const client = await renderWithClient();
        await waitFor(() => expect(cardIds()).toHaveLength(10));

        stubServer({ failing: url });
        await refresh(client);

        const titles: string[] = screen
          .getByTestId("hero-carousel")
          .props.items.map((item: { title: string }) => item.title);
        expect(titles.length).toBeGreaterThan(0);
        expect(titles.some((name) => name.startsWith(title))).toBe(false);
        expect(heroQuery(client)?.state.status).toBe("success");
      },
    );

    it("is empty without an error when every section is off", async () => {
      setMockSettings({
        hiddenHomeHeroSections: ["continueWatching", "nextUp", "recentlyAdded"],
      });
      stubServer();
      const client = await renderWithClient();

      await waitFor(() =>
        expect(heroQuery(client)?.state.status).toBe("success"),
      );
      expect(cardIds()).toEqual([]);
      expect(api.mock.history.get).toHaveLength(0);
    });

    // The request's own error: the retry rule and the error reports both read
    // it to tell an unreachable server from a bug.
    it("fails with the error of the request", async () => {
      stubServer({ failing: /./ });
      const client = await renderWithClient();

      await waitFor(() =>
        expect(heroQuery(client)?.state.status).toBe("error"),
      );
      expect(heroQuery(client)?.state.error).toMatchObject({
        isAxiosError: true,
        message: "Network Error",
      });
    });

    it("holds its place while a first load is retried, then leaves", async () => {
      jest.useFakeTimers();
      try {
        stubServer({ failing: /./ });
        await renderWithClient(shouldRetryQuery);

        // Three retries, 1, 2 and 4 seconds apart.
        await act(() => jest.advanceTimersByTimeAsync(6_500));
        expect(screen.getByTestId("hero-carousel").props.items).toEqual([]);

        await act(() => jest.advanceTimersByTimeAsync(1_000));
        expect(screen.queryByTestId("hero-carousel")).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  it("returns null when showHeroCarousel is false", async () => {
    setMockSettings({ showHeroCarousel: false });
    stubServer();

    await render(<HomeHeroCarousel />, { wrapper: QueryWrapper });

    expect(screen.queryByTestId("hero-carousel")).toBeNull();
  });

  it("returns null when the native hero carousel module is unavailable", async () => {
    mockHeroCarouselAvailable = false;
    stubServer();

    await render(<HomeHeroCarousel />, { wrapper: QueryWrapper });

    expect(screen.queryByTestId("hero-carousel")).toBeNull();
  });

  it("returns null when the query is paused offline with no cached data", async () => {
    onlineManager.setOnline(false);
    stubServer();

    const { unmount } = await render(<HomeHeroCarousel />, {
      wrapper: QueryWrapper,
    });

    expect(screen.queryByTestId("hero-carousel")).toBeNull();
    await unmount();
  });

  // Regression: unfolding a foldable phone (or resizing a tablet window) used
  // to bake live windowWidth into every slide's backdropUrl, invalidating
  // image caches and blinking the carousel back to its placeholder.
  it("updates carousel height on windowWidth change while keeping items and backdropUrl stable", async () => {
    const initialWindow = Dimensions.get("window");
    const movies = makeItems(2, "Movie", "Movie").map((item, index) => ({
      ...item,
      BackdropImageTags: [`backdrop-movie-${index}`],
    }));
    const episodes = makeItems(2, "Episode", "Episode").map((item, index) => ({
      ...item,
      ParentBackdropItemId: `series-parent-${index}`,
      ParentBackdropImageTags: [`parent-backdrop-${index}`],
    }));
    stubServer({
      resume: movies,
      nextUp: episodes,
      latestMovies: [],
      latestTv: [],
    });

    try {
      Dimensions.set({
        window: { ...initialWindow, width: 380 },
      });

      await render(<HomeHeroCarousel />, { wrapper: QueryWrapper });

      await waitFor(() =>
        expect(screen.getByTestId("hero-carousel").props.items.length).toBe(4),
      );

      const beforeHero = screen.getByTestId("hero-carousel");
      const beforeItems = beforeHero.props.items;
      const beforeHeight = beforeHero.props.style.height;
      const beforeUrls = beforeItems.map(
        (item: { backdropUrl: string | null }) => item.backdropUrl,
      );

      expect(beforeHeight).toBe(
        Math.round(Math.min((380 - 72) * 1.15, 440)) + 24,
      );
      expect(beforeUrls.every((url: string | null) => Boolean(url))).toBe(true);

      await act(async () => {
        Dimensions.set({
          window: { ...initialWindow, width: 800 },
        });
      });

      const afterHero = screen.getByTestId("hero-carousel");
      const afterItems = afterHero.props.items;
      const afterHeight = afterHero.props.style.height;
      const afterUrls = afterItems.map(
        (item: { backdropUrl: string | null }) => item.backdropUrl,
      );

      expect(afterHeight).toBe(440 + 24);
      expect(afterHeight).not.toBe(beforeHeight);
      expect(afterItems).toBe(beforeItems);
      expect(afterUrls).toEqual(beforeUrls);
    } finally {
      await act(async () => {
        Dimensions.set({ window: initialWindow });
      });
    }
  });

  it("requests a backdrop wide enough for a low-density tablet", async () => {
    const initialWindow = Dimensions.get("window");
    stubServer({
      resume: makeItems(1, "Movie", "Movie").map((item) => ({
        ...item,
        BackdropImageTags: ["backdrop"],
      })),
      nextUp: [],
      latestMovies: [],
      latestTv: [],
    });

    try {
      Dimensions.set({ window: { ...initialWindow, width: 1280, scale: 1 } });

      await render(<HomeHeroCarousel />, { wrapper: QueryWrapper });

      await waitFor(() =>
        expect(screen.getByTestId("hero-carousel").props.items.length).toBe(1),
      );

      const [{ backdropUrl }] = screen.getByTestId("hero-carousel").props.items;
      expect(new URL(backdropUrl).searchParams.get("fillWidth")).toBe("2000");
    } finally {
      await act(async () => {
        Dimensions.set({ window: initialWindow });
      });
    }
  });

  // The number was left out for an episode of a "Season Unknown", which has no
  // season number.
  it.each([
    ["both numbers", 1, 2, "S1E2 · The Episode"],
    ["a special", 0, 2, "S0E2 · The Episode"],
    ["no season", undefined, 1100, "E1100 · The Episode"],
    ["a null season", null, 1100, "E1100 · The Episode"],
    ["no episode", 1, undefined, "The Episode"],
    ["neither", undefined, undefined, "The Episode"],
  ])(
    "names an episode with %s",
    async (_name, ParentIndexNumber, IndexNumber, subtitle) => {
      stubServer({
        nextUp: [
          {
            Id: "episode-1",
            Type: "Episode",
            Name: "The Episode",
            SeriesName: "Example Show",
            ParentIndexNumber,
            IndexNumber,
          },
        ],
      });

      await render(<HomeHeroCarousel />, { wrapper: QueryWrapper });

      await waitFor(() =>
        expect(screen.getByTestId("hero-carousel").props.items).toContainEqual(
          expect.objectContaining({ id: "episode-1", subtitle }),
        ),
      );
    },
  );
});
