import { File } from "expo-file-system";
import { DOWNLOAD_RECORD_KEY_PREFIX } from "@/constants/Downloads";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";
import { writeErrorLog, writeInfoLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import type { DownloadedItem } from "../types";
import { recordId, resolveFileUri } from "./files";
import { carryOverLegacyVideo } from "./migrateLegacy";
import {
  deleteRecord,
  getRecord,
  listRecords,
  listRequests,
  resetStoreCache,
} from "./store";

const LEGACY_KEY = "downloads.v2.json";

const legacy = (
  item: DownloadedItem["item"],
  fileName: string,
  rest: Partial<DownloadedItem> = {},
): DownloadedItem => ({
  item,
  mediaSource: { Id: `${item.Id}-source`, Path: `/media/${item.Id}.mkv` },
  videoFilePath: `${DOCUMENTS}/${fileName}`,
  videoFileName: fileName,
  videoFileSize: 100,
  userData: {
    subtitleStreamIndex: -1,
    audioStreamIndex: 1,
    isTranscoded: false,
  },
  ...rest,
});

const movie = legacy({ Id: "movie", Type: "Movie" }, "movie_1999.mp4", {
  mediaSource: {
    Id: "movie-source",
    Path: "/media/movie.mkv",
    MediaStreams: [
      { Type: "Video", Index: 0 },
      {
        Type: "Subtitle",
        Index: 2,
        DeliveryUrl: `${DOCUMENTS}/movie_1999_subtitle_2.srt`,
      },
      // Its download failed, so it still names the server.
      {
        Type: "Subtitle",
        Index: 3,
        DeliveryUrl: "https://jellyfin.example/Videos/movie/Subtitles/3",
      },
    ],
  },
  trickPlayData: { path: `${DOCUMENTS}/movie_1999_trickplay/`, size: 7 },
});
const episode = legacy(
  {
    Id: "episode",
    Type: "Episode",
    SeriesId: "series",
    ParentIndexNumber: 1,
    IndexNumber: 2,
  },
  "series_s01e02.mp4",
  { userData: { ...movie.userData, isTranscoded: true } },
);
// Jellyfin sends null, not nothing, and the previous database keeps it apart from its series.
const withoutSeason = legacy(
  {
    Id: "special",
    Type: "Episode",
    SeriesId: "series",
    ParentIndexNumber: null,
    IndexNumber: 3,
  },
  "series_s00e03.mp4",
);
const other = legacy({ Id: "clip", Type: "MusicVideo" }, "clip.mp4");

const idOf = ({ item, mediaSource }: DownloadedItem) =>
  recordId(item.Id ?? "", mediaSource.Id ?? "");
const recordOf = (download: DownloadedItem) => getRecord(idOf(download));

const seed = (others: Record<string, unknown> = {}) =>
  storage.set(
    LEGACY_KEY,
    JSON.stringify({
      movies: { movie },
      series: {
        series: {
          seriesInfo: { Id: "series" },
          seasons: { 1: { episodes: { 2: episode } } },
        },
      },
      other: { special: withoutSeason, clip: other, ...others },
    }),
  );

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
  fakeFiles.clear();
  seed();
  fakeFiles.add(
    ...[movie, episode, withoutSeason, other].map((d) => d.videoFilePath),
  );
});

it("makes one record per title and counts them", () => {
  const result = carryOverLegacyVideo();
  expect(result).toEqual({
    read: 4,
    created: 4,
    skipped: 0,
    invalid: 0,
    missingFiles: [],
  });
  expect(listRecords().map(({ state }) => state)).toEqual(
    Array(4).fill("done"),
  );
  expect(writeInfoLog).toHaveBeenCalledWith(expect.any(String), {
    read: 4,
    created: 4,
    skipped: 0,
    invalid: 0,
    missing: 0,
  });
});

it("wants every title by hand, with no server or account it could not know", () => {
  carryOverLegacyVideo();
  expect(listRequests().map(({ id, origin }) => [id, origin])).toEqual([
    ["movie:movie:movie-source", "manual"],
    ["episode:episode:episode-source", "manual"],
    ["episode:special:special-source", "manual"],
    ["movie:clip:clip-source", "manual"],
  ]);
  expect(recordOf(movie)?.wantedBy).toEqual(["movie:movie:movie-source"]);
  for (const request of listRequests()) {
    expect(request.serverId).toBeUndefined();
    expect(request.userId).toBeUndefined();
  }
});

it("leaves the old database byte for byte", () => {
  const before = storage.getString(LEGACY_KEY);
  carryOverLegacyVideo();
  expect(storage.getString(LEGACY_KEY)).toBe(before);
});

it("points at the file where it already is", () => {
  const before = fakeFiles.remaining();
  carryOverLegacyVideo();
  const file = recordOf(movie)?.files[0];
  expect(file).toMatchObject({ role: "media", sizeBytes: 100 });
  expect(file && resolveFileUri(file)).toBe(movie.videoFilePath);
  expect(fakeFiles.remaining()).toEqual(before);
  expect(fakeFiles.deleted()).toEqual([]);
});

it("knows the subtitles and the trickplay sheets that came with the video", () => {
  carryOverLegacyVideo();
  expect(recordOf(movie)?.files.slice(1)).toEqual([
    {
      role: "subtitle",
      location: "internal",
      relativePath: "movie_1999_subtitle_2.srt",
      extension: "srt",
      sizeBytes: 0,
    },
    {
      role: "trickplay",
      location: "internal",
      relativePath: "movie_1999_trickplay",
      extension: "jpg",
      sizeBytes: 7,
    },
  ]);
});

// Every download used to be named .mp4, whatever the server sent.
it("tells an original from a conversion by its extension", () => {
  carryOverLegacyVideo();
  expect(recordOf(movie)?.files[0].extension).toBe("mkv");
  expect(recordOf(episode)?.files[0].extension).toBe("mp4");
});

it("keeps what offline playback reads", () => {
  carryOverLegacyVideo();
  resetStoreCache();
  const { videoFilePath, videoFileName, videoFileSize, ...media } = movie;
  expect(recordOf(movie)?.media).toEqual(media);
});

it("keeps an episode without a season number with its series", () => {
  carryOverLegacyVideo();
  expect(recordOf(episode)).toMatchObject({
    seriesId: "series",
    seasonNumber: 1,
    episodeNumber: 2,
  });
  const record = recordOf(withoutSeason);
  expect(record).toMatchObject({ seriesId: "series", episodeNumber: 3 });
  expect(record?.seasonNumber).toBeUndefined();
});

it("turns a missing file into a failed record, not a lost one", () => {
  fakeFiles.clear();
  fakeFiles.add(movie.videoFilePath);
  const { created, missingFiles } = carryOverLegacyVideo();
  expect(created).toBe(4);
  expect(missingFiles.sort()).toEqual(
    [episode, withoutSeason, other].map(idOf).sort(),
  );
  expect(recordOf(movie)?.state).toBe("done");
  expect(recordOf(episode)).toMatchObject({
    state: "failed",
    lastError: { code: "file_missing" },
    files: [{ relativePath: "series_s01e02.mp4" }],
    wantedBy: ["episode:episode:episode-source"],
  });
});

it("creates nothing more when it runs twice", () => {
  carryOverLegacyVideo();
  resetStoreCache();
  expect(carryOverLegacyVideo()).toMatchObject({
    read: 4,
    created: 0,
    skipped: 4,
  });
  expect(listRecords()).toHaveLength(4);
});

it("finishes after being cut in the middle", () => {
  carryOverLegacyVideo();
  deleteRecord(idOf(episode));
  deleteRecord(idOf(other));
  resetStoreCache();
  expect(carryOverLegacyVideo()).toMatchObject({ created: 2, skipped: 2 });
  expect(listRecords()).toHaveLength(4);
  expect(listRequests()).toHaveLength(4);
});

it("gives two titles that share one file a record each", () => {
  const twin = legacy({ Id: "twin", Type: "Movie" }, "movie_1999.mp4");
  seed({ twin });
  expect(carryOverLegacyVideo()).toMatchObject({ read: 5, created: 5 });
  expect(recordOf(twin)?.files[0].relativePath).toBe("movie_1999.mp4");
  expect(recordOf(movie)?.files[0].relativePath).toBe("movie_1999.mp4");
});

it("counts a title without an id as invalid and carries the rest", () => {
  seed({ nameless: legacy({ Type: "Movie" }, "nameless.mp4") });
  expect(carryOverLegacyVideo()).toMatchObject({
    read: 5,
    created: 4,
    invalid: 1,
  });
});

it("carries a title whose version was never stored under its item", () => {
  const { mediaSource: _none, ...bare } = legacy(
    { Id: "bare", Type: "Movie" },
    "bare.mp4",
  );
  seed({ bare });
  fakeFiles.add(bare.videoFilePath);
  expect(carryOverLegacyVideo()).toMatchObject({ read: 5, created: 5 });
  expect(getRecord(recordId("bare", "bare"))).toMatchObject({
    state: "done",
    wantedBy: ["movie:bare"],
  });
});

it.each([
  ["a missing section", { movies: { movie } }],
  [
    "a series without seasons and a null title",
    { movies: { movie, gone: null }, series: { series: {} }, other: null },
  ],
  [
    "streams that are not a list",
    {
      movies: {
        movie: {
          ...movie,
          mediaSource: { Id: "movie-source", MediaStreams: {} },
        },
      },
    },
  ],
])("steps over %s", (_label, stored) => {
  storage.set(LEGACY_KEY, JSON.stringify(stored));
  expect(carryOverLegacyVideo()).toMatchObject({ read: 1, created: 1 });
});

it("does nothing on a phone that never downloaded", () => {
  clearMmkv();
  expect(carryOverLegacyVideo()).toMatchObject({ read: 0, created: 0 });
  expect(listRecords()).toEqual([]);
});

it("says so when the old database cannot be read, and leaves it there", () => {
  storage.set(LEGACY_KEY, "{");
  expect(carryOverLegacyVideo()).toMatchObject({ read: 0 });
  expect(writeErrorLog).toHaveBeenCalled();
  expect(storage.getString(LEGACY_KEY)).toBe("{");
});

describe("a damaged title", () => {
  it("loses only the location that is damaged", () => {
    const damaged = {
      ...movie,
      mediaSource: { ...movie.mediaSource, MediaStreams: [{ DeliveryUrl: 3 }] },
      trickPlayData: { path: {} },
    };
    storage.set(LEGACY_KEY, JSON.stringify({ movies: { damaged } }));
    expect(carryOverLegacyVideo()).toMatchObject({ read: 1, created: 1 });
    expect(recordOf(movie)).toMatchObject({
      state: "done",
      files: [{ role: "media" }],
    });
  });

  it("is a failed record when its video location is damaged", () => {
    seed({ damaged: { ...movie, item: { Id: "damaged" }, videoFilePath: {} } });
    expect(carryOverLegacyVideo()).toMatchObject({
      created: 5,
      missingFiles: [recordId("damaged", "movie-source")],
    });
  });

  it("does not stop the titles after it", () => {
    seed({
      damaged: { ...other, item: { Id: "damaged" }, mediaSource: { Path: 3 } },
    });
    expect(carryOverLegacyVideo()).toMatchObject({
      read: 5,
      created: 4,
      invalid: 1,
    });
    expect(writeErrorLog).toHaveBeenCalled();
  });
});

// A title counted as invalid is given up, and one the storage refused must not be.
it("stops when the storage refuses a title, and finishes on the next run", () => {
  const set = jest.spyOn(storage, "set").mockImplementation(() => {
    throw new Error("disk full");
  });
  expect(() => carryOverLegacyVideo()).toThrow("disk full");
  set.mockRestore();
  expect(carryOverLegacyVideo()).toMatchObject({ created: 4, skipped: 0 });
});

// Episodes are filed by their number there, so one renumbered on the server can be in it twice.
it("takes the entry that has its file when a title is there twice", () => {
  const renumbered = { ...episode, videoFilePath: `${DOCUMENTS}/gone.mp4` };
  storage.set(
    LEGACY_KEY,
    JSON.stringify({ movies: { stale: renumbered }, other: { episode } }),
  );
  expect(carryOverLegacyVideo()).toEqual({
    read: 2,
    created: 1,
    skipped: 1,
    invalid: 0,
    missingFiles: [],
  });
  expect(recordOf(episode)).toMatchObject({
    state: "done",
    files: [{ relativePath: "series_s01e02.mp4" }],
  });
  expect(recordOf(episode)?.lastError).toBeUndefined();
});

// Without a version, a title is asked for under another name than with its own, and both are the
// same record. Whichever entry the record is made from, no request may be lost on the way.
describe("a title that is there twice, with and without its version", () => {
  const { mediaSource: _none, ...bare } = legacy(
    { Id: "twice", Type: "Episode" },
    "bare.mp4",
  );
  const versioned = legacy({ Id: "twice", Type: "Episode" }, "versioned.mp4", {
    mediaSource: { Id: "twice" },
  });
  const bothRequests = ["episode:twice", "episode:twice:twice"];
  const seedTwice = (first: unknown, second: unknown) =>
    storage.set(
      LEGACY_KEY,
      JSON.stringify({ movies: { first }, other: { second } }),
    );
  const expectBothRequests = () => {
    expect(
      listRequests()
        .map(({ id }) => id)
        .sort(),
    ).toEqual(bothRequests);
    const record = getRecord(recordId("twice", "twice"));
    expect([...(record?.wantedBy ?? [])].sort()).toEqual(bothRequests);
    return record;
  };

  describe.each([
    ["the versioned entry first", versioned, bare],
    ["the bare entry first", bare, versioned],
  ])("%s", (_label, first, second) => {
    it.each([
      ["both files are there", [first, second], first, "done"],
      ["only the first file is there", [first], first, "done"],
      ["only the second file is there", [second], second, "done"],
      ["no file is there", [], first, "failed"],
    ])("keeps both requests when %s", (_case, present, kept, state) => {
      fakeFiles.add(...present.map((d) => d.videoFilePath));
      seedTwice(first, second);
      expect(carryOverLegacyVideo()).toMatchObject({ created: 1, skipped: 1 });
      expect(expectBothRequests()).toMatchObject({
        state,
        files: [{ relativePath: kept.videoFileName }],
      });
    });
  });

  it("links a request that a cut run saved without its record", () => {
    fakeFiles.add(versioned.videoFilePath, bare.videoFilePath);
    seedTwice(versioned, bare);
    const realSet = storage.set.bind(storage);
    let recordWrites = 0;
    const set = jest.spyOn(storage, "set").mockImplementation((key, value) => {
      if (key.startsWith(DOWNLOAD_RECORD_KEY_PREFIX) && ++recordWrites === 2) {
        throw new Error("disk full");
      }
      realSet(key, value);
    });
    expect(() => carryOverLegacyVideo()).toThrow("disk full");
    set.mockRestore();
    resetStoreCache();
    // The file of the second entry goes in between, so it is not even a candidate any more.
    fakeFiles.clear();
    fakeFiles.add(versioned.videoFilePath);
    carryOverLegacyVideo();
    expectBothRequests();
  });
});

it("does not call a file missing because it could not be checked", () => {
  const exists = jest
    .spyOn(File.prototype, "exists", "get")
    .mockImplementation(() => {
      throw new Error("EIO");
    });
  expect(carryOverLegacyVideo().missingFiles).toEqual([]);
  exists.mockRestore();
  expect(recordOf(movie)?.state).toBe("done");
  expect(writeErrorLog).toHaveBeenCalled();
});

// Older downloads were saved without their size.
it("reads the size from the disk when it was never stored", () => {
  seed({ sizeless: { ...movie, item: { Id: "sizeless" }, videoFileSize: 0 } });
  // The file system double has no sizes.
  Object.defineProperty(File.prototype, "size", {
    configurable: true,
    get: () => 42,
  });
  carryOverLegacyVideo();
  Reflect.deleteProperty(File.prototype, "size");
  const sizeless = getRecord(recordId("sizeless", "movie-source"));
  expect(sizeless?.files[0].sizeBytes).toBe(42);
  expect(recordOf(movie)?.files[0].sizeBytes).toBe(100);
});
