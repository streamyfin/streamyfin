import { useStore } from "jotai";
import { useCallback } from "react";
import type { MediaPreferences } from "@/hooks/useMediaPreferences";
import { useSeerr } from "@/hooks/useSeerr";
import { rowContextNow, type SettingRowEnv } from "@/hooks/useSettingRow";
import { userAtom } from "@/providers/JellyfinProvider";
import {
  recordDefaultsReset,
  type Settings,
  useSettings,
} from "@/utils/atoms/settings";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { deleteSeerrPassword } from "@/utils/seerrPassword";
import { type ResetScope, resetPlan } from "@/utils/settings/reset";

/** What writes the settings that do not go through updateSettings alone. */
export interface ResetWriters
  extends Pick<SettingRowEnv, "syncPlay" | "serverVersion"> {
  readonly updateMediaSettings: MediaPreferences["updateMediaSettings"];
  /** False until the Jellyfin profile has answered. */
  readonly profileReady: boolean;
  /** From useSeerrReset, where the scope holds Seerr. */
  readonly resetSeerr?: (seerr: Partial<Settings>) => void;
}

/**
 * Resets a page, or every setting, against what holds at the press. Returns
 * whether settings of the Jellyfin profile were left, its server not having
 * answered, or having refused them.
 */
export const useResetSettings = () => {
  const store = useStore();
  const { updateSettings } = useSettings();
  return async (scope: ResetScope, writers: ResetWriters): Promise<boolean> => {
    const context = rowContextNow(store, writers);
    const plan = resetPlan(scope, context, writers.profileReady);
    if (Object.keys(plan.seerr).length > 0) {
      if (!writers.resetSeerr) {
        throw new Error(`The reset of ${scope} has no way to clear Seerr.`);
      }
      writers.resetSeerr(plan.seerr);
    }
    updateSettings(plan.app);
    const profileWritten =
      Object.keys(plan.profile).length === 0 ||
      writers.updateMediaSettings(plan.profile);
    recordDefaultsReset(plan.keys, context.plugin);
    return plan.profileLeft || !(await profileWritten);
  };
};

/**
 * Clears Seerr as its form does, session and password included: the settings
 * alone would leave both on the device.
 */
export const useSeerrReset = (): ((seerr: Partial<Settings>) => void) => {
  const store = useStore();
  const { updateSettings } = useSettings();
  const { clearAllSeerrData } = useSeerr();
  return useCallback(
    (seerr) => {
      if ("seerrServerUrl" in seerr || "seerrApiKey" in seerr) {
        clearAllSeerrData().catch((e) =>
          writeErrorLog(`Failed to clear Seerr data: ${e}`),
        );
      }
      updateSettings(seerr);
      const userId = store.get(userAtom)?.Id;
      const jellyfinUrl = storage.getString("serverUrl");
      if (jellyfinUrl && userId) {
        deleteSeerrPassword(jellyfinUrl, userId).catch((e) =>
          writeErrorLog(`Failed to delete Seerr password: ${e}`),
        );
      }
    },
    [store, updateSettings, clearAllSeerrData],
  );
};
