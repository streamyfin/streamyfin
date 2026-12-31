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

/** One season of a series, with the episodes of it that have a file. */
export interface DownloadSeason {
  key: string;
  items: BaseItemDto[];
}

export const seasonKey = (episode: BaseItemDto): string =>
  String(episode.SeasonId ?? episode.ParentIndexNumber ?? "");

/**
 * What the download button of a series offers, the smallest first: the episode
 * Play starts, the season it is in, and all of it. An episode without a file is
 * left out, and so is a choice that holds the same as another: the series when
 * it is one season, a season when it is the one episode there is.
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
  return choices.filter(({ kind, items }) => {
    if (items.length === 0) return false;
    // Of several seasons, one with a single episode is still one to pick from.
    if (kind === "season")
      return all.length > season.length || season.length > episode.length;
    if (kind === "series") return all.length > season.length;
    return true;
  });
};

/** The seasons of a series by number, those without one last. */
export const downloadSeasons = (episodes: BaseItemDto[]): DownloadSeason[] => {
  const seasons = new Map<string, DownloadSeason>();
  for (const episode of episodes) {
    const key = seasonKey(episode);
    const season = seasons.get(key);
    if (season) season.items.push(episode);
    else seasons.set(key, { key, items: [episode] });
  }
  const number = ({ items }: DownloadSeason) =>
    items[0].ParentIndexNumber ?? Number.POSITIVE_INFINITY;
  return [...seasons.values()].sort((a, b) =>
    // Two without a number are as good as equal, and Infinity - Infinity is not.
    number(a) === number(b) ? 0 : number(a) - number(b),
  );
};

/**
 * The season the sheet starts from: the one Play is on, or once `hasSome` says
 * no to it the next one, and one before it when no later one is left.
 */
export const startingSeason = (
  seasons: DownloadSeason[],
  current: string | undefined,
  hasSome: (season: DownloadSeason) => boolean,
): DownloadSeason | undefined => {
  const at = Math.max(
    seasons.findIndex(({ key }) => key === current),
    0,
  );
  return [...seasons.slice(at), ...seasons.slice(0, at)].find(hasSome);
};

/** Above this many runs, "2, 4, 6, 8, 10" says less than how many there are. */
const MAX_SEASON_RUNS = 4;

/**
 * The picked seasons in short, "1–3, 12": `picked` out of `seasons`, both in
 * order. Null when that gets too long, or a season has no number to go by.
 */
export const seasonNumbers = (
  seasons: DownloadSeason[],
  picked: DownloadSeason[],
): string | null => {
  const runs: { first: number; last: number; count: number }[] = [];
  let previousAt = Number.NaN;
  for (const season of picked) {
    const number = season.items[0].ParentIndexNumber;
    // 0 is the specials, which go by their name.
    if (!number) return null;
    const at = seasons.indexOf(season);
    const run = runs.at(-1);
    if (run && at === previousAt + 1) {
      run.last = number;
      run.count += 1;
    } else runs.push({ first: number, last: number, count: 1 });
    previousAt = at;
  }
  const parts = runs.flatMap(({ first, last, count }): (string | number)[] =>
    count > 2 ? [`${first}–${last}`] : count > 1 ? [first, last] : [first],
  );
  return parts.length > MAX_SEASON_RUNS ? null : parts.join(", ");
};

/** The version an item is downloaded in: its first, except the one `picked` is of. */
export const versionToDownload = (
  { MediaSources: versions }: BaseItemDto,
  picked?: MediaSourceInfo,
): MediaSourceInfo | undefined =>
  versions?.find(({ Id }) => !!Id && Id === picked?.Id) ?? versions?.[0];
