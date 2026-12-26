/**
 * Utility functions for querying downloaded series/episode data.
 * Centralizes common filtering patterns to reduce duplication.
 */
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { hashKey, type QueryKey } from "@tanstack/react-query";
import type { DownloadedItem } from "@/providers/Downloads/types";
import { seasonOfEpisode } from "@/utils/seasonSelection";

/** Sort episodes by season then episode number */
const sortByEpisodeOrder = (a: BaseItemDto, b: BaseItemDto) =>
  (a.ParentIndexNumber ?? 0) - (b.ParentIndexNumber ?? 0) ||
  (a.IndexNumber ?? 0) - (b.IndexNumber ?? 0);

/**
 * Get all downloaded episodes for a series, sorted by season and episode number.
 */
export function getDownloadedEpisodesForSeries(
  downloadedItems: DownloadedItem[] | undefined,
  seriesId: string,
): BaseItemDto[] {
  if (!downloadedItems) return [];
  return downloadedItems
    .filter((f) => f.item.SeriesId === seriesId)
    .map((f) => f.item)
    .sort(sortByEpisodeOrder);
}

/**
 * Get downloaded episodes for a specific season of a series, given by its
 * number, or by its name when it has none.
 */
export function getDownloadedEpisodesForSeason(
  downloadedItems: DownloadedItem[] | undefined,
  seriesId: string,
  season: number | string,
): BaseItemDto[] {
  return getDownloadedEpisodesForSeries(downloadedItems, seriesId).filter(
    (ep) => seasonOfEpisode(ep) === season,
  );
}

/**
 * Get downloaded episodes by seasonId (for carousel views).
 */
export function getDownloadedEpisodesBySeasonId(
  downloadedItems: DownloadedItem[] | undefined,
  seasonId: string,
): BaseItemDto[] {
  if (!downloadedItems) return [];
  return downloadedItems
    .filter((f) => f.item.Type === "Episode" && f.item.SeasonId === seasonId)
    .map((f) => f.item)
    .sort(sortByEpisodeOrder);
}

/**
 * Build fake season objects from downloaded episodes.
 * Useful for offline mode where we don't have actual season data.
 * Seasons without a number ("Season Unknown") come last, one per name.
 */
export function buildOfflineSeasons(
  downloadedItems: DownloadedItem[] | undefined,
  seriesId: string,
): BaseItemDto[] {
  const episodes = getDownloadedEpisodesForSeries(downloadedItems, seriesId);
  const seen = new Set<number | string>();
  const numbered: BaseItemDto[] = [];
  const unnumbered: BaseItemDto[] = [];

  for (const episode of episodes) {
    const season = seasonOfEpisode(episode);
    if (seen.has(season)) continue;
    seen.add(season);
    if (typeof season === "string") {
      unnumbered.push({
        // Apart from the numbered ids: a season can be named "1".
        Id: `offline-season-name-${season}`,
        Name: season,
        SeriesId: seriesId,
      });
      continue;
    }
    numbered.push({
      Id: `offline-season-${season}`,
      IndexNumber: season,
      // The pages name a season without one at render time (seasonLabel), in
      // the app's language: written here, it would outlive a language change in
      // the seasons query's cache.
      Name: episode.SeasonName,
      SeriesId: seriesId,
    } as BaseItemDto);
  }

  return [...numbered, ...unnumbered];
}

/**
 * Build a series-like object from downloaded episodes.
 * Useful for offline mode where we don't have the actual series data.
 */
export function buildOfflineSeriesFromEpisodes(
  downloadedItems: DownloadedItem[] | undefined,
  seriesId: string,
): BaseItemDto | null {
  const episodes = getDownloadedEpisodesForSeries(downloadedItems, seriesId);
  if (episodes.length === 0) return null;

  const firstEpisode = episodes[0];
  return {
    Id: seriesId,
    Name: firstEpisode.SeriesName,
    Type: "Series",
    ProductionYear: firstEpisode.ProductionYear,
    Overview: firstEpisode.SeriesName,
  } as BaseItemDto;
}

/**
 * The part of a series query's key that follows the downloads. Offline, the
 * page is built from the downloaded episodes, so it must refetch whenever they
 * change. It follows the provider's `refreshKey`, not the item count: a delete
 * and a finished download in one refresh leave the count unchanged. Online,
 * the downloads play no part in the answer: a new key there blanks the page
 * and fetches it again for every episode that finishes.
 */
export function downloadsKeyPart(
  isOffline: boolean,
  refreshKey: number,
): number | null {
  return isOffline ? refreshKey : null;
}

/**
 * `placeholderData` for a series query whose key ends with downloadsKeyPart.
 * Offline, a download refresh moves only that last part, and closing the
 * player is one. The query keeps its previous answer while it reads the
 * downloads again, so the page neither blanks nor remounts for a refresh that
 * may change nothing on it. Any other change of key, another season for one,
 * starts from nothing as before.
 */
export function keepThroughDownloadRefresh(queryKey: QueryKey) {
  const head = hashKey(queryKey.slice(0, -1));
  return <T>(
    previous: T | undefined,
    previousQuery?: { queryKey: QueryKey },
  ): T | undefined =>
    previousQuery && hashKey(previousQuery.queryKey.slice(0, -1)) === head
      ? previous
      : undefined;
}
