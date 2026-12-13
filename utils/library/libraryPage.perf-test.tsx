import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, screen } from "@testing-library/react-native";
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

// Jest has no native layout pass. These are the measurements the vertical
// grid would have on a 1080p TV, close enough to drive the same windowing
// decisions on both revisions.
const VIEWPORT_HEIGHT = 1080;
const ROW_HEIGHT = 360;
const HEADER_HEIGHT = 160;
const FOOTER_HEIGHT = 80;
const SCROLL_STEP = ROW_HEIGHT * 2;

type ScrollHost = Parameters<typeof fireEvent.scroll>[0] & {
  props?: Record<string, unknown>;
};

const layoutEvent = (y: number, height: number) => ({
  nativeEvent: {
    layout: { x: 0, y, width: 1920, height },
  },
});

/** Row cells have both handlers; the header and footer cells only have layout. */
const mountedRowCells = () =>
  screen.container.queryAll(
    (node) =>
      typeof node.props?.onLayout === "function" &&
      typeof node.props?.onFocusCapture === "function",
  );

type TreeNode = {
  props?: Record<string, unknown>;
  children?: (TreeNode | string)[] | null;
};

const cardImageCount = (node: TreeNode | string): number => {
  if (typeof node === "string") return 0;
  const testID = node.props?.testID;
  const self =
    typeof testID === "string" && testID.includes("/Items/movie-") ? 1 : 0;
  return (
    self +
    (node.children ?? []).reduce(
      (count, child) => count + cardImageCount(child),
      0,
    )
  );
};

/** Cards in the first mounted rows, used only to estimate the loaded rows. */
const cardsPerRow = () => {
  const counts = mountedRowCells().map((cell) =>
    cardImageCount(cell as unknown as TreeNode),
  );
  return counts.length > 0 ? Math.max(1, ...counts) : 6;
};

/**
 * Drives the native scroll host through real scroll events, and supplies the
 * layout events Jest cannot produce so RN's own windowing decides which rows
 * mount. On the baseline ScrollView the layout part is simply a no-op.
 */
const makeGridDriver = () => {
  const rowIndexes = new WeakMap<object, number>();
  let nextRowIndex = 0;
  let offset = 0;
  let timeStamp = 0;
  let loadedItems = PAGE_SIZE;
  let rowCount = PAGE_SIZE;

  const syncLayout = async (grid: ScrollHost) => {
    const perRow = cardsPerRow();
    rowCount = Math.ceil(loadedItems / perRow);
    const contentHeight = HEADER_HEIGHT + rowCount * ROW_HEIGHT + FOOTER_HEIGHT;
    await act(async () => {
      const onLayout = grid.props?.onLayout as
        | ((event: unknown) => void)
        | undefined;
      const onContentSizeChange = grid.props?.onContentSizeChange as
        | ((width: number, height: number) => void)
        | undefined;
      onLayout?.(layoutEvent(0, VIEWPORT_HEIGHT));
      onContentSizeChange?.(1920, contentHeight);
    });

    await act(async () => {
      for (const cell of mountedRowCells()) {
        let rowIndex = rowIndexes.get(cell as unknown as object);
        if (rowIndex == null) {
          rowIndex = nextRowIndex;
          nextRowIndex += 1;
          rowIndexes.set(cell as unknown as object, rowIndex);
        }
        const onLayout = cell.props?.onLayout as
          | ((event: unknown) => void)
          | undefined;
        onLayout?.(
          layoutEvent(HEADER_HEIGHT + rowIndex * ROW_HEIGHT, ROW_HEIGHT),
        );
      }
    });
    return contentHeight;
  };

  return {
    setLoadedItems(count: number) {
      loadedItems = count;
    },
    async scrollForward(grid: ScrollHost) {
      const contentHeight = await syncLayout(grid);
      const nextOffset = Math.min(
        offset + SCROLL_STEP,
        Math.max(0, contentHeight - VIEWPORT_HEIGHT),
      );
      const velocity = (nextOffset - offset) / 16;
      offset = nextOffset;
      timeStamp += 16;
      await fireEvent.scroll(grid, {
        timeStamp,
        nativeEvent: {
          layoutMeasurement: { height: VIEWPORT_HEIGHT, width: 1920 },
          contentOffset: { y: offset, x: 0 },
          contentSize: { height: contentHeight, width: 1920 },
          velocity: { x: 0, y: velocity },
        },
      });
      await syncLayout(grid);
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
        resetPerfRunState();
      },
      scenario: async () => {
        await screen.findByText("Movie 0");
        const [grid] = screen.container.queryAll(
          (node) => node.type === "RCTScrollView",
        );
        if (!grid)
          throw new Error("Expected a scroll view for the TV library grid");
        const driver = makeGridDriver();

        for (let page = 1; page < PAGES; page++) {
          const start = page * PAGE_SIZE;
          let attempts = 0;
          while (!requestedGridStarts().includes(start) && attempts < 80) {
            await driver.scrollForward(grid);
            attempts++;
          }
          if (!requestedGridStarts().includes(start)) {
            throw new Error(`The grid never asked for startIndex ${start}`);
          }
          await act(async () => {});
          await act(async () => {});
          driver.setLoadedItems((page + 1) * PAGE_SIZE);
        }

        expect(requestedGridStarts()).toEqual(
          Array.from({ length: PAGES }, (_, page) => page * PAGE_SIZE),
        );
        let attempts = 0;
        while (!screen.queryByText(`Movie ${TOTAL - 1}`) && attempts < 100) {
          await driver.scrollForward(grid);
          attempts++;
        }
        expect(screen.queryByText(`Movie ${TOTAL - 1}`)).toBeTruthy();
        await act(async () => {});
      },
    });
    // Allow time for ten pages across all warmup and measured runs.
  }, 120_000);
});
