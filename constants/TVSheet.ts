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

/** An option sheet's cards, before scaling, when the caller asks for no other size. */
export const TV_OPTION_CARD_SIZE = { cardWidth: 160, cardHeight: 75 } as const;

/**
 * The quality sheets' cards: "Force original (no transcoding)" is cut short
 * on the usual one, and at this width the nine qualities still fit the screen.
 */
export const TV_QUALITY_CARD_SIZE = {
  cardWidth: 190,
  cardHeight: 100,
} as const;
