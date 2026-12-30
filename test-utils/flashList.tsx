import type { FlashListProps, FlashListRef } from "@shopify/flash-list";
import { fireEvent, screen } from "@testing-library/react-native";
import {
  type ComponentType,
  isValidElement,
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Platform, ScrollView, StyleSheet, View } from "react-native";

/** Every row of the double is this tall, and holds one item. */
export const FLASH_LIST_ROW_HEIGHT = 100;
/** Five rows fit on the screen. */
const SCREEN_HEIGHT = 5 * FLASH_LIST_ROW_HEIGHT;
const SCREEN_WIDTH = 400;

const LIST_ID = "flash-list";
const ROW_ID = "flash-list-row";

let isLoadHeld = false;
/** Lists mounted from now on wait for a test to call their `onLoad`. */
export const holdFlashListLoad = (isHeld = true) => {
  isLoadHeld = isHeld;
};

type Slot = ComponentType<any> | ReactNode;

const drawn = (slot: Slot): ReactNode => {
  if (typeof slot !== "function") return isValidElement(slot) ? slot : null;
  const Component = slot;
  return <Component />;
};

/**
 * A list with a position, for specs about where it stands. It draws the rows
 * from the one at its top on, and keeps to what the real one does:
 *
 * - `scrollToOffset` stops at 0, unless `scrollToOverflowEnabled` lets it go
 *   above, where iOS puts the top of a list under a transparent header.
 * - Unless `maintainVisibleContentPosition` is disabled, the row at the top is
 *   held there when the data changes and still has it, also once the list has
 *   been empty meanwhile. The correction comes after a scroll asked for in the
 *   commit that changed the data, so it moves the list away again.
 * - On Android a scroll runs before what was committed with it is mounted, and
 *   stops where the content ends that is there by then.
 * - `onLoad` comes once, when it has drawn its first rows: at once, or when a
 *   test calls it after `holdFlashListLoad()`.
 *
 * It does not report what is on the screen: `scrollListTo` does for it.
 */
const FlashList = <T,>({
  data,
  onLoad,
  contentContainerStyle,
  numColumns = 1,
  onScrollBeginDrag,
  onScroll,
  onScrollEndDrag,
  renderItem,
  keyExtractor,
  ListHeaderComponent,
  ListEmptyComponent,
  maintainVisibleContentPosition,
  scrollToOverflowEnabled,
  ref,
}: FlashListProps<T> & { ref?: Ref<Partial<FlashListRef<T>>> }) => {
  const rows = data ?? [];
  const [offset, setOffset] = useState(0);
  const top = Math.max(
    0,
    Math.min(rows.length - 1, Math.floor(offset / FLASH_LIST_ROW_HEIGHT)),
  );
  const held = useRef<{ key: string; index: number } | null>(null);

  const { paddingBottom = 0 } = StyleSheet.flatten(contentContainerStyle) ?? {};
  const height = rows.length * FLASH_LIST_ROW_HEIGHT + Number(paddingBottom);
  const mountedHeight = useRef(0);
  // After the effects a page scrolls in: those still find the one before.
  useEffect(() => {
    mountedHeight.current = height;
  });
  const scrollTo = (target: number) =>
    setOffset(
      Platform.OS === "android"
        ? Math.max(0, Math.min(target, mountedHeight.current - SCREEN_HEIGHT))
        : scrollToOverflowEnabled
          ? target
          : Math.max(0, target),
    );
  useImperativeHandle(ref, () => ({
    scrollToOffset: ({ offset: target }) => scrollTo(target),
    scrollToIndex: async ({ index, viewOffset = 0 }) =>
      scrollTo(index * FLASH_LIST_ROW_HEIGHT + viewOffset),
    recomputeViewableItems: () => {},
    getFirstItemOffset: () => 0,
    // The items of one row of the real list stand below each other here.
    getLayout: (index) => ({
      x: 0,
      y: index * FLASH_LIST_ROW_HEIGHT,
      width: SCREEN_WIDTH,
      height: numColumns * FLASH_LIST_ROW_HEIGHT,
    }),
  }));

  const hasRows = rows.length > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies(onLoad): told once as the rows come, not for every new callback
  useEffect(() => {
    if (hasRows && !isLoadHeld) onLoad?.({ elapsedTimeInMs: 0 });
  }, [hasRows]);

  useEffect(() => {
    if (rows.length === 0) return;
    const keyAt = (index: number) =>
      keyExtractor?.(rows[index], index) ?? String(index);
    const previous = held.current;
    const index =
      previous && !maintainVisibleContentPosition?.disabled
        ? rows.findIndex((_, i) => keyAt(i) === previous.key)
        : -1;
    if (previous && index >= 0 && index !== previous.index) {
      held.current = { key: previous.key, index };
      const moved = (index - previous.index) * FLASH_LIST_ROW_HEIGHT;
      setOffset((current) => current + moved);
      return;
    }
    held.current = { key: keyAt(top), index: top };
  });

  return (
    <ScrollView
      testID={LIST_ID}
      contentOffset={{ x: 0, y: offset }}
      onScrollBeginDrag={onScrollBeginDrag}
      onScroll={(event) => {
        setOffset(event.nativeEvent.contentOffset.y);
        onScroll?.(event);
      }}
      onScrollEndDrag={onScrollEndDrag}
    >
      {drawn(ListHeaderComponent)}
      {rows.length === 0 ? drawn(ListEmptyComponent) : null}
      {rows.slice(top).map((item, position) => (
        <View
          key={keyExtractor?.(item, top + position) ?? top + position}
          testID={ROW_ID}
        >
          {renderItem?.({ item, index: top + position, target: "Cell" })}
        </View>
      ))}
    </ScrollView>
  );
};

/** A `@shopify/flash-list` double. A spec adds it, see testing.md. */
export const flashListModule = { FlashList };

/** Where the list stands, from its first row on. */
export const flashListOffset = (): number =>
  screen.getByTestId(LIST_ID).props.contentOffset.y;

/** The row at the top of the list. */
export const flashListTopRow = () => screen.getAllByTestId(ROW_ID)[0];

const scrollEvent = (y: number) => ({
  nativeEvent: {
    contentOffset: { x: 0, y },
    layoutMeasurement: { width: SCREEN_WIDTH, height: SCREEN_HEIGHT },
  },
});

/** Has the list stand somewhere else, and say so, with no finger on it. */
export const moveFlashList = (y: number) =>
  fireEvent.scroll(screen.getByTestId(LIST_ID), scrollEvent(y));

/** Scrolls the list the way a finger does. */
export const scrollFlashList = async (y: number) => {
  const list = screen.getByTestId(LIST_ID);
  await fireEvent(list, "scrollBeginDrag", scrollEvent(flashListOffset()));
  await moveFlashList(y);
  await fireEvent(list, "scrollEndDrag", scrollEvent(y));
};
