import type { ViewStyle } from "react-native";
import { useTVBelowTabBarContentTop } from "@/components/tv/TVBelowTabBar";
import { TV_SETTINGS_CONTENT_TOP } from "@/constants/Settings";
import { TVPadding } from "@/constants/TVSizes";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { scaleSize } from "@/utils/scaleSize";

/** Around the rows of a page: room for the one under the focus to grow. */
export const useTVRowsStyle = (): ViewStyle => {
  const insets = useSafeAreaInsets();
  const top = useTVBelowTabBarContentTop(TV_SETTINGS_CONTENT_TOP);
  return {
    paddingTop: top,
    paddingBottom: insets.bottom + scaleSize(60),
    paddingLeft: scaleSize(TVPadding.scale * 2),
    paddingRight: insets.right + scaleSize(TVPadding.horizontal),
    gap: scaleSize(8),
  };
};
