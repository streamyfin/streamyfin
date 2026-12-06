import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, screen } from "@testing-library/react-native";
import { Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import { Dimensions, FlatList, type FlatListProps } from "react-native";
import { stubReactNative } from "@/test-utils/reactNative";

const TV_WINDOW = { width: 1920, height: 1080, scale: 1, fontScale: 1 };

stubReactNative({ isTV: true });
Dimensions.set({ window: TV_WINDOW, screen: TV_WINDOW });

jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
// Navigation and item action modals are not under test; both pull in downloads
// (BackgroundDownloader native module).
jest.mock("@/components/common/TouchableItemRouter", () => ({
  getItemNavigation: () => "/items/page",
}));
jest.mock("@/hooks/useTVItemActionModal", () => ({
  useTVItemActionModal: () => ({ showItemActions: jest.fn() }),
}));

const mockMountedIds: string[] = [];

// Record exact card mount order so the test can verify left-to-right mounting
// across the full visible row in a single initial FlatList commit.
jest.mock("@/components/tv/TVPosterCard", () => {
  const { useEffect } = jest.requireActual("react");
  const { Text } = jest.requireActual("react-native");
  return {
    TVPosterCard: ({ item }: { item: BaseItemDto }) => {
      useEffect(() => {
        if (item.Id) mockMountedIds.push(item.Id);
      }, [item.Id]);
      return <Text>{item.Name}</Text>;
    },
  };
});

const { useScaledTVPosterSizes, useScaledTVSizes } =
  require("@/constants/TVSizes") as typeof import("@/constants/TVSizes");
const { InfiniteScrollingCollectionList } =
  require("./InfiniteScrollingCollectionList.tv") as typeof import("./InfiniteScrollingCollectionList.tv");

const makeItems = (count: number): BaseItemDto[] =>
  Array.from({ length: count }, (_, i) => ({
    Id: `item-${i}`,
    Name: `Item ${i}`,
    Type: "Movie",
  }));

const createClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: Number.POSITIVE_INFINITY,
        retry: false,
      },
    },
  });

const computeExpectedLayout = async (
  orientation: "horizontal" | "vertical",
) => {
  const { result: sizesResult } = await renderHook(useScaledTVSizes, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <JotaiProvider>{children}</JotaiProvider>
    ),
  });
  const { result: posterSizesResult } = await renderHook(
    useScaledTVPosterSizes,
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <JotaiProvider>{children}</JotaiProvider>
      ),
    },
  );
  const sizes = sizesResult.current;
  const posterSizes = posterSizesResult.current;
  const itemWidth =
    orientation === "horizontal" ? posterSizes.episode : posterSizes.poster;
  const stride = itemWidth + sizes.gaps.item;
  const visibleCardCount = Math.max(
    4,
    Math.ceil((TV_WINDOW.width - sizes.padding.horizontal) / stride) + 1,
  );
  return { itemWidth, stride, visibleCardCount };
};

describe("InfiniteScrollingCollectionList (TV)", () => {
  let activeClient: QueryClient | null = null;
  let lastFlatListProps: FlatListProps<BaseItemDto> | null = null;

  beforeEach(() => {
    mockMountedIds.length = 0;
    lastFlatListProps = null;
    const originalRender = FlatList.prototype.render;
    jest.spyOn(FlatList.prototype, "render").mockImplementation(function (
      this: FlatList<BaseItemDto>,
    ) {
      lastFlatListProps = this.props;
      return originalRender.call(this);
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    activeClient?.clear();
    activeClient = null;
  });

  const renderShelf = async (ui: ReactNode) => {
    activeClient = createClient();
    return render(
      <JotaiProvider>
        <QueryClientProvider client={activeClient}>{ui}</QueryClientProvider>
      </JotaiProvider>,
    );
  };

  it("sizes FlatList initial batching and getItemLayout for a 1920pt vertical portrait row", async () => {
    const { stride, visibleCardCount } =
      await computeExpectedLayout("vertical");
    expect(visibleCardCount).toBeGreaterThanOrEqual(8);

    const items = makeItems(20);
    await renderShelf(
      <InfiniteScrollingCollectionList
        title='Recently Added Movies'
        orientation='vertical'
        queryKey={["tv-shelf", "vertical"]}
        queryFn={async () => items}
      />,
    );

    await screen.findByText("Item 0");

    expect(lastFlatListProps).not.toBeNull();
    expect(lastFlatListProps?.initialNumToRender).toBe(visibleCardCount);
    expect(lastFlatListProps?.maxToRenderPerBatch).toBe(visibleCardCount);
    expect(lastFlatListProps?.removeClippedSubviews).toBe(false);
    expect(lastFlatListProps?.windowSize).toBe(3);
    expect(lastFlatListProps?.maintainVisibleContentPosition).toEqual({
      minIndexForVisible: 0,
    });

    expect(typeof lastFlatListProps?.getItemLayout).toBe("function");
    for (const index of [0, 1, 5, visibleCardCount]) {
      expect(lastFlatListProps?.getItemLayout?.(items, index)).toEqual({
        length: stride,
        offset: stride * index,
        index,
      });
    }
  });

  it("sizes FlatList initial batching and getItemLayout for a 1920pt horizontal landscape row", async () => {
    const { stride, visibleCardCount } =
      await computeExpectedLayout("horizontal");
    expect(visibleCardCount).toBeGreaterThanOrEqual(6);

    const items = makeItems(20);
    await renderShelf(
      <InfiniteScrollingCollectionList
        title='Continue Watching'
        orientation='horizontal'
        queryKey={["tv-shelf", "horizontal"]}
        queryFn={async () => items}
      />,
    );

    await screen.findByText("Item 0");

    expect(lastFlatListProps).not.toBeNull();
    expect(lastFlatListProps?.initialNumToRender).toBe(visibleCardCount);
    expect(lastFlatListProps?.maxToRenderPerBatch).toBe(visibleCardCount);
    expect(lastFlatListProps?.removeClippedSubviews).toBe(false);

    for (const index of [0, 1, 4, visibleCardCount]) {
      expect(lastFlatListProps?.getItemLayout?.(items, index)).toEqual({
        length: stride,
        offset: stride * index,
        index,
      });
    }
  });

  it("renders visibleCardCount skeleton placeholders while loading", async () => {
    const { visibleCardCount } = await computeExpectedLayout("vertical");

    await renderShelf(
      <InfiniteScrollingCollectionList
        title='Loading Shelf'
        orientation='vertical'
        queryKey={["tv-shelf", "loading"]}
        queryFn={() => new Promise<BaseItemDto[]>(() => {})}
      />,
    );

    const placeholders = screen.getAllByText("Placeholder text here");
    expect(placeholders).toHaveLength(visibleCardCount);
  });

  // Regression: initialNumToRender={4} only filled part of the 1920pt TV
  // viewport; subsequent append batches inserted siblings right-to-left before
  // ListFooterComponent so cards 4..9 mounted in reverse order.
  it("mounts the full visible row left-to-right in a single initial pass", async () => {
    const { visibleCardCount } = await computeExpectedLayout("vertical");
    const items = makeItems(20);

    await renderShelf(
      <InfiniteScrollingCollectionList
        title='Movies'
        orientation='vertical'
        queryKey={["tv-shelf", "order"]}
        queryFn={async () => items}
      />,
    );

    await screen.findByText("Item 0");

    const expectedIds = Array.from(
      { length: visibleCardCount },
      (_, i) => `item-${i}`,
    );
    expect(mockMountedIds.slice(0, visibleCardCount)).toEqual(expectedIds);
    for (let i = 0; i < visibleCardCount; i += 1) {
      expect(screen.getByText(`Item ${i}`)).toBeOnTheScreen();
    }
  });
});
