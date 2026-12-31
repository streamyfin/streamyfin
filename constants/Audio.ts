import { AUDIOBOOK_PLAYBACK_RATES } from "@/constants/Audiobooks";
import { PROGRESS_REPORT_INTERVAL } from "@/constants/Playback";

/**
 * How long one playback report to the server may take before it is dropped.
 * Reports go one at a time, so a request that never answers would hold back
 * every report behind it; the limit sits on the request itself, never on a JS
 * timer, which Android freezes while the screen is locked.
 */
export const AUDIO_REPORT_TIMEOUT_MS = 10_000;

/**
 * The audio session sends a progress report every this many progress events
 * of the engine, which ticks once a second while playing. The same cadence as
 * every other player (`PROGRESS_REPORT_INTERVAL`), counted in ticks instead of
 * clock time so no timer is needed.
 */
export const AUDIO_REPORT_INTERVAL_SECONDS = PROGRESS_REPORT_INTERVAL / 1000;

/** The error of a load Android's engine refuses because a video holds mpv (`AudioEngine.BUSY`). */
export const AUDIO_ENGINE_BUSY = "busy";

/** MMKV key of the audio session restored at launch: entries, index, position. */
export const AUDIO_SESSION_STORAGE_KEY = "audio_session.v1";

/**
 * The speeds the phone's engine plays at: the range of the audiobook speed
 * choices, which mpv plays with the pitch kept.
 */
export const AUDIO_PHONE_RATE_RANGE = {
  min: AUDIOBOOK_PLAYBACK_RATES[0],
  max: AUDIOBOOK_PLAYBACK_RATES[AUDIOBOOK_PLAYBACK_RATES.length - 1],
} as const;

/**
 * How many entries after the current one the session hands its output. The
 * phone arms only the first; a TV holds a short queue of its own.
 */
export const AUDIO_UPCOMING_LIMIT = 20;

/**
 * A track restored or paused this close to its end plays again from 0: from
 * there it would end at once, with nothing heard (a queue saved at its end).
 */
export const AUDIO_RESTART_NEAR_END_SECONDS = 1;

/**
 * The music modes the user last chose, kept across queues and launches, under
 * the keys the old player used: the modes chosen before the session stay.
 */
export const MUSIC_REPEAT_STORAGE_KEY = "music_player_repeat_mode";
export const MUSIC_SHUFFLE_STORAGE_KEY = "music_player_shuffle_enabled";

/**
 * Longest wait for the item a "Play" command from another client starts with, which tells a song from a film.
 * Past it, the command goes to the video player, which reads the item itself.
 */
export const REMOTE_PLAY_ITEM_TIMEOUT_MS = 3_000;

/** Longest wait for each batch of the songs such a command lists. Past it, the songs of the other batches play. */
export const REMOTE_PLAY_QUEUE_TIMEOUT_MS = 10_000;

/** How often, in ms, songs another client adds check whether the play pressed here before them has started. */
export const LOCAL_START_POLL_MS = 50;
