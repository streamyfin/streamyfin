import { accountKeyFor } from "@/utils/accountKey";
import { readSettingsByAccount } from "@/utils/accountSettings";
import type { Settings } from "@/utils/atoms/settings";
import { readStoredSettings } from "@/utils/storedSettings";

/** The settings on the disk, as this user finds them again: the device's and their own. */
export const settingsOnDisk = (
  user: Parameters<typeof accountKeyFor>[0],
): Partial<Settings> & Record<string, unknown> => ({
  ...readStoredSettings(),
  ...readSettingsByAccount()[accountKeyFor(user) ?? ""]?.settings,
});
