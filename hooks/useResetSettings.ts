import { atom, useStore } from "jotai";
import { useCallback } from "react";
import type { MediaPreferences } from "@/hooks/useMediaPreferences";
import { useSeerr } from "@/hooks/useSeerr";
import { rowContextNow, type SettingRowEnv } from "@/hooks/useSettingRow";
import { userAtom } from "@/providers/JellyfinProvider";
import { addressSavesAtom } from "@/utils/atoms/addressSaves";
import {
  pluginSettingsAtom,
  recordDefaultsReset,
  type Settings,
  useSettings,
} from "@/utils/atoms/settings";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { deleteSeerrPassword } from "@/utils/seerrPassword";
import { type ResetScope, resetPlan } from "@/utils/settings/reset";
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

/**
 * How many resets wait for the server's answer about the profile, whichever
 * screen asked: the user can leave it and find it again meanwhile.
 */
const waitingResetsAtom = atom(0);

/**
 * True while one waits. The reset of everything does not start then: it would
 * find nothing left to send, and call done a write still refused.
 */
export const resetPendingAtom = atom((get) => get(waitingResetsAtom) > 0);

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
    store.set(waitingResetsAtom, (count) => count + 1);
    try {
      if (!(await writers.updateMediaSettings(plan.profile, { isReset: true })))
        return true;
    } finally {
      store.set(waitingResetsAtom, (count) => count - 1);
    }
    // The server's defaults can have been refreshed while it answered.
    recordDefaultsReset(sent, store.get(pluginSettingsAtom));
    return plan.profileLeft;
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
