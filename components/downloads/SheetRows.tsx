import type { ReactNode } from "react";
import {
  type StyleProp,
  StyleSheet,
  View,
  type ViewProps,
  type ViewStyle,
} from "react-native";
import { RowChevron } from "@/components/common/RowChevron";
import {
  type OptionGroup,
  PlatformDropdown,
} from "@/components/PlatformDropdown";
import { RowFrame, RowText } from "@/components/settings/rows/RowFrame";
import { Colors } from "@/constants/Colors";

/** Rows on one raised card, a line between two of them. */
export const SheetCard = ({
  children,
  style,
  ...props
}: ViewProps & { readonly children: ReactNode }) => (
  <View {...props} style={[styles.card, style]}>
    <View style={styles.rows}>{children}</View>
  </View>
);

/**
 * Around each row of a card. It brings the line above itself, so that a row
 * with nothing to offer takes its line along; the card hides the first one.
 */
export const SheetRow = ({
  children,
  style,
  ...props
}: ViewProps & { readonly style?: StyleProp<ViewStyle> }) => (
  <View {...props} style={[styles.row, style]}>
    {children}
  </View>
);

const ValueAndChevron = ({
  value,
  kind,
}: {
  readonly value: string;
  readonly kind: "forward" | "expand";
}) => (
  <View style={styles.accessory}>
    <RowText numberOfLines={1} style={styles.value}>
      {value}
    </RowText>
    <RowChevron kind={kind} />
  </View>
);

/** What a row is set to, and the platform's menu to change it, opened from anywhere on the row. */
export const SheetMenuRow = ({
  title,
  value,
  note,
  groups,
}: {
  readonly title: string;
  readonly value: string;
  /** What the choice leaves out, under the title. */
  readonly note?: string;
  readonly groups: OptionGroup[];
}) => (
  <SheetRow>
    <PlatformDropdown
      title={title}
      groups={groups}
      trigger={
        <RowFrame
          testID={`${title} row`}
          title={title}
          description={note}
          // A note needs the room beside a value, which is a language then.
          wideAccessory={!note}
          dimmed={false}
          accessory={<ValueAndChevron value={value} kind='expand' />}
        />
      }
      accessibilityRole='button'
      accessibilityLabel={title}
      accessibilityValue={note ? `${value}, ${note}` : value}
    />
  </SheetRow>
);

/** A row that opens another list of the sheet. */
export const SheetLinkRow = ({
  title,
  value,
  onPress,
}: {
  readonly title: string;
  readonly value: string;
  readonly onPress: () => void;
}) => (
  <SheetRow>
    <RowFrame
      testID={`${title} row`}
      title={title}
      wideAccessory
      dimmed={false}
      onPress={onPress}
      accessibilityRole='button'
      accessibilityLabel={title}
      accessibilityValue={{ text: value }}
      accessory={<ValueAndChevron value={value} kind='forward' />}
    />
  </SheetRow>
);

const styles = StyleSheet.create({
  card: {
    backgroundColor: Colors.surfaceRaised,
    borderRadius: 12,
    overflow: "hidden",
  },
  // Under the card's top edge, with the line of the first row.
  rows: { marginTop: -StyleSheet.hairlineWidth },
  row: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: Colors.outline,
  },
  accessory: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
    maxWidth: "100%",
  },
  value: {
    color: Colors.foregroundMuted,
    flexShrink: 1,
    textAlign: "right",
  },
});
