import { useEffect } from "react";
import {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scaleSize } from "@/utils/scaleSize";

const BOTTOM_WITHOUT_CONTROLS = scaleSize(120);
const GAP_ABOVE_BUTTONS = scaleSize(10);

export interface TVPlayerCardPlacement {
  /** Whether controls are visible - affects card position */
  controlsVisible?: boolean;
  /**
   * From the bottom of the screen to the top of the control buttons, as laid
   * out: it changes with the text size, the title and the TV's safe area.
   */
  buttonsTop?: number;
  /** From the right of the screen to the end of the control buttons */
  buttonsRight?: number;
}

/**
 * Where the Classic player puts its skip and next episode cards, of which one
 * is up at a time: above the control buttons, or lower once these are hidden.
 */
export const useTVPlayerCardPlacement = ({
  controlsVisible = false,
  buttonsTop = 0,
  buttonsRight = 0,
}: TVPlayerCardPlacement) => {
  const raised = useSharedValue(controlsVisible ? 1 : 0);

  useEffect(() => {
    raised.value = withTiming(controlsVisible ? 1 : 0, {
      duration: 300,
      easing: Easing.out(Easing.quad),
    });
  }, [controlsVisible, raised]);

  // Only the controls coming and going is animated. A new measure moves the
  // card at once, or it would slide into place as the player opens.
  const raisedBottom = Math.max(
    BOTTOM_WITHOUT_CONTROLS,
    buttonsTop + GAP_ABOVE_BUTTONS,
  );
  return useAnimatedStyle(() => ({
    bottom:
      BOTTOM_WITHOUT_CONTROLS +
      raised.value * (raisedBottom - BOTTOM_WITHOUT_CONTROLS),
    right: buttonsRight,
  }));
};
