import {
  MINI_PLAYER_HEIGHT,
  MINI_PLAYER_PAD_BOTTOM,
  MINI_PLAYER_PAD_RADIUS,
  MINI_PLAYER_PAD_SIDE_MARGIN,
  MINI_PLAYER_PAD_TABS_MIN_HEIGHT,
  MINI_PLAYER_PAD_WIDTH,
} from "@/constants/MiniPlayer";

export interface MiniPlayerPlacement {
  kind: "docked" | "centered";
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
 */
export const miniPlayerPlacement = ({
  isPad,
  width,
  bottomInset,
  windowBottomInset,
}: {
  isPad: boolean;
  width: number;
  bottomInset: number;
  windowBottomInset: number;
}): MiniPlayerPlacement => {
  const tabsAtBottom =
    bottomInset - windowBottomInset >= MINI_PLAYER_PAD_TABS_MIN_HEIGHT;
  if (isPad && !tabsAtBottom) {
    return {
      kind: "centered",
      width: Math.min(
        MINI_PLAYER_PAD_WIDTH,
        width - 2 * MINI_PLAYER_PAD_SIDE_MARGIN,
      ),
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
    width,
    bottom: 0,
    height,
    radius: 0,
    reserved: height,
    covered: 0,
  };
};
