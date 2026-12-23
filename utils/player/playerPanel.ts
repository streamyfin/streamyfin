import { Platform, useWindowDimensions } from "react-native";
import {
  PLAYER_PANEL_MIN_PAGE_WIDTH,
  PLAYER_PANEL_RESERVE,
} from "@/constants/PlayerPanel";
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

/** The same for the app's window. */
export const usePlayerPanelFits = (): boolean => {
  const { width, height } = useWindowDimensions();
  return playerPanelFits({
    isPad: Platform.OS === "ios" && Platform.isPad,
    width,
    height,
  });
};

/** iPadOS 26 and later: the tabs are a capsule, with room beside it. */
export const tabsAreCapsule: boolean =
  TabBarPlacement !== null &&
  Number.parseInt(String(Platform.Version), 10) >= 26;
