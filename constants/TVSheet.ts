/**
 * How a TV sheet (the option, subtitle, season and user switch sheets) comes
 * in: the backdrop fades and the sheet slides up, its cards mount once it has
 * laid out, and focus moves to the current card once they exist.
 */
export const TVSheetTiming = {
  /** Fade of the dimmed backdrop. */
  fadeInMs: 250,
  /** Slide of the sheet from below. */
  slideInMs: 300,
  /** Delay before the cards mount, so the sheet has laid out. */
  contentDelayMs: 100,
  /** Delay before focus moves to the current card, so the cards exist. */
  focusDelayMs: 50,
  /** Delay before a tab's content mounts, on opening and after a tab switch. */
  tabContentDelayMs: 50,
} as const;

/**
 * How long Android TV waits, once JS navigation refocuses the screen below,
 * before handing the focus back to the control that opened a modal route. It
 * allows for the native stack's 150 ms fade, during which a request is refused.
 */
export const ANDROID_FOCUS_RESTORE_DELAY_MS = 300;
