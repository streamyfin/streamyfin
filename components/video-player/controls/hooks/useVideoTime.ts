import { useCallback, useRef, useState } from "react";
import {
  runOnJS,
  type SharedValue,
  useAnimatedReaction,
} from "react-native-reanimated";

interface UseVideoTimeProps {
  progress: SharedValue<number>;
  max: SharedValue<number>;
  isSeeking: SharedValue<boolean>;
  /**
   * Master switch for the per-second state updates. Pass false while every
   * display reading these values is hidden: each update costs a re-render of
   * whatever component holds the hook.
   */
  enabled?: boolean;
  /**
   * Keep updating every tick while this close to the media end (ms) even when
   * `enabled` is false. The next-episode countdown and the still-watching
   * prompt live in that window, so the position there must stay live.
   */
  liveNearEndMs?: number;
}

/**
 * Hook to manage video time display.
 * MPV player uses milliseconds for time values.
 *
 * While `enabled` is false the reaction still wakes on every progress tick —
 * that work stays on the UI thread — but it only crosses to JS on the
 * transitions that logic still needs while controls are hidden: the playhead
 * leaving or returning to 0 and entering/leaving the `liveNearEndMs` window.
 */
export function useVideoTime({
  progress,
  max,
  isSeeking,
  enabled = true,
  liveNearEndMs = 0,
}: UseVideoTimeProps) {
  const [currentTime, setCurrentTime] = useState(0);
  // Start at 0 (not Infinity) so the controls' first paint — before the first
  // progress/max update — shows "0:00" instead of formatting Infinity into
  // "Infinityh NaNm NaNs" and an Invalid Date for "ends at".
  const [remainingTime, setRemainingTime] = useState(0);

  const lastCurrentTimeRef = useRef(0);
  const lastRemainingTimeRef = useRef(0);

  const updateTimes = useCallback(
    (currentProgress: number, maxValue: number) => {
      // MPV uses milliseconds
      const current = currentProgress;
      const remaining = maxValue - currentProgress;

      // Only update state if the displayed time actually changed (avoid sub-second updates)
      const currentSeconds = Math.floor(current / 1000);
      const remainingSeconds = Math.floor(remaining / 1000);
      const lastCurrentSeconds = Math.floor(lastCurrentTimeRef.current / 1000);
      const lastRemainingSeconds = Math.floor(
        lastRemainingTimeRef.current / 1000,
      );

      if (
        currentSeconds !== lastCurrentSeconds ||
        remainingSeconds !== lastRemainingSeconds
      ) {
        setCurrentTime(current);
        setRemainingTime(remaining);
        lastCurrentTimeRef.current = current;
        lastRemainingTimeRef.current = remaining;
      }
    },
    [],
  );

  useAnimatedReaction(
    () => ({
      progress: progress.value,
      max: max.value,
      isSeeking: isSeeking.value,
    }),
    (result, prev) => {
      if (result.isSeeking) return;
      if (!enabled) {
        // max stays 0 on live streams and items with no runtime — there is no
        // "near the end" for those, and the check would always say inside.
        const inTail =
          result.max > 0 && result.max - result.progress <= liveNearEndMs;
        const wasInTail =
          prev != null &&
          prev.max > 0 &&
          prev.max - prev.progress <= liveNearEndMs;
        const nonzeroChanged =
          prev == null
            ? result.progress > 0
            : result.progress > 0 !== prev.progress > 0;
        if (!inTail && !wasInTail && !nonzeroChanged) return;
      }
      runOnJS(updateTimes)(result.progress, result.max);
    },
    [updateTimes, enabled, liveNearEndMs],
  );

  return {
    currentTime,
    remainingTime,
  };
}
