import { type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

/**
 * Refreshes a query whose polling stopped with `useVisibleScreen`, once the
 * screen is visible again and only if its data went stale meanwhile. React
 * Query's own foreground refetch misses a closed modal or video.
 */
export function useRefetchStaleOnReturn(visible: boolean, queryKey: QueryKey) {
  const queryClient = useQueryClient();
  const wasVisible = useRef(visible);

  useEffect(() => {
    const returned = visible && !wasVisible.current;
    wasVisible.current = visible;
    if (!returned) return;

    // The navigator announces the focus after the screen's own effects, and
    // useRefreshLibraryOnFocus invalidates on it. Asked for before that, the
    // request would be cancelled and sent a second time.
    void Promise.resolve().then(() =>
      queryClient.refetchQueries(
        { queryKey, exact: true, stale: true, type: "active" },
        { cancelRefetch: false },
      ),
    );
  }, [visible, queryClient, queryKey]);
}
