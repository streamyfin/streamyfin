import { useAtomValue, useStore } from "jotai";
import { useLayoutEffect, useMemo, useRef } from "react";
import { Platform } from "react-native";
import {
  effectiveSettingsAtom,
  getActivePlayerType,
  isNativeChromeActive,
  type PluginLockableSettings,
  pluginSettingsAtom,
  readPluginValue,
  type Settings,
  settingsAtom,
  useSettings,
} from "@/utils/atoms/settings";
import { isInternal, SETTINGS_REGISTRY } from "@/utils/settings/registry";
import {
  androidApiOf,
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
  stored: Partial<Settings> | null,
  plugin: PluginLockableSettings | undefined,
  syncPlay: boolean,
  serverVersion: string | null,
): RowContext => ({
  platform: platformFamilyOf(Platform),
  settings,
  stored,
  plugin,
  player: isNativeChromeActive(settings) ? "native" : "classic",
  engine: getActivePlayerType(settings),
  syncPlay,
  tvosVersion: tvosVersionOf(Platform),
  androidApi: androidApiOf(Platform),
  serverVersion,
  normalize: readPluginValue,
});

/** What a row reads, as the store holds it now: for a write, which comes after the render. */
export const rowContextNow = (
  store: ReturnType<typeof useStore>,
  {
    syncPlay,
    serverVersion,
  }: Pick<SettingRowEnv, "syncPlay" | "serverVersion">,
): RowContext =>
  contextOf(
    store.get(effectiveSettingsAtom),
    store.get(settingsAtom),
    store.get(pluginSettingsAtom),
    syncPlay,
    serverVersion,
  );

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
  const stored = useAtomValue(settingsAtom);
  return useMemo(
    () => contextOf(settings, stored, pluginSettings, syncPlay, serverVersion),
    [settings, stored, pluginSettings, syncPlay, serverVersion],
  );
};

/** One settings row, for the phone and the TV alike, and its write. */
export const useSettingRow = <K extends SettingKey>(
  key: K,
  env: SettingRowEnv,
): SettingRow<K> => {
  const store = useStore();
  const { settings, updateSettings, pluginSettings } = useSettings();
  const stored = useAtomValue(settingsAtom);
  const { syncPlay, serverVersion } = env;
  // Kept once on screen: React can drop a render, and its env with it.
  const latestEnv = useRef(env);
  useLayoutEffect(() => {
    latestEnv.current = env;
  }, [env]);
  const loading = env.loading?.has(key) === true;

  const state = useMemo(
    () =>
      resolveRow(
        key,
        contextOf(settings, stored, pluginSettings, syncPlay, serverVersion),
      ),
    [key, settings, stored, pluginSettings, syncPlay, serverVersion],
  );

  const set = (value: Settings[K]) => {
    // Read at the write, not from this render: a picker left open calls the
    // set of an earlier one, and a lock may have landed since, or the page
    // may have changed.
    const page = latestEnv.current;
    const now = resolveRow(key, rowContextNow(store, page));
    if (!now.canOpen || page.loading?.has(key)) return;
    const update = { [key]: value } as Partial<Settings>;
    if (writesToProfile(key)) page.updateMediaSettings(update);
    else updateSettings(update);
  };

  // The model knows no loading: a row waiting on its choices greys, without a reason to give.
  return loading
    ? { ...state, disabled: true, canOpen: false, set }
    : { ...state, set };
};
