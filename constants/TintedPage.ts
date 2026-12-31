/** The picture's height on a movie, an episode and a series alike, in layout points. */
export const TINTED_HEADER_HEIGHT = 390;

/**
 * On an iPad the picture grows with the page, or a wide one would show a strip
 * of it: this share of the page's width, as long as the title and Play still
 * have the rest of its height.
 */
export const TINTED_HEADER_WIDTH_RATIO = 0.5;
export const TINTED_HEADER_MAX_HEIGHT_RATIO = 0.55;

/** How far the page's content goes up over the picture, in layout points. */
export const PICTURE_OVERLAP = 50;

/**
 * The room for the title above Play, in layout points: a name, the series and
 * the facts. A taller title grows up into the picture, so Play has the same
 * place on every page.
 */
export const TITLE_BLOCK_HEIGHT = 84;

/** The picture's height on a phone on its side, so the title still shows, in layout points. */
export const LANDSCAPE_HEADER_HEIGHT = 230;

/** A page lower than this is a phone on its side, in layout points. */
export const LOW_PAGE_HEIGHT = 500;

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

/** WCAG contrast with the page's color from which a pixel of a logo counts as readable. */
export const LOGO_MIN_CONTRAST = 2;

/**
 * The share of a logo that has to be readable, or the name is written instead.
 * A logo with a dark outline and a light middle keeps well above it.
 */
export const LOGO_MIN_READABLE_SHARE = 0.25;

/** Physical pixels of the logo its colors are read from: about 5 kB. */
export const LOGO_SAMPLE_WIDTH = 100;

/** How long the title waits to know whether the logo reads, before it shows it anyway. */
export const LOGO_WAIT_MS = 1000;

/**
 * Behind the header's buttons on Android, where the picture goes up under
 * them: white icons on a white picture were not to be seen. iOS has its glass.
 * Blurred this dark, a white picture leaves them 3 to 1. In layout points.
 */
export const HEADER_BACKING = {
  height: 40,
  padding: 4,
  blurIntensity: 60,
  shade: "rgba(0, 0, 0, 0.08)",
} as const;

/** How long that backing takes to go as the header turns black, and to come back. */
export const HEADER_BACKING_FADE_MS = 150;

/** Physical pixels of the picture that what is behind the clock is read from. */
export const CLOCK_SAMPLE_WIDTH = 100;

/** The width at each end of the status bar that has something in it, in layout points. */
export const CLOCK_WIDTH = 72;

/** The luminance above which white is less than 3 to 1, and black is better. */
export const CLOCK_LIGHT_LUMINANCE = 0.3;
