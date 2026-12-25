import {
  type BaseItemDto,
  ItemFilter,
} from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { measureRenders } from "reassure";
import { resetHomeInitialFocus } from "@/components/home/useHomeInitialFocus";
import { TV_BACKDROP_DEBOUNCE_MS } from "@/constants/TVSizes";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { Home } from "./Home.tv";

type HomeSettings = Record<string, unknown>;

const mockNoop = () => {};
let mockSettingsResult:
  | {
      settings: HomeSettings;
      updateSettings: () => void;
      pluginSettings: undefined;
    }
  | undefined;

jest.mock("@/utils/atoms/settings", () => {
  const actual = jest.requireActual("@/utils/atoms/settings");
  const defaultResult = {
    settings: { ...actual.defaultValues },
    updateSettings: () => {},
    pluginSettings: undefined,
  };
  return {
    ...actual,
    useSettings: () => mockSettingsResult ?? defaultResult,
  };
});
jest.mock("@/providers/JellyfinProvider", () => ({
  ...jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
  cacheVersionAtom: jest.requireActual("jotai").atom(0),
}));
jest.mock(
  "@/hooks/useNetworkStatus",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock(
  "@/hooks/useTVItemActionModal",
  () =>
    jest.requireActual("@/test-utils/tvItemActionModal")
      .tvItemActionModalModule,
);
// Navigation focus listeners, the downloads behind cache invalidation and the
// hidden library migration: none of them runs on a focus move.
jest.mock("@/hooks/useRefreshLibraryOnFocus", () => ({
  useRefreshLibraryOnFocus: () => {},
}));
jest.mock("@/hooks/useRevalidatePlaybackProgressCache", () => ({
  useInvalidatePlaybackProgressCache: () => () => {},
}));
jest.mock("@/hooks/useRemapHiddenLibraries", () => ({
  useRemapHiddenLibraries: () => {},
}));
// Writes to the native Top Shelf.
jest.mock("@/utils/tvDiscovery/sync", () => ({
  updateTVDiscovery: () => {},
}));

const { defaultValues } = jest.requireActual("@/utils/atoms/settings");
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
    UserData: { Key: "", PlayedPercentage: 40 },
  }));

const stubServer = ({ heroDelayMs }: { heroDelayMs?: number } = {}) => {
  api.mock.reset();
  api.mock.onGet(/\/UserViews\?/).reply(200, {
    Items: [
      { Id: "movies", Name: "Movies", CollectionType: "movies" },
      { Id: "shows", Name: "Shows", CollectionType: "tvshows" },
    ],
  });
  if (heroDelayMs) {
    api.mock.onGet(/\/UserItems\/Resume.*fields=Overview/).reply(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, heroDelayMs));
      return [200, { Items: items("Resume", "Movie") }];
    });
    api.mock.onGet(/\/Shows\/NextUp.*fields=Overview/).reply(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, heroDelayMs));
      return [200, { Items: items("NextUp", "Episode") }];
    });
  }
  api.mock
    .onGet(/\/UserItems\/Resume/)
    .reply(200, { Items: items("Resume", "Movie") });
  api.mock
    .onGet(/\/Shows\/NextUp/)
    .reply(200, { Items: items("NextUp", "Episode") });
  api.mock.onGet(/\/Items\/Latest/).reply((config) => [
    200,
    // The SDK writes the query into the URL.
    new URL(config.url!).searchParams.get("parentId") === "shows"
      ? items("LatestShow", "Episode")
      : items("LatestMovie", "Movie"),
  ]);
  api.mock
    .onGet(/\/Items\/Suggestions/)
    .reply(200, { Items: items("Suggested", "Movie") });
  api.mock
    .onGet(/\/Items(?!\/(Latest|Suggestions))/)
    .reply(200, { Items: items("CustomItem", "Movie") });
};

type Card = ReturnType<typeof screen.container.queryAll>[number];

/**
 * Moves focus onto each card in turn, as the remote would: the card it leaves
 * blurs, the next one focuses. Events go to a card's artwork, which sits
 * inside its pressable; a title is drawn outside it, below the poster.
 */
const focusAlong = async (cards: (() => Card)[]) => {
  let previous: Card | undefined;
  for (const card of cards) {
    const next = card();
    if (previous) await fireEvent(previous, "blur");
    await fireEvent(next, "focus");
    await act(async () => {
      jest.advanceTimersByTime(TV_BACKDROP_DEBOUNCE_MS);
    });
    previous = next;
  }
};

const matchesImageUri = (source: unknown, pattern: RegExp): boolean => {
  if (Array.isArray(source)) {
    return source.some((entry) => matchesImageUri(entry, pattern));
  }
  if (source && typeof source === "object" && "uri" in source) {
    const uri = (source as { uri?: unknown }).uri;
    return typeof uri === "string" && pattern.test(uri);
  }
  return false;
};

/** A card's artwork, by the id of its item; the backdrop is left out. */
const artwork = (itemId: string) => () => {
  const pattern = new RegExp(`/Items/${itemId}/Images/(?!Backdrop)`);
  const matches = screen.container.queryAll((node) =>
    matchesImageUri(node.props.source, pattern),
  );
  if (matches.length !== 1) {
    throw new Error(
      `Expected 1 artwork image for ${itemId}, found ${matches.length}`,
    );
  }
  return matches[0];
};

/** The first `count` cards of a row, or of the hero. */
const along = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => artwork(`${prefix}-${index}`));

const withSettings = (overrides: Partial<HomeSettings>) => {
  mockSettingsResult = {
    settings: { ...defaultValues, ...overrides },
    updateSettings: mockNoop,
    pluginSettings: undefined,
  };
};

const resetRun = () => {
  resetHomeInitialFocus();
  resetPerfRunState();
};

beforeEach(() => {
  stubServer();
});

describe("TV Home", () => {
  test("focus moves across the hero, then along two rows", async () => {
    withSettings({ showHeroCarousel: true });
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<Home />, {
      wrapper: Wrapper,
      beforeEach: resetRun,
      scenario: async () => {
        await screen.findAllByText("LatestMovie 0");
        await focusAlong([
          ...along("Resume", 3),
          ...along("LatestMovie", 4),
          ...along("LatestShow", 4),
        ]);
      },
    });
  });

  test("focus moves along two rows with the hero hidden and the backdrop on", async () => {
    withSettings({ showHeroCarousel: false, showHomeBackdrop: true });
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<Home />, {
      wrapper: Wrapper,
      beforeEach: resetRun,
      scenario: async () => {
        await screen.findAllByText("Resume 0");
        await focusAlong([...along("Resume", 4), ...along("LatestMovie", 4)]);
      },
    });
  });

  test("focus moves along two rows with the hero hidden and the backdrop off", async () => {
    withSettings({ showHeroCarousel: false, showHomeBackdrop: false });
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<Home />, {
      wrapper: Wrapper,
      beforeEach: resetRun,
      scenario: async () => {
        await screen.findAllByText("Resume 0");
        await focusAlong([...along("Resume", 4), ...along("LatestMovie", 4)]);
      },
    });
  });

  test("sits idle for five polling intervals", async () => {
    withSettings({ showHeroCarousel: true });
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<Home />, {
      wrapper: Wrapper,
      beforeEach: resetRun,
      scenario: async () => {
        await screen.findAllByText("LatestMovie 0");
        for (let minute = 0; minute < 5; minute++) {
          await act(async () => {
            jest.advanceTimersByTime(60 * 1000);
          });
        }
      },
    });
  });

  test("mounts a 20-section custom home with the hero shown", async () => {
    withSettings({
      showHeroCarousel: true,
      home: {
        sections: [
          {
            title: "Custom Continue Watching",
            items: { filters: [ItemFilter.IsResumable], limit: 10 },
          },
          { title: "Custom Next Up", nextUp: { limit: 10 } },
          ...Array.from({ length: 18 }, (_, i) => ({
            title: `Custom Section ${i + 2}`,
            items: { limit: 10 },
          })),
        ],
      },
    });
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<Home />, {
      wrapper: Wrapper,
      beforeEach: resetRun,
      scenario: async () => {
        await screen.findByText("Custom Section 2");
        await screen.findAllByText("Resume 0");
        await focusAlong(along("Resume", 3));
      },
    });
  });

  test("delayed hero arrives after the rows are already rendered", async () => {
    stubServer({ heroDelayMs: 300 });
    withSettings({ showHeroCarousel: true, showHomeBackdrop: true });
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<Home />, {
      wrapper: Wrapper,
      beforeEach: resetRun,
      scenario: async () => {
        await screen.findAllByText("LatestMovie 0");
        await act(async () => {
          await jest.advanceTimersByTimeAsync(300);
        });
        await screen.findAllByText("Resume 0");
        await focusAlong([...along("Resume", 3), ...along("LatestMovie", 3)]);
      },
    });
  });
});
