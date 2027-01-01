import { Platform } from "react-native";

/**
 * Whether the page is drawn up under its header. On Apple TV too, which has
 * one and never shows it; Android TV has none.
 */
export const HEADER_TRANSPARENT = Platform.OS === "ios" || !Platform.isTV;

/**
 * The row with Android's buttons, below the status bar, in layout points:
 * Material's. plugins/withAndroidHeaderHeight.ts gives the Toolbar the same.
 */
export const HEADER_ROW_HEIGHT = 64;

/**
 * The fill behind each header button on Android, in layout points: Material's
 * narrow icon button, and the round one for what goes back or leads.
 */
export const HEADER_FILL = {
  height: 40,
  width: 32,
  leadingWidth: 40,
  /** Leaves each narrow button a touch target of 48. */
  gap: 16,
  /** At each end of a button with a word in it. */
  textInset: 12,
  /** From the leading button to the title. */
  titleGap: 12,
} as const;

/** What a header button can be pressed on at least, in layout points: Material's. */
export const HEADER_TOUCH_TARGET = 48;

/** The ripple of a pressed header button: Material's pressed state, white on dark. */
export const HEADER_RIPPLE_ALPHA = 0.16;

/**
 * Android's search field fills a window narrower than this, in layout points. In
 * a wider one it takes half the row, and at least `min`.
 */
export const HEADER_SEARCH_WIDTH = {
  fillsBelow: 600,
  share: "50%",
  min: 312,
} as const;

/** How far an Android page scrolls, in layout points, before its title goes. */
export const HEADER_TITLE_SCROLL = 8;

/** How long the title takes to go and to come back. */
export const HEADER_TITLE_FADE_MS = 150;

/** How far below the clock the shade behind it reaches, in layout points. */
export const HEADER_SHADE_TAIL = 24;
