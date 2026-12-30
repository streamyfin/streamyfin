/**
 * What "Reset" writes, for one page or for every setting: each setting the user
 * changed goes back to the reference of its row, by the row's own path.
 *
 * Pure, like the row model it reads. `hooks/useResetSettings.ts` does the
 * writing.
 */
import type { Settings } from "@/utils/atoms/settings";
import { rowsOf, settingRowKey } from "./layout";
import { isInternal, SETTINGS_REGISTRY } from "./registry";
import { type RowContext, resolveRow } from "./rowModel";
import type { PageId, SettingEntry, SettingKey } from "./types";

export type ResetScope = PageId | "all";

export interface ResetPlan {
  /** Every setting the reset covers, the ones already at their reference included. */
  readonly keys: readonly SettingKey[];
  /** Written by updateSettings. */
  readonly app: Partial<Settings>;
  /** Written by updateMediaSettings, to the Jellyfin profile too. */
  readonly profile: Partial<Settings>;
  /** Seerr's, cleared with its session and its password, as its form does. */
  readonly seerr: Partial<Settings>;
  /** The addresses and keys of the user's that go, emptied or replaced by the server's. */
  readonly erased: readonly SettingKey[];
  /** Settings of the profile stay as they are: the server has not answered. */
  readonly profileLeft: boolean;
}

export const SEERR_KEYS: ReadonlySet<SettingKey> = new Set([
  "seerrServerUrl",
  "seerrApiKey",
  "autoLoginSeerr",
]);

/** A setting a reset can bring back: displayed, and not the user's to decide alone. */
export const isResettable = (key: SettingKey): boolean => {
  const entry: SettingEntry<SettingKey> = SETTINGS_REGISTRY[key];
  return !isInternal(entry) && entry.keptOnReset === undefined;
};

/** Typed by hand, as only the addresses and the keys are: nothing brings it back. */
const isTyped = (entry: SettingEntry<SettingKey>): boolean =>
  !isInternal(entry) && entry.control.kind === "text";

const inScope = (scope: ResetScope, context: RowContext): SettingKey[] =>
  (scope === "all"
    ? (Object.keys(SETTINGS_REGISTRY) as SettingKey[])
    : rowsOf(scope, context.platform)
        .map(settingRowKey)
        .filter((key) => key !== null)
  ).filter(isResettable);

/**
 * A locked setting does not move. One its page hides for now does: the setting
 * that hides it may go back with it, and show it again.
 *
 * `profileReady` is false until the server's profile has answered: before that,
 * the copy on the device cannot tell whether the profile holds a change.
 */
export const resetPlan = (
  scope: ResetScope,
  context: RowContext,
  profileReady = true,
): ResetPlan => {
  const keys: SettingKey[] = [];
  const app: Record<string, unknown> = {};
  const profile: Record<string, unknown> = {};
  const seerr: Record<string, unknown> = {};
  const erased: SettingKey[] = [];
  let profileLeft = false;

  for (const key of inScope(scope, context)) {
    const row = resolveRow(key, context);
    if (row.locked) continue;
    const entry: SettingEntry<SettingKey> = SETTINGS_REGISTRY[key];
    const ofProfile = !isInternal(entry) && entry.write === "media";
    if (ofProfile && !profileReady) {
      profileLeft = true;
      continue;
    }
    keys.push(key);
    if (!row.changed) continue;
    if (isTyped(entry) && context.stored?.[key]) erased.push(key);
    const path = ofProfile ? profile : SEERR_KEYS.has(key) ? seerr : app;
    path[key] = row.referenceValue;
  }
  // Clearing the audio language turns the default track on, unless told.
  if ("defaultAudioLanguage" in profile) {
    profile.playDefaultAudioTrack = resolveRow(
      "playDefaultAudioTrack",
      context,
    ).referenceValue;
  }
  return { keys, app, profile, seerr, erased, profileLeft };
};
