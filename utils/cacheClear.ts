import {
  DOWNLOAD_STORE_KEY_PREFIX,
  LEGACY_DOWNLOADS_KEY,
} from "@/constants/Downloads";
import { PERMISSION_ASKED_KEY } from "@/constants/Notifications";
import { INTEGRATION_CONFIG_KEY_PREFIX } from "@/utils/customHeaders";

const KEPT_KEYS = [
  "settings",
  "serverUrl",
  "token",
  "user",
  "deviceId",
  "previousServers",
  PERMISSION_ASKED_KEY,
  "hasShownIntro",
  "multiAccountMigrated",
  "selectedTVServer",
  LEGACY_DOWNLOADS_KEY,
];

const KEPT_PREFIXES = [
  // The per-integration header configs are settings, not cache: clearing them would silently
  // drop the user's proxy auth.
  INTEGRATION_CONFIG_KEY_PREFIX,
  // The downloads themselves are not cache, and their files would stay behind with no entry.
  DOWNLOAD_STORE_KEY_PREFIX,
];

/** Whether clearing every cache leaves this storage key in place. */
export function survivesCacheClear(key: string): boolean {
  return (
    KEPT_KEYS.includes(key) ||
    KEPT_PREFIXES.some((prefix) => key.startsWith(prefix))
  );
}
