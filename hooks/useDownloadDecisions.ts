import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  type QueryKey,
  useQueries,
  useQueryClient,
} from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { useEffect, useRef } from "react";
import {
  DOWNLOAD_DECISION_CONCURRENCY,
  DOWNLOAD_DECISION_STALE_MS,
} from "@/constants/Downloads";
import { markExpectedError } from "@/utils/errors";
import {
  type DownloadDecision,
  getDownloadDecision,
} from "@/utils/jellyfin/media/downloadDecision";
import type { DownloadRequestParams } from "@/utils/jellyfin/media/getStreamUrl";
import { createLimiter } from "@/utils/limitConcurrency";
import { writeToLog } from "@/utils/log";

// Not in the persisted families (utils/queryPersistence.ts): an answer is only
// worth keeping while the user is choosing.
export const DOWNLOAD_DECISION_QUERY_KEY = "downloadDecision";

export type ItemDecision = {
  item: BaseItemDto;
  status: "checking" | "done" | "failed";
  decision?: DownloadDecision;
};

export interface DownloadDecisions {
  items: ItemDecision[];
  total: number;
  checked: number;
  direct: number;
  transcode: number;
  failed: number;
}

/** The cache key of one item's check, per the choices that change the answer. */
export const downloadDecisionQueryKey = (
  request: DownloadRequestParams,
): QueryKey => [
  DOWNLOAD_DECISION_QUERY_KEY,
  // The answer can differ by address: a server may cap remote clients only.
  request.api?.basePath,
  request.item?.Id,
  request.mediaSourceId,
  request.audioStreamIndex,
  request.subtitleStreamIndex,
  request.maxStreamingBitrate,
  request.audioMode,
];

// One for the app: two open sheets still share the server's patience.
const limit = createLimiter(DOWNLOAD_DECISION_CONCURRENCY);

/**
 * Asks the server, for each download request, whether it would send the
 * original file or a transcode. Answers are kept per item and choice, so
 * going back to an earlier choice reuses them.
 */
export function useDownloadDecisions(
  requests: DownloadRequestParams[],
  enabled: boolean,
): DownloadDecisions {
  const queryClient = useQueryClient();
  const results = useQueries({
    queries: requests.map((request) => ({
      queryKey: downloadDecisionQueryKey(request),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        limit(() => getDownloadDecision(request, signal), signal).catch(
          (error: unknown) => {
            // Shown as unchecked, and the download still works: an outcome
            // of the server, not an app defect for the global reporting.
            if (!signal.aborted) {
              writeToLog("WARN", "Download decision check failed", {
                status: isAxiosError(error)
                  ? error.response?.status
                  : undefined,
              });
            }
            throw markExpectedError(error);
          },
        ),
      enabled,
      retry: false,
      staleTime: DOWNLOAD_DECISION_STALE_MS,
    })),
  });

  // The keys asked for while enabled, still known once disabling empties them.
  const askedKeys = useRef<QueryKey[]>([]);
  if (enabled) askedKeys.current = requests.map(downloadDecisionQueryKey);

  // Disabled, stop this caller's checks only, and of those only the ones no
  // other enabled caller (a second open sheet) still shows. Declared after
  // useQueries so its effect has already detached this caller's observers.
  useEffect(() => {
    if (enabled) return;
    const keys = askedKeys.current;
    askedKeys.current = [];
    for (const queryKey of keys) {
      const query = queryClient.getQueryCache().find({ queryKey, exact: true });
      if (!query || query.isActive()) continue;
      queryClient.cancelQueries({ queryKey, exact: true });
    }
  }, [enabled, queryClient]);

  const items: ItemDecision[] = results.map((result, index) => ({
    item: requests[index].item ?? {},
    status: result.isError ? "failed" : result.data ? "done" : "checking",
    // A failed refetch keeps the stale answer; the item is failed, not both.
    decision: result.isError ? undefined : result.data,
  }));
  const count = (test: (item: ItemDecision) => boolean) =>
    items.filter(test).length;

  return {
    items,
    total: items.length,
    checked: count((item) => item.status !== "checking"),
    direct: count((item) => item.decision?.kind === "direct"),
    transcode: count((item) => item.decision?.kind === "transcode"),
    failed: count((item) => item.status === "failed"),
  };
}
