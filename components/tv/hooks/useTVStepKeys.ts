import { useCallback, useLayoutEffect, useRef } from "react";
import {
  type TVRemoteKeyEvent,
  useTVEventHandler,
} from "@/hooks/useTVEventHandler";

const DIRECTIONS: Readonly<Record<string, 1 | -1>> = { left: -1, right: 1 };

/**
 * Left and right pressed on the remote while `active`, for a control that
 * changes in place instead of moving the focus.
 *
 * A press only, which comes once, on its release, on both platforms. The Apple
 * TV remote sends a swipe under names of its own (swipeLeft, swipeRight), so
 * moving through a list with the thumb changes nothing. A key held down is
 * longLeft or longRight, and changes nothing either.
 */
export const useTVStepKeys = (
  active: boolean,
  onStep: (direction: 1 | -1) => void,
) => {
  const latest = useRef({ active, onStep });
  useLayoutEffect(() => {
    latest.current = { active, onStep };
  });
  useTVEventHandler(
    useCallback((event: TVRemoteKeyEvent) => {
      const direction = DIRECTIONS[event.eventType];
      if (!direction || !latest.current.active) return;
      latest.current.onStep(direction);
    }, []),
  );
};
