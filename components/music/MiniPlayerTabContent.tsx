import type { ReactNode } from "react";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { miniPlayerPlacement } from "@/utils/miniPlayer/miniPlayerPlacement";

interface Props {
  children: ReactNode;
}

// The TV has no music player, so no mini player either: nothing of it loads.
const phone = Platform.isTV
  ? null
  : {
      MiniPlayerBar: (
        require("@/components/music/MiniPlayerBar") as typeof import("@/components/music/MiniPlayerBar")
      ).MiniPlayerBar,
      useMiniPlayerSource: (
        require("@/hooks/useMiniPlayerSource") as typeof import("@/hooks/useMiniPlayerSource")
      ).useMiniPlayerSource,
    };

/**
 * A tab's pages with the mini player docked under them. It lives inside the
 * tab, not over the tab bar: iOS floats the tabs over a tab's content, which
 * is what puts the bar's surface behind them with every tab still in reach.
 */
export const MiniPlayerTabContent = phone
  ? ({ children }: Props) => {
      const { MiniPlayerBar, useMiniPlayerSource } = phone;
      const shown = useMiniPlayerSource() !== null;
      const insets = useSafeAreaInsets();
      const { width: windowWidth } = useWindowDimensions();
      const placement = miniPlayerPlacement({
        isPad: Platform.OS === "ios" && Platform.isPad,
        width: windowWidth,
        // Android's tabs stop the content above them, system bar included; the
        // inset read here is the window's and would count that bar again.
        bottomInset: Platform.OS === "android" ? 0 : insets.bottom,
      });
      const { width, height, bottom } = placement;
      // iOS pages end above the tabs once the bar is there, and the tab's
      // inset, which counts the tabs, would leave them that much empty at the
      // bottom: a provider of their own, always mounted, measures what is left
      // to them. Android's keep the window's inset they always read.
      const Pages = Platform.OS === "android" ? View : SafeAreaProvider;

      return (
        <View style={{ flex: 1 }}>
          {/* First child, down to the Stack: iOS looks there for the list its
              tabs follow. */}
          <Pages
            testID='mini-player-pages'
            style={{ flex: 1, marginBottom: shown ? placement.reserved : 0 }}
          >
            {children}
          </Pages>
          {shown ? (
            <View
              testID='mini-player-box'
              style={{
                position: "absolute",
                left: (windowWidth - width) / 2,
                width,
                height,
                bottom,
                borderRadius: placement.radius,
                overflow: "hidden",
              }}
            >
              <MiniPlayerBar />
              {placement.kind === "centered" ? (
                <View
                  pointerEvents='none'
                  style={[
                    StyleSheet.absoluteFill,
                    {
                      borderRadius: placement.radius,
                      borderWidth: 1,
                      borderColor: "rgba(255, 255, 255, 0.1)",
                    },
                  ]}
                />
              ) : null}
            </View>
          ) : null}
        </View>
      );
    }
  : ({ children }: Props) => <>{children}</>;
