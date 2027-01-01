import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  type DownloadSeason,
  downloadSeasons,
  seasonNumbers,
  seriesDownloadChoices,
  startingSeason,
  versionToDownload,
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

  test("a season of one episode stays while there are others to pick", () => {
    const show = [episode(1, 1), ...SHOW.slice(2)];
    expect(
      seriesDownloadChoices(show, show[0]).map(({ kind }) => kind),
    ).toEqual(["episode", "season", "series"]);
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

const keys = (seasons: DownloadSeason[]) => seasons.map(({ key }) => key);

describe("downloadSeasons", () => {
  test("goes by number, the specials first and one without a number last", () => {
    const loose = episode(9, 1, { ParentIndexNumber: null });
    const show = [loose, episode(10, 1), ...SHOW, episode(0, 1)];
    const seasons = downloadSeasons(show);
    expect(keys(seasons)).toEqual([
      "season-0",
      "season-1",
      "season-2",
      "season-10",
      "season-9",
    ]);
    expect(seasons[1].items).toEqual(SHOW.slice(0, 2));
  });
});

describe("startingSeason", () => {
  const seasons = downloadSeasons([1, 2, 3, 4].map((n) => episode(n, 1)));
  const without =
    (...gone: string[]) =>
    ({ key }: DownloadSeason) =>
      !gone.includes(key);
  const start = (test: (season: DownloadSeason) => boolean) =>
    startingSeason(seasons, "season-3", test)?.key;

  test("is the one Play is on, then the next, then one before it", () => {
    expect(start(without())).toBe("season-3");
    expect(start(without("season-3"))).toBe("season-4");
    expect(start(without("season-3", "season-4"))).toBe("season-1");
    expect(start(() => false)).toBeUndefined();
  });
});

describe("seasonNumbers", () => {
  const all = downloadSeasons(
    Array.from({ length: 13 }, (_, n) => episode(n, 1)),
  );
  const short = (...numbers: number[]) =>
    seasonNumbers(
      all,
      numbers.map((n) => all[n]),
    );

  test("lists the numbers, and three or more in a row as one run", () => {
    expect(short(12)).toBe("12");
    expect(short(11, 12)).toBe("11, 12");
    expect(short(1, 2, 3, 12)).toBe("1–3, 12");
  });

  test("gives up on the specials, and on too many to read", () => {
    expect(short(0, 1)).toBeNull();
    expect(short(1, 3, 5, 7)).toBe("1, 3, 5, 7");
    expect(short(1, 3, 5, 7, 9)).toBeNull();
  });
});

test("an item is downloaded in the version picked, or else in its first", () => {
  const item = { MediaSources: [{ Id: "a" }, { Id: "b" }] };
  expect(versionToDownload(item)?.Id).toBe("a");
  expect(versionToDownload(item, { Id: "b" })?.Id).toBe("b");
  // One of another episode.
  expect(versionToDownload(item, { Id: "c" })?.Id).toBe("a");
});
