import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { measureFunction } from "reassure";

// The database reads Paths.document for the path rebasing, and the carry-over looks up each file.
jest.mock("expo-file-system", () => ({
  File: class {
    exists = true;
    size = 1;
  },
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
const MOVIES = 100;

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

type Database = typeof import("./database");
type Stored = [key: string, value: string | boolean][];

// The database caches what it read in module state, so a cold read needs
// fresh modules, over the storage a launch finds.
const launch = (stored: Stored): Database => {
  globalThis.gc?.();
  jest.resetModules();
  const { storage } = require("@/utils/mmkv");
  for (const [key, value] of stored) storage.set(key, value);
  return require("./database");
};

const beforeTheUpdate = (): Stored => [["downloads.v2.json", storedDatabase()]];

/** What the first launch leaves for the next ones: everything carried over. */
const afterTheUpdate = (): Stored => {
  launch(beforeTheUpdate()).getAllDownloadedItems();
  const { storage } = require("@/utils/mmkv");
  return storage
    .getAllKeys()
    .map((key: string) => [
      key,
      storage.getString(key) ?? storage.getBoolean(key),
    ]);
};

const STORED = MOVIES + SERIES * SEASONS * EPISODES;

/** A lookup that throws is logged and counts as found: it would be measured without a word. */
const expectNoErrorLogged = () => {
  const { readFromLog } = require("@/utils/log");
  const errors = readFromLog().filter(
    ({ level }: { level: string }) => level === "ERROR",
  );
  expect(errors).toEqual([]);
};

test("cold-loading the downloads database", async () => {
  const stored = afterTheUpdate();
  let database: Database;
  let loaded: DownloadedItem[];

  // One cold read: the JSON of every entry, and the iOS path rebasing of every
  // stored location. The carry-over is a launch of its own, measured below.
  await measureFunction(
    () => {
      loaded = database.getAllDownloadedItems();
    },
    {
      beforeEach: () => {
        database = launch(stored);
      },
      afterEach: () => expect(loaded).toHaveLength(STORED),
    },
  );
});

test("carrying the downloads over on the first launch after the update", async () => {
  const stored = beforeTheUpdate();
  let database: Database;
  let loaded: DownloadedItem[];

  await measureFunction(
    () => {
      loaded = database.getAllDownloadedItems();
    },
    {
      beforeEach: () => {
        database = launch(stored);
      },
      afterEach: () => {
        expect(loaded).toHaveLength(STORED);
        expectNoErrorLogged();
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
