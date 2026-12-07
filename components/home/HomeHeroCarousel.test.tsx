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

const stubServer = ({
  resume = makeItems(2, "Resume", "Movie"),
  nextUp = makeItems(2, "NextUp", "Episode"),
  latestMovies = makeItems(3, "LatestMovie", "Movie"),
  latestTv = [],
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
});
