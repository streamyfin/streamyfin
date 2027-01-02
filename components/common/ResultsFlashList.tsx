import {
  FlashList,
  type FlashListProps,
  type FlashListRef,
} from "@shopify/flash-list";
import { useHeaderHeight } from "expo-router/react-navigation";
import { type RefObject, useLayoutEffect, useRef } from "react";
import { Platform } from "react-native";

type Props<T> = Omit<
  FlashListProps<T>,
  "maintainVisibleContentPosition" | "scrollToOverflowEnabled"
> & {
  /**
   * Names the results in `data`. Null while `data` still holds the results
   * being left, or none yet: the list waits for the new ones before it moves.
   */
  resultKey: string | null;
  /** The results open further down, where the caller sends the list. */
  opensFurtherDown?: boolean;
  ref?: RefObject<FlashListRef<T> | null>;
};

/**
 * A full-screen list whose filters, sort or tabs sit in its own header. Other
 * results show from the top, and the list stays mounted for it: a `key` on it
 * would build the header again, and its chip row would lose its place.
 */
export const ResultsFlashList = <T,>({
  resultKey,
  opensFurtherDown = false,
  ref,
  ...props
}: Props<T>) => {
  const ownRef = useRef<FlashListRef<T>>(null);
  const listRef = ref ?? ownRef;
  const headerHeight = useHeaderHeight();
  // Starts as the list's first key, which can come after it. iOS places a new
  // list under the header by itself, once it has insets.
  const shownKey = useRef(resultKey);

  useLayoutEffect(() => {
    if (resultKey === null || resultKey === shownKey.current) return;
    const isFirst = shownKey.current === null;
    shownKey.current = resultKey;
    if (isFirst || opensFurtherDown) return;
    listRef.current?.scrollToOffset({
      // The iOS header is transparent and the system insets the list under it,
      // so its top is above 0. Android lays the list out below its header.
      offset: Platform.OS === "ios" ? -headerHeight : 0,
      animated: false,
    });
  }, [resultKey, headerHeight, opensFurtherDown, listRef]);

  return (
    <FlashList
      {...props}
      ref={listRef}
      // Without it React Native stops a scroll at 0, behind the header.
      scrollToOverflowEnabled
      // FlashList holds the item at the top in place when the data changes,
      // and would follow it into the new results.
      maintainVisibleContentPosition={{ disabled: true }}
    />
  );
};
