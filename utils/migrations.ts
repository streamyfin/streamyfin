import { MAX_BITRATE_KEY } from "@/constants/Bitrate";
import { DURABLE_STORAGE_OUTDATED_KEY } from "@/constants/DurableStorage";
import { LOGS_STORAGE_KEY } from "@/constants/Logs";
import {
  LEGACY_SEERR_COOKIES_STORAGE_KEY,
  LEGACY_SEERR_USER_STORAGE_KEY,
  SEERR_COOKIES_STORAGE_KEY,
  SEERR_USER_STORAGE_KEY,
} from "@/constants/Seerr";
import { accountKeyFor } from "@/utils/accountKey";
import {
  SETTINGS_BY_ACCOUNT_KEY,
  type SettingsByAccount,
  splitByOwner,
  withAccountRecord,
} from "@/utils/accountSettings";
import type { PluginLockableSettings } from "@/utils/atoms/settings";
import {
  readIntegrationBlocks,
  renameLegacySeerrSettings,
} from "@/utils/atoms/settingsOverrides";
import { AUTO_BITRATE, toOfferedBitrate } from "@/utils/bitrate";
import {
  acceptedOriginsKey,
  agreement,
  baseOf,
  INTEGRATION_ADDRESS_KEYS,
  originOf,
} from "@/utils/customHeaders/origins";
import { deleteSecureCustomHeaderValues } from "@/utils/customHeaders/secureValues";
import type { IntegrationKey } from "@/utils/customHeaders/types";
import { isPlainObject } from "@/utils/errors";
import { writeErrorLog, writeInfoLog } from "@/utils/log";
import { redactStoredLog } from "@/utils/logStorage";
import { storage } from "@/utils/mmkv";
import {
  PLUGIN_APPLIED_DEFAULTS_KEY,
  PLUGIN_SETTINGS_ACCOUNT_KEY,
  PLUGIN_SETTINGS_KEY,
  SETTINGS_KEY,
} from "@/utils/storedSettings";

/**
 * One-off migrations for locally stored (MMKV) data.
 *
 * `storageSchemaVersion` records the highest migration this install has run.
 * On launch, every migration above that number runs once, in order. Fresh
 * installs are stamped at the latest version without running anything — there
 * is no legacy data to fix up.
 *
 * A migration that throws stops the run and leaves the version at the last
 * success, so the rest are retried on the next launch rather than skipped
 * over data an earlier one never prepared. Launch is never blocked either way.
 *
 * Adding one:
 *  - append an entry with the next version number. Never renumber, reorder or
 *    edit a released migration: users are already stamped past it and will
 *    never see the change.
 *  - keep `run` synchronous and idempotent. It runs before anything else in
 *    the app, and a later failure means it may run again on the next launch.
 */
const SCHEMA_VERSION_KEY = "storageSchemaVersion";

/** The slice of the MMKV surface migrations are allowed to touch. */
export interface MigrationStorage {
  getNumber: (key: string) => number | undefined;
  getString: (key: string) => string | undefined;
  getAllKeys: () => string[];
  set: (key: string, value: boolean | number | string) => void;
  remove: (key: string) => void;
}

interface Migration {
  /** Monotonically increasing; the store is stamped with the highest one. */
  version: number;
  /** Why it exists — surfaced in the app log when it runs. */
  description: string;
  run: (store: MigrationStorage) => void;
}

/**
 * A JSON object the app stored, or undefined. One that cannot be read is left
 * alone: the settings report it when they load it, where a failure here would
 * hold back every later migration.
 */
const readStoredObject = (
  store: MigrationStorage,
  key: string,
): Record<string, unknown> | undefined => {
  const stored = store.getString(key);
  if (stored === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(stored);
    return isPlainObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The integrations' custom headers went to whatever address was in force. From
 * now on they go where the user agreed to: that address, for a start.
 */
const acceptAddressesInForce = (
  store: MigrationStorage,
  stored: Record<string, unknown>,
) => {
  // Seerr's address can still be under its earlier names: the settings are
  // renamed as they load, after this.
  const settings = { ...stored };
  renameLegacySeerrSettings(settings);
  const plugin = (readIntegrationBlocks(
    readStoredObject(store, PLUGIN_SETTINGS_KEY) as
      | PluginLockableSettings
      | undefined,
  ) ?? {}) as Record<string, { locked?: boolean; value?: unknown } | undefined>;
  const jellyfin = baseOf(store.getString("serverUrl"));
  for (const [integration, key] of Object.entries(INTEGRATION_ADDRESS_KEYS)) {
    const given = plugin[key];
    const address = given?.locked ? given.value : settings[key] || given?.value;
    const origin = typeof address === "string" ? originOf(address) : null;
    const accepted = acceptedOriginsKey(integration as IntegrationKey);
    // Settled by an earlier run that failed after this point.
    if (!origin || store.getString(accepted) !== undefined) continue;
    // For either source: saving the headers again settles which.
    const agreements = new Set([origin, agreement(origin, jellyfin)]);
    store.set(accepted, JSON.stringify([...agreements]));
  }
};

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    description:
      "clear hasShownIntro so existing users see the intro again, now that it carries the crash-reporting opt-out",
    run: (store) => {
      store.remove("hasShownIntro");
    },
  },
  // No 2: the log redaction was planned as 2 but reached develop after 3, so
  // it is 4. An install already stamped at 3 would never run a 2.
  {
    version: 3,
    description:
      "move the Seerr session from the keys it had when Seerr was called Jellyseerr",
    run: (store) => {
      for (const [legacy, current] of [
        [LEGACY_SEERR_USER_STORAGE_KEY, SEERR_USER_STORAGE_KEY],
        [LEGACY_SEERR_COOKIES_STORAGE_KEY, SEERR_COOKIES_STORAGE_KEY],
      ] as const) {
        const stored = store.getString(legacy);
        if (stored !== undefined && store.getString(current) === undefined) {
          store.set(current, stored);
        }
        store.remove(legacy);
      }
    },
  },
  {
    version: 4,
    description:
      "redact credentials from the app log, where the iOS player wrote access tokens inside subtitle URLs",
    run: (store) => {
      const stored = store.getString(LOGS_STORAGE_KEY);
      if (stored === undefined) return;
      const redacted = redactStoredLog(stored);
      if (redacted === undefined) {
        store.remove(LOGS_STORAGE_KEY);
      } else {
        store.set(LOGS_STORAGE_KEY, redacted);
      }
    },
  },
  {
    version: 5,
    description:
      "move the default quality from Max, the default until now, to Auto, the new one",
    run: (store) => {
      const settings = readStoredObject(store, SETTINGS_KEY);
      const quality = settings?.defaultBitrate as { key?: unknown } | undefined;
      // Saving any setting stored every default with it, so a Max on the
      // device cannot be told from one nobody picked: they all move. So does
      // one a plugin default wrote: the plugin's Max is a default without a
      // value, which is Auto now. A locked one is in the plugin's settings,
      // which stay as they are and win over these anyway.
      if (!settings || quality?.key !== MAX_BITRATE_KEY) return;
      settings.defaultBitrate = AUTO_BITRATE;
      store.set(SETTINGS_KEY, JSON.stringify(settings));
    },
  },
  {
    version: 6,
    description:
      "give the address of Streamystats, kept for the whole device until now, to the account signed in",
    run: (store) => {
      const stored = readStoredObject(store, SETTINGS_KEY) ?? {};
      acceptAddressesInForce(store, stored);
      const settings = splitByOwner(stored);
      const applied = splitByOwner(
        readStoredObject(store, PLUGIN_APPLIED_DEFAULTS_KEY) ?? {},
      );
      // A user can stay stored without a session: only one with a token is in.
      const user = store.getString("token")
        ? readStoredObject(store, "user")
        : undefined;
      const account = accountKeyFor(user);
      // The plugin settings stored are the ones given to it.
      if (account) store.set(PLUGIN_SETTINGS_ACCOUNT_KEY, account);
      // With nobody signed in nothing says whose they are, and the next
      // account's token would go there: they are dropped, to be typed again.
      // The defaults applied go with an address emptied too: applied again,
      // they would land over the next one typed.
      const hasOwn =
        Object.values(settings.own).some(Boolean) ||
        Object.keys(applied.own).length > 0;
      if (account && hasOwn) {
        // Written by an earlier run that failed after this point, and took
        // some of them out of the device's already.
        const byAccount = (readStoredObject(store, SETTINGS_BY_ACCOUNT_KEY) ??
          {}) as SettingsByAccount;
        const moved = byAccount[account];
        store.set(
          SETTINGS_BY_ACCOUNT_KEY,
          JSON.stringify(
            withAccountRecord(byAccount, account, {
              settings: { ...moved?.settings, ...settings.own },
              applied: { ...moved?.applied, ...applied.own },
            }),
          ),
        );
      }
      for (const [key, { own, device }] of [
        [SETTINGS_KEY, settings],
        [PLUGIN_APPLIED_DEFAULTS_KEY, applied],
      ] as const) {
        if (Object.keys(own).length > 0) store.set(key, JSON.stringify(device));
      }
    },
  },
  {
    version: 7,
    description:
      "take header values out of the app log: the ones Android quoted when it refused to send them, and those of the plugin's home sections",
    run: (store) => {
      const stored = store.getString(LOGS_STORAGE_KEY);
      if (stored === undefined) return;
      const redacted = redactStoredLog(stored);
      if (redacted === undefined) {
        store.remove(LOGS_STORAGE_KEY);
      } else {
        store.set(LOGS_STORAGE_KEY, redacted);
      }
    },
  },
  {
    version: 8,
    description:
      "move the default quality to the closest one at or below it on jellyfin-web's list, which replaced the shorter one",
    run: (store) => {
      // The defaults the plugin set are recorded to be applied once. Left as it
      // was, that record would no longer match what the plugin's value reads
      // as, and its default would be applied again over the user's own pick.
      // The receivers' qualities are only keys, moved as the settings load.
      for (const key of [SETTINGS_KEY, PLUGIN_APPLIED_DEFAULTS_KEY]) {
        const stored = readStoredObject(store, key);
        const quality = stored?.defaultBitrate as
          | { key?: unknown; value?: unknown }
          | null
          | undefined;
        if (!stored || !quality) continue;
        const offered =
          toOfferedBitrate(quality.value) ?? toOfferedBitrate(quality.key);
        if (!offered || offered.key === quality.key) continue;
        stored.defaultBitrate = offered;
        store.set(key, JSON.stringify(stored));
      }
    },
  },
  {
    version: 9,
    description:
      "forget Marlin, which the app no longer searches through: its address, its custom headers, and the pick of it",
    run: (store) => {
      for (const key of [SETTINGS_KEY, PLUGIN_APPLIED_DEFAULTS_KEY]) {
        const stored = readStoredObject(store, key);
        if (!stored) continue;
        const picked = stored.searchEngine === "Marlin";
        if (!picked && !("marlinServerUrl" in stored)) continue;
        delete stored.marlinServerUrl;
        // Left out, it is the app's default: Jellyfin.
        if (picked) delete stored.searchEngine;
        store.set(key, JSON.stringify(stored));
      }

      const byAccount = readStoredObject(store, SETTINGS_BY_ACCOUNT_KEY);
      let forgotten = false;
      for (const record of Object.values(byAccount ?? {})) {
        if (!isPlainObject(record)) continue;
        for (const own of [record.settings, record.applied]) {
          if (!isPlainObject(own) || !("marlinServerUrl" in own)) continue;
          delete own.marlinServerUrl;
          forgotten = true;
        }
      }
      if (forgotten) {
        store.set(SETTINGS_BY_ACCOUNT_KEY, JSON.stringify(byAccount));
      }

      // The values are secrets in SecureStore, which only these rows lead to.
      const headers = readStoredObject(store, "custom_headers_config_marlin");
      if (Array.isArray(headers?.customHeaders)) {
        deleteSecureCustomHeaderValues(headers.customHeaders);
      }
      store.remove("custom_headers_config_marlin");
      store.remove("custom_headers_origins_marlin");
    },
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS.reduce(
  (latest, migration) => Math.max(latest, migration.version),
  0,
);

/**
 * A first launch after install: nothing has ever been written to the store.
 * Only trustworthy because `@/utils/bootstrap` runs this before any other app
 * module evaluates, so no key can have been written yet, but the list that
 * utils/durableStorage.ts writes on tvOS as the store is created.
 */
const isFreshInstall = (store: MigrationStorage) =>
  store.getAllKeys().every((key) => key === DURABLE_STORAGE_OUTDATED_KEY);

/**
 * Apply any pending storage migrations. Called once from `@/utils/bootstrap`,
 * which is the first module the app evaluates. Don't call it anywhere else.
 */
export function runStorageMigrations(store: MigrationStorage = storage): void {
  try {
    const applied = store.getNumber(SCHEMA_VERSION_KEY) ?? 0;
    if (applied >= LATEST_SCHEMA_VERSION) return;

    if (applied === 0 && isFreshInstall(store)) {
      store.set(SCHEMA_VERSION_KEY, LATEST_SCHEMA_VERSION);
      return;
    }

    const pending = MIGRATIONS.filter((m) => m.version > applied).sort(
      (a, b) => a.version - b.version,
    );

    let reached = applied;
    for (const migration of pending) {
      try {
        migration.run(store);
      } catch (error) {
        // Stop here rather than run the rest against data this one didn't
        // prepare. The version stays put, so a transient failure is retried
        // next launch, and the app starts normally either way.
        writeErrorLog(`Storage migration ${migration.version} failed`, error);
        break;
      }
      reached = migration.version;
      writeInfoLog(
        `Storage migration ${migration.version} applied: ${migration.description}`,
      );
    }

    if (reached > applied) store.set(SCHEMA_VERSION_KEY, reached);
  } catch (error) {
    writeErrorLog("Storage migrations could not run", error);
  }
}
