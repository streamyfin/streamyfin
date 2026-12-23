import type { ScrollViewProps } from "react-native";
import { useTVBelowTabBarContentTop } from "@/components/tv/TVBelowTabBar";
import { TV_SETTINGS_CONTENT_TOP } from "@/constants/Settings";
import { TVPadding } from "@/constants/TVSizes";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { scaleSize } from "@/utils/scaleSize";

/** What scrolls the rows of a page: room around the one under the focus. */
export const useTVRowsList = (): ScrollViewProps => {
  const insets = useSafeAreaInsets();
  const top = useTVBelowTabBarContentTop(TV_SETTINGS_CONTENT_TOP);
  const bottom = insets.bottom + scaleSize(60);
  return {
    showsVerticalScrollIndicator: false,
    // Android stops a focused row flush with the edge of the screen. The fade
    // keeps every row as far from it as the last one.
    fadingEdgeLength: bottom,
    contentContainerStyle: {
      paddingTop: top,
      paddingBottom: bottom,
      paddingLeft: scaleSize(TVPadding.scale * 2),
      paddingRight: insets.right + scaleSize(TVPadding.horizontal),
      gap: scaleSize(8),
    },
  };
};
