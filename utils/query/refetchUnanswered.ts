import { notifyManager, type QueryClient } from "@tanstack/react-query";

/**
 * Asks again, from the start, for what the screens still wait for or failed to
 * get. A refetch alone joins a first read still on its way, and only asks a
 * list for the pages it already has.
 */
export const refetchUnanswered = (queryClient: QueryClient) => {
  const unanswered = queryClient
    .getQueryCache()
    .findAll({ type: "active" })
    .filter(
      ({ state }) => state.fetchStatus !== "idle" || state.status === "error",
    );
  notifyManager.batch(() => {
    for (const query of unanswered) {
      // Says which page a list was loading.
      const { fetchMeta } = query.state;
      void query.cancel({ revert: true });
      query.fetch(undefined, { meta: fetchMeta ?? undefined }).catch(() => {});
    }
  });
};
