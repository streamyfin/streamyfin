import type { QueryClient, QueryKey } from "@tanstack/react-query";

/**
 * Asks again for the requests under `queryKeys` that failed or never got an
 * answer. For the Retry button of a page whose list could not be loaded: what
 * the page asks for besides the list, such as its filter options, fails along
 * with it, also where an older answer stands in. A request that waits for
 * another one is disabled, and starts by itself.
 */
export const retryFailed = (
  queryClient: QueryClient,
  queryKeys: QueryKey[],
) => {
  for (const queryKey of queryKeys) {
    void queryClient.refetchQueries({
      queryKey,
      type: "active",
      // Offline a request is paused, not failed: it has no data then.
      predicate: ({ state }) =>
        state.status === "error" || state.data === undefined,
    });
  }
};
