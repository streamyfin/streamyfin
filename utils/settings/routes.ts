import type { PageId } from "./types";

/** The settings home of the phone. */
export const SETTINGS_HOME_ROUTE = "/settings";

/** Where a page of the layout opens on the phone: its id after the home. */
export const settingsPageRoute = (page: PageId) =>
  `${SETTINGS_HOME_ROUTE}/${page}` as const;

/** The settings home of the TV: its Settings tab. */
export const TV_SETTINGS_HOME_ROUTE = "/(auth)/(tabs)/(tv-settings)";

/** Where a page opens on the TV: in the stack of its Settings tab, over the tab's own page. */
export const tvSettingsPageRoute = (page: PageId) =>
  `/(auth)/(tabs)/(tv-settings)/${page}` as const;
/** The choices of one setting, given in `tvSettingChoiceAtom`. */
export const TV_SETTING_CHOICE_ROUTE =
  "/(auth)/(tabs)/(tv-settings)/setting-choice";
/** What the app logged, over the logs page. */
export const TV_LOGS_ROUTE = "/(auth)/(tabs)/(tv-settings)/logs-viewer";
/** The question given in `tvConfirmAtom`, over the page that asks it. */
export const TV_CONFIRM_ROUTE = "/(auth)/(tabs)/(tv-settings)/confirm";
/** The search of the settings, over the tab's own page. */
export const TV_SETTINGS_SEARCH_ROUTE =
  "/(auth)/(tabs)/(tv-settings)/settings-search";
