import {
  type InvalidateOptions,
  type InvalidateQueryFilters,
  onlineManager,
  type QueryClient,
} from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { Platform } from "react-native";
import { PLAYBACK_PROGRESS_QUERY_KEYS } from "@/constants/Playback";
import { apiAtom, userAtom } from "@/utils/atoms/api";

// Several playback events can invalidate the same outstanding request.
const pendingInvalidations = new WeakSet<Promise<unknown>>();

/**
 * Disabling the last active observer leaves its fetch running. Its success
 * clears isInvalidated even when playback changed after that fetch started.
 * Follow just that fetch, since Play may also be waiting for its answer.
 */
function preservePlaybackInvalidation(
  client: QueryClient,
  filters: InvalidateQueryFilters,
  store: ReturnType<typeof getDefaultStore>,
) {
  const cache = client.getQueryCache();
  for (const query of cache.findAll({ ...filters, type: "inactive" })) {
    if (query.state.fetchStatus === "idle") continue;
    const pending = query.promise;
    if (!pending || pendingInvalidations.has(pending)) continue;

    const api = store.get(apiAtom);
    const userId = store.get(userAtom)?.Id;
    pendingInvalidations.add(pending);
    void pending.then(
      () => {
        // A cache clear, a replacement fetch or a change of account ends
        // this request's ownership of the invalidation.
        if (
          cache.get(query.queryHash) !== query ||
          (query.promise && query.promise !== pending) ||
          query.state.fetchStatus !== "idle" ||
          query.state.status !== "success" ||
          store.get(apiAtom) !== api ||
          store.get(userAtom)?.Id !== userId
        ) {
          return;
        }

        query.invalidate();
        // An observer returning before settlement joined the old fetch.
        // Refresh once for that consumer. Hidden queries stay stale.
        if (api && userId && query.isActive() && onlineManager.isOnline()) {
          void client.refetchQueries(
            { type: "active", predicate: (current) => current === query },
            { cancelRefetch: false },
          );
        }
      },
      () => {
        // A failed read does not clear the invalidation. Cancellation
        // during cache removal must never start a replacement request.
      },
    );
  }
}

/**
 * Invalidates queries only when online. When offline, the invalidation
 * is skipped to preserve cached data for offline use.
 */
export function invalidateQueriesWhenOnline(
  queryClient: QueryClient,
  filters: InvalidateQueryFilters,
  options?: InvalidateOptions,
  store?: ReturnType<typeof getDefaultStore>,
): Promise<void> {
  if (!onlineManager.isOnline()) {
    return Promise.resolve();
  }
  // Only the ordinary playback-family invalidations need this safeguard.
  // Leave explicitly scoped refetch policies and active reads to React Query.
  if (
    Platform.isTV &&
    !filters.type &&
    !filters.predicate &&
    (filters.refetchType ?? "active") === "active" &&
    PLAYBACK_PROGRESS_QUERY_KEYS.some(
      ([family]) => family === filters.queryKey?.[0],
    )
  ) {
    preservePlaybackInvalidation(
      queryClient,
      filters,
      store ?? getDefaultStore(),
    );
  }
  return queryClient.invalidateQueries(filters, options);
}
