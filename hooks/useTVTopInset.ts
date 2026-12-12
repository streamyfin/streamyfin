import { Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TVOS_TAB_BAR_TOP_INSET } from "@/constants/TVSizes";
import { scaleSize } from "@/utils/scaleSize";

/**
 * Top safe-area inset floored for tvOS's native tab bar.
 *
 * On tvOS, `useSafeAreaInsets().top` first reports only the 60pt overscan
 * inset. UITabBarController then lays the tab bar out at 157pt, which used
 * to move every tab page down by 97pt. Android TV already reports its final
 * inset, so it passes through unchanged.
 */
export function useTVTopInset(): number {
  const insets = useSafeAreaInsets();
  if (!Platform.isTV || Platform.OS !== "ios") return insets.top;
  return Math.max(insets.top, scaleSize(TVOS_TAB_BAR_TOP_INSET));
}
