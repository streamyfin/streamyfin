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

/** MMKV key of the audio session restored at launch: entries, index, position. */
export const AUDIO_SESSION_STORAGE_KEY = "audio_session.v1";
