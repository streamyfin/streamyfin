/** The narrowest column of the library grid, in points: two on an upright phone. */
const MIN_COLUMN_WIDTH = 200;

/** Columns of the library grid on a phone or a tablet, from its page's width. */
export const libraryGridColumns = (pageWidth: number): number =>
  Math.max(2, Math.floor(pageWidth / MIN_COLUMN_WIDTH));
