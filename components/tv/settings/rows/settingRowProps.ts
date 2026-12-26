import { hintOf, type RowLook } from "@/components/settings/rows/look";
import type { TVRowProps } from "./TVRow";

/** What a row takes from its page. */
export interface TVRowPlacement {
  /** What its group says of all its rows. */
  readonly about?: string;
  /** Takes the focus as the page opens; one row of a page. */
  readonly preferred?: boolean;
}

/**
 * What every row of a setting is drawn with, from what the row model says. A
 * row that cannot change says why, and not what the remote would do.
 */
export const settingRowProps = (
  look: RowLook,
  { about, preferred }: TVRowPlacement,
  hint: string,
  tip?: string,
): Pick<
  TVRowProps,
  | "rowTestID"
  | "testID"
  | "title"
  | "panel"
  | "accessibilityHint"
  | "locked"
  | "dimmed"
  | "changed"
  | "preferred"
> => ({
  rowTestID: look.rowTestID,
  testID: look.testID,
  title: look.title,
  panel: {
    title: look.title,
    description: look.description,
    notice: look.notice,
    about,
    hint: look.canOpen ? hint : undefined,
    tip: look.canOpen ? tip : undefined,
  },
  accessibilityHint: hintOf(look),
  locked: look.notice?.locked,
  dimmed: look.dimmed,
  changed: look.changed,
  preferred,
});
