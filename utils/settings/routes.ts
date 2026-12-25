import type { PageId } from "./types";

/** The settings home of the phone. */
export const SETTINGS_HOME_ROUTE = "/settings";

/** Where a page of the layout opens on the phone: its id after the home. */
export const settingsPageRoute = (page: PageId) =>
  `${SETTINGS_HOME_ROUTE}/${page}` as const;
