import { useCallback, useLayoutEffect, useRef } from "react";
import { Platform } from "react-native";
import {
  type TVRemoteKeyEvent,
  useTVEventHandler,
} from "@/hooks/useTVEventHandler";

const DIRECTIONS: Readonly<Record<string, 1 | -1>> = { left: -1, right: 1 };
const KEY_DOWN = 0;

/**
 * Left and right pressed on the remote while `active`, for a control that
 * changes in place instead of moving the focus.
 *
 * A press only: the Apple TV remote sends a swipe under names of its own
 * (swipeLeft, swipeRight), so moving through a list with the thumb changes
 * nothing. A press comes once there, on its release; Android TV sends a down,
 * repeated while the key is held, then an up.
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
      if (Platform.OS === "android" && event.eventKeyAction !== KEY_DOWN) {
        return;
      }
      latest.current.onStep(direction);
    }, []),
  );
};
