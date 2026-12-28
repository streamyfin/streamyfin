import { useCallback, useEffect, useRef } from "react";
import {
  ScrollView,
  type ScrollViewInstance,
  TouchableOpacity,
} from "react-native";
import { Text } from "@/components/common/Text";
import { sideInsetPadding } from "@/utils/sideInsetPadding";

const CHIP_HEIGHT = 34;
const CHIP_GAP = 8;
/** The row with the space above and below its chips. */
export const CHIP_ROW_HEIGHT = CHIP_HEIGHT + CHIP_GAP * 2;
const ROW_PADDING_HORIZONTAL = 16;
/** Brings a chip's touch area to the 44 points a finger needs. */
const CHIP_HIT_SLOP = { top: 5, bottom: 5 };
const NO_INSETS = { left: 0, right: 0 };

interface Chip<Key extends string> {
  key: Key;
  label: string;
}

interface Props<Key extends string> {
  chips: Chip<Key>[];
  selectedKey: Key;
  onSelect: (key: Key) => void;
  /** The safe area beside the row. The chips scroll under it, and rest clear of it. */
  insets?: { left: number; right: number };
}

/**
 * A row of chips with one of them selected, which switches what the page below
 * shows. It scrolls when the chips are wider than the page, and follows a
 * selection made elsewhere, like a swipe between the pages.
 */
export const ChipRow = <Key extends string>({
  chips,
  selectedKey,
  onSelect,
  insets = NO_INSETS,
}: Props<Key>) => {
  const scrollRef = useRef<ScrollViewInstance>(null);
  const rowWidth = useRef(0);
  const chipLayouts = useRef(new Map<string, { x: number; width: number }>());

  // Centred, so the chips on both sides show that there is more to pick.
  const showSelected = useCallback(
    (animated: boolean) => {
      const chip = chipLayouts.current.get(selectedKey);
      if (!chip || !rowWidth.current) return;
      const x = chip.x + chip.width / 2 - rowWidth.current / 2;
      scrollRef.current?.scrollTo({ x: Math.max(0, x), animated });
    },
    [selectedKey],
  );

  useEffect(() => showSelected(true), [showSelected]);

  return (
    <ScrollView
      ref={scrollRef}
      horizontal
      showsHorizontalScrollIndicator={false}
      // A tap on the iPhone's status bar is for the page's list. With two
      // scroll views that listen, neither scrolls.
      scrollsToTop={false}
      // The first tap picks a chip while a search field has the keyboard open.
      keyboardShouldPersistTaps='handled'
      accessibilityRole='tablist'
      onLayout={({ nativeEvent }) => {
        rowWidth.current = nativeEvent.layout.width;
        showSelected(false);
      }}
      // In a column a ScrollView takes all the height it is given.
      style={{ flexGrow: 0 }}
      contentContainerStyle={{
        gap: CHIP_GAP,
        paddingVertical: CHIP_GAP,
        ...sideInsetPadding({
          left: ROW_PADDING_HORIZONTAL + insets.left,
          right: ROW_PADDING_HORIZONTAL + insets.right,
        }),
      }}
    >
      {chips.map(({ key, label }) => {
        const selected = key === selectedKey;
        return (
          <TouchableOpacity
            key={key}
            accessibilityRole='tab'
            accessibilityState={{ selected }}
            hitSlop={CHIP_HIT_SLOP}
            onPress={() => onSelect(key)}
            onLayout={({ nativeEvent }) => {
              chipLayouts.current.set(key, nativeEvent.layout);
              // Opened on a chip further along, the row starts there.
              if (selected) showSelected(false);
            }}
            style={{ height: CHIP_HEIGHT }}
            className={`justify-center px-4 rounded-full ${
              selected ? "bg-purple-600" : "bg-neutral-800"
            }`}
          >
            <Text className='text-sm font-semibold'>{label}</Text>
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  );
};
