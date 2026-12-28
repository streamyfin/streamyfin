import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { persistQueryClientSubscribe } from "@tanstack/query-persist-client-core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, screen } from "@testing-library/react-native";
import { Provider as JotaiProvider } from "jotai";
import type { ReactElement, ReactNode } from "react";
import {
  AppState,
  Dimensions,
  FlatList,
  type FlatListProps,
} from "react-native";
import { makeItems } from "@/test-utils/baseItems";
import { JotaiQueryWrapper } from "@/test-utils/queryWrapper";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import {
  queryDehydrateOptions,
  withoutRedundantSaves,
} from "@/utils/queryPersistence";
import { enterVideoSession } from "@/utils/videoSession";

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
  return {
    itemWidth,
    paddingHorizontal: sizes.padding.horizontal,
    stride,
    visibleCardCount,
  };
};

describe("InfiniteScrollingCollectionList (TV)", () => {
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
  });

  const renderShelf = (ui: ReactElement) =>
    render(ui, { wrapper: JotaiQueryWrapper });

  it("sizes FlatList initial batching and getItemLayout for a 1920pt vertical portrait row", async () => {
    const { paddingHorizontal, stride, visibleCardCount } =
      await computeExpectedLayout("vertical");
    expect(visibleCardCount).toBeGreaterThanOrEqual(8);

    const items = makeItems(20, "Item");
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
        offset: paddingHorizontal + stride * index,
        index,
      });
    }
  });

  it("sizes FlatList initial batching and getItemLayout for a 1920pt horizontal landscape row", async () => {
    const { paddingHorizontal, stride, visibleCardCount } =
      await computeExpectedLayout("horizontal");
    expect(visibleCardCount).toBeGreaterThanOrEqual(6);

    const items = makeItems(20, "Item");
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
        offset: paddingHorizontal + stride * index,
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
    const items = makeItems(20, "Item");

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
      (_, i) => `Item-${i}`,
    );
    expect(mockMountedIds.slice(0, visibleCardCount)).toEqual(expectedIds);
    for (let i = 0; i < visibleCardCount; i += 1) {
      expect(screen.getByText(`Item ${i}`)).toBeOnTheScreen();
    }
  });
});

let mockFocused = true;
const mockFocusListeners = new Set<() => void>();
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useIsFocused: () =>
    jest.requireActual("react").useSyncExternalStore(
      (listener: () => void) => {
        mockFocusListeners.add(listener);
        return () => mockFocusListeners.delete(listener);
      },
      () => mockFocused,
    ),
}));

describe("TV shelf polling visibility", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    stubReactNative({ isTV: true });
    AppState.currentState = "active";
    mockFocused = true;
  });
  afterEach(() => jest.useRealTimers());

  it.each(["blur", "background", "inactive", "video"])(
    "stops polling and its persistence writes while hidden by %s, but not an invalidation",
    async (reason) => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const queryKey = ["home", "polling-regression"];
      const request = jest.fn(async () => [] as BaseItemDto[]);
      const persistClient = jest.fn();
      const unsubscribe = persistQueryClientSubscribe({
        queryClient: client,
        persister: withoutRedundantSaves({
          persistClient,
          restoreClient: async () => undefined,
          removeClient: () => {},
        }),
        dehydrateOptions: queryDehydrateOptions,
      });
      const view = await render(
        <QueryClientProvider client={client}>
          <InfiniteScrollingCollectionList
            title='Shelf'
            queryKey={queryKey}
            queryFn={request}
          />
        </QueryClientProvider>,
      );
      const tick = async () => {
        await act(async () => {
          jest.advanceTimersByTime(60_000);
        });
      };
      // Three visible minutes establish the unchanged-data persistence cost.
      const initialRequests = request.mock.calls.length;
      const initialWrites = persistClient.mock.calls.length;
      for (let i = 0; i < 3; i++) await tick();
      expect(request.mock.calls.length - initialRequests).toBe(3);
      expect(persistClient.mock.calls.length - initialWrites).toBe(3);
      let closeVideo = () => {};
      await act(async () => {
        if (reason === "blur") {
          mockFocused = false;
          for (const listener of mockFocusListeners) listener();
        } else if (reason === "video") closeVideo = enterVideoSession();
        else emitAppState(reason);
      });
      const hiddenRequests = request.mock.calls.length;
      const hiddenWrites = persistClient.mock.calls.length;
      for (let i = 0; i < 3; i++) await tick();
      expect(request.mock.calls.length - hiddenRequests).toBe(0);
      expect(persistClient.mock.calls.length - hiddenWrites).toBe(0);
      const comeBack = () =>
        act(async () => {
          mockFocused = true;
          for (const listener of mockFocusListeners) listener();
          emitAppState("active");
          closeVideo();
        });
      // The launcher and a track picked in a modal both need the answer while
      // the screen is still covered.
      await act(async () => {
        await client.invalidateQueries({ queryKey });
      });
      expect(request).toHaveBeenCalledTimes(hiddenRequests + 1);
      await comeBack();
      expect(request).toHaveBeenCalledTimes(hiddenRequests + 1);
      await view.unmount();
      unsubscribe();
      client.clear();
    },
  );

  // The row opts out of React Query's refetch on focus, which would miss a
  // closed modal or video anyway.
  it.each(["blur", "background", "inactive", "video"])(
    "refreshes a stale row once on return from %s, then polls again",
    async (reason) => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity } },
      });
      const request = jest.fn(async () => [] as BaseItemDto[]);
      const view = await render(
        <QueryClientProvider client={client}>
          <InfiniteScrollingCollectionList
            title='Shelf'
            queryKey={["home", "stale-return"]}
            queryFn={request}
          />
        </QueryClientProvider>,
      );
      const wait = (ms: number) =>
        act(async () => {
          jest.advanceTimersByTime(ms);
        });
      let closeVideo = () => {};
      const hide = () =>
        act(async () => {
          if (reason === "blur") {
            mockFocused = false;
            for (const listener of mockFocusListeners) listener();
          } else if (reason === "video") closeVideo = enterVideoSession();
          else emitAppState(reason);
        });
      const comeBack = () =>
        act(async () => {
          mockFocused = true;
          for (const listener of mockFocusListeners) listener();
          emitAppState("active");
          closeVideo();
        });
      await wait(1);
      expect(request).toHaveBeenCalledTimes(1);

      await hide();
      await wait(5_000);
      await comeBack();
      expect(request).toHaveBeenCalledTimes(1);

      await hide();
      await wait(180_000);
      expect(request).toHaveBeenCalledTimes(1);
      await comeBack();
      expect(request).toHaveBeenCalledTimes(2);

      await wait(60_000);
      expect(request).toHaveBeenCalledTimes(3);
      await view.unmount();
      client.clear();
    },
  );
});
