import {
  FlashList,
  type FlashListProps,
  type FlashListRef,
} from "@shopify/flash-list";
import { type RefObject, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { Text } from "@/components/common/Text";
import { AlphabetRail } from "@/components/library/AlphabetRail";
import { OUTGOING_LIST_OPACITY } from "@/constants/Values";
import { useChipTabsInset } from "@/hooks/useChipTabsInset";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";

/** Extra space right of rows that end in a button, which else touch the letters. */
export const LETTERS_GAP = 10;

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

type Props<T> = Omit<FlashListProps<T>, "style"> & {
  /** The letters down the side. Left out where the list is not by name. */
  letters?: MusicLetters;
  ref?: RefObject<FlashListRef<T> | null>;
  /**
   * Space above the list's content: the chips that float over it, and Android's
   * header. iOS adds its own.
   */
  topInset?: number;
};

/** A music list, with the letters to jump to beside it when it is by name. */
export const MusicLetterList = <T,>({
  letters,
  ref,
  topInset = 0,
  maintainVisibleContentPosition,
  ...props
}: Props<T>) => {
  const insets = useSafeAreaInsets();
  const headerBottom = useChipTabsInset().top;
  const headerInset = Platform.OS === "ios" ? headerBottom : 0;
  const { t } = useTranslation();
  const ownRef = useRef<FlashListRef<T>>(null);
  const listRef = ref ?? ownRef;

  const resultKey = letters?.resultKey ?? null;
  const shownKey = useRef(resultKey);
  useLayoutEffect(() => {
    if (resultKey === null || resultKey === shownKey.current) return;
    const isFirst = shownKey.current === null;
    shownKey.current = resultKey;
    // The letters can come after the list, which then stays where it is.
    if (isFirst) return;
    // iOS insets the list under its transparent header, so its top is above 0.
    listRef.current?.scrollToOffset({ offset: -headerInset, animated: false });
  }, [resultKey, listRef, headerInset]);

  return (
    <>
      <FlashList
        ListEmptyComponent={
          // Nothing at the letter, nor after it.
          letters?.active ? (
            <Text className='text-neutral-500 text-center mt-10'>
              {t("library.no_results")}
            </Text>
          ) : undefined
        }
        {...props}
        ref={listRef}
        // Without it React Native stops a scroll at 0, behind the header.
        scrollToOverflowEnabled
        // FlashList holds the row at the top in place when the data changes,
        // and would follow it into the rows at another letter.
        maintainVisibleContentPosition={
          letters?.active ? { disabled: true } : maintainVisibleContentPosition
        }
        // It would run through the letters.
        showsVerticalScrollIndicator={!letters}
        style={{ opacity: letters?.isLanding ? OUTGOING_LIST_OPACITY : 1 }}
      />
      {letters && (
        <AlphabetRail
          active={letters.active}
          onSelect={letters.onSelect}
          style={{
            top: headerInset + topInset,
            // iOS draws its tab bar over the page, Android ends the page at it.
            bottom: Platform.OS === "ios" ? insets.bottom : 0,
            right: insets.right,
          }}
        />
      )}
    </>
  );
};
