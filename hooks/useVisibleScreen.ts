import { useIsFocused } from "expo-router";
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { useIsVideoSessionOpen } from "@/utils/videoSession";

/** Native playback can cover a route without changing its navigation focus. */
export function useVisibleScreen() {
  const focused = useIsFocused();
  const videoOpen = useIsVideoSessionOpen();
  const [appState, setAppState] = useState(AppState.currentState);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", setAppState);
    return () => subscription.remove();
  }, []);

  return focused && appState === "active" && !videoOpen;
}
