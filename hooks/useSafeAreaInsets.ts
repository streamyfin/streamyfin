import { createContext, useContext, useMemo } from "react";
import { Platform } from "react-native";
import {
  type EdgeInsets,
  useSafeAreaInsets as useRawSafeAreaInsets,
} from "react-native-safe-area-context";
import { TVOS_TAB_BAR_TOP_INSET } from "@/constants/Values";
import { scaleSize } from "@/utils/scaleSize";

/**
 * True under the native tab navigator, set around `NativeTabsLayout` in
 * `app/(auth)/(tabs)/_layout.tsx`. Routes outside `(tabs)`, such as the player
 * and the TV modals, keep the default. A React Native `Modal` opened from a
 * tab screen inherits `true`, so a full-screen one on Apple TV must reset it.
 */
export const NativeTabContentContext = createContext(false);

/**
 * The window's own bottom inset, read above the native tabs in
 * `app/(auth)/(tabs)/_layout.tsx`: what a tab reads on top of it is its tabs.
 */
export const WindowBottomInsetContext = createContext(0);

/**
 * Read the current safe area on any platform. Under the native Apple TV tabs,
 * the top inset is the settled tab bar inset from the first render. A UIKit
 * adjusted scroll view already reserves that space and must not add it.
 */
export function useSafeAreaInsets(): EdgeInsets {
  const insets = useRawSafeAreaInsets();
  const underNativeTabs = useContext(NativeTabContentContext);
  const top =
    underNativeTabs && Platform.isTV && Platform.OS === "ios"
      ? Math.max(insets.top, scaleSize(TVOS_TAB_BAR_TOP_INSET))
      : insets.top;
  return useMemo(
    () => (top === insets.top ? insets : { ...insets, top }),
    [insets, top],
  );
}

/**
 * The bottom inset left for a list with `contentInsetAdjustmentBehavior` set to
 * `automatic` to add itself: none on iOS, which already did.
 */
export function useAdjustedListBottomInset(): number {
  const { bottom } = useSafeAreaInsets();
  return Platform.OS === "ios" ? 0 : bottom;
}
