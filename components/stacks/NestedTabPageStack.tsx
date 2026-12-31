import { Stack } from "expo-router";
import type { TFunction } from "i18next";
import type { ComponentProps } from "react";
import { Platform } from "react-native";
import { HeaderBackButton } from "@/components/common/HeaderBacking";
import { Colors } from "@/constants/Colors";

type ICommonScreenOptions = ComponentProps<typeof Stack.Screen>["options"];

/** iOS 26 and later blur what scrolls under the bar by themselves. */
const HAS_SCROLL_EDGE_EFFECT =
  Platform.OS === "ios" && Number.parseInt(String(Platform.Version), 10) >= 26;

/**
 * Applied via `<Stack screenOptions={...}>` in every tab layout.
 *
 * The native stack renders its own back button, aligned by UIKit / the Android
 * Toolbar, so screens must never supply a custom `headerLeft` just to go back —
 * that is what knocked every header out of alignment. These two options are all
 * it takes to match the app's look: a white chevron with no back title.
 *
 * What scrolls under the transparent bar is blurred by the system, never by a
 * scrim of our own: the scroll edge effect on iOS 26 and later, and before that
 * the bar's own material, which `headerLargeStyle` clears at the top of a page.
 */
export const stackScreenOptions: ICommonScreenOptions = {
  headerTintColor: Colors.foreground,
  headerBackButtonDisplayMode: "minimal",
  headerBlurEffect: HAS_SCROLL_EDGE_EFFECT
    ? "none"
    : "systemChromeMaterialDark",
  headerLargeStyle: { backgroundColor: "transparent" },
  // Left to itself the system ends the blur in a hard line under a title.
  scrollEdgeEffects: { top: "soft" },
  // On TV, UINavigationController must never lay out its opaque bar: it first
  // frames the stack at the bar's 104pt height, then relayouts full-screen,
  // which is the visible upward jump on tab mount.
  ...(Platform.isTV
    ? { headerShown: false, headerTransparent: Platform.OS === "ios" }
    : {}),
};

/** Index screens of the TV tab stacks — same reason as `stackScreenOptions`. */
export const tvTabIndexScreenOptions: ICommonScreenOptions = {
  headerShown: false,
  headerTransparent: Platform.OS === "ios",
};

export const commonScreenOptions: ICommonScreenOptions = {
  title: "",
  headerShown: !Platform.isTV,
  headerTransparent: Platform.OS === "ios",
  headerShadowVisible: false,
};

/** Pages whose picture goes up under the header, on Android too. */
const pictureScreenOptions: ICommonScreenOptions = {
  ...commonScreenOptions,
  ...(Platform.OS === "android" && !Platform.isTV
    ? {
        headerTransparent: true,
        headerStyle: { backgroundColor: "transparent" },
        // The exception to the rule above: the page puts a pill behind its
        // buttons, and the Toolbar's arrow neither takes one nor lines up.
        headerLeft: ({ canGoBack }) =>
          canGoBack ? <HeaderBackButton /> : null,
      }
    : {}),
};

const pictureRoutes = ["items/page", "series/[id]"];

const routes = [
  "persons/[personId]",
  "studios/[studioId]",
  "items/page",
  "series/[id]",
  "music/album/[albumId]",
  "music/artist/[artistId]",
  "music/playlist/[playlistId]",
  "music/folder/[folderId]",
  "playlist/[libraryId]",
  "audiobooks/book/[bookId]",
  "audiobooks/author/[author]",
  // The Seerr page opens from library series pages too, not only from search —
  // an undeclared screen falls back to the route name as its title.
  "seerr/page",
  "seerr/person/[personId]",
  "seerr/company/[companyId]",
  "seerr/genre/[genreId]",
  "watchlists/[watchlistId]",
];

export const nestedTabPageScreenOptions: Record<string, ICommonScreenOptions> =
  Object.fromEntries(
    routes.map((route) => [
      route,
      pictureRoutes.includes(route)
        ? pictureScreenOptions
        : commonScreenOptions,
    ]),
  );

const watchlistSheetOptions: ICommonScreenOptions = {
  presentation: "modal",
  headerShown: !Platform.isTV,
  headerStyle: { backgroundColor: Colors.surface },
  headerTintColor: Colors.foreground,
  contentStyle: { backgroundColor: Colors.surface },
};

/**
 * The watchlist create and edit sheets. They sit in the shared group with the
 * watchlist itself, so they open over the tab that asked for them instead of
 * switching to another one.
 */
export const watchlistSheetScreenOptions = (
  t: TFunction,
): Record<string, ICommonScreenOptions> => ({
  "watchlists/create": {
    ...watchlistSheetOptions,
    title: t("watchlists.create_title"),
  },
  "watchlists/edit/[watchlistId]": {
    ...watchlistSheetOptions,
    title: t("watchlists.edit_title"),
  },
});
