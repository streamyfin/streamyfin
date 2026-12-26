import { Ionicons } from "@expo/vector-icons";
import { Text } from "@/components/common/Text";
import { TVRow, type TVRowProps } from "./TVRow";

/** A row that opens a screen, with what it holds in a word when there is one. */
export const TVLinkRow = ({
  id,
  value,
  ...row
}: Omit<TVRowProps, "testID" | "rowTestID" | "accessory"> & {
  readonly id: string;
}) => (
  <TVRow
    {...row}
    rowTestID={`setting-row-${id}`}
    testID={`setting-${id}`}
    value={value}
    accessibilityRole='button'
    accessory={(ink) => (
      <>
        {value ? (
          <Text style={[{ flexShrink: 1, textAlign: "right" }, ink]}>
            {value}
          </Text>
        ) : null}
        <Ionicons
          name='chevron-forward'
          size={ink.fontSize}
          color={ink.color}
        />
      </>
    )}
  />
);
