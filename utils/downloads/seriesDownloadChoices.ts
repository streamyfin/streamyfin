import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { hasNoSource } from "@/utils/jellyfin/media/isPlayableItem";

/** One of the things a series' download sheet can fetch. */
export interface DownloadChoice {
  kind: "episode" | "season" | "series";
  /** The episodes it holds, those already downloaded included. */
  items: BaseItemDto[];
}

const seasonKey = (episode: BaseItemDto) =>
  episode.SeasonId ?? episode.ParentIndexNumber;

/**
 * What the download button of a series offers, the smallest first: the episode
 * Play starts, the season it is in, and all of it. An episode without a file is
 * left out, and so is a choice that holds the same as the one before it.
 */
export const seriesDownloadChoices = (
  episodes: BaseItemDto[],
  target: BaseItemDto | undefined,
): DownloadChoice[] => {
  const all = episodes.filter((episode) => !hasNoSource(episode));
  const episode = all.filter((other) => other.Id === target?.Id);
  const season = target
    ? all.filter((other) => seasonKey(other) === seasonKey(target))
    : [];
  const choices: DownloadChoice[] = [
    { kind: "episode", items: episode },
    { kind: "season", items: season },
    { kind: "series", items: all },
  ];
  return choices.filter(
    ({ items }, index) =>
      items.length > 0 && items.length !== choices[index - 1]?.items.length,
  );
};

/** How many seasons the episodes are from, the specials aside. */
export const countSeasons = (episodes: BaseItemDto[]): number =>
  new Set(
    episodes
      .filter((episode) => episode.ParentIndexNumber !== 0)
      .map(seasonKey),
  ).size;

/**
 * The size of the original files, or null when one of them is not known. Each
 * episode's first version, except the one `picked` is a version of.
 */
export const totalSize = (
  episodes: BaseItemDto[],
  picked?: MediaSourceInfo,
): number | null => {
  let total = 0;
  for (const { MediaSources: versions } of episodes) {
    const version =
      versions?.find(({ Id }) => !!Id && Id === picked?.Id) ?? versions?.[0];
    const size = version?.Size;
    if (!size) return null;
    total += size;
  }
  return total > 0 ? total : null;
};
