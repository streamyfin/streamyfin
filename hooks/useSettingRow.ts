import { useStore } from "jotai";
import { useMemo } from "react";
import { Platform } from "react-native";
import {
  effectiveSettingsAtom,
  getActivePlayerType,
  isNativeChromeActive,
  type PluginLockableSettings,
  pluginSettingsAtom,
  readPluginValue,
  type Settings,
  useSettings,
} from "@/utils/atoms/settings";
import { isInternal, SETTINGS_REGISTRY } from "@/utils/settings/registry";
import {
  platformFamilyOf,
  type RowContext,
  type RowState,
  resolveRow,
  tvosVersionOf,
} from "@/utils/settings/rowModel";
import type { SettingKey } from "@/utils/settings/types";

/** What a settings page learns once and hands to each of its rows. */
export interface SettingRowEnv {
  /** Whether the server offers SyncPlay, from useSyncPlay. */
  readonly syncPlay: boolean;
  /** The Jellyfin server's version, null until it is known. */
  readonly serverVersion: string | null;
  /**
   * The page's one Jellyfin profile writer, from useMediaPreferences. Not
   * called per row: each call seeds the profile and runs its own queries.
   */
  readonly updateMediaSettings: (update: Partial<Settings>) => void;
  /** Rows whose choices are still loading: greyed and closed until they come. */
  readonly loading?: ReadonlySet<SettingKey>;
}

export interface SettingRow<K extends SettingKey> extends RowState<K> {
  /** Writes through the row's path; does nothing while the row cannot open. */
  readonly set: (value: Settings[K]) => void;
}

const contextOf = (
  settings: Settings,
  plugin: PluginLockableSettings | undefined,
  syncPlay: boolean,
  serverVersion: string | null,
): RowContext => ({
  platform: platformFamilyOf(Platform),
  settings,
  plugin,
  player: isNativeChromeActive(settings) ? "native" : "classic",
  engine: getActivePlayerType(settings),
  syncPlay,
  tvosVersion: tvosVersionOf(Platform),
  serverVersion,
  normalize: readPluginValue,
});

/** The six settings that mirror the Jellyfin profile go to the server with it. */
const writesToProfile = (key: SettingKey): boolean => {
  const entry = SETTINGS_REGISTRY[key];
  return !isInternal(entry) && entry.write === "media";
};

/** What every row of a page reads: the page decides with it which rows show. */
export const useRowContext = ({
  syncPlay,
  serverVersion,
}: Pick<SettingRowEnv, "syncPlay" | "serverVersion">): RowContext => {
  const { settings, pluginSettings } = useSettings();
  return useMemo(
    () => contextOf(settings, pluginSettings, syncPlay, serverVersion),
    [settings, pluginSettings, syncPlay, serverVersion],
  );
};

/** One settings row, for the phone and the TV alike, and its write. */
export const useSettingRow = <K extends SettingKey>(
  key: K,
  env: SettingRowEnv,
): SettingRow<K> => {
  const store = useStore();
  const { settings, updateSettings, pluginSettings } = useSettings();
  const { syncPlay, serverVersion, updateMediaSettings } = env;
  const loading = env.loading?.has(key) === true;

  const state = useMemo(
    () =>
      resolveRow(
        key,
        contextOf(settings, pluginSettings, syncPlay, serverVersion),
      ),
    [key, settings, pluginSettings, syncPlay, serverVersion],
  );

  const set = (value: Settings[K]) => {
    // Read at the write, not from this render: a picker left open calls the
    // set of an earlier one, and a lock may have landed since.
    const now = resolveRow(
      key,
      contextOf(
        store.get(effectiveSettingsAtom),
        store.get(pluginSettingsAtom),
        syncPlay,
        serverVersion,
      ),
    );
    if (!now.canOpen || loading) return;
    const update = { [key]: value } as Partial<Settings>;
    if (writesToProfile(key)) updateMediaSettings(update);
    else updateSettings(update);
  };

  // The model knows no loading: a row waiting on its choices greys, without a reason to give.
  return loading
    ? { ...state, disabled: true, canOpen: false, set }
    : { ...state, set };
};
