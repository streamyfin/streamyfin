/**
 * How often the position and the state of the Play On device come in: the interval asked of the server's Sessions
 * subscription, and the wait between two reads where that subscription does not answer (Jellyfin 10.10 ignores it for
 * an ordinary user). The server moves the position on every second itself.
 */
export const PLAY_ON_STATE_INTERVAL_MS = 1_000;

/**
 * The most time one beat of the controller counts for. A phone asleep hears nothing, and its timers stand still: what it
 * slept through says nothing of the device, so no wait below runs out on it.
 */
export const PLAY_ON_BEAT_MAX_MS = 2 * PLAY_ON_STATE_INTERVAL_MS;

/** With no Sessions frame for this long, the state is read with requests until one comes. */
export const PLAY_ON_SOCKET_QUIET_MS = 3_000;

/** How often the list of devices is read while the output sheet is open. */
export const PLAY_ON_LIST_INTERVAL_MS = 5_000;

/** The longest a request to the sessions API may take: the next one waits for it. */
export const PLAY_ON_REQUEST_TIMEOUT_MS = 10_000;

/**
 * How long a device may be missing from the server's answers before its session counts as over. A client that loses its
 * connection leaves the list at once and comes back when it reconnects: this app does after 10 s, a web page reloaded
 * within a few.
 */
export const PLAY_ON_GONE_MS = 15_000;

/** Reads failing for this long say that what the device plays is no longer known; one alone says nothing. */
export const PLAY_ON_UNREAD_MS = 5_000;

/**
 * A device that says it plays checks in with the server every few seconds, 10 at the most among Jellyfin's own clients.
 * The server moves its position on without it, so only a check-in that stands still tells that it hangs: four missed,
 * so that a slow one does not count.
 */
export const PLAY_ON_HANG_MS = 45_000;

/**
 * A device that gives an item up for another one plays nothing for a moment: how long that lasts before it counts as
 * stopped, or as ended when nothing of ours comes after the item. At the end of an item that others follow, or may
 * follow, it gets a receiver's time instead (RECEIVER_NEXT_ITEM_WAIT_MS).
 */
export const PLAY_ON_BETWEEN_ITEMS_MS = 5_000;

/** An item given up within this many seconds of its end was played to its end. */
export const PLAY_ON_END_MARGIN_SECONDS = 10;

/**
 * How long a pause, a volume, a mute or a stop asked from here is shown before the device confirms it. Past this, what
 * the device says counts: it did not take it.
 */
export const PLAY_ON_ECHO_WAIT_MS = 5_000;

/**
 * A sought position is shown until the device reports one this close to it, or for this long: a report from before the
 * seek would bring the bar back, and a second skip would start from there. The native engines hold it alike
 * (PlayOnEngine.kt and PlayOnEngine.swift).
 */
export const PLAY_ON_SEEK_SETTLE_SECONDS = 5;
export const PLAY_ON_SEEK_HOLD_MS = 8_000;

/** A press the server refused is said once in this time: a pad's keys come one after the other. */
export const PLAY_ON_REFUSED_QUIET_MS = 5_000;

/**
 * How long a play waits for the device to show the item. The server accepts a play the device never acts on (its login
 * page is open, it hangs), so this is the only sign of one. Under the 30 s native leaves for the answer, by more than
 * the interval at which it is checked.
 */
export const PLAY_ON_LOAD_TIMEOUT_MS = 28_000;

/**
 * Most items one play sends: their ids go in the address of the request, 41 characters each, and servers and proxies
 * take 8 KB of it by default.
 */
export const PLAY_ON_MAX_QUEUE_ITEMS = 100;

/** How long a message sent from the remote stays on the device's screen. */
export const PLAY_ON_MESSAGE_MS = 8_000;

/** Edits of the music queue made within this time go to the device as one: each replaces its queue. */
export const PLAY_ON_QUEUE_EDIT_WAIT_MS = 1_000;

/** How long a remote asked for on a device just chosen waits for it to say what it plays. */
export const PLAY_ON_OPEN_WAIT_MS = 10_000;
