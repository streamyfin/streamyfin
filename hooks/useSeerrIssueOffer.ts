import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { seerrPublicSettingsQuery, useSeerr } from "@/hooks/useSeerr";
import { canReportIssue, seerrIssueSeasons } from "@/utils/seerr/issues";
import type { MovieDetails, TvDetails } from "@/utils/seerr/types";

/**
 * Whether the signed-in user can report an issue on a title, and the seasons
 * the report can name. The library's pages and Seerr's read it from here.
 */
export const useSeerrIssueOffer = (
  details: MovieDetails | TvDetails | null | undefined,
) => {
  const { seerrApi, seerrUser } = useSeerr();
  const { data: settings } = useQuery(seerrPublicSettingsQuery(seerrApi));
  const permissions = seerrUser?.permissions ?? 0;

  return useMemo(
    () => ({
      canReport: canReportIssue(details, permissions, settings),
      seasons: seerrIssueSeasons(details, permissions, settings),
    }),
    [details, permissions, settings],
  );
};
