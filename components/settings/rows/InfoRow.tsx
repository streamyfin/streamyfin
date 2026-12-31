import { StyleSheet } from "react-native";
import { Colors } from "@/constants/Colors";
import { RowFrame, RowText } from "./RowFrame";

/** A row that only says something: a title, and its value on the right. */
export const InfoRow = ({
  id,
  title,
  value,
  spokenValue = value,
}: {
  readonly id: string;
  readonly title: string;
  readonly value: string;
  /** What a screen reader says for the value, when it is not its text: a mask. */
  readonly spokenValue?: string;
}) => (
  <RowFrame
    testID={`setting-row-${id}`}
    title={title}
    dimmed={false}
    accessible
    accessibilityLabel={title}
    accessibilityValue={{ text: spokenValue }}
    accessory={<RowText style={styles.value}>{value}</RowText>}
  />
);

const styles = StyleSheet.create({
  value: {
    color: Colors.foregroundMuted,
    flexShrink: 1,
    textAlign: "right",
  },
});
