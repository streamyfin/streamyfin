import { Platform } from "react-native";
import { TV_SETTINGS_HOME_ROUTE } from "@/utils/settings/routes";

/**
 * The link Android opened the app with when the music notification, or the
 * system media controls, were tapped while react-native-track-player played
 * music (removed since): it gave it to its media session. Nothing in the app
 * answers to it, yet Expo Router would read its host as a one-word path, which
 * the library route takes as a library id.
 */
const MUSIC_PLAYER_LINK = /^trackplayer:/i;

/** `/settings` and the pages under it, with or without the app's scheme and the route groups. */
const SETTINGS_LINK =
  /^(?:streamyfin:)?\/*(?:\([^/)]+\)\/)*settings(?:[/?#]|$)/;

/**
 * What Expo Router does with a link the system opens the app with
 * (app/+native-intent.ts). A falsy answer leaves the app where it was, or
 * starts it where the launcher would. Covered by utils/nativeIntent.test.ts,
 * and against the app's own routes by utils/appLinking.test.ts.
 */
export const redirectSystemPath = ({
  path,
}: {
  path: string;
  initial: boolean;
}): string | null => {
  // The notification only brings the app back: the player it stands for is
  // the mini player's to open.
  if (MUSIC_PLAYER_LINK.test(path)) return null;
  // Those pages are the phone's, in a tab a TV does not have. Not a redirect in
  // the route: Apple TV's native tabs drop a page of a hidden tab and show Home.
  // Every link opens the menu: a page opened alone has no menu under it for Back.
  if (Platform.isTV && SETTINGS_LINK.test(path)) return TV_SETTINGS_HOME_ROUTE;
  return path;
};
