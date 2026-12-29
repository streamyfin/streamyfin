import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { useSeerr } from "@/hooks/useSeerr";
import { useSeerrIssueOffer } from "@/hooks/useSeerrIssueOffer";
import { useOfflineMode } from "@/providers/OfflineModeProvider";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import {
  mayReportIssues,
  type SeerrIssueSeason,
  seerrIssueContext,
} from "@/utils/seerr/issues";
import { seerrDetailKey } from "@/utils/seerr/queries";
import { MediaType } from "@/utils/seerr/types";

export type SeerrIssueTarget = NonNullable<
  ReturnType<typeof seerrIssueContext>
> & {
  mediaId: number;
  seasons: SeerrIssueSeason[];
};

/**
 * What a report from a library page is filed against: Seerr's media id for a
 * Jellyfin movie, series, season or episode. None when Seerr's own page would
 * not offer it, see canReportIssue.
 */
export const useSeerrIssueTarget = (item: BaseItemDto | undefined) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const { seerrApi, seerrUser } = useSeerr();
  const isOffline = useOfflineMode();
  // Seerr is not even asked about the title for someone who may not report.
  const mayAsk =
    !isOffline && !!seerrApi && mayReportIssues(seerrUser?.permissions ?? 0);

  const parentSeriesId =
    item?.Type === "Episode" || item?.Type === "Season"
      ? item.SeriesId
      : undefined;
  const { data: parentSeries } = useQuery({
    queryKey: ["seerr", "issue-target", "series", parentSeriesId],
    queryFn: async () => {
      if (!api || !parentSeriesId) return null;
      const response = await getLibraryApi(api).getItem({
        itemId: parentSeriesId,
        userId: user?.Id,
      });
      return response.data;
    },
    enabled: mayAsk && !!api && !!parentSeriesId,
    staleTime: 10 * 60 * 1000,
  });

  const context = useMemo(
    () => seerrIssueContext(item, parentSeries),
    [item, parentSeries],
  );

  const { data: details, isFetching } = useQuery({
    queryKey: seerrDetailKey(
      seerrApi?.axios?.defaults?.baseURL,
      context?.mediaType,
      context?.tmdbId,
    ),
    queryFn: async () => {
      if (!seerrApi || !context) return null;
      return context.mediaType === MediaType.MOVIE
        ? seerrApi.movieDetails(context.tmdbId)
        : seerrApi.tvDetails(context.tmdbId);
    },
    enabled: mayAsk && !!context,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  const { canReport, seasons } = useSeerrIssueOffer(details);
  const mediaId = details?.mediaInfo?.id;

  const target = useMemo<SeerrIssueTarget | undefined>(() => {
    if (isOffline || !context || !canReport || mediaId === undefined) {
      return undefined;
    }
    return { ...context, mediaId, seasons };
  }, [canReport, context, isOffline, mediaId, seasons]);

  return { target, isFetching };
};
