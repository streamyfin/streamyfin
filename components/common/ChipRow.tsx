import { BlurView, type BlurViewProps } from "expo-blur";
import { useCallback, useEffect, useRef } from "react";
import {
  type LayoutChangeEvent,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import { GlassSurface } from "@/components/common/GlassSurface";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { sideInsetPadding } from "@/utils/sideInsetPadding";

export const CHIP_HEIGHT = 34;
export const CHIP_GAP = 8;
export const CHIP_PADDING_HORIZONTAL = 16;
/** The row with the space above and below its chips. */
export const CHIP_ROW_HEIGHT = CHIP_HEIGHT + CHIP_GAP * 2;
const ROW_PADDING_HORIZONTAL = 16;
/** Brings a chip's touch area to the 44 points a finger needs. */
const CHIP_HIT_SLOP = { top: 5, bottom: 5 };
const HAS_GLASS = Platform.OS === "ios" && !Platform.isTV;
const BLUR_INTENSITY = 40;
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
  /** The page scrolls behind the row: its chips are glass on an iPhone. */
  floating?: boolean;
  /** What scrolls behind a floating row, for Android to blur. */
  blurTarget?: BlurViewProps["blurTarget"];
}

interface ChipButtonProps {
  label: string;
  selected: boolean;
  floating: boolean;
  blurTarget?: BlurViewProps["blurTarget"];
  onPress: () => void;
  onLayout: (event: LayoutChangeEvent) => void;
}

const ChipButton: React.FC<ChipButtonProps> = ({
  label,
  selected,
  floating,
  blurTarget,
  ...props
}) => {
  const text = (
    <Text className={`text-sm font-semibold ${selected ? "text-white" : ""}`}>
      {label}
    </Text>
  );

  // Glass answers a press by itself, and loses its effect when it is faded.
  if (floating && HAS_GLASS) {
    return (
      <Pressable
        accessibilityRole='tab'
        accessibilityState={{ selected }}
        hitSlop={CHIP_HIT_SLOP}
        {...props}
      >
        <GlassSurface
          isInteractive
          tintColor={selected ? Colors.primary : undefined}
          style={[styles.chip, styles.glass]}
        >
          {text}
        </GlassSurface>
      </Pressable>
    );
  }

  const isBlurred = floating && !!blurTarget;
  // Floating, it is lighter than the tiles that pass behind it.
  const unselected = isBlurred
    ? "bg-foreground-disabled/50"
    : floating
      ? "bg-surface-high"
      : "bg-surface-raised";
  const color = selected ? "bg-primary" : unselected;

  return (
    <TouchableOpacity
      accessibilityRole='tab'
      accessibilityState={{ selected }}
      hitSlop={CHIP_HIT_SLOP}
      {...props}
      style={styles.chip}
      className={`rounded-full overflow-hidden ${isBlurred ? "" : color}`}
    >
      {/* Under the selected chip too: a new blur is empty for its first frame. */}
      {isBlurred && (
        <>
          <BlurView
            blurTarget={blurTarget}
            blurMethod='dimezisBlurViewSdk31Plus'
            intensity={BLUR_INTENSITY}
            tint='dark'
            style={StyleSheet.absoluteFill}
          />
          <View style={StyleSheet.absoluteFill} className={color} />
        </>
      )}
      {floating && !selected && (
        <View
          style={StyleSheet.absoluteFill}
          className='rounded-full border border-white/20'
        />
      )}
      {text}
    </TouchableOpacity>
  );
};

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
  floating = false,
  blurTarget,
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
      {chips.map(({ key, label }) => (
        <ChipButton
          key={key}
          label={label}
          selected={key === selectedKey}
          floating={floating}
          blurTarget={blurTarget}
          onPress={() => onSelect(key)}
          onLayout={({ nativeEvent }) => {
            chipLayouts.current.set(key, nativeEvent.layout);
            // Opened on a chip further along, the row starts there.
            if (key === selectedKey) showSelected(false);
          }}
        />
      ))}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  chip: {
    height: CHIP_HEIGHT,
    paddingHorizontal: CHIP_PADDING_HORIZONTAL,
    justifyContent: "center",
  },
  glass: { borderRadius: CHIP_HEIGHT / 2 },
});
