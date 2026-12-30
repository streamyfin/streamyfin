import { Ionicons } from "@expo/vector-icons";
import { Colors } from "@/constants/Colors";

const SIZE = 18;

/**
 * Each chevron with the blank its glyph has on the right, in points at SIZE,
 * as measured in Ionicons.ttf. Without taking it back the chevron stops short
 * of the row's margin, where a switch or a value above it ends.
 */
const CHEVRONS = {
  /** Opens another screen. */
  forward: { name: "chevron-forward", blank: 5.6 },
  /** Opens a menu. */
  expand: { name: "chevron-expand-sharp", blank: 3.6 },
} as const;

/** The grey chevron at the right end of a list or settings row. */
export const RowChevron = ({
  kind = "forward",
}: {
  readonly kind?: keyof typeof CHEVRONS;
}) => {
  const { name, blank } = CHEVRONS[kind];
  return (
    <Ionicons
      name={name}
      size={SIZE}
      color={Colors.foregroundDisabled}
      style={{ marginRight: -blank }}
    />
  );
};
