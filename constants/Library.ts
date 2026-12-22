/**
 * How many items one request reads of a list whose genres or tags must all
 * match, which the app has to check itself. Most of them are dropped, so a
 * page is far larger than what the grid shows: on 7,700 series, pages of 200
 * read the whole set five times faster than pages of 36, and still answer in
 * a quarter of a second each.
 */
export const MATCH_ALL_SCAN_PAGE_SIZE = 200;

/**
 * The most counts one list may take to tell how many items match all its
 * picks, see `itemCountTerms`. Every further pick doubles them: five genres
 * take 31. A list with more does not know its length and offers no letters.
 */
export const MATCH_ALL_MAX_COUNTS = 31;

/**
 * How long, in ms, the number of items a genre or a tag has is reused. The
 * filter sheet asks for it when a pick is ticked, ahead of the list that needs
 * it once the sheet closes.
 */
export const PICK_COUNT_STALE_TIME = 60 * 1000;
