/**
 * MMKV keys whose values the app cannot rebuild, kept in the Keychain as well
 * on tvOS so a purge of its caches does not lose them (utils/durableStorage.ts).
 * Some hold secrets, so their copies go nowhere else. Their values must be
 * strings, except those of DURABLE_STORAGE_NUMBER_KEYS.
 */
export const DURABLE_STORAGE_KEYS = [
  // The session, the saved servers and their accounts, and the server picked
  // on the TV login screen.
  "serverUrl",
  "token",
  "user",
  "previousServers",
  "selectedTVServer",
  // The settings, and the version the migrations left them at: without it
  // every migration runs again over them.
  "settings",
  "settingsByAccount",
  "storageSchemaVersion",
  // The plugin's settings, for the locks in force until the server answers,
  // and which of its defaults were applied: forgotten, they are applied again
  // over the user's own choices.
  "STREAMYFIN_PLUGIN_SETTINGS",
  "STREAMYFIN_PLUGIN_SETTINGS_ACCOUNT",
  "STREAMYFIN_PLUGIN_APPLIED_DEFAULTS",
  // Each integration's custom header names, and where they may be sent.
  "custom_headers_config_seerr",
  "custom_headers_config_streamystats",
  "custom_headers_origins_seerr",
  "custom_headers_origins_streamystats",
  // Marlin's are gone from the app. Listed for migration 9, which finds the
  // secret values through them and clears both copies.
  "custom_headers_config_marlin",
  "custom_headers_origins_marlin",
  // Who this device is to the server, which lists it twice otherwise.
  "deviceId",
] as const;

/** The durable keys whose value is a number. */
export const DURABLE_STORAGE_NUMBER_KEYS: readonly string[] = [
  "storageSchemaVersion",
];

/** Prefix of a durable key's Keychain copy, so it never meets another item. */
export const DURABLE_STORAGE_BACKUP_PREFIX = "mmkv_durable_";

/**
 * Key, in the store and in UserDefaults, listing the durable keys whose
 * Keychain copy is not up to date, by name only. The store is written at once
 * but lost in a purge; UserDefaults is written a moment later, outlives a purge
 * and goes with the app, while the Keychain outlives both: both lists missing
 * tells a reinstall from a purge.
 */
export const DURABLE_STORAGE_OUTDATED_KEY = "durable_storage_outdated";
