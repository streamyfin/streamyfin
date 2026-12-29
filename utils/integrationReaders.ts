import type { QueryKey } from "@tanstack/react-query";
import type { IntegrationKey } from "@/utils/customHeaders";

/** The families of queries that read each integration. */
const READERS: Record<IntegrationKey, readonly string[]> = {
  seerr: ["search", "seerr"],
  streamystats: ["search", "streamystats"],
  marlin: ["search"],
};

/** Asks them again once the address or the headers they go with have changed. */
export const askReadersAgain = (
  queryClient: {
    invalidateQueries: (filters: { queryKey: QueryKey }) => unknown;
  },
  integration: IntegrationKey,
) => {
  for (const family of READERS[integration]) {
    queryClient.invalidateQueries({ queryKey: [family] });
  }
};
