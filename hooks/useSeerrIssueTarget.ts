import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { useSeerr } from "@/hooks/useSeerr";
import { useOfflineMode } from "@/providers/OfflineModeProvider";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { seerrIssueContext, seerrIssueSeasons } from "@/utils/seerr/issues";
import { MediaType } from "@/utils/seerr/types";

export type SeerrIssueTarget = NonNullable<
  ReturnType<typeof seerrIssueContext>
> & {
  mediaId: number;
  seasons: ReturnType<typeof seerrIssueSeasons>;
};

/** Resolves a Jellyfin movie, series, season or episode to Seerr's media id. */
export const useSeerrIssueTarget = (item: BaseItemDto | undefined) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const { seerrApi, seerrUser } = useSeerr();
  const isOffline = useOfflineMode();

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
    enabled:
      !isOffline && !!seerrApi && !!seerrUser && !!api && !!parentSeriesId,
    staleTime: 10 * 60 * 1000,
  });

  const context = useMemo(
    () => seerrIssueContext(item, parentSeries),
    [item, parentSeries],
  );

  const { data: details, isFetching } = useQuery({
    // Keyed on the server too: a plugin-locked settings change swaps seerrApi
    // for a different server without clearing this cache, and a stale key
    // would hand the new server's useSeerr a mediaInfo.id from the old one.
    queryKey: [
      "seerr",
      "detail",
      seerrApi?.axios?.defaults?.baseURL,
      context?.mediaType,
      context?.tmdbId,
    ],
    queryFn: async () => {
      if (!seerrApi || !context) return null;
      return context.mediaType === MediaType.MOVIE
        ? seerrApi.movieDetails(context.tmdbId)
        : seerrApi.tvDetails(context.tmdbId);
    },
    enabled: !isOffline && !!seerrApi && !!seerrUser && !!context,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  const target = useMemo<SeerrIssueTarget | undefined>(() => {
    if (isOffline || !context || details?.mediaInfo?.id === undefined) {
      return undefined;
    }
    return {
      ...context,
      mediaId: details.mediaInfo.id,
      seasons: seerrIssueSeasons(details),
    };
  }, [context, details, isOffline]);

  return { target, isFetching };
};
