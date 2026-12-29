import { logAndCaptureError } from "@/utils/log";
import { storage } from "@/utils/mmkv";

/**
 * The settings an account keeps to itself. Streamystats is sent the Jellyfin
 * token of whoever is signed in, and Marlin what they search for: an address
 * one account typed must not receive the next one's. Every other setting is
 * the device's.
 *
 * Read by the storage migrations, so without the settings atoms.
 */
export const ACCOUNT_SETTING_KEYS = [
  "streamyStatsServerUrl",
  "marlinServerUrl",
] as const;
type AccountSettingKey = (typeof ACCOUNT_SETTING_KEYS)[number];

interface AccountRecord {
  readonly settings?: Partial<Record<AccountSettingKey, string>>;
  /** The defaults of the server applied to these settings so far. */
  readonly applied?: Partial<Record<AccountSettingKey, unknown>>;
}

/** By account, as `accountKeyFor` names it. */
export type SettingsByAccount = Readonly<Record<string, AccountRecord>>;

export const SETTINGS_BY_ACCOUNT_KEY = "settingsByAccount";

let reportedCorrupt = false;

export const readSettingsByAccount = (): SettingsByAccount => {
  try {
    const json = storage.getString(SETTINGS_BY_ACCOUNT_KEY);
    return json ? JSON.parse(json) : {};
  } catch (error) {
    if (!reportedCorrupt) {
      reportedCorrupt = true;
      logAndCaptureError("Stored account settings failed to parse", error);
    }
    return {};
  }
};

/** Tells an account's own values from the device's. */
export const splitByOwner = <T extends object>(
  values: T,
): {
  own: Pick<T, Extract<keyof T, AccountSettingKey>>;
  device: Omit<T, AccountSettingKey>;
} => {
  const own: Record<string, unknown> = {};
  const device = { ...values } as Record<string, unknown>;
  for (const key of ACCOUNT_SETTING_KEYS) {
    if (!(key in device)) continue;
    own[key] = device[key];
    delete device[key];
  }
  return { own, device } as unknown as ReturnType<typeof splitByOwner<T>>;
};

/** Without an account there is nobody to keep them for. */
export const withAccountRecord = (
  all: SettingsByAccount,
  account: string | null,
  record: AccountRecord,
): SettingsByAccount =>
  account === null
    ? all
    : { ...all, [account]: { ...all[account], ...record } };

export const saveAccountRecord = (
  account: string | null,
  record: AccountRecord,
): void => {
  if (account === null) return;
  storage.set(
    SETTINGS_BY_ACCOUNT_KEY,
    JSON.stringify(withAccountRecord(readSettingsByAccount(), account, record)),
  );
};
