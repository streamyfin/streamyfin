/**
 * How long a server whose plugin answered 404 for the resolved settings, then served its
 * stored configuration, is not asked for them again. An administrator who updates the
 * plugin while the app runs gets the resolved settings within this, and each refresh
 * before it saves the request that would fail.
 */
export const RESOLVED_SETTINGS_RETRY_MS = 60 * 60 * 1000;

/**
 * Longest the plugin's settings are waited for, in ms, by each request. The SDK client has no
 * timeout of its own, and after a switch of account the plugin's addresses are held back
 * until the answer or its failure. Long enough for a slow line. On iOS it counts the time
 * without any data received, on Android the whole request.
 */
export const PLUGIN_SETTINGS_TIMEOUT_MS = 30_000;
