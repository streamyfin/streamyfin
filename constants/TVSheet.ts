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
  /**
   * Delay before a page takes the focus back from a sheet's route that closed.
   * Android TV blocks the page under the route until it has left, and drops a
   * focus request made before that.
   */
  focusReturnDelayMs: 300,
  /** Between two requests for a focus the system may not give yet. */
  focusRetryMs: 200,
  /** Delay before a tab's content mounts, on opening and after a tab switch. */
  tabContentDelayMs: 50,
} as const;
