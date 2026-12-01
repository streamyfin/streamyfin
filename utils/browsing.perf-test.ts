import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { measureFunction } from "reassure";
import { sortLibraryResults } from "@/components/search/searchSort";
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
const TICKS_PER_SECOND = 10_000_000;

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
  PremiereDate: `2026-10-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`,
}));
const appQueue = Array.from({ length: QUEUE }, (_, i) => ({
  Id: `track-${i}`,
  Type: "Audio" as const,
  Name: `Track ${i}`,
}));

const film: BaseItemDto = {
  Id: "film-1",
  Type: "Movie",
  RunTimeTicks: 7_200 * TICKS_PER_SECOND,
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

test("search sorting and name ranking", async () => {
  await measureFunction(
    () => {
      for (let i = 0; i < 5; i++) {
        sortLibraryResults(searchItems, "DateCreated", "desc");
        sortLibraryResults(searchItems, "Name", "asc");
        rankByName(people, "actor person 7");
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});

test("upcoming episodes grouped by air day", async () => {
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
  await measureFunction(
    () => {
      for (let i = 0; i < 25; i++) {
        buildTVDiscoveryPayload({
          api,
          sections,
          imageShape: "landscape",
          useEpisodeImages: true,
        });
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});
