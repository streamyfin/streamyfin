import { focusManager } from "@tanstack/react-query";
import { useEffect } from "react";
import { Platform } from "react-native";
import { onAppForeground } from "@/utils/onAppForeground";

/**
 * Mount once at the root; each query decides whether to refresh on return.
 *
 * Only the return is signalled. `setFocused(false)` would also hold every
 * query's retries and polling while the app is away, and on iOS the player
 * keeps asking there (picture in picture, screen off).
 */
export function useNativeQueryFocus() {
  useEffect(() => {
    if (Platform.OS === "web") return;

    return onAppForeground(() => focusManager.onFocus());
  }, []);
}
