import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { mediaTypeOf } from "@/utils/seerr/media";
import { hasPermission, Permission } from "@/utils/seerr/permissions";
import {
  MediaStatus,
  MediaType,
  type MovieDetails,
  type PublicSettings,
  type TvDetails,
} from "@/utils/seerr/types";

export type SeerrIssueContext = {
  mediaType: MediaType;
  tmdbId: number;
  title: string;
  seasonNumber?: number;
  episodeNumber?: number;
};

export type SeerrIssueSeason = {
  seasonNumber: number;
  episodeCount: number;
};

const tmdbIdOf = (item: BaseItemDto | null | undefined): number | undefined => {
  const value = item?.ProviderIds?.Tmdb?.trim();
  if (!value || !/^[1-9]\d*$/.test(value)) return undefined;
  return Number(value);
};

/**
 * Identifies the Seerr title a Jellyfin page can report against. Episodes and
 * seasons carry their own provider ids, so they deliberately use the parent
 * series instead.
 */
export const seerrIssueContext = (
  item: BaseItemDto | undefined,
  parentSeries?: BaseItemDto | null,
): SeerrIssueContext | undefined => {
  if (!item) return undefined;

  if (item.Type === "Movie") {
    const tmdbId = tmdbIdOf(item);
    if (tmdbId === undefined) return undefined;
    return {
      mediaType: MediaType.MOVIE,
      tmdbId,
      title: item.Name ?? "",
    };
  }

  if (item.Type === "Series") {
    const tmdbId = tmdbIdOf(item);
    if (tmdbId === undefined) return undefined;
    return {
      mediaType: MediaType.TV,
      tmdbId,
      title: item.Name ?? "",
    };
  }

  if (item.Type !== "Season" && item.Type !== "Episode") return undefined;

  const tmdbId = tmdbIdOf(parentSeries);
  if (tmdbId === undefined) return undefined;

  return {
    mediaType: MediaType.TV,
    tmdbId,
    title: item.SeriesName ?? parentSeries?.Name ?? item.Name ?? "",
    seasonNumber:
      (item.Type === "Episode" ? item.ParentIndexNumber : item.IndexNumber) ??
      undefined,
    episodeNumber:
      item.Type === "Episode" ? (item.IndexNumber ?? undefined) : undefined,
  };
};

type Settings4k = Pick<PublicSettings, "movie4kEnabled" | "series4kEnabled">;

/** Whether someone sees the 4K copies of films, or of series. */
const seesIn4k = (
  mediaType: MediaType,
  permissions: number,
  settings: Settings4k | null | undefined,
): boolean =>
  mediaType === MediaType.MOVIE
    ? settings?.movie4kEnabled === true &&
      hasPermission(
        [Permission.REQUEST_4K, Permission.REQUEST_4K_MOVIE],
        permissions,
        { type: "or" },
      )
    : settings?.series4kEnabled === true &&
      hasPermission(
        [Permission.REQUEST_4K, Permission.REQUEST_4K_TV],
        permissions,
        { type: "or" },
      );

const isHeld = (status: MediaStatus | undefined): boolean =>
  status === MediaStatus.AVAILABLE ||
  status === MediaStatus.PARTIALLY_AVAILABLE;

/** Whether someone may file an issue at all: Seerr answers 403 to the others. */
export const mayReportIssues = (permissions: number): boolean =>
  hasPermission(
    [Permission.CREATE_ISSUES, Permission.MANAGE_ISSUES],
    permissions,
    { type: "or" },
  );

/**
 * Whether a title's page offers to report an issue, by Seerr's own rule: the
 * right to, and a title the library holds, a series in part being enough.
 *
 * @see https://github.com/seerr-team/seerr/blob/develop/src/components/MovieDetails/index.tsx
 * @see https://github.com/seerr-team/seerr/blob/develop/src/components/TvDetails/index.tsx
 */
export const canReportIssue = (
  details: MovieDetails | TvDetails | null | undefined,
  permissions: number,
  settings?: Settings4k | null,
): boolean => {
  const media = details?.mediaInfo;
  if (!details || media?.id === undefined) return false;
  if (!mayReportIssues(permissions)) return false;

  const mediaType = mediaTypeOf(details) ?? MediaType.TV;
  const isAvailable = (status: MediaStatus | undefined) =>
    mediaType === MediaType.MOVIE
      ? status === MediaStatus.AVAILABLE
      : isHeld(status);
  return (
    isAvailable(media.status) ||
    (seesIn4k(mediaType, permissions, settings) && isAvailable(media.status4k))
  );
};

/**
 * The seasons an issue can name, with their size: those the library holds, as
 * in Seerr's form (CreateIssueModal). Not the specials: Seerr files season 0
 * as "All seasons".
 */
export const seerrIssueSeasons = (
  details: MovieDetails | TvDetails | null | undefined,
  permissions = 0,
  settings?: Settings4k | null,
): SeerrIssueSeason[] => {
  if (!details || !("seasons" in details) || !details.seasons) return [];

  const with4k = seesIn4k(MediaType.TV, permissions, settings);
  const held = new Set(
    details.mediaInfo?.seasons
      ?.filter(
        (season) =>
          isHeld(season.status) || (with4k && isHeld(season.status4k)),
      )
      .map((season) => season.seasonNumber),
  );

  return details.seasons
    .flatMap(({ seasonNumber, episodeCount }) =>
      seasonNumber !== undefined && seasonNumber > 0 && held.has(seasonNumber)
        ? [{ seasonNumber, episodeCount: episodeCount ?? 0 }]
        : [],
    )
    .sort((left, right) => left.seasonNumber - right.seasonNumber);
};
