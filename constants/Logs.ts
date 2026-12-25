/** MMKV key of the app log that Settings → Logs shows, copies and exports. */
export const LOGS_STORAGE_KEY = "logs";

// The native player mirrors its log in here too (useNativePlayerLogBridge),
// so one playback can add a couple of dozen lines; 100 was pushing the
// startup/audio-route entries out before a user got to Settings → Logs.
export const MAX_LOG_ENTRIES = 250;

// Stored in place of a value the log cannot read or render: JSON and String()
// both fail on it, or reading it throws.
export const UNRENDERABLE_LOG_VALUE = "[unrenderable]";

// The longest line the app log sends to the system log, in UTF-8 bytes.
// Unified logging keeps only 1024 bytes of a message's dynamic content in its
// persistent store (os/log.h), and iOS cuts the stored copy without a marker
// when a line passes that, as a line of CJK text does within 1000 characters
// (live views keep it whole). Counting bytes lets the app cut it, marked.
export const MAX_SYSTEM_LOG_LINE_BYTES = 1024;

// Ends a system log line that was cut to MAX_SYSTEM_LOG_LINE_BYTES.
export const SYSTEM_LOG_CUT_MARKER = "…[cut]";

// What the TV shows of a log's payload: its panel does not scroll.
export const TV_LOG_DATA_LENGTH = 600;
