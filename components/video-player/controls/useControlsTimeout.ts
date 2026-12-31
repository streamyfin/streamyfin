import { useCallback, useEffect, useMemo, useRef } from "react";
import type { GestureResponderEvent } from "react-native";
import { useOpenMenuHold } from "./hooks/useOpenMenuHold";

interface UseControlsTimeoutProps {
  showControls: boolean;
  isSliding: boolean;
  episodeView: boolean;
  onHideControls: () => void;
  timeout?: number;
  disabled?: boolean;
}

const noop = () => {};

/**
 * Hides the controls once nothing was touched for `timeout`. The delay only
 * runs while nothing is open over them, and starts over in full after that.
 */
export const useControlsTimeout = ({
  showControls,
  isSliding,
  episodeView,
  onHideControls,
  timeout = 10000,
  disabled = false,
}: UseControlsTimeoutProps) => {
  const canHide = !disabled && showControls && !isSliding && !episodeView;
  // How many things are open (see ControlsHoldContext). Not a state: opening a
  // menu must not draw the controls again.
  const holdsRef = useRef(0);
  // The current render's delay, for callbacks that outlive the render. Nothing
  // once unmounted: what lets go last must not leave a timer behind.
  const restartRef = useRef<() => void>(noop);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const restart = () => {
      clearTimeout(timer);
      if (canHide && holdsRef.current === 0) {
        timer = setTimeout(onHideControls, timeout);
      }
    };

    restartRef.current = restart;
    restart();

    return () => {
      restartRef.current = noop;
      clearTimeout(timer);
    };
  }, [canHide, timeout, onHideControls]);

  const handleControlsInteraction = useCallback(() => restartRef.current(), []);

  const holdControls = useCallback(() => {
    let held = true;
    holdsRef.current += 1;
    restartRef.current();
    return () => {
      if (!held) return;
      held = false;
      holdsRef.current -= 1;
      restartRef.current();
    };
  }, []);

  useOpenMenuHold(canHide, holdControls);

  // A finger holds them wherever it is, moving or not: a slider says nothing
  // before it moves, and a speed boost ends with the controls it began on.
  const releaseTouchRef = useRef<(() => void) | null>(null);
  const touchHandlers = useMemo(() => {
    const release = () => {
      releaseTouchRef.current?.();
      releaseTouchRef.current = null;
    };
    return {
      onTouchStart: () => {
        releaseTouchRef.current ??= holdControls();
      },
      onTouchEnd: (event: GestureResponderEvent) => {
        if (event.nativeEvent.touches.length === 0) release();
      },
      onTouchCancel: release,
    };
  }, [holdControls]);

  return {
    handleControlsInteraction,
    holdControls,
    /** For the view around the whole player. */
    touchHandlers,
  };
};
