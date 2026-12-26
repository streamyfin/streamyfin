import { useStore } from "jotai";
import { useCallback } from "react";
import type { MediaPreferences } from "@/hooks/useMediaPreferences";
import { useSeerr } from "@/hooks/useSeerr";
import { rowContextNow, type SettingRowEnv } from "@/hooks/useSettingRow";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { addressSavesAtom } from "@/utils/atoms/addressSaves";
import {
  pluginSettingsAtom,
  recordDefaultsReset,
  type Settings,
  settingsAtom,
  useSettings,
} from "@/utils/atoms/settings";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { deleteSeerrPassword } from "@/utils/seerrPassword";
import { type ResetScope, resetPlan } from "@/utils/settings/reset";
import { sameValue } from "@/utils/settings/rowModel";
import type { SettingKey } from "@/utils/settings/types";

/** What writes the settings that do not go through updateSettings alone. */
export interface ResetWriters
  extends Pick<SettingRowEnv, "syncPlay" | "serverVersion"> {
  readonly updateMediaSettings: MediaPreferences["updateMediaSettings"];
  /** False until the Jellyfin profile has answered. */
  readonly profileReady: boolean;
  /** From useSeerrReset, where the scope holds Seerr. */
  readonly resetSeerr?: (seerr: Partial<Settings>) => void;
}

/** The addresses and keys a reset would take away now: it asks first when there are. */
export const useErasedByReset = () => {
  const store = useStore();
  return (scope: ResetScope, writers: ResetWriters): readonly SettingKey[] =>
    resetPlan(scope, rowContextNow(store, writers), writers.profileReady)
      .erased;
};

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
    // An address typed before the reset and still being looked for: it would
    // land over it.
    store.set(addressSavesAtom, (saves) => {
      const kept = { ...saves };
      for (const key of plan.keys) delete kept[key];
      return kept;
    });
    updateSettings(plan.app);

    const sent = Object.keys(plan.profile) as SettingKey[];
    recordDefaultsReset(
      plan.keys.filter((key) => !sent.includes(key)),
      context.plugin,
    );
    if (sent.length === 0) return plan.profileLeft;
    const before = store.get(settingsAtom);
    const session = store.get(apiAtom)?.accessToken;
    if (await writers.updateMediaSettings(plan.profile)) {
      // The server's defaults can have been refreshed while it answered.
      recordDefaultsReset(sent, store.get(pluginSettingsAtom));
      return plan.profileLeft;
    }
    // Refused: the values come back, so that the next reset sends them again.
    // Not over what was picked since, nor over another session's, the same
    // user's included: it read its own from the server. A screen opened since
    // may have written the same value in another form.
    const now = store.get(settingsAtom);
    if (store.get(apiAtom)?.accessToken === session) {
      updateSettings(
        Object.fromEntries(
          sent
            .filter((key) => sameValue(now?.[key], plan.profile[key]))
            .map((key) => [key, before?.[key]]),
        ),
      );
    }
    return true;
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
