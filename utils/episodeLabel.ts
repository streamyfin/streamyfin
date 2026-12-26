import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
import { seasonLabel } from "@/utils/seasonLabel";

/** "Episode N" in the app's language, nothing for an episode without a number. */
export const episodeNumberLabel = (
  t: TFunction,
  index: number | null | undefined,
): string =>
  index === null || index === undefined
    ? ""
    : t("item_card.episode_number", { episode_number: index });

/**
 * "S1:E2" with the caller's separator between the two numbers. An episode
 * without a season number, as in Jellyfin's "Season Unknown", is "E2", and one
 * without a number of its own has no code. `digits` is the least each number
 * is written with: 2 gives "S01E02".
 */
export const episodeCode = (
  episode: Pick<BaseItemDto, "ParentIndexNumber" | "IndexNumber">,
  separator = "",
  digits = 1,
): string => {
  const { ParentIndexNumber: season, IndexNumber: number } = episode;
  if (number === null || number === undefined) return "";
  const pad = (value: number) => String(value).padStart(digits, "0");
  return season === null || season === undefined
    ? `E${pad(number)}`
    : `S${pad(season)}${separator}E${pad(number)}`;
};

/**
 * The line the players show above an episode's title: its series, its season
 * (named from its number when the episode carries no season name) and its
 * number, each left out when the episode does not have it.
 */
export const episodeSubtitle = (
  t: TFunction,
  episode: Pick<
    BaseItemDto,
    "SeriesName" | "SeasonName" | "ParentIndexNumber" | "IndexNumber"
  >,
): string => {
  const hasSeason =
    !!episode.SeasonName ||
    (episode.ParentIndexNumber !== null &&
      episode.ParentIndexNumber !== undefined);
  const where = [
    hasSeason
      ? seasonLabel(t, episode.SeasonName, episode.ParentIndexNumber)
      : "",
    episodeNumberLabel(t, episode.IndexNumber),
  ]
    .filter(Boolean)
    .join(" ");
  const series = episode.SeriesName ?? "";
  if (!where) return series;
  return series ? `${series} - ${where}` : where;
};
