import { Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TVOS_TAB_BAR_TOP_INSET } from "@/constants/TVSizes";
import { scaleSize } from "@/utils/scaleSize";

/**
 * Keep the Home hero height and backdrop request stable on tvOS.
 *
 * On tvOS, `useSafeAreaInsets().top` first reports only the 60pt overscan
 * inset. Reserve the native tab bar's 157pt from the first Home render.
 * Other tabs use their measured inset so they keep their own spacing.
 */
export function useTVHomeTopInset(): number {
  const insets = useSafeAreaInsets();
  if (!Platform.isTV || Platform.OS !== "ios") return insets.top;
  return Math.max(insets.top, scaleSize(TVOS_TAB_BAR_TOP_INSET));
}
