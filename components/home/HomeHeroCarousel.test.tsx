import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { onlineManager } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { Dimensions } from "react-native";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeItems } from "@/test-utils/baseItems";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { QueryWrapper } from "@/test-utils/queryWrapper";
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
  gate,
}: {
  resume?: BaseItemDto[];
  nextUp?: BaseItemDto[];
  latestMovies?: BaseItemDto[];
  latestTv?: BaseItemDto[];
  gate?: Promise<void>;
} = {}) => {
  const replyWith =
    <T,>(body: T) =>
    async (): Promise<[number, T]> => {
      if (gate) await gate;
      return [200, body];
    };

  api.mock.reset();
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
});
