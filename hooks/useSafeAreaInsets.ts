import { useMemo } from "react";
import { Platform } from "react-native";
import {
  type EdgeInsets,
  useSafeAreaInsets as useRawSafeAreaInsets,
} from "react-native-safe-area-context";
import { TVOS_TAB_BAR_TOP_INSET } from "@/constants/Values";
import { scaleSize } from "@/utils/scaleSize";

/**
 * Read the current safe area on any platform. Set `reserveTVTabBar` for a
 * layout that supplies its own top padding under the native Apple TV tabs.
 * UIKit-adjusted scroll views already reserve that space.
 */
export function useSafeAreaInsets({
  reserveTVTabBar = false,
}: {
  reserveTVTabBar?: boolean;
} = {}): EdgeInsets {
  const insets = useRawSafeAreaInsets();
  const top =
    reserveTVTabBar && Platform.isTV && Platform.OS === "ios"
      ? Math.max(insets.top, scaleSize(TVOS_TAB_BAR_TOP_INSET))
      : insets.top;
  return useMemo(
    () => (top === insets.top ? insets : { ...insets, top }),
    [insets, top],
  );
}
