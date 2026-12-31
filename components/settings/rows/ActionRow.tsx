import { StyleSheet } from "react-native";
import { Colors } from "@/constants/Colors";
import { RowFrame } from "./RowFrame";

/** A row that does something at once: clear a cache, sign out. */
export const ActionRow = ({
  id,
  title,
  description,
  destructive = false,
  disabled = false,
  onPress,
}: {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  /** Drawn in red: what it does cannot be taken back. */
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) => (
  <RowFrame
    testID={`setting-row-${id}`}
    pressTestID={`setting-${id}`}
    title={title}
    description={description}
    dimmed={disabled}
    onPress={onPress}
    disabled={disabled}
    accessibilityRole='button'
    accessibilityLabel={title}
    accessibilityHint={description}
    accessibilityState={{ disabled }}
    accessory={null}
    titleStyle={destructive ? styles.destructive : styles.action}
  />
);

const styles = StyleSheet.create({
  action: { color: Colors.accent },
  destructive: { color: Colors.dangerLight },
});
