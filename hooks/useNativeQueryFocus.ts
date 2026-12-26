import { focusManager } from "@tanstack/react-query";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";

/** Mount once at the root; each query decides whether to refresh on return. */
export function useNativeQueryFocus() {
  useEffect(() => {
    if (Platform.OS === "web") return;

    const onChange = (state: string) => {
      focusManager.setFocused(state === "active");
    };
    const subscription = AppState.addEventListener("change", onChange);
    // Native startup can precede the first known AppState.
    if (AppState.currentState) onChange(AppState.currentState);

    return () => {
      subscription.remove();
      focusManager.setFocused(undefined);
    };
  }, []);
}
