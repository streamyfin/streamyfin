import i18next from "i18next";
import type { DownloadedItem } from "@/providers/Downloads/types";
import {
  buildOfflineSeasons,
  downloadsKeyPart,
  getDownloadedEpisodesForSeason,
  keepThroughDownloadRefresh,
} from "./offline-series";

beforeAll(() =>
  i18next.init({
    lng: "en",
    resources: {
      en: {
        translation: { seerr: { season_number: "Season {{season_number}}" } },
      },
    },
  }),
);

const episode = (
  season: number | null,
  seasonName?: string,
  episodeNumber = 1,
): DownloadedItem =>
  ({
    item: {
      Id: `episode-${season}-${episodeNumber}`,
      Type: "Episode",
      SeriesId: "series-1",
      ParentIndexNumber: season,
      IndexNumber: episodeNumber,
      SeasonName: seasonName,
    },
  }) as DownloadedItem;

describe("buildOfflineSeasons", () => {
  // The pages name a season at render time, in the app's language: a name
  // written here would stay in the seasons query's cache across a language
  // change, the offline query never refetching.
  test("leaves a season the server gave no name without one", () => {
    expect(buildOfflineSeasons([episode(2)], "series-1")).toEqual([
      { Id: "offline-season-2", IndexNumber: 2, SeriesId: "series-1" },
    ]);
  });

  test("keeps the name the server gave", () => {
    expect(
      buildOfflineSeasons([episode(1, "Saison 1")], "series-1")[0].Name,
    ).toBe("Saison 1");
  });

  // The episodes are ordered season then episode, so the first of a season is
  // its earliest episode — the one a season name is read from.
  test("names a season after its earliest episode's season name", () => {
    const seasons = buildOfflineSeasons(
      [
        episode(1, "Wrong", 3),
        episode(1, "Première saison", 1),
        episode(1, undefined, 2),
      ],
      "series-1",
    );
    expect(seasons).toEqual([
      {
        Id: "offline-season-1",
        IndexNumber: 1,
        Name: "Première saison",
        SeriesId: "series-1",
      },
    ]);
  });

  test("lists the seasons earliest first", () => {
    const seasons = buildOfflineSeasons(
      [episode(3), episode(1), episode(2)],
      "series-1",
    );
    expect(seasons.map((s) => s.IndexNumber)).toEqual([1, 2, 3]);
  });
});

// #2704: these were skipped, and nothing offline led to their episodes.
describe("seasons without a number", () => {
  const downloads = [
    episode(null, "Season Unknown", 4),
    episode(null, "Extras", 5),
    episode(0, "Specials"),
    episode(2, "Season 2"),
  ];

  test("come after the numbered ones, one per name", () => {
    expect(
      buildOfflineSeasons(downloads, "series-1").map((s) => [
        s.IndexNumber,
        s.Name,
      ]),
    ).toEqual([
      [0, "Specials"],
      [2, "Season 2"],
      [undefined, "Season Unknown"],
      [undefined, "Extras"],
    ]);
  });

  // The player's list keys its episodes by season id.
  test("have an id of their own when named like a season's number", () => {
    const [numbered, named] = buildOfflineSeasons(
      [episode(1, "Season 1"), episode(null, "1")],
      "series-1",
    );
    expect(named.Id).not.toBe(numbered.Id);
  });

  test("give their own episodes, and none to the specials", () => {
    const idsOf = (season: number | string) =>
      getDownloadedEpisodesForSeason(downloads, "series-1", season).map(
        (e) => e.Id,
      );
    expect(idsOf("Season Unknown")).toEqual(["episode-null-4"]);
    expect(idsOf("Extras")).toEqual(["episode-null-5"]);
    expect(idsOf(0)).toEqual(["episode-0-1"]);
  });
});

describe("downloadsKeyPart", () => {
  // A delete and a finished download in one refresh leave the item count
  // unchanged, so a count-based key kept the deleted episode on screen.
  test("follows the downloads refresh offline", () => {
    expect(downloadsKeyPart(true, 3)).toBe(3);
    expect(downloadsKeyPart(true, 4)).not.toBe(downloadsKeyPart(true, 3));
  });

  // A changed key online blanked the series page once per finished episode.
  test("stays the same online however often the downloads refresh", () => {
    expect(downloadsKeyPart(false, 0)).toBe(downloadsKeyPart(false, 5));
  });
});

describe("keepThroughDownloadRefresh", () => {
  const answer = ["episode-1"];

  // A refresh moves only the last part: the page keeps what it showed.
  test("keeps the previous answer when only the downloads part moved", () => {
    const keep = keepThroughDownloadRefresh([
      "episodes",
      "series-1",
      1,
      true,
      4,
    ]);
    expect(
      keep(answer, { queryKey: ["episodes", "series-1", 1, true, 3] }),
    ).toBe(answer);
  });

  // Another season, or another series, must not show the old season's list.
  test("starts from nothing when any other part of the key moved", () => {
    const keep = keepThroughDownloadRefresh([
      "episodes",
      "series-1",
      2,
      true,
      4,
    ]);
    expect(
      keep(answer, { queryKey: ["episodes", "series-1", 1, true, 4] }),
    ).toBeUndefined();
    expect(
      keepThroughDownloadRefresh(["series", "series-2", true, 4])(answer, {
        queryKey: ["series", "series-1", true, 4],
      }),
    ).toBeUndefined();
  });

  test("has nothing to keep on the first fetch", () => {
    const keep = keepThroughDownloadRefresh(["seasons", "series-1", true, 0]);
    expect(keep(undefined, undefined)).toBeUndefined();
  });
});
