import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { measureRenders } from "reassure";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";

// Baseline for the TV library grid (.scratchpad tv-performance ticket 01), on
// app/(auth)/(tabs)/(libraries)/[libraryId].tsx: a spec under app/ would
// become a route. The screen, its queries and the poster cards are real.

jest.mock("@/utils/atoms/settings", () => ({
  ...jest.requireActual("@/utils/atoms/settings"),
  ...jest.requireActual("@/test-utils/settings").makeSettingsModule(),
}));
// The page asks the server nothing for a library id that is not a Jellyfin
// id, so the scenario's library has a real one.
const mockLibraryId = "f137a2dd21bbc1b99aa5c0f6bf02a805";
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useLocalSearchParams: () => ({ libraryId: mockLibraryId }),
  useSegments: () => ["(auth)", "(tabs)", "(libraries)"],
}));
jest.mock(
  "@/hooks/useTVItemActionModal",
  () =>
    jest.requireActual("@/test-utils/tvItemActionModal")
      .tvItemActionModalModule,
);
jest.mock("@/hooks/useRefreshLibraryOnFocus", () => ({
  useRefreshLibraryOnFocus: () => {},
}));
// Starts playback; nothing here plays.
jest.mock("@/hooks/useLibraryPlayQueue", () => ({
  useLibraryPlayQueue: () => ({
    playAll: () => {},
    shuffle: () => {},
    isStarting: false,
  }),
}));
jest.mock(
  "@/providers/GlobalModalProvider",
  () => jest.requireActual("@/test-utils/appProviders").globalModalModule,
);
// Reached through the TV component barrel; nothing here downloads or plays.
jest.mock(
  "@/providers/DownloadProvider",
  () => jest.requireActual("@/test-utils/appProviders").downloadModule,
);
jest.mock("@/hooks/useTrailers", () => ({
  useTrailers: () => ({ trailers: [], playTrailer: () => {} }),
}));
jest.mock("@/hooks/useMarkAsPlayed", () => ({
  useMarkAsPlayed: () => () => {},
}));

const PAGE_SIZE = 36;
const PAGES = 10;
const TOTAL = PAGE_SIZE * PAGES;

const movie = (index: number): BaseItemDto => ({
  Id: `movie-${index}`,
  Name: `Movie ${index}`,
  Type: "Movie",
  ProductionYear: 2000 + (index % 25),
  ImageTags: { Primary: `tag-${index}` },
});

let Page: React.ComponentType;
let api: ReturnType<typeof makeApi>;

beforeAll(() => {
  stubReactNative({ isTV: true });
  // Required after the stub: the screen reads Platform as it loads.
  Page = require("@/app/(auth)/(tabs)/(libraries)/[libraryId]").default;
  api = getDefaultStore().get(
    require("@/providers/JellyfinProvider").apiAtom,
  ) as ReturnType<typeof makeApi>;
});

const stubServer = () => {
  api.mock.reset();
  api.mock.onGet().reply((config) => {
    const url = new URL(config.url!);
    const query = url.searchParams;
    if (url.pathname.endsWith(`/Items/${mockLibraryId}`)) {
      return [
        200,
        { Id: mockLibraryId, Name: "Movies", CollectionType: "movies" },
      ];
    }
    if (
      url.pathname.endsWith("/Items") &&
      query.get("parentId") === mockLibraryId
    ) {
      const start = Number(query.get("startIndex") ?? 0);
      const end = Math.min(start + PAGE_SIZE, TOTAL);
      return [
        200,
        {
          Items: Array.from({ length: end - start }, (_, i) =>
            movie(start + i),
          ),
          TotalRecordCount: TOTAL,
          StartIndex: start,
        },
      ];
    }
    if (url.pathname.includes("/Filters")) {
      return [200, { Genres: [], Years: [], Tags: [] }];
    }
    if (url.pathname.endsWith("/System/Info/Public")) {
      return [200, { Version: "10.11.0" }];
    }
    return [200, { Items: [], TotalRecordCount: 0 }];
  });
};

/** Scrolls to the bottom of what is loaded, which asks for the next page. */
let scrolledTo = 0;
const scrollToEnd = async (grid: Parameters<typeof fireEvent.scroll>[0]) => {
  // Further each time: the grid only looks for its end when the offset moves.
  scrolledTo += 100_000;
  await fireEvent.scroll(grid, {
    nativeEvent: {
      layoutMeasurement: { height: 1080, width: 1920 },
      contentOffset: { y: scrolledTo, x: 0 },
      contentSize: { height: scrolledTo, width: 1920 },
    },
  });
};

/** How many item pages the grid has asked for. */
const requestedPages = () =>
  api.mock.history.get.filter((request) =>
    new URL(request.url!).pathname.endsWith("/Items"),
  ).length;

beforeEach(() => {
  // perfSetup fakes the timers; the pages here load on real ones, and the
  // scenario waits for them.
  jest.clearAllTimers();
  jest.useRealTimers();
  stubServer();
});

describe("TV library grid", () => {
  test("loads ten pages", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<Page />, {
      wrapper: Wrapper,
      beforeEach: () => {
        scrolledTo = 0;
        resetPerfRunState();
      },
      scenario: async () => {
        await screen.findByText("Movie 0");
        const [grid] = screen.container.queryAll(
          (node) => node.type === "RCTScrollView",
        );
        if (!grid)
          throw new Error("Expected a scroll view for the TV library grid");
        const before = requestedPages();
        // A virtualized grid can ask for several pages on one scroll, a
        // ScrollView asks for one: scroll until all ten are in either way.
        await waitFor(
          async () => {
            await scrollToEnd(grid);
            expect(requestedPages() - before).toBe(PAGES - 1);
          },
          { timeout: 10_000 },
        );
        await screen.findByText(`Movie ${TOTAL - 1}`);
        await act(async () => {});
      },
    });
    // Allow time for ten pages across all warmup and measured runs.
  }, 120_000);
});
