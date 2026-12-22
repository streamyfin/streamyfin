import { useIsFocused } from "expo-router";
import { useAtom } from "jotai";
import { type ReactNode, useEffect, useRef } from "react";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import {
  SafeAreaProvider,
  useSafeAreaFrame,
} from "react-native-safe-area-context";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { miniPlayerBottomInsetsAtom } from "@/utils/atoms/miniPlayer";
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

const sizeKey = ({ width, height }: { width: number; height: number }) =>
  `${width}x${height}`;

/**
 * The tab's bottom inset, as the tab on screen reads it: iOS measures the
 * others late, once they are shown, and their bar would jump under the eye.
 */
const useTabBottomInset = () => {
  const { bottom } = useSafeAreaInsets();
  const frame = useSafeAreaFrame();
  const window = useWindowDimensions();
  const [known, setKnown] = useAtom(miniPlayerBottomInsetsAtom);
  // Kept under the size measured with it: while the phone turns, the window
  // already has its new size and the inset is still the old one.
  const measured = sizeKey(frame);
  const mounted = useRef(false);
  // iOS sends the other tabs their new size with their old inset, so the tab
  // on screen alone speaks. Read in the effect: coming on screen measures
  // nothing by itself.
  const onScreen = useRef(false);
  onScreen.current = useIsFocused();

  useEffect(() => {
    // What a tab mounts with may be short of the tabs, what iOS measures next
    // is right: the first never lowers the inset, the others replace it.
    const first = !mounted.current;
    mounted.current = true;
    if (!onScreen.current) return;
    setKnown((insets) => {
      const kept = insets[measured] ?? 0;
      return bottom === kept || (first && bottom < kept)
        ? insets
        : { ...insets, [measured]: bottom };
    });
  }, [bottom, measured, setKnown]);

  return known[sizeKey(window)] ?? bottom;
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
      const tabBottomInset = useTabBottomInset();
      const { width: windowWidth } = useWindowDimensions();
      const placement = miniPlayerPlacement({
        isPad: Platform.OS === "ios" && Platform.isPad,
        width: windowWidth,
        // Android's tabs stop the content above them, system bar included; the
        // inset read here is the window's and would count that bar again.
        bottomInset: Platform.OS === "android" ? 0 : tabBottomInset,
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
