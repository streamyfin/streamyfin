import type { NativeStackNavigationOptions } from "expo-router";
import { Platform } from "react-native";

/**
 * Options of the player route in the root stack (`app/_layout.tsx`).
 *
 * On iOS 26 react-native-screens turns the full width back swipe on for every
 * screen that leaves it unset, so a horizontal swipe anywhere in the player
 * closed it mid playback. The player owns its swipes (seek, brightness,
 * volume) and closes through its own button, so no swipe pops it on a phone
 * or a tablet. tvOS is left as it was: no swipe reaches it, and the same flag
 * gates its presses.
 *
 * The page turns to landscape as it opens, and UIKit cancels its own push when
 * the turn lands right after it: the page comes off and back on, cut in half
 * meanwhile. react-native-screens animates a fade itself, and no turn cancels
 * that one.
 */
export const playerRouteOptions = (): NativeStackNavigationOptions => ({
  headerShown: false,
  title: "",
  header: () => null,
  ...(Platform.OS === "ios" &&
    !Platform.isTV && { gestureEnabled: false, animation: "fade" }),
});
