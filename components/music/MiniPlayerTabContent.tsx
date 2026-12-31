import { useIsFocused } from "expo-router";
import { useAtom, useAtomValue, useStore } from "jotai";
import {
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import {
  SafeAreaProvider,
  useSafeAreaFrame,
} from "react-native-safe-area-context";
import { Colors } from "@/constants/Colors";
import {
  MINI_PLAYER_PLACE_WAIT_MS,
  MINI_PLAYER_PROGRESS_HEIGHT,
} from "@/constants/MiniPlayer";
import { PLAYER_PANEL_RESERVE } from "@/constants/PlayerPanel";
import {
  useSafeAreaInsets,
  WindowBottomInsetContext,
} from "@/hooks/useSafeAreaInsets";
import { TabBarPlacement } from "@/modules/system-volume/TabBarPlacement";
import { TabBottomInset } from "@/modules/system-volume/TabBottomInset";
import { miniPlayerBottomInsetsAtom } from "@/utils/atoms/miniPlayer";
import { playerPanelShownAtom } from "@/utils/atoms/playerPanel";
import { tabLabelsCutWidthsAtom } from "@/utils/atoms/tabBar";
import { writeErrorLog } from "@/utils/log";
import { miniPlayerPlacement } from "@/utils/miniPlayer/miniPlayerPlacement";
import { tabsAreCapsule, usePlayerPanelFits } from "@/utils/player/playerPanel";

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
 * `added` holds what TabBottomInset adds to it, which is not the tab's own.
 */
const useTabBottomInset = (added: RefObject<number>) => {
  const { bottom: total } = useSafeAreaInsets();
  const frame = useSafeAreaFrame();
  const window = useWindowDimensions();
  const [known, setKnown] = useAtom(miniPlayerBottomInsetsAtom);
  // Kept under the size measured with it: while the phone turns, the window
  // already has its new size and the inset is still the old one.
  const measured = sizeKey(frame);
  // Once per measure, with what was added when iOS took it: what this render
  // adds or removes shows in the next one only.
  // biome-ignore lint/correctness/useExhaustiveDependencies(measured): a new measure reads what was added again
  const bottom = useMemo(
    () => Math.max(0, total - added.current),
    [total, measured, added],
  );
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

/** Whether `pending` still is worth waiting for: no longer than `ms`. */
const useBoundedWait = (pending: boolean, ms: number) => {
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setOver(true), ms);
    return () => {
      clearTimeout(timer);
      setOver(false);
    };
  }, [pending, ms]);
  return pending && !over;
};

/** Each tab is told: the first one to hear of a cut label speaks for all. */
const useLabelsFit = (width: number) => {
  const store = useStore();
  return ({ nativeEvent: { cut } }: { nativeEvent: { cut: boolean } }) => {
    const widths = store.get(tabLabelsCutWidthsAtom);
    if (!cut || widths.includes(width)) return;
    store.set(tabLabelsCutWidthsAtom, [...widths, width]);
    writeErrorLog(
      `A label of the tab capsule was cut, the capsule stays short in a window ${width} wide`,
    );
  };
};

/**
 * A tab's pages with the mini player docked under them. It lives inside the
 * tab, not over the tab bar: iOS floats the tabs over a tab's content, which
 * is what puts the bar's surface behind them with every tab still in reach.
 */
export const MiniPlayerTabContent = phone
  ? ({ children }: Props) => {
      const { MiniPlayerBar, useMiniPlayerSource } = phone;
      const panelShown = useAtomValue(playerPanelShownAtom);
      const source = useMiniPlayerSource();
      const windowBottomInset = useContext(WindowBottomInsetContext);
      const added = useRef(0);
      const tabBottomInset = useTabBottomInset(added);
      const { width: windowWidth } = useWindowDimensions();
      const besideTabs = usePlayerPanelFits() && tabsAreCapsule;
      const onLabelsFit = useLabelsFit(windowWidth);
      const placement = miniPlayerPlacement({
        isPad: Platform.OS === "ios" && Platform.isPad,
        width: windowWidth,
        // Android's tabs stop the content above them, system bar included; the
        // inset read here is the window's and would count that bar again.
        bottomInset: Platform.OS === "android" ? 0 : tabBottomInset,
        windowBottomInset,
        besideTabs,
      });
      // The app holds the tabs at the bottom: a floating bar only means that iOS
      // has not counted them yet, and it would jump from there to its place.
      const unplaced = useBoundedWait(
        TabBarPlacement !== null && placement.kind === "centered",
        MINI_PLAYER_PLACE_WAIT_MS,
      );
      // The panel shows what plays already.
      const shown = source !== null && !panelShown && !unplaced;
      const raises = shown && placement.covered > 0 && TabBottomInset !== null;
      // As TabBottomInset counts it, which starts from the window's inset.
      added.current = raises
        ? Math.max(0, placement.covered - windowBottomInset)
        : 0;
      const { left, width, height, bottom } = placement;
      const beside = placement.kind === "beside";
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
          {/* Playing or not: an iPad has its tabs at the bottom either way. */}
          {TabBarPlacement ? (
            <TabBarPlacement
              testID='tab-bar-placement'
              reserve={besideTabs ? PLAYER_PANEL_RESERVE : 0}
              onLabelsFit={onLabelsFit}
              pointerEvents='none'
              style={StyleSheet.absoluteFill}
            />
          ) : null}
          {/* The pages go on under a floating bar: the end of their lists
              keeps what it covers clear. */}
          {raises && TabBottomInset ? (
            <TabBottomInset
              testID='mini-player-inset'
              inset={placement.covered}
              pointerEvents='none'
              style={StyleSheet.absoluteFill}
            />
          ) : null}
          {shown ? (
            <View
              testID='mini-player-box'
              style={{
                position: "absolute",
                left,
                width,
                height,
                bottom,
                borderRadius: placement.radius,
                overflow: "hidden",
              }}
            >
              <MiniPlayerBar
                rowHeight={
                  beside ? height - MINI_PLAYER_PROGRESS_HEIGHT : undefined
                }
              />
              {beside || placement.kind === "centered" ? (
                <View
                  pointerEvents='none'
                  style={[
                    StyleSheet.absoluteFill,
                    {
                      borderRadius: placement.radius,
                      borderWidth: 1,
                      borderColor: Colors.white10,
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
