import { atom, useStore } from "jotai";
import { useCallback } from "react";
import type { MediaPreferences } from "@/hooks/useMediaPreferences";
import { useSeerr } from "@/hooks/useSeerr";
import { rowContextNow, type SettingRowEnv } from "@/hooks/useSettingRow";
import { userAtom } from "@/providers/JellyfinProvider";
import { accountKeyFor } from "@/utils/accountKey";
import { addressSavesAtom } from "@/utils/atoms/addressSaves";
import {
  pluginSettingsAtom,
  recordDefaultsReset,
  type Settings,
  useSettings,
} from "@/utils/atoms/settings";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { forgetSeerrPassword, seerrPasswordLeft } from "@/utils/seerrPassword";
import { type ResetScope, resetPlan, SEERR_KEYS } from "@/utils/settings/reset";
import type { SettingKey } from "@/utils/settings/types";

/** What writes the settings that do not go through updateSettings alone. */
export interface ResetWriters
  extends Pick<SettingRowEnv, "syncPlay" | "serverVersion"> {
  readonly updateMediaSettings: MediaPreferences["updateMediaSettings"];
  /** False until the Jellyfin profile has answered. */
  readonly profileReady: boolean;
  /** From useSeerrReset, where the scope holds Seerr. */
  readonly resetSeerr?: SeerrReset;
}

/** Resolves to whether the password is gone from the device. */
export type SeerrReset = (seerr: Partial<Settings>) => Promise<boolean>;

/** What a reset could not bring back or erase. */
export interface ResetLeft {
  /** Settings of the Jellyfin profile: its server did not answer, or refused them. */
  readonly profile: boolean;
  /** The Seerr password, which the device's secure store did not delete. */
  readonly seerrPassword: boolean;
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

/** Whose Seerr password it is: the Jellyfin server's address and the user. */
const passwordOwner = (
  userId: string | null | undefined,
): [serverUrl: string, userId: string] | null => {
  const jellyfinUrl = storage.getString("serverUrl");
  return jellyfinUrl && userId ? [jellyfinUrl, userId] : null;
};

/** The addresses and keys a reset would take away now: it asks first when there are. */
export const useErasedByReset = () => {
  const store = useStore();
  return (scope: ResetScope, writers: ResetWriters): readonly SettingKey[] =>
    resetPlan(scope, rowContextNow(store, writers), writers.profileReady)
      .erased;
};

/**
 * Resets a page, or every setting, against what holds at the press. Returns
 * what was left.
 */
export const useResetSettings = () => {
  const store = useStore();
  const { updateSettings } = useSettings();
  return async (
    scope: ResetScope,
    writers: ResetWriters,
  ): Promise<ResetLeft> => {
    const context = rowContextNow(store, writers);
    const account = accountKeyFor(store.get(userAtom));
    const plan = resetPlan(scope, context, writers.profileReady);
    let passwordGone: Promise<boolean> | undefined;
    // An earlier reset can have brought Seerr's settings back and failed to
    // erase its password: nothing is left to change, and it is still there.
    const owner = passwordOwner(store.get(userAtom)?.Id);
    const passwordLeft =
      plan.keys.some((key) => SEERR_KEYS.has(key)) &&
      owner !== null &&
      seerrPasswordLeft(...owner);
    if (Object.keys(plan.seerr).length > 0 || passwordLeft) {
      if (!writers.resetSeerr) {
        throw new Error(`The reset of ${scope} has no way to clear Seerr.`);
      }
      passwordGone = writers.resetSeerr(plan.seerr);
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
      account,
    );
    const left = async (profile: boolean): Promise<ResetLeft> => ({
      profile,
      seerrPassword: (await passwordGone) === false,
    });
    if (sent.length === 0) return left(plan.profileLeft);
    store.set(waitingResetsAtom, (count) => count + 1);
    try {
      if (!(await writers.updateMediaSettings(plan.profile, { isReset: true })))
        return left(true);
    } finally {
      store.set(waitingResetsAtom, (count) => count - 1);
    }
    // The server's defaults can have been refreshed while it answered.
    recordDefaultsReset(sent, store.get(pluginSettingsAtom), account);
    return left(plan.profileLeft);
  };
};

/**
 * Clears Seerr as its form does, session and password included: the settings
 * alone would leave both on the device.
 */
export const useSeerrReset = (): SeerrReset => {
  const store = useStore();
  const { updateSettings } = useSettings();
  const { clearAllSeerrData } = useSeerr();
  return useCallback(
    async (seerr) => {
      if ("seerrServerUrl" in seerr || "seerrApiKey" in seerr) {
        clearAllSeerrData().catch((e) =>
          writeErrorLog(`Failed to clear Seerr data: ${e}`),
        );
      }
      updateSettings(seerr);
      const owner = passwordOwner(store.get(userAtom)?.Id);
      return owner === null || forgetSeerrPassword(...owner);
    },
    [store, updateSettings, clearAllSeerrData],
  );
};
