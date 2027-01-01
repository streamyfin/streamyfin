import { Platform } from "react-native";

/**
 * Whether the page is drawn up under its header. On Apple TV too, which has
 * one and never shows it; Android TV has none.
 */
export const HEADER_TRANSPARENT = Platform.OS === "ios" || !Platform.isTV;

/** The row with the buttons, below the status bar: a Toolbar's, in layout points. */
export const HEADER_ROW_HEIGHT = 56;

/**
 * The fill behind each header button on Android, in layout points: Material's
 * narrow icon button, and the round one for what goes back or leads. The
 * buttons keep their distance of 40 from one to the next.
 */
export const HEADER_FILL = {
  height: 40,
  width: 32,
  leadingWidth: 40,
  gap: 8,
  /** At each end of a button with a word in it. */
  textInset: 12,
  /** From the leading button to the title. */
  titleGap: 12,
} as const;

/** How far an Android page scrolls, in layout points, before its title goes. */
export const HEADER_TITLE_SCROLL = 8;

/** How long the title takes to go and to come back. */
export const HEADER_TITLE_FADE_MS = 150;

/** How far below the clock the shade behind it reaches, in layout points. */
export const HEADER_SHADE_TAIL = 24;
