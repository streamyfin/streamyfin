import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import {
  MediaStatus,
  MediaType,
  type MovieDetails,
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

/** The regular seasons Seerr can accept an issue for, with their real size. */
export const seerrIssueSeasons = (
  details: MovieDetails | TvDetails | undefined,
): SeerrIssueSeason[] => {
  if (!details || !("seasons" in details) || !details.seasons) return [];

  const available = new Set(
    details.mediaInfo?.seasons
      ?.filter(
        (season) =>
          season.status === MediaStatus.AVAILABLE ||
          season.status === MediaStatus.PARTIALLY_AVAILABLE,
      )
      .map((season) => season.seasonNumber),
  );

  return details.seasons
    .flatMap((season) => {
      const seasonNumber = season.seasonNumber;
      if (
        seasonNumber === undefined ||
        seasonNumber <= 0 ||
        (available.size > 0 && !available.has(seasonNumber))
      ) {
        return [];
      }
      return [{ seasonNumber, episodeCount: season.episodeCount ?? 0 }];
    })
    .sort((left, right) => left.seasonNumber - right.seasonNumber);
};
