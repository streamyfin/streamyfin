import type { PageId } from "./types";

/** The settings home of the phone. */
export const SETTINGS_HOME_ROUTE = "/settings";

/** Where a page of the layout opens on the phone: its id after the home. */
export const settingsPageRoute = (page: PageId) =>
  `${SETTINGS_HOME_ROUTE}/${page}` as const;

/** The TV's pages are in the stack of its Settings tab, over the tab's own page. */
export const TV_AUDIO_SUBTITLES_ROUTE =
  "/(auth)/(tabs)/(tv-settings)/audio-subtitles";
/** The choices of one setting, given in `tvSettingChoiceAtom`. */
export const TV_SETTING_CHOICE_ROUTE =
  "/(auth)/(tabs)/(tv-settings)/setting-choice";
