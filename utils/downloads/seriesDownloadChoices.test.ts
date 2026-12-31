import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  countSeasons,
  seriesDownloadChoices,
  totalSize,
} from "./seriesDownloadChoices";

const episode = (
  season: number,
  index: number,
  over: Partial<BaseItemDto> = {},
): BaseItemDto => ({
  Id: `s${season}e${index}`,
  Type: "Episode",
  SeasonId: `season-${season}`,
  ParentIndexNumber: season,
  IndexNumber: index,
  MediaSources: [{ Id: `source-${season}-${index}`, Size: 100 }],
  ...over,
});

const SHOW = [episode(1, 1), episode(1, 2), episode(2, 1), episode(2, 2)];
const shape = (choices: ReturnType<typeof seriesDownloadChoices>) =>
  choices.map(({ kind, items }) => [kind, items.map(({ Id }) => Id)]);

describe("seriesDownloadChoices", () => {
  test("offers the episode Play starts, its season and the series", () => {
    expect(shape(seriesDownloadChoices(SHOW, SHOW[2]))).toEqual([
      ["episode", ["s2e1"]],
      ["season", ["s2e1", "s2e2"]],
      ["series", ["s1e1", "s1e2", "s2e1", "s2e2"]],
    ]);
  });

  test("a series of one season is not offered twice", () => {
    const season = SHOW.slice(0, 2);
    expect(
      seriesDownloadChoices(season, season[0]).map(({ kind }) => kind),
    ).toEqual(["episode", "season"]);
  });

  test("a single episode is one choice", () => {
    expect(
      seriesDownloadChoices([SHOW[0]], SHOW[0]).map(({ kind }) => kind),
    ).toEqual(["episode"]);
  });

  test("leaves out an episode the library has no file for", () => {
    const missing = episode(1, 3, {
      LocationType: "Virtual",
      MediaSources: [],
    });
    const [, season, series] = seriesDownloadChoices(
      [...SHOW, missing],
      SHOW[0],
    );
    expect(season.items).not.toContain(missing);
    expect(series.items).not.toContain(missing);
  });

  test("without an episode to play, the series is what is left", () => {
    expect(shape(seriesDownloadChoices(SHOW, undefined))).toEqual([
      ["series", ["s1e1", "s1e2", "s2e1", "s2e2"]],
    ]);
  });
});

test("countSeasons leaves the specials out", () => {
  expect(countSeasons([episode(0, 1), ...SHOW])).toBe(2);
});

describe("totalSize", () => {
  test("adds the files up", () => {
    expect(totalSize(SHOW)).toBe(400);
  });

  // A sum with a gap in it would promise less than what comes down.
  test("is not known when one file's size is not", () => {
    expect(totalSize([...SHOW, episode(2, 3, { MediaSources: [{}] })])).toBe(
      null,
    );
  });
});
