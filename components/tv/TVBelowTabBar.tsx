import type { PropsWithChildren } from "react";
import { Platform, View } from "react-native";

import { TV_TOP_TAB_BAR_CLEARANCE, TVPadding } from "@/constants/TVSizes";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { scaleSize } from "@/utils/scaleSize";

// Only Android TV draws its tabs as a JS bar over the page. Apple TV's tab bar
// is native and opaque, and the page scrolls under it as it always has.
const tabBarOverPage = () => Platform.OS === "android";

/**
 * The part of a TV page below the top tab bar. On Android TV the bar has no
 * background, so a page that scrolled its text under it showed the text through
 * the tab labels; inside this area, what scrolls up is cut off where the bar
 * ends. On Apple TV it is a plain full-height area.
 */
export function TVBelowTabBar({ children }: PropsWithChildren) {
  const insets = useSafeAreaInsets();

  return (
    <View
      testID='tv-below-tab-bar'
      style={
        tabBarOverPage()
          ? {
              flex: 1,
              marginTop: insets.top + TV_TOP_TAB_BAR_CLEARANCE,
              overflow: "hidden",
            }
          : { flex: 1 }
      }
    >
      {children}
    </View>
  );
}

/**
 * Apple TV reserves the native tab bar inset on first render. On Android TV,
 * the area starts below the overlay, so the requested top includes that
 * clearance.
 */
export function useTVBelowTabBarContentTop(androidTop: number): number {
  const { top: topInset } = useSafeAreaInsets({ reserveTVTabBar: true });
  return tabBarOverPage()
    ? Math.max(0, androidTop - TV_TOP_TAB_BAR_CLEARANCE)
    : topInset + scaleSize(TVPadding.vertical);
}
