import type { RowNotice } from "@/components/settings/rows/RowFrame";
import { TVRow, type TVRowProps } from "./TVRow";

/** A row that does something at once: measure, clear the cache, sign out. */
export const TVActionRow = ({
  id,
  busy = false,
  closed,
  panel,
  onPress,
  ...row
}: Omit<
  TVRowProps,
  "testID" | "rowTestID" | "accessory" | "dimmed" | "locked"
> & {
  readonly id: string;
  /** Under way: dimmed, and a press does nothing. It keeps the focus. */
  readonly busy?: boolean;
  /** Why a press does nothing for now, said on the left: a lock, or nothing to act on. */
  readonly closed?: RowNotice;
}) => (
  <TVRow
    {...row}
    rowTestID={`setting-row-${id}`}
    testID={`setting-${id}`}
    accessibilityRole='button'
    accessibilityHint={closed?.text}
    panel={{ ...panel, notice: closed ?? panel.notice }}
    locked={closed?.locked}
    dimmed={busy || closed !== undefined}
    onPress={() => {
      if (!busy && !closed) onPress();
    }}
  />
);
