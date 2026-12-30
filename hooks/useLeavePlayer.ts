import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";
import useRouter from "@/hooks/useAppRouter";
import { onAppForeground } from "@/utils/onAppForeground";

/**
 * Leaves the page of a player that has stopped: at once, or on return when the
 * app is away, as it is behind a picture in picture window.
 *
 * @param mayLeave Read as the page is about to go. Going back closes whatever
 * page is on top, which is not always the player's.
 */
export const useLeavePlayer = (mayLeave: () => boolean = () => true) => {
  const router = useRouter();
  const latest = useRef({ router, mayLeave });
  latest.current = { router, mayLeave };

  const leave = useCallback(() => {
    const { router, mayLeave } = latest.current;
    if (mayLeave() && router.canGoBack()) router.back();
  }, []);

  const leaveOnReturnRef = useRef(false);
  useEffect(
    () =>
      onAppForeground(() => {
        if (!leaveOnReturnRef.current) return;
        leaveOnReturnRef.current = false;
        leave();
      }),
    [leave],
  );

  return useCallback(() => {
    if (AppState.currentState !== "active") leaveOnReturnRef.current = true;
    else leave();
  }, [leave]);
};
