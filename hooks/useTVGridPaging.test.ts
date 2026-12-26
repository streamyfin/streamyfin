import { act, renderHook } from "@testing-library/react-native";
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ViewInstance,
} from "react-native";
import { type TVGridPagination, useTVGridPaging } from "./useTVGridPaging";

type GridState = Partial<TVGridPagination> & {
  resultKey?: string;
  itemCount?: number;
};

const renderPaging = async (initialProps: GridState = {}) => {
  const fetchNextPage = jest.fn();
  return {
    fetchNextPage,
    ...(await renderHook(
      ({ resultKey = "movies", itemCount = 36, ...state }: GridState) =>
        useTVGridPaging(
          {
            fetchNextPage,
            hasNextPage: true,
            isFetching: false,
            isFetchingNextPage: false,
            isFetchNextPageError: false,
            ...state,
          },
          resultKey,
          itemCount,
          true,
        ),
      { initialProps },
    )),
  };
};

const viewport = {
  nativeEvent: { layout: { height: 800 } },
} as LayoutChangeEvent;
const awayFromEnd = {
  nativeEvent: {
    contentOffset: { y: 0 },
    layoutMeasurement: { height: 800 },
    contentSize: { height: 2400 },
  },
} as NativeSyntheticEvent<NativeScrollEvent>;

const reachEnd = (grid: ReturnType<typeof useTVGridPaging>) => {
  grid.onLayout(viewport);
  grid.onContentSizeChange(1552, 2400);
  grid.onScroll({
    ...awayFromEnd,
    nativeEvent: {
      ...awayFromEnd.nativeEvent,
      contentOffset: { x: 0, y: 1000 },
    },
  });
  grid.onEndReached();
};

const trackMeasurements = (grid: ReturnType<typeof useTVGridPaging>) => {
  const measures: Parameters<ViewInstance["measure"]>[0][] = [];
  grid.innerViewRef.current = {
    measure: (complete) => {
      measures.push(complete);
    },
  } as ViewInstance;
  return measures;
};

test("consumes one end notification that arrived during a background refresh", async () => {
  const { result, rerender, fetchNextPage } = await renderPaging({
    isFetching: true,
  });
  await act(() => {
    reachEnd(result.current);
    result.current.onEndReached();
  });
  expect(fetchNextPage).not.toHaveBeenCalled();

  await rerender({});
  expect(fetchNextPage).toHaveBeenCalledTimes(1);
  expect(fetchNextPage).toHaveBeenCalledWith({ cancelRefetch: false });
  await rerender({ itemCount: 37 });
  expect(fetchNextPage).toHaveBeenCalledTimes(1);
});

test.each(["refresh", "append"] as const)(
  "rechecks the end of a scrollable grid after %s fills the last row",
  async (action) => {
    const refreshing = action === "refresh";
    const { result, rerender, fetchNextPage } = await renderPaging({
      isFetching: refreshing,
    });
    const measures = trackMeasurements(result.current);
    await act(() => reachEnd(result.current));
    const initialRequests = refreshing ? 0 : 1;
    expect(fetchNextPage).toHaveBeenCalledTimes(initialRequests);
    if (!refreshing) {
      await rerender({ isFetching: true, isFetchingNextPage: true });
    }

    await rerender({ itemCount: 37 });
    expect(fetchNextPage).toHaveBeenCalledTimes(initialRequests);
    await act(() => measures[0](0, 0, 1552, 2400, 0, 0));
    expect(fetchNextPage).toHaveBeenCalledTimes(initialRequests + 1);

    // A new row changes the content length, so FlatList can signal again.
    await rerender({ itemCount: 42 });
    await act(() => measures[1](0, 0, 1552, 2550, 0, 0));
    expect(fetchNextPage).toHaveBeenCalledTimes(initialRequests + 1);
  },
);

test("waits for an end signal on mount and stops after an append with no progress", async () => {
  const { result, rerender, fetchNextPage } = await renderPaging();
  await act(() => {
    result.current.onLayout(viewport);
    result.current.onContentSizeChange(1552, 1200);
  });
  expect(fetchNextPage).not.toHaveBeenCalled();
  await act(() => {
    result.current.onEndReached();
    result.current.onEndReached();
  });
  await rerender({ isFetching: true, isFetchingNextPage: true });
  await rerender({});
  await act(() => result.current.onContentSizeChange(1552, 1200));
  expect(fetchNextPage).toHaveBeenCalledTimes(1);
});

test.each([
  "scroll away",
  "change result set",
  "append",
  "taller refresh",
] as const)("does not carry an end request through %s", async (action) => {
  const { result, rerender, fetchNextPage } = await renderPaging({
    isFetching: true,
    isFetchingNextPage: action === "append",
  });
  await act(() => reachEnd(result.current));
  if (action === "scroll away") {
    await act(() => result.current.onScroll(awayFromEnd));
  }
  await rerender({
    itemCount: 37,
    resultKey: action === "change result set" ? "shows" : "movies",
  });
  await act(() =>
    result.current.onContentSizeChange(
      1552,
      action === "taller refresh" ? 3000 : 1200,
    ),
  );
  expect(fetchNextPage).not.toHaveBeenCalled();
});

test("remeasures an unchanged short row and ignores the previous height when a row grows", async () => {
  const { result, rerender, fetchNextPage } = await renderPaging({
    itemCount: 3,
  });
  const measures = trackMeasurements(result.current);
  await act(() => {
    result.current.onLayout(viewport);
    result.current.onContentSizeChange(1552, 800);
  });
  expect(fetchNextPage).toHaveBeenCalledTimes(1);

  await rerender({ itemCount: 6, isFetching: true, isFetchingNextPage: true });
  await rerender({ itemCount: 6 });
  expect(fetchNextPage).toHaveBeenCalledTimes(1);
  await act(() => measures[0](0, 0, 1552, 800, 0, 0));
  expect(fetchNextPage).toHaveBeenCalledTimes(2);

  await rerender({ itemCount: 9 });
  await act(() => measures[1](0, 0, 1552, 1600, 0, 0));
  expect(fetchNextPage).toHaveBeenCalledTimes(2);
});

test("discards a pending measurement when the result set changes", async () => {
  const { result, rerender, fetchNextPage } = await renderPaging();
  const measures = trackMeasurements(result.current);
  await act(() => result.current.onLayout(viewport));
  await rerender({ resultKey: "shows" });
  await rerender({ resultKey: "favorites" });
  await act(() => measures[0](0, 0, 1552, 400, 0, 0));
  expect(fetchNextPage).not.toHaveBeenCalled();
  await act(() => measures[1](0, 0, 1552, 400, 0, 0));
  expect(fetchNextPage).toHaveBeenCalledTimes(1);
});

test("requires a deliberate return to the end or a manual retry after an error", async () => {
  const { result, fetchNextPage } = await renderPaging({
    isFetchNextPageError: true,
  });
  await act(() => {
    result.current.onLayout(viewport);
    result.current.onContentSizeChange(1552, 800);
    result.current.onEndReached();
  });
  expect(fetchNextPage).not.toHaveBeenCalled();
  await act(() => result.current.retry());
  expect(fetchNextPage).toHaveBeenCalledTimes(1);
  await act(() => {
    result.current.onScroll(awayFromEnd);
    result.current.onEndReached();
    result.current.onEndReached();
  });
  expect(fetchNextPage).toHaveBeenCalledTimes(2);
});
