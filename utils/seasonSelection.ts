import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";

/**
 * What the series pages remember per series (`seasonIndexAtom`): the index
 * number of the season on screen, or its name when it has no number.
 */
export type RememberedSeason = number | string | null | undefined;

/**
 * An episode's season, as the pages remember it. Empty when the server gave
 * the season neither a number nor a name, which is still a season to show.
 */
export const seasonOfEpisode = (episode: BaseItemDto): number | string =>
  episode.ParentIndexNumber ?? episode.SeasonName ?? "";

/**
 * The season among `seasons` that `remembered` names. Nothing remembered names
 * no season: a season without a name or a number would otherwise match it,
 * undefined being equal to undefined. A number is never looked up as a name: a
 * season can be named "1" and have no number.
 */
export const findRememberedSeason = <S extends BaseItemDto>(
  seasons: S[] | undefined,
  remembered: RememberedSeason,
): S | undefined => {
  if (remembered === undefined || remembered === null) return undefined;
  if (typeof remembered === "number") {
    return seasons?.find((season) => season.IndexNumber === remembered);
  }
  // A numbered season can carry the name of one without a number.
  const named = seasons?.filter((season) => season.Name === remembered);
  return named?.find((season) => season.IndexNumber == null) ?? named?.[0];
};

/**
 * The season to show instead when the remembered one is no longer among
 * `seasons`. Offline that happens by deleting the last downloaded episode of
 * the season on screen: the season list is built from what is downloaded, so
 * the season goes with it.
 *
 * The next season up is preferred, then the one before, which is where someone
 * working through a series wants to land. A remembered name has no order to go
 * by and falls back to the first season.
 *
 * Returns undefined when nothing has to change: nothing is remembered, the
 * remembered season is still there, or there is no season to move to.
 */
export const replacementSeason = (
  seasons: BaseItemDto[] | undefined,
  remembered: RememberedSeason,
): number | string | undefined => {
  if (remembered === undefined || remembered === null) return undefined;
  if (!seasons?.length) return undefined;
  // Only a season without a number is remembered by its name: a numbered one
  // of the same name is another season.
  const kept =
    typeof remembered === "number"
      ? findRememberedSeason(seasons, remembered)
      : seasons.find((s) => s.IndexNumber == null && s.Name === remembered);
  if (kept) return undefined;

  let replacement: BaseItemDto | undefined;
  if (typeof remembered === "number") {
    const numbered = seasons
      .filter((season) => typeof season.IndexNumber === "number")
      .sort((a, b) => (a.IndexNumber ?? 0) - (b.IndexNumber ?? 0));
    replacement =
      numbered.find((season) => (season.IndexNumber ?? 0) > remembered) ??
      numbered.at(-1);
  }
  replacement ??= seasons[0];

  return replacement.IndexNumber ?? replacement.Name ?? undefined;
};
