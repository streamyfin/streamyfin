import {
  FlashList,
  type FlashListProps,
  type FlashListRef,
} from "@shopify/flash-list";
import { type RefObject, useLayoutEffect, useRef } from "react";
import { Platform } from "react-native";
import { AlphabetRail } from "@/components/library/AlphabetRail";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";

/** Extra space right of rows that end in a button, which else touch the letters. */
export const LETTERS_GAP = 10;

/** Fades the rows being left until the ones at the letter are here. */
const LANDING_OPACITY = 0.4;

export interface MusicLetters {
  /** The letter the list was last sent to, if any. */
  active: string | null;
  onSelect: (letter: string) => void;
  /**
   * Names the rows in `data`: when it changes, the list shows them from the
   * top. Null while `data` still holds the rows being left.
   */
  resultKey: string | null;
  /** The rows at the letter are on their way. */
  isLanding?: boolean;
}

type Props<T> = Omit<
  FlashListProps<T>,
  "maintainVisibleContentPosition" | "style"
> & {
  /** The letters down the side. Left out where the list is not by name. */
  letters?: MusicLetters;
  ref?: RefObject<FlashListRef<T> | null>;
  /** Space the bars that float over the top of the list take. */
  topInset?: number;
};

/** A music list, with the letters to jump to beside it when it is by name. */
export const MusicLetterList = <T,>({
  letters,
  ref,
  topInset = 0,
  ...props
}: Props<T>) => {
  const insets = useSafeAreaInsets();
  const ownRef = useRef<FlashListRef<T>>(null);
  const listRef = ref ?? ownRef;
  // The rail is there for a finger: a remote cannot focus it.
  const showsRail = !!letters && !Platform.isTV;

  const resultKey = letters?.resultKey ?? null;
  const shownKey = useRef(resultKey);
  useLayoutEffect(() => {
    if (resultKey === null || resultKey === shownKey.current) return;
    const isFirst = shownKey.current === null;
    shownKey.current = resultKey;
    // The letters can come after the list, which then stays where it is.
    if (isFirst) return;
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [resultKey, listRef]);

  return (
    <>
      <FlashList
        {...props}
        ref={listRef}
        // FlashList holds the row at the top in place when the data changes,
        // and would follow it into the rows at another letter.
        maintainVisibleContentPosition={{ disabled: true }}
        // It would run through the letters.
        showsVerticalScrollIndicator={!showsRail}
        style={{ opacity: letters?.isLanding ? LANDING_OPACITY : 1 }}
      />
      {showsRail && (
        <AlphabetRail
          active={letters.active}
          onSelect={letters.onSelect}
          style={{
            top: topInset,
            // iOS draws its tab bar over the page, Android ends the page at it.
            bottom: Platform.OS === "ios" ? insets.bottom : 0,
            right: insets.right,
          }}
        />
      )}
    </>
  );
};
