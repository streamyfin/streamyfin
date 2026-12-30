import { Platform, useWindowDimensions } from "react-native";
import {
  PLAYER_PANEL_MIN_PAGE_WIDTH,
  PLAYER_PANEL_RESERVE,
} from "@/constants/PlayerPanel";
import { TAB_BAR_SHORTENS_FROM_IOS } from "@/constants/TabBar";
import { TabBarPlacement } from "@/modules/system-volume/TabBarPlacement";

/** A couched iPad window wide enough for the panel and a page beside it. */
export const playerPanelFits = ({
  isPad,
  width,
  height,
}: {
  isPad: boolean;
  width: number;
  height: number;
}): boolean =>
  isPad &&
  width > height &&
  width - PLAYER_PANEL_RESERVE >= PLAYER_PANEL_MIN_PAGE_WIDTH;

/** The same for the app's window. Never on Catalyst: it says it is an iPad, and its native side refuses the panel's screens. */
export const usePlayerPanelFits = (): boolean => {
  const { width, height } = useWindowDimensions();
  return playerPanelFits({
    isPad: Platform.OS === "ios" && Platform.isPad && !Platform.isMacCatalyst,
    width,
    height,
  });
};

/** Where a player's screen stands. */
export type PlayerScreenPlace = "panel" | "fullScreen";

export const playerScreenPlace = ({
  fits,
  expanded,
}: {
  fits: boolean;
  expanded: boolean;
}): PlayerScreenPlace => (fits && !expanded ? "panel" : "fullScreen");

/** What a screen's config says of its place: nothing on Android, which has no panel. */
export const screenStand = (
  place: PlayerScreenPlace,
  closesToPanel: boolean,
): { place?: PlayerScreenPlace; closesToPanel?: boolean } =>
  Platform.OS === "ios" ? { place, closesToPanel } : {};

/** Whether a screen may open without a press: always off a window that fits a panel, there only while pinned. */
export const opensByItself = ({
  fits,
  pinned,
}: {
  fits: boolean;
  pinned: boolean;
}): boolean => !fits || pinned;

/**
 * iPadOS 27 and later: the tabs are a capsule the app can shorten, with room
 * beside it. iPadOS 26 draws the same one, and hangs once its bar is shorter
 * than the window (`TabBarPlacement.swift`).
 */
export const tabsAreCapsule: boolean =
  TabBarPlacement !== null &&
  Number.parseInt(String(Platform.Version), 10) >= TAB_BAR_SHORTENS_FROM_IOS;
