import {
  MINI_PLAYER_HEIGHT,
  MINI_PLAYER_PAD_BOTTOM,
  MINI_PLAYER_PAD_RADIUS,
  MINI_PLAYER_PAD_SIDE_MARGIN,
  MINI_PLAYER_PAD_WIDTH,
} from "@/constants/MiniPlayer";

export interface MiniPlayerPlacement {
  kind: "docked" | "centered";
  width: number;
  bottom: number;
  height: number;
  radius: number;
  /** What the tab's pages give up at their bottom while the bar is there. */
  reserved: number;
}

/**
 * Where the bar sits in a tab. `bottomInset` is what covers the bottom of the
 * tab's content: iOS floats its tabs over it, so the bar's surface goes on
 * behind them, down to the edge of the screen, with its row above them.
 */
export const miniPlayerPlacement = ({
  isPad,
  width,
  bottomInset,
}: {
  isPad: boolean;
  width: number;
  bottomInset: number;
}): MiniPlayerPlacement => {
  if (isPad) {
    return {
      kind: "centered",
      width: Math.min(
        MINI_PLAYER_PAD_WIDTH,
        width - 2 * MINI_PLAYER_PAD_SIDE_MARGIN,
      ),
      bottom: MINI_PLAYER_PAD_BOTTOM,
      height: MINI_PLAYER_HEIGHT,
      radius: MINI_PLAYER_PAD_RADIUS,
      reserved: MINI_PLAYER_PAD_BOTTOM + MINI_PLAYER_HEIGHT,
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
  };
};
