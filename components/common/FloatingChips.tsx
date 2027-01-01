import { BlurTargetView, type BlurViewProps } from "expo-blur";
import {
  type ComponentProps,
  type ComponentRef,
  type ReactElement,
  type ReactNode,
  useRef,
} from "react";
import { Platform, StyleSheet } from "react-native";
import { View } from "react-native-css/components";
import { ChipRow } from "@/components/common/ChipRow";
import { useChipTabsInset } from "@/hooks/useChipTabsInset";

type BlurTarget = BlurViewProps["blurTarget"];

/** Android can blur what is behind a view since 12. On iOS the chips are glass. */
const BLURS_PAGE =
  Platform.OS === "android" && !Platform.isTV && Platform.Version >= 31;

interface Props {
  /** The `FloatingChipRow`, given what it has to blur. */
  row: (blurTarget: BlurTarget) => ReactElement | null;
  /** The page, which starts its content below the row: `useChipTabsInset`. */
  children: ReactNode;
}

/**
 * A page that scrolls behind a row of chips.
 *
 * The row stands after the page, never in it: Android cannot blur a view that
 * holds the blurred one, and iOS blurs under the header the first scroll view
 * it finds, which has to be the page's.
 */
export const FloatingChips: React.FC<Props> = ({ row, children }) => {
  const page = useRef<ComponentRef<typeof View> | null>(null);

  return (
    <View style={styles.fill}>
      {BLURS_PAGE ? (
        <BlurTargetView ref={page} style={styles.fill}>
          <View className='flex-1 bg-black'>{children}</View>
        </BlurTargetView>
      ) : (
        // No background here: React Native draws it as an empty view before the
        // page's list, and react-native-screens then misses that list.
        children
      )}
      {row(BLURS_PAGE ? page : undefined)}
    </View>
  );
};

/** The row itself, below the header. */
export const FloatingChipRow = <Key extends string>(
  props: Omit<ComponentProps<typeof ChipRow<Key>>, "floating">,
) => {
  const { top } = useChipTabsInset();
  return (
    <View pointerEvents='box-none' style={[styles.row, { paddingTop: top }]}>
      <ChipRow floating {...props} />
    </View>
  );
};

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { position: "absolute", top: 0, left: 0, right: 0 },
});
