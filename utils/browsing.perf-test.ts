import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { measureFunction } from "reassure";
import { sortLibraryResults } from "@/components/search/searchSort";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { makeApi } from "@/test-utils/jellyfinApi";
import { rankByName } from "./jellyfin/search";
import { nativeInsertIndexFor } from "./music/nativeQueue";
import { generateTrickplayUrl, getTrickplayInfo } from "./trickplay";
import { buildTVDiscoveryPayload } from "./tvDiscovery/payload";
import { groupByAirDay } from "./upcomingEpisodes";

// The synchronous work behind a session of browsing: a search screen sorting
// and ranking its results, the upcoming page grouping a few hundred episodes
// by air day, the music queue's incremental native insert, the scrubber's
// trickplay math, and the TV home's discovery payload.

const SEARCH_RESULTS = 2_000;
const PEOPLE = 800;
const UPCOMING = 600;
const QUEUE = 300;

const item = (index: number): BaseItemDto => ({
  Id: `item-${index}`,
  Type: "Movie",
  Name: `Result ${index}`,
  SortName: `result ${index % 500}`,
  CommunityRating: (index % 100) / 10,
  ProductionYear: 1980 + (index % 45),
  DateCreated: `2026-${String((index % 12) + 1).padStart(2, "0")}-15T10:00:00Z`,
  ImageTags: { Primary: `tag-${index}`, Thumb: `thumb-${index}` },
});

const searchItems = Array.from({ length: SEARCH_RESULTS }, (_, i) => item(i));
const people = Array.from({ length: PEOPLE }, (_, i) => ({
  Id: `person-${i}`,
  Type: "Person" as const,
  Name: `${String.fromCharCode(97 + (i % 26))}ctor Person ${i}`,
}));
const upcoming = Array.from({ length: UPCOMING }, (_, i) => ({
  Id: `upcoming-${i}`,
  Type: "Episode" as const,
  Name: `Episode ${i}`,
  SeriesName: `Series ${i % 30}`,
  SeriesId: `series-${i % 30}`,
  SeasonId: `season-${i % 30}`,
  SeriesPrimaryImageTag: `stag-${i % 30}`,
  ParentPrimaryImageTag: `ptag-${i % 30}`,
  // Dense air days expose the cost of copying the group on every insert.
  PremiereDate: i % 2 === 0 ? "2026-10-01T00:00:00Z" : "2026-10-02T00:00:00Z",
}));
const appQueue = Array.from({ length: QUEUE }, (_, i) => ({
  Id: `track-${i}`,
  Type: "Audio" as const,
  Name: `Track ${i}`,
}));

const film: BaseItemDto = {
  Id: "film-1",
  Type: "Movie",
  RunTimeTicks: 7_200 * JELLYFIN_TICKS_PER_SECOND,
  Trickplay: {
    "film-1": {
      "320": {
        Interval: 10_000,
        TileWidth: 10,
        TileHeight: 10,
        Width: 320,
        Height: 180,
        ThumbnailCount: 720,
      },
    },
  },
};

test("sorting a large library search by date and name", async () => {
  expect(
    sortLibraryResults(searchItems, "DateCreated", "desc", "en")?.[0]?.Id,
  ).toBe("item-11");
  expect(sortLibraryResults(searchItems, "Name", "asc", "en")?.[0]?.Id).toBe(
    "item-0",
  );

  await measureFunction(
    () => {
      for (let i = 0; i < 5; i++) {
        sortLibraryResults(searchItems, "DateCreated", "desc", "en");
        sortLibraryResults(searchItems, "Name", "asc", "en");
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});

test("ranking a large people search by name", async () => {
  const query = "actor person 78";
  expect(rankByName(people, query)[0]?.Id).toBe("person-78");

  await measureFunction(
    () => {
      for (let i = 0; i < 5; i++) rankByName(people, query);
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});

test("upcoming episodes grouped by air day", async () => {
  expect(groupByAirDay(upcoming).map(({ items }) => items.length)).toEqual([
    UPCOMING / 2,
    UPCOMING / 2,
  ]);

  await measureFunction(
    () => {
      for (let i = 0; i < 4; i++) groupByAirDay(upcoming);
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});

test("incremental native queue insertion", async () => {
  // The background load asks once per track as the native queue fills, a
  // growing native queue beside the whole app queue.
  const loaded = appQueue.slice(0, QUEUE / 2).map(({ Id }) => ({ id: Id }));
  expect(nativeInsertIndexFor(appQueue, 0, loaded)).toBe(1);
  expect(nativeInsertIndexFor(appQueue, QUEUE - 2, loaded)).toBeUndefined();
  await measureFunction(
    () => {
      for (let pass = 0; pass < 3; pass++) {
        for (let i = 0; i < QUEUE; i++) {
          nativeInsertIndexFor(appQueue, i, loaded);
        }
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});

test("trickplay tiles across a scrub of the whole film", async () => {
  const api = makeApi();
  // What a drag across the seek bar asks for: the sheet URL under each tile
  // the thumb passes, every second of a two-hour film.
  const tiles = 720;
  const tilesPerSheet = 10 * 10;
  expect(getTrickplayInfo(film)?.totalImageSheets).toBe(8);
  expect(generateTrickplayUrl(film, 7, api)).toContain("/7.jpg");
  await measureFunction(
    () => {
      for (let scrub = 0; scrub < 4; scrub++) {
        for (let tile = 0; tile < tiles; tile++) {
          generateTrickplayUrl(film, Math.floor(tile / tilesPerSheet), api);
        }
      }
      for (let progress = 0; progress < 1_000; progress++) {
        getTrickplayInfo(film);
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});

test("the TV discovery payload of a home session", async () => {
  const api = makeApi();
  const sections = [
    { title: "Continue Watching", items: searchItems.slice(0, 30) },
    { title: "Next Up", items: upcoming.slice(0, 30) },
    { title: "Recently Added", items: searchItems.slice(30, 60) },
  ];
  const options = {
    api,
    sections,
    imageShape: "landscape" as const,
    useEpisodeImages: true,
  };
  expect(buildTVDiscoveryPayload(options)?.sections[0]?.items[0]?.id).toBe(
    "item-0",
  );

  await measureFunction(
    () => {
      for (let i = 0; i < 25; i++) {
        buildTVDiscoveryPayload(options);
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});
