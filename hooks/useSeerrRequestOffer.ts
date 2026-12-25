import { useQuery } from "@tanstack/react-query";
import { seerrPublicSettingsQuery, useSeerr } from "@/hooks/useSeerr";
import { hasPermission, Permission } from "@/utils/seerr/permissions";
import { requestOffer } from "@/utils/seerr/requests";
import type {
  MediaType,
  MovieDetails,
  MovieResult,
  TvDetails,
  TvResult,
} from "@/utils/seerr/types";

/**
 * What a title's page offers to request, the phone's and the TV's from one
 * rule (requestOffer), with the server's settings the season lists read.
 * Until those settings first answer, the offer is provisional — `specials`
 * reads its default of false — and `isSettingsLoading` says so.
 */
export const useSeerrRequestOffer = (
  details: MovieResult | TvResult | MovieDetails | TvDetails | undefined,
  mediaType: MediaType | undefined,
) => {
  const { seerrApi, seerrUser } = useSeerr();
  const { data: publicSettings, isLoading: isSettingsLoading } = useQuery(
    seerrPublicSettingsQuery(seerrApi),
  );
  const specials = publicSettings?.enableSpecialEpisodes === true;
  const partial = publicSettings?.partialRequestsEnabled !== false;
  const permissions = seerrUser?.permissions ?? 0;

  return {
    ...requestOffer(details, mediaType, permissions, { specials }),
    hasAdvancedRequestPermission:
      !!seerrUser &&
      hasPermission(
        [Permission.REQUEST_ADVANCED, Permission.MANAGE_REQUESTS],
        permissions,
        { type: "or" },
      ),
    specials,
    partial,
    isSettingsLoading,
  };
};
