import { useIsFocused } from "expo-router";
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { useIsVideoSessionOpen } from "@/utils/videoSession";

/**
 * Native playback can cover a route without changing its navigation focus.
 * Use this for a query's refetchInterval, never its enabled flag: a covered
 * screen must still answer an invalidation. Pair it with
 * useRefetchStaleOnReturn.
 */
export function useVisibleScreen() {
  const focused = useIsFocused();
  const videoOpen = useIsVideoSessionOpen();
  const [appState, setAppState] = useState(AppState.currentState);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", setAppState);
    // A native transition can land between render and this subscription.
    setAppState(AppState.currentState);
    return () => subscription.remove();
  }, []);

  return focused && appState === "active" && !videoOpen;
}
