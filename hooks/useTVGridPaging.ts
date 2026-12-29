import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ViewInstance,
} from "react-native";

export type TVGridPagination = Pick<
  UseInfiniteQueryResult,
  | "fetchNextPage"
  | "hasNextPage"
  | "isFetching"
  | "isFetchingNextPage"
  | "isFetchNextPageError"
>;

export function useTVGridPaging(
  pagination: TVGridPagination,
  resultKey: string,
  itemCount: number,
  enabled: boolean,
) {
  const {
    fetchNextPage,
    hasNextPage,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
  } = pagination;
  const innerViewRef = useRef<ViewInstance>(null);
  const pendingEnd = useRef<
    "refresh" | { itemCount: number; height: number } | undefined
  >(undefined);
  const movedAwayAfterError = useRef(false);
  const scrollOffset = useRef(0);
  const lastHeight = useRef(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [content, setContent] = useState<{
    resultKey: string;
    itemCount: number;
    height: number;
  }>();

  // biome-ignore lint/correctness/useExhaustiveDependencies(enabled): starts over when the list changes
  // biome-ignore lint/correctness/useExhaustiveDependencies(hasNextPage): starts over when the list changes
  // biome-ignore lint/correctness/useExhaustiveDependencies(resultKey): starts over when the list changes
  useLayoutEffect(() => {
    pendingEnd.current = undefined;
    movedAwayAfterError.current = false;
  }, [resultKey, enabled, hasNextPage]);

  // biome-ignore lint/correctness/useExhaustiveDependencies(resultKey): starts over when the list changes
  useLayoutEffect(() => {
    scrollOffset.current = 0;
    lastHeight.current = 0;
  }, [resultKey]);

  const onContentSizeChange = useCallback(
    (_width: number, height: number) => {
      // FlatList can call onEndReached before this state update renders.
      lastHeight.current = height;
      setContent({ resultKey, itemCount, height });
    },
    [resultKey, itemCount],
  );

  useLayoutEffect(() => {
    if (!enabled || !hasNextPage || isFetchNextPageError) return;
    // An append can fill an existing row without emitting a size change.
    let current = true;
    innerViewRef.current?.measure((_x, _y, width, height) => {
      if (current && height > 0) onContentSizeChange(width, height);
    });
    return () => {
      current = false;
    };
  }, [enabled, hasNextPage, isFetchNextPageError, onContentSizeChange]);

  const loadMore = useCallback(() => {
    if (!enabled || !hasNextPage || isFetching) return;
    const pending = pendingEnd.current;
    if (pending !== "refresh" && pending?.itemCount === itemCount) return;
    pendingEnd.current = { itemCount, height: lastHeight.current };
    movedAwayAfterError.current = false;
    fetchNextPage({ cancelRefetch: false });
  }, [enabled, fetchNextPage, hasNextPage, isFetching, itemCount]);

  const onEndReached = useCallback(() => {
    if (!enabled || !hasNextPage || isFetchingNextPage) return;
    if (isFetchNextPageError) {
      if (movedAwayAfterError.current && !isFetching) {
        loadMore();
      }
      return;
    }
    if (isFetching) {
      pendingEnd.current = "refresh";
    } else {
      loadMore();
    }
  }, [
    enabled,
    hasNextPage,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
    loadMore,
  ]);

  const onScroll = useCallback(
    ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
      scrollOffset.current = contentOffset.y;
      lastHeight.current = contentSize.height;
      if (
        contentSize.height - contentOffset.y - layoutMeasurement.height >
        layoutMeasurement.height
      ) {
        pendingEnd.current = undefined;
        if (isFetchNextPageError) movedAwayAfterError.current = true;
      }
    },
    [isFetchNextPageError],
  );

  useEffect(() => {
    if (isFetchNextPageError) {
      pendingEnd.current = undefined;
      return;
    }
    if (!enabled || !hasNextPage || isFetching) return;
    if (
      content?.resultKey !== resultKey ||
      content.itemCount !== itemCount ||
      content.height <= 0 ||
      viewportHeight <= 0
    )
      return;

    const pending = pendingEnd.current;
    if (pending !== "refresh" && pending?.itemCount === itemCount) return;
    // VirtualizedList only signals once per content length while near the end.
    const recheckEnd =
      pending === "refresh" ||
      (pending &&
        itemCount > pending.itemCount &&
        content.height === pending.height);
    pendingEnd.current = undefined;
    if (
      content.height <= viewportHeight ||
      (recheckEnd &&
        content.height - scrollOffset.current <= viewportHeight * 2)
    )
      loadMore();
  }, [
    content,
    enabled,
    hasNextPage,
    isFetching,
    isFetchNextPageError,
    itemCount,
    loadMore,
    resultKey,
    viewportHeight,
  ]);

  return {
    innerViewRef,
    onContentSizeChange,
    onEndReached,
    onEndReachedThreshold: 1,
    onLayout: (event: LayoutChangeEvent) =>
      setViewportHeight(event.nativeEvent.layout.height),
    onScroll,
    scrollEventThrottle: 16,
    retry: loadMore,
  };
}
