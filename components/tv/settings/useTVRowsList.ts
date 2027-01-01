import type { ScrollViewProps } from "react-native";
import { useTVBelowTabBarContentTop } from "@/components/tv/TVBelowTabBar";
import { TV_SETTINGS_CONTENT_TOP } from "@/constants/Settings";
import { TVPadding } from "@/constants/TVSizes";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { scaleSize } from "@/utils/scaleSize";

/** The space between a page's field and what is under it. */
export const useTVUnderFieldTop = () => scaleSize(16);

/** What scrolls the rows of a page: room around the one under the focus. */
export const useTVRowsList = ({
  underField = false,
}: {
  /** The page has a field above its rows, which already clears the tab bar. */
  readonly underField?: boolean;
} = {}): ScrollViewProps => {
  const insets = useSafeAreaInsets();
  const top = useTVBelowTabBarContentTop(TV_SETTINGS_CONTENT_TOP);
  const underFieldTop = useTVUnderFieldTop();
  const bottom = insets.bottom + scaleSize(60);
  return {
    showsVerticalScrollIndicator: false,
    // Android stops a focused row flush with the edge of the screen. The fade
    // keeps every row as far from it as the last one.
    fadingEdgeLength: bottom,
    contentContainerStyle: {
      paddingTop: underField ? underFieldTop : top,
      paddingBottom: bottom,
      paddingLeft: scaleSize(TVPadding.pageScale * 2),
      paddingRight: insets.right + scaleSize(TVPadding.horizontal),
      gap: scaleSize(8),
    },
  };
};
