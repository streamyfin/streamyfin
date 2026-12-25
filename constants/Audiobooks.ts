import type { ItemFields } from "@jellyfin/sdk/lib/generated-client/models";

/**
 * Audiobook player policy. The player runs on the same native audio player as
 * music (react-native-track-player), see providers/AudiobookPlayerProvider.tsx.
 */

/** The skip back intervals the settings offer, in seconds. */
export const AUDIOBOOK_SKIP_BACK_OPTIONS = [5, 10, 15, 30, 45, 60] as const;

/** The skip forward intervals the settings offer, in seconds. */
// Each has its own numbered icon (MaterialCommunityIcons rewind-N, fast-forward-N).
export const AUDIOBOOK_SKIP_FORWARD_OPTIONS = [5, 10, 15, 30, 45, 60] as const;

/** What most audiobook players start with: back a sentence, forward a page. */
export const DEFAULT_AUDIOBOOK_SKIP_BACK_SECONDS = 15;
export const DEFAULT_AUDIOBOOK_SKIP_FORWARD_SECONDS = 30;

/** The playback speeds offered in the player and in the settings. */
export const AUDIOBOOK_PLAYBACK_RATES = [
  0.5, 0.75, 0.9, 1, 1.1, 1.2, 1.25, 1.3, 1.4, 1.5, 1.75, 2, 2.5, 3,
] as const;

export const DEFAULT_AUDIOBOOK_PLAYBACK_RATE = 1;

/** The sleep timer's fixed lengths, in minutes. End of chapter is offered next to them. */
export const AUDIOBOOK_SLEEP_TIMER_MINUTES = [
  5, 10, 15, 30, 45, 60, 90,
] as const;

/**
 * The last stretch of a sleep timer fades the volume out instead of cutting
 * the sentence off, so falling asleep is not interrupted by a sudden stop.
 */
export const AUDIOBOOK_SLEEP_FADE_MS = 10_000;

/**
 * One tick of a sleep timer may count at most this much. The timer counts
 * time spent playing, and a tick that arrives late (the app was suspended, or
 * the native player stalled) must not eat minutes that were never heard.
 */
export const AUDIOBOOK_SLEEP_MAX_TICK_MS = 5_000;

/**
 * How often the native player reports the position, in seconds. The sleep
 * timer counts on these reports: Android pauses JS timers in the background,
 * native events still arrive (.claude/learned-facts/android-js-timers-pause-in-background.md).
 */
export const AUDIOBOOK_PROGRESS_EVENT_INTERVAL_SECONDS = 1;

/**
 * How far a book loaded at a place plays on from it, in seconds, before the
 * native player stopping counts as a pause: until then it is iOS letting go
 * of the load's Play (see loadBook in AudiobookPlayerProvider).
 */
export const AUDIOBOOK_LOAD_PLAY_SETTLED_SECONDS = 1;

/**
 * Rewind on resume after a pause: the longer the pause, the more of the story
 * is gone from memory. The first step whose pause is reached applies.
 */
export const AUDIOBOOK_AUTO_REWIND_STEPS: readonly {
  pausedForMs: number;
  seconds: number;
}[] = [
  { pausedForMs: 60 * 60_000, seconds: 30 },
  { pausedForMs: 10 * 60_000, seconds: 15 },
  { pausedForMs: 60_000, seconds: 5 },
];

/**
 * Previous chapter restarts the current one when this far into it, like
 * previous track does in music. Below it, it goes to the chapter before.
 */
export const AUDIOBOOK_CHAPTER_RESTART_SECONDS = 3;

/**
 * How far past the end of chapter timer's stop a book plays, in seconds,
 * before that place counts as a move by hand, which the timer follows. Until
 * then it is the output about to say it stopped there: a TV says so late.
 */
export const AUDIOBOOK_CHAPTER_STOP_SETTLE_SECONDS = 5;

/**
 * How close to its length a part's queue has to end to count as the part's
 * end, in seconds: a reset empties the queue too, anywhere in the part.
 */
export const AUDIOBOOK_PART_END_MARGIN_SECONDS = 5;

/** How often the position is written to the device while a book plays. */
export const AUDIOBOOK_LOCAL_SAVE_INTERVAL_MS = 5_000;

/**
 * How far ahead of this device's save the server's point has to be to count
 * as another device's, in ms: this device's own report reaches the server a
 * moment after its save, and the two clocks are not quite the same.
 */
export const AUDIOBOOK_SERVER_AHEAD_MARGIN_MS = 60_000;

/**
 * How far the server's point has to be from where this device last told it
 * to count as another device's when its date cannot tell (Jellyfin 10.11
 * dates a part only when its playback starts), in seconds. Past the server's
 * own rounding: under 5 minutes into a part it keeps no position
 * (MinAudiobookResume), within the last 5 it counts the part played and its
 * point moves on to the next one (MaxAudiobookResume).
 */
export const AUDIOBOOK_SERVER_FURTHER_MARGIN_SECONDS = 6 * 60;

/**
 * How long resuming a paused book waits for the server's point before it goes
 * on from this device's, in ms.
 */
export const AUDIOBOOK_RESUME_CHECK_TIMEOUT_MS = 2_000;

/**
 * How long a book has to stay paused before resuming it asks the server for
 * another device's point, in ms. Sooner, no other device can have listened
 * enough to count, and the play would only wait on the network.
 */
export const AUDIOBOOK_RESUME_CHECK_MIN_PAUSE_MS = 60_000;

/**
 * How many positions of one book a sync of the ones saved offline sends: the
 * first, then those saved while it was on its way. What is left waits for
 * the next sync.
 */
export const AUDIOBOOK_SYNC_MAX_SENDS = 3;

/**
 * Library items asked for per request. A books library is read whole, since
 * its files have to be grouped into books before anything can be listed.
 */
export const AUDIOBOOK_LIBRARY_PAGE_SIZE = 500;

/** The list fields: enough to group files into books and show them. */
export const AUDIOBOOK_LIST_FIELDS: ItemFields[] = [
  "ParentId",
  "SortName",
  "DateCreated",
  "Genres",
];

/** The detail fields: chapters, people, the description and the files too. */
export const AUDIOBOOK_DETAIL_FIELDS: ItemFields[] = [
  ...AUDIOBOOK_LIST_FIELDS,
  "Chapters",
  "People",
  "Overview",
  "MediaSources",
];

/**
 * How many files of a book one request reads the detail of. Each id puts 37
 * characters in the address, and servers and proxies refuse a request line
 * past 8 KB by default: a per track rip runs to hundreds of files.
 */
export const AUDIOBOOK_DETAIL_BATCH_SIZE = 100;

/** How many books the Listen now rows show. */
export const AUDIOBOOK_ROW_LIMIT = 20;

/**
 * The next part of a book is cached ahead only below this size, in bytes: a
 * whole multi-hour file would push every cached song out of the shared cache.
 */
export const AUDIOBOOK_LOOKAHEAD_MAX_BYTES = 200 * 1024 * 1024;

/** MMKV keys. Each holds JSON, versioned so a format change can start over. */
export const AUDIOBOOK_PROGRESS_KEY = "audiobooks.progress.v1";
export const AUDIOBOOK_SESSION_KEY = "audiobooks.session.v1";
export const AUDIOBOOK_DOWNLOADS_KEY = "audiobooks.downloads.v1";
export const AUDIOBOOK_BOOKMARKS_KEY = "audiobooks.bookmarks.v1";
