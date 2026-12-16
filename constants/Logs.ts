/** MMKV key of the app log that Settings → Logs shows, copies and exports. */
export const LOGS_STORAGE_KEY = "logs";

// The native player mirrors its log in here too (useNativePlayerLogBridge),
// so one playback can add a couple of dozen lines; 100 was pushing the
// startup/audio-route entries out before a user got to Settings → Logs.
export const MAX_LOG_ENTRIES = 250;

// Stored in place of a value the log cannot read or render: JSON and String()
// both fail on it, or reading it throws.
export const UNRENDERABLE_LOG_VALUE = "[unrenderable]";

// The longest line the app log sends to the system log. Unified logging keeps
// only 1024 bytes of a message's dynamic content in its persistent store
// (os/log.h), so a longer line would be cut where `log collect` reads it.
// Counted in characters: a line of non-ASCII text can still pass 1024 bytes,
// and iOS then cuts the stored copy itself (live views keep it whole).
export const MAX_SYSTEM_LOG_LINE = 1000;

// Ends a system log line that was cut to MAX_SYSTEM_LOG_LINE.
export const SYSTEM_LOG_CUT_MARKER = "…[cut]";
