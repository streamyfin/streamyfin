import type { FlashListRef } from "@shopify/flash-list";
import { type RefObject, useLayoutEffect, useRef } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;

/**
 * Keeps the first row on the screen there while its list is started over, as
 * it is when the phone is turned: a list with other columns or other rows
 * cannot be the same one, see `usePlacedCards`. The same place is where a
 * letter leads. A list whose first row is at the top is there by itself, see
 * `ResultsFlashList`.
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
  isMeasured,
  destination,
  columns,
  rowGap,
  coveredTop,
}: {
  listRef: RefObject<FlashListRef<T> | null>;
  /** Whether the list knows where its rows stand: not as it starts over. */
  isMeasured: boolean;
  /** Where to go when `list` or `serial` changes: another list, or a letter. */
  destination: { list: string; serial: number; place: number };
  columns: number;
  rowGap: number;
  /** How much of the top of the list the bars over it cover. */
  coveredTop: number;
}) => {
  const head = useRef({ list: "", serial: 0, place: 0 });
  // How wide the list was as the user took hold of it, and only for as long as
  // it moves by their hand or runs on from there. A turned list reports other
  // offsets before the page knows of the rotation: with another width, and on
  // iOS once with the old one, moved by what the header loses in height.
  const scrolledWidth = useRef<number>(undefined);

  // biome-ignore lint/correctness/useExhaustiveDependencies(destination): a new object at each render, its list and serial stand for it
  // biome-ignore lint/correctness/useExhaustiveDependencies(destination.serial): stands for destination
  // biome-ignore lint/correctness/useExhaustiveDependencies(columns): a list with other columns starts over, and isMeasured tells
  // biome-ignore lint/correctness/useExhaustiveDependencies(rowGap): read as the list is sent on, a change of it alone sends nowhere
  useLayoutEffect(() => {
    const isSentOn =
      head.current.list !== destination.list ||
      head.current.serial !== destination.serial;
    if (isSentOn) head.current = destination;
    // What it reports of the way there is not where the user scrolled to.
    scrolledWidth.current = undefined;
    if (!isMeasured) return;

    const list = listRef.current;
    const { place } = head.current;
    if (place >= columns)
      void list?.scrollToIndex({
        index: place,
        viewOffset: -coveredTop - rowGap,
        animated: false,
      });
    // What it reported before it stood here was not listened to.
    list?.recomputeViewableItems();
  }, [isMeasured, destination.list, destination.serial, coveredTop, listRef]);

  const takeHold = ({ nativeEvent }: ScrollEvent) => {
    scrolledWidth.current = nativeEvent.layoutMeasurement.width;
  };
  const follow = ({ nativeEvent }: ScrollEvent) => {
    const { contentOffset, layoutMeasurement } = nativeEvent;
    const list = listRef.current;
    const rowHeight = list?.getLayout(0)?.height;
    if (layoutMeasurement.width !== scrolledWidth.current || !rowHeight) return;
    const top =
      contentOffset.y + coveredTop - (list?.getFirstItemOffset() ?? 0);
    const row = Math.max(0, Math.ceil((top - rowGap) / rowHeight));
    const first = row * columns;
    // Any place of the row will do. The one it was sent to is kept, or the
    // list would creep up with every rotation.
    const { place } = head.current;
    if (place < first || place >= first + columns)
      head.current = { ...head.current, place: first };
  };
  const letGo = (event: ScrollEvent) => {
    follow(event);
    scrolledWidth.current = undefined;
  };

  /** The list takes all of these: a scroll counts from its begin to its end. */
  return {
    onScrollBeginDrag: takeHold,
    onScroll: follow,
    onScrollEndDrag: letGo,
    onMomentumScrollBegin: takeHold,
    onMomentumScrollEnd: letGo,
    /** A tap on the status bar, which is no drag. */
    onScrollToTop: () => {
      head.current = { ...head.current, place: 0 };
    },
  };
};
