import { TVRow, type TVRowProps } from "./TVRow";

/** A row that does something at once: measure, clear the cache, sign out. */
export const TVActionRow = ({
  id,
  busy = false,
  onPress,
  ...row
}: Omit<TVRowProps, "testID" | "rowTestID" | "accessory" | "dimmed"> & {
  readonly id: string;
  /** Under way: dimmed, and a press does nothing. It keeps the focus. */
  readonly busy?: boolean;
}) => (
  <TVRow
    {...row}
    rowTestID={`setting-row-${id}`}
    testID={`setting-${id}`}
    accessibilityRole='button'
    dimmed={busy}
    onPress={() => {
      if (!busy) onPress();
    }}
  />
);
