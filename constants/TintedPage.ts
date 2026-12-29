/** The picture's height on a movie, an episode and a series alike, in layout points. */
export const TINTED_HEADER_HEIGHT = 390;

/**
 * The room for the title above Play, in layout points: a name, the series and
 * the facts. A taller title grows up into the picture, so Play has the same
 * place on every page.
 */
export const TITLE_BLOCK_HEIGHT = 84;

/** The picture's height where the screen lies on its side, so the title still shows, in layout points. */
export const LANDSCAPE_HEADER_HEIGHT = 230;

/**
 * The row of Play and its round buttons, on music pages too. A style, not a
 * class: NativeWind makes `gap-*` of margins, and undoes `mt-*`.
 */
export const PLAY_ROW = { gap: 14, marginTop: 16 };

/** CIELAB lightness (L*) of Play on a page colored by its picture: black text reads on it. */
export const TINTED_BUTTON_TONE = 92;

/** Most CIELAB chroma of that button, so a strong color stays a tint. */
export const TINTED_BUTTON_MAX_CHROMA = 24;

/** The round buttons beside Play, over the page's color. */
export const TINTED_ROUND_BUTTON_SIZE = 48;
export const TINTED_ROUND_BUTTON_COLOR = "rgba(255, 255, 255, 0.15)";
