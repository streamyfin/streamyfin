/** What a Jellyfin server calls itself in its public system info. */
export const JELLYFIN_PRODUCT_NAME = "Jellyfin Server";

/** The header a Jellyfin server gives a message sent without one, as every message from its dashboard is. */
export const DEFAULT_MESSAGE_HEADER = "Message from Server";

/**
 * The `Authorization` a player sends with a stream, on purpose with no token
 * in it: the stream's address holds the key, and the server reads it there
 * when this one is empty. Do not drop the header. Cloudflare caches an HLS
 * piece in .mp4, its 404 included, unless the request carries one.
 */
export const STREAM_AUTHORIZATION = 'MediaBrowser Token=""';

/** Jellyfin positions and durations are in ticks of 100 ns. */
export const JELLYFIN_TICKS_PER_SECOND = 10_000_000;
export const JELLYFIN_TICKS_PER_MS = 10_000;

/** The shortest segment of a video the server converts. A fractional frame rate makes it a little longer. */
export const TRANSCODE_SEGMENT_SECONDS = 3;
/** The segment length the server aims for when it copies the video. */
export const COPIED_SEGMENT_SECONDS = 6;

// A GUID written with its dashes, which the bracketed forms wrap.
const DASHED_GUID =
  "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/**
 * The two ways the server writes an item id: the 32 hex digits it sends every
 * id as, or the same GUID with its dashes. The app's request paths carry ids
 * written this way. A pattern source to match without case, grouped so that a
 * caller can anchor it or add its own alternatives by concatenation.
 */
export const JELLYFIN_ID_PATTERN = `(?:[0-9a-f]{32}|${DASHED_GUID})`;

/**
 * The forms the server reads an id parameter in, in a path or a query.
 * Jellyfin binds one the way .NET's Guid.TryParse reads a GUID: besides the
 * two above, it takes the dashed form in braces or in parentheses, and it
 * ignores whitespace around any of them, which the caller trims before
 * matching. A value that does not read as a GUID gets a 400 before anything
 * is looked up. TryParse also reads a hex literal form, {0x...,{0x...}}, that
 * nothing writes an id in, and this pattern leaves it out. Grouped, like
 * JELLYFIN_ID_PATTERN.
 */
export const JELLYFIN_ID_PARAMETER_PATTERN = `(?:${JELLYFIN_ID_PATTERN}|\\{${DASHED_GUID}\\}|\\(${DASHED_GUID}\\))`;

/**
 * How long the public server info (version, id) is trusted before it is asked
 * for again. A server changes version a few times a year, and this bounds how
 * long a feature gated on the version lags behind an upgrade.
 */
export const SERVER_INFO_STALE_TIME_MS = 12 * 60 * 60 * 1000;

/**
 * How long a sign-out lets the server take to end the session it leaves. The
 * sign-out does not wait for it; this only bounds a request a server that
 * went away would otherwise leave open.
 */
export const SIGN_OUT_SESSION_END_TIMEOUT_MS = 15_000;

/**
 * How long a sign-in, or the move of a saved server to another address, waits
 * for the removal of a saved account, and an operation on a Seerr password for
 * the one before it. The keychain answers well within it; one that never does
 * must not keep anyone out.
 */
export const ACCOUNT_REMOVAL_WAIT_MS = 10_000;

/**
 * How long a change of the user's profile waits for a read of that profile
 * before it goes out over the one already known. Past it, a server that never
 * answers would hold the change back for good.
 */
export const PROFILE_READ_WAIT_MS = 5_000;
