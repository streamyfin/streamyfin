import type { ViewStyle } from "react-native";
import type { RowNotice } from "./RowFrame";

/** What every setting row draws besides its control, read from the row model. */
export interface RowLook {
  /** On the row's outer view: `setting-row-<key>`. */
  readonly rowTestID: string;
  /** On its control: `setting-<key>`. */
  readonly testID: string;
  readonly title: string;
  readonly description?: string;
  readonly notice?: RowNotice;
  /** Greyed out: locked, or waiting on another setting. */
  readonly dimmed: boolean;
  /** No menu, picker or keyboard opens without it. */
  readonly canOpen: boolean;
  /** The user set it: a reset brings it back. The TV's row draws its dot from it. */
  readonly changed?: boolean;
}

/** What a screen reader says after the title: why it is greyed, or what it does. */
export const hintOf = (look: RowLook): string | undefined =>
  look.notice?.text ?? look.description;

/**
 * A value and its chevron, side by side. Yoga sizes such a row to its content,
 * past the space it is given: without the bound, a value that wraps takes all
 * of it and pushes the chevron over the card's edge. The gap is small because
 * the chevron's glyph has its own blank sides.
 */
export const VALUE_AND_CHEVRON: ViewStyle = {
  flexDirection: "row",
  alignItems: "center",
  gap: 2,
  maxWidth: "100%",
};
