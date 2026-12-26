/** MMKV key of the app log that Settings → Logs shows, copies and exports. */
export const LOGS_STORAGE_KEY = "logs";

// The native player mirrors its log in here too (useNativePlayerLogBridge),
// so one playback can add a couple of dozen lines; 100 was pushing the
// startup/audio-route entries out before a user got to Settings → Logs.
export const MAX_LOG_ENTRIES = 250;

// Stored in place of a value the log cannot read or render: JSON and String()
// both fail on it, or reading it throws.
export const UNRENDERABLE_LOG_VALUE = "[unrenderable]";

// The longest line the app log sends to the system log, in UTF-8 bytes. Past its
// own cap, unified logging cuts the line and ends it with its "<…>", which takes
// our marker away. os/log.h gives that cap as 1024 bytes of dynamic content, but
// a line keeps only 1015 of them (measured on iOS 27.3), so this stays under
// both. Bytes and not characters: a line of CJK text gets there three times
// sooner.
export const MAX_SYSTEM_LOG_LINE_BYTES = 1000;

// Ends a system log line that was cut to MAX_SYSTEM_LOG_LINE_BYTES.
export const SYSTEM_LOG_CUT_MARKER = "…[cut]";

// What the TV shows of a log's payload: its panel does not scroll.
export const TV_LOG_DATA_LENGTH = 600;
