import type { QueryClient, QueryKey } from "@tanstack/react-query";

/**
 * Asks again for the requests under `queryKeys` that never got an answer. For
 * the Retry button of a page whose list could not be loaded: what the page asks
 * for besides the list, such as its filter options, fails along with it. A
 * request that waits for another one is disabled, and starts by itself.
 */
export const refetchMissing = (
  queryClient: QueryClient,
  queryKeys: QueryKey[],
) => {
  for (const queryKey of queryKeys) {
    void queryClient.refetchQueries({
      queryKey,
      type: "active",
      predicate: ({ state }) => state.data === undefined,
    });
  }
};
