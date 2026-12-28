import { useIsFocused } from "expo-router";
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { useIsVideoSessionOpen } from "@/utils/videoSession";

/**
 * Native playback can cover a route without changing its navigation focus.
 * A polled query takes this through `useTVContentPolling`.
 */
export function useVisibleScreen() {
  const focused = useIsFocused();
  const videoOpen = useIsVideoSessionOpen();
  // Only the boolean is stored: inactive to background must not re-render.
  const [active, setActive] = useState(AppState.currentState === "active");

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      setActive(state === "active"),
    );
    // A native transition can land between render and this subscription.
    setActive(AppState.currentState === "active");
    return () => subscription.remove();
  }, []);

  return focused && active && !videoOpen;
}
