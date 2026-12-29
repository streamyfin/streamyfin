import { useSyncExternalStore } from "react";
import { FINISH_TIME_REFRESH_MS } from "@/constants/Playback";

const subscribeToClock = (onTick: () => void) => {
  const id = setInterval(onTick, FINISH_TIME_REFRESH_MS);
  return () => clearInterval(id);
};

const noClock = () => () => {};

/**
 * Wall clock time at which the item ends if it plays from now. The clock is
 * read as an external store: paused, the position stops updating while the end
 * keeps moving, and a render only follows when the shown minute changes. Pass
 * enabled false while the time cannot be seen.
 */
export function useFinishTime(remainingMs: number, enabled: boolean): string {
  return useSyncExternalStore(enabled ? subscribeToClock : noClock, () => {
    if (!Number.isFinite(remainingMs)) return "—";
    return new Date(Date.now() + remainingMs).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  });
}
