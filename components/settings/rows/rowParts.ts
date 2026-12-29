/**
 * What the row model says of a setting, in the words and shapes a row draws.
 * The phone's rows and the TV's both start here.
 */
import type { TFunction } from "i18next";
import { ORIGINAL_LANGUAGE } from "@/utils/jellyfin/serverVersion";
import { isInternal, SETTINGS_REGISTRY } from "@/utils/settings/registry";
import type { RowState } from "@/utils/settings/rowModel";
import type { SettingControl, SettingKey } from "@/utils/settings/types";
import type { RowLook } from "./look";
import { type OptionEnv, optionsOf, type ResolvedOption } from "./options";

export const lookOf = <K extends SettingKey>(
  row: RowState<K>,
  t: TFunction,
): RowLook => ({
  rowTestID: `setting-row-${row.key}`,
  testID: `setting-${row.key}`,
  title: t(row.titleKey),
  description: row.descriptionKey ? t(row.descriptionKey) : undefined,
  notice: row.disabledReason
    ? { text: t(row.disabledReason), locked: row.locked }
    : undefined,
  dimmed: row.disabled,
  canOpen: row.canOpen,
  changed: row.changed,
});

/** A key or a password: masked, never read aloud. */
export const isSecret = (key: SettingKey): boolean => {
  const entry = SETTINGS_REGISTRY[key];
  return !isInternal(entry) && entry.secret === true;
};

/** The original language, offered after none on a server that resolves it (Jellyfin 12). */
const withOriginalLanguage = (
  options: readonly ResolvedOption[],
  t: TFunction,
): ResolvedOption[] => {
  const original = {
    value: { ThreeLetterISOLanguageName: ORIGINAL_LANGUAGE },
    label: t("home.settings.audio.original_language"),
  };
  const none = options.findIndex((option) => option.value === null) + 1;
  return [...options.slice(0, none), original, ...options.slice(none)];
};

/** The choices of a row, the original language among them where the server offers it. */
export const choicesOf = <K extends SettingKey>(
  row: RowState<K>,
  env: OptionEnv,
): ResolvedOption[] => {
  const options = optionsOf(row.control as SettingControl<unknown>, env);
  return row.offersOriginalLanguage
    ? withOriginalLanguage(options, env.t)
    : options;
};
