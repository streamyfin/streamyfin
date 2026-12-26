const mockDocuments =
  "file:///var/mobile/Containers/Data/Application/9F8E7D6C-0000-4000-8000-000000000002/Documents/";

jest.mock("expo-file-system", () => ({
  Paths: { document: { uri: mockDocuments } },
}));

import type { DownloadedItem } from "./types";

// The database caches what it parsed in module state, so every test loads it, and the store
// it reads, from a fresh module registry.
let database: typeof import("./database");
let addDownloadedItem: typeof import("@/test-utils/downloadedItems").addDownloadedItem;
let storage: typeof import("@/utils/mmkv").storage;

const oldDocuments =
  "file:///var/mobile/Containers/Data/Application/0A1B2C3D-0000-4000-8000-000000000001/Documents/";

const downloadedBefore = (documents: string): DownloadedItem =>
  ({
    item: { Id: "movie-1", Type: "Movie", Name: "Some Movie" },
    mediaSource: {
      MediaStreams: [
        {
          Type: "Subtitle",
          DeliveryUrl: `${documents}some_movie_1999.subtitle.2.srt`,
        },
        {
          Type: "Subtitle",
          DeliveryUrl: "https://jellyfin.example/Videos/movie-1/Subtitles/3",
        },
      ],
    },
    videoFilePath: `${documents}some_movie_1999.mp4`,
    videoFileName: "some_movie_1999.mp4",
    videoFileSize: 1,
    trickPlayData: { path: `${documents}some_movie_1999_trickplay/`, size: 1 },
    userData: {},
  }) as unknown as DownloadedItem;

beforeEach(() => {
  jest.resetModules();
  database = require("./database");
  ({ addDownloadedItem } = require("@/test-utils/downloadedItems"));
  storage = require("@/utils/mmkv").storage;
});

// #2252: an iOS update moved the app's container, the stored paths still named the old one,
// and every download made before the update failed to play until it was downloaded again.
describe("a download saved before an iOS update moved the app's container", () => {
  beforeEach(() => {
    storage.set(
      "downloads.v2.json",
      JSON.stringify({
        movies: { "movie-1": downloadedBefore(oldDocuments) },
        series: {},
        other: {},
      }),
    );
  });

  it("plays its video from the current container", () => {
    const item = database.getDownloadedItemById("movie-1");
    expect(item?.videoFilePath).toBe(`${mockDocuments}some_movie_1999.mp4`);
  });

  it("finds its trickplay sheets and subtitles in the current container", () => {
    const item = database.getDownloadedItemById("movie-1");
    expect(item?.trickPlayData?.path).toBe(
      `${mockDocuments}some_movie_1999_trickplay/`,
    );
    expect(item?.mediaSource.MediaStreams?.map((s) => s.DeliveryUrl)).toEqual([
      `${mockDocuments}some_movie_1999.subtitle.2.srt`,
      "https://jellyfin.example/Videos/movie-1/Subtitles/3",
    ]);
  });
});

// The store keeps the locations of the subtitles and the sheets whole, so they have to follow
// every move of the container, not only the one before the carry-over.
it("follows a container that moves again after the downloads were carried over", () => {
  storage.set(
    "downloads.v2.json",
    JSON.stringify({ movies: { "movie-1": downloadedBefore(oldDocuments) } }),
  );
  database.getAllDownloadedItems();

  const movedAgain = mockDocuments.replace("000000000002", "000000000003");
  const { Paths } = jest.requireMock("expo-file-system");
  Paths.document.uri = movedAgain;
  try {
    require("./store/store").resetStoreCache();
    const item = database.getDownloadedItemById("movie-1");
    expect(item?.videoFilePath).toBe(`${movedAgain}some_movie_1999.mp4`);
    expect(item?.trickPlayData?.path).toBe(
      `${movedAgain}some_movie_1999_trickplay/`,
    );
    expect(item?.mediaSource.MediaStreams?.map((s) => s.DeliveryUrl)).toEqual([
      `${movedAgain}some_movie_1999.subtitle.2.srt`,
      "https://jellyfin.example/Videos/movie-1/Subtitles/3",
    ]);
  } finally {
    Paths.document.uri = mockDocuments;
  }
});

// A full phone refuses the carry-over, and its downloads are then read from where they were.
it("plays from the current container while the storage refuses the carry-over", () => {
  storage.set(
    "downloads.v2.json",
    JSON.stringify({ movies: { "movie-1": downloadedBefore(oldDocuments) } }),
  );
  const set = jest.spyOn(storage, "set").mockImplementation(() => {
    throw new Error("disk full");
  });
  const item = database.getDownloadedItemById("movie-1");
  set.mockRestore();
  expect(item?.videoFilePath).toBe(`${mockDocuments}some_movie_1999.mp4`);
  expect(item?.trickPlayData?.path).toBe(
    `${mockDocuments}some_movie_1999_trickplay/`,
  );
});

// A download started before the update and finished after it is added with the paths it was
// started with.
it("stores a download added with old container paths under the current one", () => {
  addDownloadedItem(downloadedBefore(oldDocuments));
  const item = database.getDownloadedItemById("movie-1");
  expect(item?.videoFilePath).toBe(`${mockDocuments}some_movie_1999.mp4`);
  expect(item?.trickPlayData?.path).toBe(
    `${mockDocuments}some_movie_1999_trickplay/`,
  );
});

// A previous database that lacks one of its sections must still give the downloads it does have.
it.each([
  ["no series", { movies: { "movie-1": downloadedBefore(oldDocuments) } }],
  [
    "a series without seasons",
    {
      movies: { "movie-1": downloadedBefore(oldDocuments) },
      series: { "series-1": { seriesInfo: {} } },
    },
  ],
  [
    "a season without episodes",
    {
      movies: { "movie-1": downloadedBefore(oldDocuments) },
      series: { "series-1": { seriesInfo: {}, seasons: { 1: {} } } },
    },
  ],
])("loads a stored database with %s", (_label, stored) => {
  storage.set("downloads.v2.json", JSON.stringify(stored));
  expect(database.getDownloadedItemById("movie-1")?.videoFilePath).toBe(
    `${mockDocuments}some_movie_1999.mp4`,
  );
  expect(database.getAllDownloadedItems().map((i) => i.item.Id)).toEqual([
    "movie-1",
  ]);
});

// A damaged entry used to cost nothing at load; the fix-up now reads every item, so it has to
// step over one rather than stop the app from reading any download.
it.each([
  ["a null subtitle stream", (streams: unknown[]) => [null, ...streams]],
  ["streams stored as an object", () => ({})],
])("loads a stored database with %s or a null episode", (_label, damage) => {
  const movie = downloadedBefore(oldDocuments);
  movie.mediaSource.MediaStreams = damage(
    movie.mediaSource.MediaStreams ?? [],
  ) as never;
  storage.set(
    "downloads.v2.json",
    JSON.stringify({
      movies: { "movie-1": movie },
      series: {
        "series-1": {
          seriesInfo: {},
          seasons: { 1: { episodes: { 1: null } } },
        },
      },
      other: {},
    }),
  );
  expect(database.getDownloadedItemById("movie-1")?.videoFilePath).toBe(
    `${mockDocuments}some_movie_1999.mp4`,
  );
});

// The sections a stored database lacks are there for the next download too, not just for
// reading the ones it has.
it("adds an episode to a stored database that lacks its series", () => {
  storage.set(
    "downloads.v2.json",
    JSON.stringify({ movies: { "movie-1": downloadedBefore(oldDocuments) } }),
  );
  const episode = {
    ...downloadedBefore(mockDocuments),
    item: {
      Id: "episode-1",
      Type: "Episode",
      SeriesId: "series-1",
      ParentIndexNumber: 1,
      IndexNumber: 1,
    },
  } as unknown as DownloadedItem;

  addDownloadedItem(episode);
  expect(database.getDownloadedItemById("episode-1")).toBeDefined();
  expect(database.removeDownloadedItem("movie-1")).toBeDefined();
});

// Android's files directory never moves, so nothing stored there is rewritten, not even a
// path that names another app's directory.
it("leaves every stored path alone on Android", () => {
  require("@/test-utils/reactNative").stubReactNative({ OS: "android" });
  const files = "file:///data/user/0/com.fredrikburmester.streamyfin/files/";
  const other = "file:///data/user/0/com.other.app/files/sheets/";
  jest.requireMock("expo-file-system").Paths.document.uri = files;
  storage.set(
    "downloads.v2.json",
    JSON.stringify({
      movies: {
        "movie-1": {
          ...downloadedBefore(files),
          trickPlayData: { path: other, size: 1 },
        },
      },
      series: {},
      other: {},
    }),
  );
  try {
    const item = database.getDownloadedItemById("movie-1");
    expect(item?.videoFilePath).toBe(`${files}some_movie_1999.mp4`);
    expect(item?.trickPlayData?.path).toBe(other);
  } finally {
    jest.requireMock("expo-file-system").Paths.document.uri = mockDocuments;
    require("@/test-utils/reactNative").stubReactNative({ OS: "ios" });
  }
});

// An entry with no item to describe it is not a download either: the lookups that index items
// by their id would trip on it.
it("finds a download stored next to an entry with no item", () => {
  storage.set(
    "downloads.v2.json",
    JSON.stringify({
      movies: { broken: {}, "movie-1": downloadedBefore(oldDocuments) },
      series: {},
      other: {},
    }),
  );
  expect(database.getDownloadedItemById("movie-1")?.videoFilePath).toBe(
    `${mockDocuments}some_movie_1999.mp4`,
  );
});

// The save of another download used to write the refused one too, with a date the offline sync
// no longer recognised.
it("does not keep an update the full disk refused for the next save to write", () => {
  const {
    fillDisk,
  }: typeof import("@/test-utils/mmkv") = require("@/test-utils/mmkv");
  const watchedTo = (id: string, PlaybackPositionTicks: number) =>
    ({
      ...downloadedBefore(mockDocuments),
      item: { Id: id, Type: "Movie", UserData: { PlaybackPositionTicks } },
    }) as unknown as DownloadedItem;
  const position = (id: string) =>
    database.getDownloadedItemById(id)?.item.UserData?.PlaybackPositionTicks;
  addDownloadedItem(watchedTo("movie-1", 10));
  addDownloadedItem(watchedTo("movie-2", 10));
  const disk = fillDisk();
  expect(() =>
    database.updateDownloadedItem("movie-1", watchedTo("movie-1", 20)),
  ).toThrow();
  disk.freeSpace();

  database.updateDownloadedItem("movie-2", watchedTo("movie-2", 30));

  expect([position("movie-1"), position("movie-2")]).toEqual([10, 30]);
});

// An original-file download holds every subtitle stream its source has inside it. Before the app
// described the original file it chose, the download profile had the server label its embedded
// image subtitles burned in ("Encode"), and the offline player never selected one. Records stored
// then are read back as what the file holds.
describe("an original-file download whose embedded subtitles were labelled burned in", () => {
  const download = (
    userData: Partial<DownloadedItem["userData"]>,
  ): DownloadedItem =>
    ({
      item: { Id: "movie-1", Type: "Movie", Name: "Some Movie" },
      mediaSource: {
        MediaStreams: [
          {
            Type: "Subtitle",
            Index: 3,
            Codec: "PGSSUB",
            IsExternal: false,
            DeliveryMethod: "Encode",
          },
          // A .sup next to the source on the server: not in the downloaded file.
          {
            Type: "Subtitle",
            Index: 4,
            Codec: "PGSSUB",
            IsExternal: true,
            DeliveryMethod: "Encode",
          },
          {
            Type: "Subtitle",
            Index: 5,
            Codec: "subrip",
            IsExternal: false,
            DeliveryMethod: "External",
            DeliveryUrl: `${mockDocuments}some_movie_1999_subtitle_5.subrip`,
          },
        ],
      },
      videoFilePath: `${mockDocuments}some_movie_1999.mp4`,
      videoFileName: "some_movie_1999.mp4",
      videoFileSize: 1,
      userData,
    }) as unknown as DownloadedItem;

  const store = (item: DownloadedItem) =>
    storage.set(
      "downloads.v2.json",
      JSON.stringify({ movies: { "movie-1": item }, series: {}, other: {} }),
    );

  const deliveryMethods = () =>
    database
      .getDownloadedItemById("movie-1")
      ?.mediaSource.MediaStreams?.map((stream) => stream.DeliveryMethod);

  const textSubtitleFile = () =>
    database.getDownloadedItemById("movie-1")?.mediaSource.MediaStreams?.[2]
      .DeliveryUrl;
  const keptFile = `${mockDocuments}some_movie_1999_subtitle_5.subrip`;

  // The text subtitle too: the player counts the container's tracks among the streams labelled
  // Embed, so leaving it External while the image one became Embed pointed a pick of the image
  // subtitle at the text track before it.
  it("reads every subtitle inside the file as embedded", () => {
    store(download({ subtitleStreamIndex: 3, isTranscoded: false }));
    expect(deliveryMethods()).toEqual(["Embed", "Encode", "Embed"]);
    expect(textSubtitleFile()).toBeUndefined();
  });

  // A download started before the update and finished after it is added, not read back.
  it("reads a download that finishes after the update the same way", () => {
    addDownloadedItem(
      download({ subtitleStreamIndex: 3, isTranscoded: false }),
    );
    expect(deliveryMethods()).toEqual(["Embed", "Encode", "Embed"]);
  });

  it("keeps the subtitle a transcoded download burned in", () => {
    store(download({ subtitleStreamIndex: 3, isTranscoded: true }));
    expect(deliveryMethods()).toEqual(["Encode", "Encode", "External"]);
    expect(textSubtitleFile()).toBe(keptFile);
  });

  // isTranscoded comes from the response having no Content-Length, which a proxy that buffers
  // the transcode adds back: the file is still the mp4, with its subtitles in files.
  it("keeps the subtitle files of a transcode that came with a length", () => {
    const item = download({ subtitleStreamIndex: 3, isTranscoded: false });
    item.mediaSource.TranscodingUrl = "/videos/movie-1/stream.mp4";
    addDownloadedItem(item);
    expect(deliveryMethods()).toEqual(["Encode", "Encode", "External"]);
    expect(textSubtitleFile()).toBe(keptFile);
  });

  // Records from before 0.51 never said whether they were transcoded: nothing to go by.
  it("leaves a download that never recorded whether it was transcoded", () => {
    store(download({}));
    expect(deliveryMethods()).toEqual(["Encode", "Encode", "External"]);
    expect(textSubtitleFile()).toBe(keptFile);
  });
});
