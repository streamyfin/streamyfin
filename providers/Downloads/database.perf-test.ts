import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { measureFunction } from "reassure";

// The database reads Paths.document for the path rebasing.
jest.mock("expo-file-system", () => ({
  Paths: {
    document: {
      uri: "file:///var/mobile/Containers/Data/Application/9F8E7D6C-0000-4000-8000-000000000002/Documents/",
    },
  },
}));

import {
  buildOfflineSeasons,
  getDownloadedEpisodesForSeason,
  getDownloadedEpisodesForSeries,
} from "@/utils/downloads/offline-series";
import type { DownloadedItem } from "./types";

const DOCUMENTS =
  "file:///var/mobile/Containers/Data/Application/0A1B2C3D-0000-4000-8000-000000000001/Documents/";

const SERIES = 4;
const SEASONS = 5;
const EPISODES = 20;
const MOVIES = 20;

// What a launch looks like: a handful of movies, several partly downloaded
// series, and every local location still naming the container an iOS update
// moved — the video, the trickplay sheets, the sidecar subtitles.
const episode = (
  seriesIndex: number,
  season: number,
  index: number,
): DownloadedItem =>
  ({
    item: {
      Id: `episode-${seriesIndex}-${season}-${index}`,
      Type: "Episode",
      Name: `Episode ${index}`,
      SeriesId: `series-${seriesIndex}`,
      SeriesName: `Series ${seriesIndex}`,
      SeasonId: `season-${seriesIndex}-${season}`,
      ParentIndexNumber: season,
      IndexNumber: index,
      SeasonName: `Season ${season}`,
    },
    videoFilePath: `${DOCUMENTS}episode_${seriesIndex}_${season}_${index}.mp4`,
    videoFileName: `episode_${seriesIndex}_${season}_${index}.mp4`,
    videoFileSize: 1,
    trickPlayData: {
      path: `${DOCUMENTS}episode_${seriesIndex}_${season}_${index}_trickplay/`,
      size: 1,
    },
    mediaSource: {
      MediaStreams: [
        {
          Type: "Subtitle",
          Index: 3,
          DeliveryUrl: `${DOCUMENTS}episode_${seriesIndex}_${season}_${index}.sub.3.srt`,
        },
        { Type: "Video", Index: 0 },
        { Type: "Audio", Index: 1 },
      ],
    },
    userData: {},
  }) as unknown as DownloadedItem;

const movie = (index: number): DownloadedItem =>
  ({
    item: {
      Id: `movie-${index}`,
      Type: "Movie",
      Name: `Movie ${index}`,
    },
    videoFilePath: `${DOCUMENTS}movie_${index}.mp4`,
    videoFileName: `movie_${index}.mp4`,
    videoFileSize: 1,
    mediaSource: { MediaStreams: [] },
    userData: {},
  }) as unknown as DownloadedItem;

const storedDatabase = () => {
  const movies: Record<string, DownloadedItem> = {};
  for (let index = 0; index < MOVIES; index++) {
    const m = movie(index);
    movies[m.item.Id!] = m;
  }

  const series: Record<
    string,
    { seriesInfo: Partial<BaseItemDto>; seasons: Record<string, unknown> }
  > = {};
  for (let s = 0; s < SERIES; s++) {
    const seasons: Record<
      string,
      { episodes: Record<string, DownloadedItem> }
    > = {};
    for (let season = 1; season <= SEASONS; season++) {
      const episodes: Record<string, DownloadedItem> = {};
      for (let index = 1; index <= EPISODES; index++) {
        episodes[String(index)] = episode(s, season, index);
      }
      seasons[String(season)] = { episodes };
    }
    series[`series-${s}`] = {
      seriesInfo: { Id: `series-${s}`, Name: `Series ${s}`, Type: "Series" },
      seasons,
    };
  }

  return JSON.stringify({ movies, series, other: {} });
};

const allEpisodes = (): DownloadedItem[] =>
  Array.from({ length: SERIES }, (_, s) => s).flatMap((s) =>
    Array.from({ length: SEASONS * EPISODES }, (_, flat) =>
      episode(s, Math.floor(flat / EPISODES) + 1, (flat % EPISODES) + 1),
    ),
  );

test("cold-loading the downloads database", async () => {
  const blob = storedDatabase();

  // The database caches its parse in module state, so a cold read needs a
  // fresh module: reset and seed in the unmeasured beforeEach, then measure
  // the one cold getDownloadsDatabase() — JSON parse, the section fix-up, and
  // the iOS path rebasing of every stored location.
  let database: typeof import("./database");
  let storage: typeof import("@/utils/mmkv").storage;
  let loaded: ReturnType<typeof database.getDownloadsDatabase>;

  await measureFunction(
    () => {
      loaded = database.getDownloadsDatabase();
    },
    {
      beforeEach: () => {
        globalThis.gc?.();
        jest.resetModules();
        database = require("./database");
        storage = require("@/utils/mmkv").storage;
        storage.set("downloads.v2.json", blob);
      },
      afterEach: () => {
        expect(Object.keys(loaded.movies)).toHaveLength(MOVIES);
        expect(Object.keys(loaded.series)).toHaveLength(SERIES);
      },
    },
  );
});

test("offline season and episode lookups", async () => {
  const items = allEpisodes();
  const seriesId = "series-0";
  expect(buildOfflineSeasons(items, seriesId)).toHaveLength(SEASONS);
  expect(getDownloadedEpisodesForSeason(items, seriesId, 1)).toHaveLength(
    EPISODES,
  );
  expect(getDownloadedEpisodesForSeries(items, seriesId)).toHaveLength(
    SEASONS * EPISODES,
  );

  await measureFunction(
    () => {
      // Every offline series page makes this pass per series.
      for (let pass = 0; pass < 15; pass++) {
        for (let s = 0; s < SERIES; s++) {
          const seriesId = `series-${s}`;
          const seasons = buildOfflineSeasons(items, seriesId);
          for (const { IndexNumber: season } of seasons) {
            getDownloadedEpisodesForSeason(items, seriesId, season ?? 0);
          }
          getDownloadedEpisodesForSeries(items, seriesId);
        }
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});
