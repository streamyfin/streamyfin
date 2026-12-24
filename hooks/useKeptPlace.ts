import type { FlashListRef } from "@shopify/flash-list";
import { type RefObject, useLayoutEffect, useRef } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;

/**
 * Keeps the first row on the screen there while its list is started over, as
 * it is when the phone is turned: a list with other columns or other rows
 * cannot be the same one, see `usePlacedCards`. The same place is where a
 * letter leads.
 *
 * A rotation starts it over more than once, since the insets and the header
 * come some 200 ms after the window. So a list is sent to the place that is
 * remembered, not to where the one before it had got.
 *
 * The first row is worked out from the height of row 0. In a library that mixes
 * square covers and posters, and has the posters on later pages only, the rows
 * can differ in height, and the place is then a few rows off.
 */
export const useKeptPlace = <T>({
  listRef,
  listKey,
  isMeasured,
  destination,
  columns,
  rowGap,
  coveredByHeader,
}: {
  listRef: RefObject<FlashListRef<T> | null>;
  /** The key of the list on the screen. */
  listKey: string;
  /** Whether that list knows where its rows stand. */
  isMeasured: boolean;
  /** Where to go when `list` or `serial` changes: another list, or a letter. */
  destination: { list: string; serial: number; place: number };
  columns: number;
  rowGap: number;
  /** How much of the top of the list the header is drawn over. */
  coveredByHeader: number;
}) => {
  const head = useRef({ list: "", serial: 0, place: 0 });
  const standing = useRef<string>(undefined);
  // How wide the list was as the user took hold of it. Turned, it reports other
  // offsets before the page knows of the rotation.
  const scrolledWidth = useRef<number>(undefined);

  useLayoutEffect(() => {
    const isSentOn =
      head.current.list !== destination.list ||
      head.current.serial !== destination.serial;
    if (isSentOn) head.current = destination;
    if (!isMeasured) return;

    const isStarted = standing.current !== listKey;
    standing.current = listKey;
    scrolledWidth.current = undefined;
    const list = listRef.current;
    const { place } = head.current;
    if (place >= columns) {
      void list?.scrollToIndex({
        index: place,
        viewOffset: -coveredByHeader - rowGap,
        animated: false,
      });
    } else if (isSentOn && !isStarted) {
      // Above offset 0, where the header covers the list. One that has just
      // started is there by itself.
      list?.scrollToOffset({ offset: -coveredByHeader, animated: false });
    }
    // What it reported before it stood here was not listened to.
    list?.recomputeViewableItems();
  }, [
    listKey,
    isMeasured,
    destination.list,
    destination.serial,
    coveredByHeader,
  ]);

  return {
    /** Whether what the list shows is what the user went to. */
    isStanding: () => standing.current === listKey,
    onScrollBeginDrag: ({ nativeEvent }: ScrollEvent) => {
      scrolledWidth.current = nativeEvent.layoutMeasurement.width;
    },
    onScroll: ({ nativeEvent }: ScrollEvent) => {
      const { contentOffset, layoutMeasurement } = nativeEvent;
      const list = listRef.current;
      const rowHeight = list?.getLayout(0)?.height;
      if (layoutMeasurement.width !== scrolledWidth.current || !rowHeight)
        return;
      const top =
        contentOffset.y + coveredByHeader - (list?.getFirstItemOffset() ?? 0);
      const row = Math.max(0, Math.ceil((top - rowGap) / rowHeight));
      const first = row * columns;
      // Any place of the row will do. The one it was sent to is kept, or the
      // list would creep up with every rotation.
      const { place } = head.current;
      if (place < first || place >= first + columns)
        head.current = { ...head.current, place: first };
    },
    /** A tap on the status bar, which is no drag. */
    onScrollToTop: () => {
      head.current = { ...head.current, place: 0 };
    },
  };
};
