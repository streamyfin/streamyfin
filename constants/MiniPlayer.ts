/** The mini player: the bar docked at the bottom of each tab. Layout points. */

/** The progress line along the bar's top edge. */
export const MINI_PLAYER_PROGRESS_HEIGHT = 3;
/** The row under it: artwork, title, buttons. */
export const MINI_PLAYER_ROW_HEIGHT = 64;
export const MINI_PLAYER_HEIGHT =
  MINI_PLAYER_PROGRESS_HEIGHT + MINI_PLAYER_ROW_HEIGHT;

/**
 * An iPad has its tabs at the top, so nothing holds the bar at the bottom: it
 * floats there, centered, no wider than a hand reaches across.
 */
export const MINI_PLAYER_PAD_WIDTH = 560;
export const MINI_PLAYER_PAD_BOTTOM = 28;
export const MINI_PLAYER_PAD_RADIUS = 16;
/** What a window narrower than the bar keeps on each side of it. */
export const MINI_PLAYER_PAD_SIDE_MARGIN = 16;

/** The artwork's side, which the image request is sized from too. */
export const MINI_PLAYER_ARTWORK_SIZE = 32;
