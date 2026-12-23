import {
  MINI_PLAYER_BESIDE_HEIGHT,
  MINI_PLAYER_HEIGHT,
  MINI_PLAYER_PAD_BOTTOM,
  MINI_PLAYER_PAD_RADIUS,
  MINI_PLAYER_PAD_SIDE_MARGIN,
  MINI_PLAYER_PAD_TABS_MIN_HEIGHT,
  MINI_PLAYER_PAD_WIDTH,
} from "@/constants/MiniPlayer";
import {
  PLAYER_PANEL_RESERVE,
  PLAYER_PANEL_WIDTH,
} from "@/constants/PlayerPanel";

export interface MiniPlayerPlacement {
  kind: "docked" | "centered" | "beside";
  left: number;
  width: number;
  bottom: number;
  height: number;
  radius: number;
  /** What the tab's pages give up at their bottom: they end at a docked bar. */
  reserved: number;
  /**
   * What a floating bar covers of pages that go on under it: the end of a list
   * keeps that much clear, so its last row shows above the bar.
   */
  covered: number;
}

/**
 * Where the bar sits in a tab. `bottomInset` is what covers the bottom of the
 * tab's content: iOS floats its tabs over it, so the bar's surface goes on
 * behind them, down to the edge of the screen, with its row above them. An
 * iPad with its tabs at the top has the bar float instead: `windowBottomInset`,
 * what covers the window itself, tells whether `bottomInset` counts tabs.
 * `besideTabs` is for tabs that leave the panel's room free at their right.
 */
export const miniPlayerPlacement = ({
  isPad,
  width,
  bottomInset,
  windowBottomInset,
  besideTabs,
}: {
  isPad: boolean;
  width: number;
  bottomInset: number;
  windowBottomInset: number;
  besideTabs: boolean;
}): MiniPlayerPlacement => {
  const tabsAtBottom =
    bottomInset - windowBottomInset >= MINI_PLAYER_PAD_TABS_MIN_HEIGHT;
  if (besideTabs && tabsAtBottom) {
    return {
      kind: "beside",
      left: width - PLAYER_PANEL_RESERVE,
      width: PLAYER_PANEL_WIDTH,
      // The tab's inset starts at the top of the capsule: so does the bar.
      bottom: bottomInset - MINI_PLAYER_BESIDE_HEIGHT,
      height: MINI_PLAYER_BESIDE_HEIGHT,
      radius: MINI_PLAYER_PAD_RADIUS,
      // The pages go on under it as they do under the tabs, whose own inset
      // already keeps the end of their lists clear.
      reserved: 0,
      covered: 0,
    };
  }
  if (isPad && !tabsAtBottom) {
    const barWidth = Math.min(
      MINI_PLAYER_PAD_WIDTH,
      width - 2 * MINI_PLAYER_PAD_SIDE_MARGIN,
    );
    return {
      kind: "centered",
      left: (width - barWidth) / 2,
      width: barWidth,
      bottom: MINI_PLAYER_PAD_BOTTOM,
      height: MINI_PLAYER_HEIGHT,
      radius: MINI_PLAYER_PAD_RADIUS,
      reserved: 0,
      covered: MINI_PLAYER_PAD_BOTTOM + MINI_PLAYER_HEIGHT,
    };
  }
  const height = MINI_PLAYER_HEIGHT + bottomInset;
  return {
    kind: "docked",
    left: 0,
    width,
    bottom: 0,
    height,
    radius: 0,
    reserved: height,
    covered: 0,
  };
};
