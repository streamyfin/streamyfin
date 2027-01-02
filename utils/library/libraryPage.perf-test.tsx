import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, screen, within } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { Dimensions } from "react-native";
import { measureRenders } from "reassure";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";

// Baseline for the TV library grid (.scratchpad tv-performance ticket 01), on
// app/(auth)/(tabs)/(libraries,pinned)/[libraryId].tsx: a spec under app/ would
// become a route. The screen, its queries and the poster cards are real.

// The display size sets how many posters fit in a row (COLUMNS), so it is pinned
// here: the grid measured stays the same when the app's default moves.
jest.mock("@/utils/atoms/settings", () => {
  const actual = jest.requireActual("@/utils/atoms/settings");
  return {
    ...actual,
    ...jest.requireActual("@/test-utils/settings").makeSettingsModule({
      tvTypographyScale: actual.TVTypographyScale.Default,
    }),
  };
});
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
jest.mock("@/hooks/useMarkAsPlayed", () => ({
  useMarkAsPlayed: () => () => {},
}));

const PAGE_SIZE = 36;
const PAGES = 10;
const TOTAL = PAGE_SIZE * PAGES;
const TV_WINDOW = { width: 1920, height: 1080, scale: 1, fontScale: 1 };
Dimensions.set({ window: TV_WINDOW, screen: TV_WINDOW });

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
  Page = require("@/app/(auth)/(tabs)/(libraries,pinned)/[libraryId]").default;
  api = getDefaultStore().get(
    require("@/providers/JellyfinProvider").apiAtom,
  ) as ReturnType<typeof makeApi>;
});

const stubServer = (pageSize: number) => {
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
      const limit = query.get("limit") === "1" ? 1 : pageSize;
      const end = Math.min(start + limit, TOTAL);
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

// Jest has no layout pass. At the display size pinned above, eight 189pt posters
// and their gaps fit between the library's horizontal insets on a 1080p TV.
const COLUMNS = 8;
const ROW_HEIGHT = 360;
const HEADER_HEIGHT = 160;
const FOOTER_HEIGHT = 80;
const SCROLL_STEP = ROW_HEIGHT * 2;
// Match the ScrollView throttle and let RN run its windowing batches.
const STEP_MS = 400;
const MOVIE_TITLE = /^Movie \d+$/;

const layoutEvent = (y: number, height: number) => ({
  nativeEvent: {
    layout: { x: 0, y, width: TV_WINDOW.width, height },
  },
});

const makeGridDriver = () => {
  const [grid] = screen.container.queryAll(
    (node) => node.type === "RCTScrollView",
  );
  if (!grid) throw new Error("Expected the TV library scroll view");

  const frames = new WeakMap<typeof grid, number>();
  let contentHeight = 0;
  let peakPosters = 0;
  let timeStamp = 0;

  const layoutRows = async () => {
    const cells = grid.queryAll(
      (node) =>
        typeof node.props.onLayout === "function" &&
        typeof node.props.onFocusCapture === "function",
    );
    let mounted = 0;
    await act(() => {
      for (const cell of cells) {
        const titles = within(cell).getAllByText(MOVIE_TITLE);
        mounted += titles.length;
        // The initial rows stay mounted even when the visible window skips ahead.
        const first = Number(
          String(titles[0].children[0]).slice("Movie ".length),
        );
        const y = HEADER_HEIGHT + (first / COLUMNS) * ROW_HEIGHT;
        if (frames.get(cell) === y) continue;
        if (first === 0) expect(titles).toHaveLength(COLUMNS);
        frames.set(cell, y);
        cell.props.onLayout(layoutEvent(y, ROW_HEIGHT));
      }
    });
    peakPosters = Math.max(
      peakPosters,
      mounted || within(grid).getAllByText(MOVIE_TITLE).length,
    );
  };

  return {
    async layout(count: number) {
      const height =
        HEADER_HEIGHT + Math.ceil(count / COLUMNS) * ROW_HEIGHT + FOOTER_HEIGHT;
      await act(() => {
        if (!contentHeight)
          grid.props.onLayout?.(layoutEvent(0, TV_WINDOW.height));
        if (height !== contentHeight)
          grid.props.onContentSizeChange?.(TV_WINDOW.width, height);
      });
      contentHeight = height;
      await layoutRows();
      return contentHeight - TV_WINDOW.height;
    },
    async scrollTo(offset: number) {
      timeStamp += STEP_MS;
      await fireEvent.scroll(grid, {
        timeStamp,
        nativeEvent: {
          layoutMeasurement: TV_WINDOW,
          contentOffset: { y: offset, x: 0 },
          contentSize: { height: contentHeight, width: TV_WINDOW.width },
        },
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(STEP_MS);
      });
      await layoutRows();
    },
    get peakPosters() {
      return peakPosters;
    },
  };
};

/** startIndex of each grid page request; tab counts ask for one item only. */
const requestedGridStarts = () =>
  api.mock.history.get
    .map((request) => new URL(request.url!))
    .filter(
      (url) =>
        url.pathname.endsWith("/Items") &&
        url.searchParams.get("parentId") === mockLibraryId &&
        url.searchParams.get("limit") === String(PAGE_SIZE),
    )
    .map((url) => Number(url.searchParams.get("startIndex") ?? 0));

describe("TV library grid", () => {
  test("loads ten pages with one jump to the end of each page", async () => {
    stubServer(PAGE_SIZE);
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<Page />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
      scenario: async () => {
        await screen.findByText("Movie 0");
        const driver = makeGridDriver();
        for (let page = 1; page <= PAGES; page++) {
          const count = page * PAGE_SIZE;
          const end = await driver.layout(count);
          // RN only checks for the end when the last cell is in its window.
          await screen.findByText(`Movie ${count - 1}`);
          await driver.scrollTo(end);
          if (count < TOTAL) await screen.findByText(`Movie ${count}`);
        }
        expect(requestedGridStarts()).toEqual(
          Array.from({ length: PAGES }, (_, page) => page * PAGE_SIZE),
        );
        expect(screen.getByText(`Movie ${TOTAL - 1}`)).toBeTruthy();
      },
    });
  }, 120_000);

  test("mounts and scrolls through 360 posters from one response", async () => {
    stubServer(TOTAL);
    const { Wrapper } = createPerfWrapper();
    let peak = 0;
    await measureRenders(<Page />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
      scenario: async () => {
        await screen.findByText("Movie 0");
        const driver = makeGridDriver();
        const end = await driver.layout(TOTAL);
        for (let offset = 0; offset < end; offset += SCROLL_STEP) {
          await driver.scrollTo(Math.min(offset + SCROLL_STEP, end));
        }
        expect(requestedGridStarts()).toEqual([0]);
        expect(screen.getByText(`Movie ${TOTAL - 1}`)).toBeTruthy();
        peak = Math.max(peak, driver.peakPosters);
      },
    });
    console.info("Peak mounted TV posters at scroll checkpoints", peak);
  }, 120_000);
});
