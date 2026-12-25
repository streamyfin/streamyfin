import type { PluginLockableSettings } from "@/utils/atoms/settings";
import { sameServerAddress } from "@/utils/serverUrl/sameAddress";

/** Whether a key is the one the plugin gives, wherever it was read from. */
export const isPluginKey = (
  key: string | undefined,
  plugin: PluginLockableSettings | undefined,
): boolean =>
  !!key?.trim() && key.trim() === plugin?.seerrApiKey?.value?.trim();

/**
 * The API key to send to the Seerr at `address`, if any. The one the plugin
 * gives is the admin's and opens the whole of their Seerr, so it goes to the
 * plugin's address and no other. Told by its value: the sign-in form is filled
 * in with it, and earlier builds saved it among the user's settings.
 */
export const seerrKeyFor = (
  address: string | undefined,
  key: string | undefined,
  plugin: PluginLockableSettings | undefined,
): string | undefined => {
  const given = key?.trim() || undefined;
  if (!isPluginKey(given, plugin)) return given;
  return sameServerAddress(address, plugin?.seerrServerUrl?.value)
    ? given
    : undefined;
};
