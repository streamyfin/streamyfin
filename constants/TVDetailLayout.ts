// A TV detail page (an item, a series, a Seerr title): the poster beside the
// header takes this share of the window's width, the overview at most this
// share, and the header at least this share of the height. The loading skeleton
// reads the same values, so the page does not shift once it loads.
export const TV_DETAIL_POSTER_WIDTH_RATIO = 0.22;
export const TV_DETAIL_OVERVIEW_MAX_WIDTH_RATIO = 0.45;
export const TV_DETAIL_HEADER_MIN_HEIGHT_RATIO = 0.45;

// An episode's page has a 16:9 still in place of the poster, this share of the
// window's width.
export const TV_DETAIL_EPISODE_WIDTH_RATIO = 0.35;

// Maximum share of the window occupied by the full overview dialog.
export const TV_OVERVIEW_MODAL_WIDTH_RATIO = 0.5;
export const TV_OVERVIEW_MODAL_MAX_HEIGHT_RATIO = 0.8;

// Height of the box a detail page draws the title's logo in, at 1080p.
export const TV_DETAIL_LOGO_HEIGHT = 150;
