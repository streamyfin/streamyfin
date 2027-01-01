/**
 * How many times a failed query is tried again before it settles as an error
 * and reaches utils/reportDataError. React Query's own default, kept: with
 * its default delay the attempts come 1, 2 and 4 seconds apart.
 * utils/queryRetry.ts says which failures are not tried again at all.
 */
export const MAX_QUERY_RETRIES = 3;

/**
 * How long a TV page left open waits before it asks again for a read that
 * settled as an error and that one of its rows cannot open without.
 */
export const UNANSWERED_READ_RETRY_MS = 15_000;

/** Fallback refresh for visible TV content; playback events refresh it sooner. */
export const TV_CONTENT_REFRESH_MS = 60_000;

/** How long the server's list of languages is kept: it changes with the server's version. */
export const CULTURES_STALE_MS = 12 * 60 * 60_000;
