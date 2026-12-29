import type { QueryKey } from "@tanstack/react-query";
import { Platform } from "react-native";
import { TV_CONTENT_REFRESH_MS } from "@/constants/Query";
import { useRefetchStaleOnReturn } from "@/hooks/useRefetchStaleOnReturn";
import { useVisibleScreen } from "@/hooks/useVisibleScreen";

/**
 * The `refetchInterval` of a TV content query: the timer stops while its screen
 * is covered, and data gone stale meanwhile is refetched on return. Phones and
 * downloaded content do not poll. Visibility must never reach the query's
 * `enabled` flag: a covered screen still answers an invalidation.
 */
export function useTVContentPolling(queryKey: QueryKey, isOffline = false) {
  // Polling, and the refresh on return that stands in for it, are TV only.
  const visible = useVisibleScreen() || !Platform.isTV;
  useRefetchStaleOnReturn(visible, queryKey);
  return Platform.isTV && visible && !isOffline ? TV_CONTENT_REFRESH_MS : false;
}
