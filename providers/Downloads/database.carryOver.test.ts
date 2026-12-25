import { Platform } from "react-native";
import {
  DOWNLOAD_RECORD_KEY_PREFIX,
  DOWNLOAD_STORE_INDEX_KEY,
  DOWNLOAD_VIDEO_CARRIED_KEY,
  DOWNLOAD_VIDEO_SETTLED_KEY,
  LEGACY_DOWNLOADS_KEY,
} from "@/constants/Downloads";
import { addDownloadedItem } from "@/test-utils/downloadedItems";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";
import { stubReactNative } from "@/test-utils/reactNative";
import { storage } from "@/utils/mmkv";
import {
  clearAllDownloadedItems,
  getAllDownloadedItems,
  getDownloadedItemById,
  removeDownloadedItem,
  updateDownloadedItem,
} from "./database";
import { deleteAllAssociatedFiles } from "./fileOperations";
import { readLegacyDownloads } from "./store/legacy";
import {
  listRecords,
  listRequests,
  putRecord,
  resetStoreCache,
} from "./store/store";
import { attachRequest } from "./store/wants";
import type { DownloadedItem } from "./types";

const download = (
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

const episodeItem = (
  Id: string,
  ParentIndexNumber: number | null,
  IndexNumber: number,
): DownloadedItem["item"] => ({
  Id,
  Type: "Episode",
  SeriesId: "series",
  SeriesName: "Series",
  ParentIndexNumber,
  IndexNumber,
});

const movie = download({ Id: "movie", Type: "Movie" }, "movie_1999.mp4", {
  mediaSource: {
    Id: "movie-source",
    Path: "/media/movie.mkv",
    MediaStreams: [
      {
        Type: "Subtitle",
        Index: 2,
        IsExternal: true,
        DeliveryMethod: "External",
        DeliveryUrl: `${DOCUMENTS}/movie_1999_subtitle_2.srt`,
      },
    ],
  },
  trickPlayData: { path: `${DOCUMENTS}/movie_1999_trickplay/`, size: 7 },
});
const episode = download(episodeItem("episode", 1, 2), "series_s01e02.mp4");
const withoutSeason = download(
  episodeItem("special", null, 3),
  "series_s00e03.mp4",
);
const other = download({ Id: "clip", Type: "MusicVideo" }, "clip.mp4");
const ALL = [movie, episode, withoutSeason, other];

const seed = (movies: Record<string, unknown> = {}) =>
  storage.set(
    LEGACY_DOWNLOADS_KEY,
    JSON.stringify({
      movies: { movie, ...movies },
      series: {
        series: {
          seriesInfo: { Id: "series" },
          seasons: { 1: { episodes: { 2: episode } } },
        },
      },
      other: { special: withoutSeason, clip: other },
    }),
  );

/** What the next launch of the app starts from: the storage, and nothing in memory. */
const relaunch = () => resetStoreCache();
const idsIn = (database: Pick<Database, "getAllDownloadedItems">) =>
  database.getAllDownloadedItems().map(({ item }) => item.Id);
const listedIds = () => idsIn({ getAllDownloadedItems });

type Database = typeof import("./database");
/** The app closed and opened again: only the storage is left, not what the module remembered. */
const restart = (): Database => {
  let database: Database | undefined;
  jest.isolateModules(() => {
    jest.doMock("@/utils/mmkv", () => ({ storage }));
    database = require("./database");
  });
  jest.dontMock("@/utils/mmkv");
  return database as Database;
};

const watched = (item: DownloadedItem): DownloadedItem => ({
  ...item,
  item: {
    ...item.item,
    UserData: { Key: "", ItemId: "", PlaybackPositionTicks: 42 },
  },
});

const refuseWrites = () =>
  jest.spyOn(storage, "set").mockImplementation(() => {
    throw new Error("disk full");
  });

beforeEach(() => {
  // Also drops what the module remembers of the spec before.
  clearAllDownloadedItems();
  clearMmkv();
  resetStoreCache();
  fakeFiles.clear();
  fakeFiles.add(...ALL.map(({ videoFilePath }) => videoFilePath));
  seed();
});

// A failed expectation must not leave the storage refusing writes for the specs after it.
afterEach(() => jest.restoreAllMocks());

describe("downloads made before the store", () => {
  it("shows them exactly as it did", () => {
    const before = readLegacyDownloads();
    expect(before).toHaveLength(4);
    expect(getAllDownloadedItems()).toEqual(before);
    relaunch();
    expect(getAllDownloadedItems()).toEqual(before);
  });

  // The player finds the text inside an original by counting the streams labelled Embed (#2677).
  // The file fetched beside the video is no longer played, but it is still the download's.
  it("keeps the file of a subtitle that is read as embedded", () => {
    const stored = download({ Id: "text", Type: "Movie" }, "text_2000.mp4", {
      mediaSource: {
        Id: "text-source",
        Path: "/media/text.mkv",
        MediaStreams: [
          {
            Type: "Subtitle",
            Index: 2,
            Codec: "subrip",
            IsExternal: false,
            DeliveryMethod: "External",
            DeliveryUrl: `${DOCUMENTS}/text_2000_subtitle_2.subrip`,
          },
        ],
      },
    });
    seed({ text: stored });
    const subtitle = () => {
      const [stream] =
        getDownloadedItemById("text")?.mediaSource.MediaStreams ?? [];
      return [stream.DeliveryMethod, stream.DeliveryUrl];
    };
    const files = () =>
      listRecords()
        .find(({ itemId }) => itemId === "text")
        ?.files.map(({ relativePath }) => relativePath);

    expect(subtitle()).toEqual(["Embed", undefined]);
    updateDownloadedItem("text", watched(stored));
    relaunch();
    expect(subtitle()).toEqual(["Embed", undefined]);
    expect(files()).toEqual(["text_2000.mp4", "text_2000_subtitle_2.subrip"]);
    expect(readLegacyDownloads()).toContainEqual(stored);
  });

  it("still shows one whose file is gone", () => {
    fakeFiles.clear();
    expect(getAllDownloadedItems()).toEqual(readLegacyDownloads());
  });

  // They are still in the previous database, which is never written.
  it("does not bring a deleted one back", () => {
    expect(removeDownloadedItem("movie")).toEqual(movie);
    relaunch();
    expect(listedIds()).toEqual(["episode", "special", "clip"]);
    expect(readLegacyDownloads()).toHaveLength(4);
  });

  it("does not bring them back once all are deleted", () => {
    clearAllDownloadedItems();
    expect(getAllDownloadedItems()).toEqual([]);
    relaunch();
    expect(getAllDownloadedItems()).toEqual([]);
    expect(listRecords()).toEqual([]);
    expect(listRequests()).toEqual([]);
  });

  it("does not bring them back when all are deleted before they were read", () => {
    clearAllDownloadedItems();
    relaunch();
    expect(getAllDownloadedItems()).toEqual([]);
  });

  it("deletes the first of them without having read them", () => {
    removeDownloadedItem("episode");
    expect(listedIds()).toEqual(["movie", "special", "clip"]);
  });

  it("carries nothing over on TV", () => {
    stubReactNative({ isTV: true });
    try {
      expect(getAllDownloadedItems()).toEqual([]);
      expect(storage.contains(DOWNLOAD_VIDEO_CARRIED_KEY)).toBe(false);
    } finally {
      stubReactNative({ isTV: false });
    }
    expect(Platform.isTV).toBe(false);
  });
});

// A full phone is where the storage refuses a write. Marked as done there, the carry-over would
// leave the titles it did not reach on the disk and on no screen, for good.
describe("a carry-over the storage refuses", () => {
  it("hides no title, and is finished by the next launch", () => {
    const set = refuseWrites();
    const shown = getAllDownloadedItems();
    set.mockRestore();
    expect(shown).toEqual(readLegacyDownloads());
    expect(storage.contains(DOWNLOAD_VIDEO_CARRIED_KEY)).toBe(false);

    relaunch();
    expect(getAllDownloadedItems()).toEqual(readLegacyDownloads());
    expect(storage.contains(DOWNLOAD_VIDEO_CARRIED_KEY)).toBe(true);
    expect(listRecords()).toHaveLength(4);
  });

  // What is left on a full phone can be too little for a title and enough for the mark.
  it("is not marked as done when only the titles were refused", () => {
    const write = storage.set;
    const set = jest.spyOn(storage, "set").mockImplementation((key, value) => {
      if (key.startsWith(DOWNLOAD_RECORD_KEY_PREFIX)) throw new Error("full");
      write.call(storage, key, value);
    });
    expect(getAllDownloadedItems()).toEqual(readLegacyDownloads());
    set.mockRestore();
    relaunch();
    expect(getAllDownloadedItems()).toEqual(readLegacyDownloads());
    expect(listRecords()).toHaveLength(4);
  });

  it("lists once a title it did reach", () => {
    const write = storage.set;
    let writes = 0;
    const set = jest.spyOn(storage, "set").mockImplementation((key, value) => {
      writes++;
      // A title takes four: the index and the entry, for its request and its record.
      if (writes > 4) throw new Error("disk full");
      write.call(storage, key, value);
    });
    const shown = getAllDownloadedItems();
    set.mockRestore();
    expect(listRecords()).toHaveLength(1);
    expect(shown).toEqual(readLegacyDownloads());
    expect(getDownloadedItemById("clip")).toEqual(other);
  });

  // Deleting is how room is made, so it has to work there, and the room made is what lets the
  // carry-over finish: it must not bring back what was deleted to get it.
  it("keeps a title deleted meanwhile deleted", () => {
    const set = refuseWrites();
    expect(listedIds()).toContain("movie");
    const removed = removeDownloadedItem("movie");
    expect(removed).toEqual(movie);
    deleteAllAssociatedFiles(removed as DownloadedItem);
    expect(fakeFiles.deleted()).toContain(movie.videoFilePath);
    expect(listedIds()).toEqual(["episode", "special", "clip"]);
    set.mockRestore();

    removeDownloadedItem("clip");
    relaunch();
    expect(listedIds()).toEqual(["episode", "special"]);
    expect(storage.contains(DOWNLOAD_VIDEO_CARRIED_KEY)).toBe(true);
  });

  const refuseRecords = () => {
    const write = storage.set;
    return jest.spyOn(storage, "set").mockImplementation((key, value) => {
      if (key.startsWith(DOWNLOAD_RECORD_KEY_PREFIX)) throw new Error("full");
      write.call(storage, key, value);
    });
  };

  // Its files are gone by then, so it would come back as a title that cannot play.
  it("does not bring back a deleted title after the app is closed", () => {
    const set = refuseRecords();
    removeDownloadedItem("movie");
    restart().removeDownloadedItem("clip");
    expect(idsIn(restart())).toEqual(["episode", "special"]);
    set.mockRestore();

    expect(idsIn(restart())).toEqual(["episode", "special"]);
    expect(storage.contains(DOWNLOAD_VIDEO_CARRIED_KEY)).toBe(true);
    expect(storage.contains(DOWNLOAD_VIDEO_SETTLED_KEY)).toBe(false);
    expect(idsIn(restart())).toEqual(["episode", "special"]);
  });

  it("still deletes a title when that cannot be noted either", () => {
    const set = refuseWrites();
    expect(removeDownloadedItem("movie")).toEqual(movie);
    expect(listedIds()).toEqual(["episode", "special", "clip"]);
    set.mockRestore();
  });

  it("steps over a note it cannot read", () => {
    storage.set(DOWNLOAD_VIDEO_SETTLED_KEY, "{");
    expect(idsIn(restart())).toHaveLength(4);
  });

  // Another version of a title takes the place of the one there was, as it always did.
  it("does not bring back the version a new download replaced", () => {
    const write = storage.set;
    const set = jest.spyOn(storage, "set").mockImplementation((key, value) => {
      if (key.includes("movie-source")) throw new Error("disk full");
      write.call(storage, key, value);
    });
    const newer: DownloadedItem = {
      ...movie,
      mediaSource: { ...movie.mediaSource, Id: "movie-4k" },
    };
    addDownloadedItem(newer);
    set.mockRestore();

    const database = restart();
    expect(idsIn(database).filter((id) => id === "movie")).toHaveLength(1);
    expect(database.getDownloadedItemById("movie")?.mediaSource.Id).toBe(
      "movie-4k",
    );
  });

  // A library scan can give an episode a new id: the old one would be listed next to it.
  it.each([
    ["already carried over", "clip-source"],
    ["only in the previous database", "episode-source"],
  ])("does not bring back a replaced episode that is %s", (_, refused) => {
    const write = storage.set;
    const set = jest.spyOn(storage, "set").mockImplementation((key, value) => {
      if (key.includes(refused)) throw new Error("disk full");
      write.call(storage, key, value);
    });
    addDownloadedItem(
      download(episodeItem("rescanned", 1, 2), "series_s01e02.mp4"),
    );
    const expected = ["clip", "movie", "rescanned", "special"];
    expect(listedIds().sort()).toEqual(expected);
    set.mockRestore();

    expect(idsIn(restart()).sort()).toEqual(expected);
    expect(storage.contains(DOWNLOAD_VIDEO_CARRIED_KEY)).toBe(true);
  });

  it("shows nothing once all are deleted", () => {
    const set = refuseWrites();
    expect(listedIds()).toHaveLength(4);
    set.mockRestore();
    clearAllDownloadedItems();
    expect(getAllDownloadedItems()).toEqual([]);
  });

  it("does not bring them back after the app is closed when all are deleted", () => {
    const write = storage.set;
    const set = jest.spyOn(storage, "set").mockImplementation((key, value) => {
      if (key !== DOWNLOAD_VIDEO_SETTLED_KEY) throw new Error("disk full");
      write.call(storage, key, value);
    });
    expect(clearAllDownloadedItems()).toEqual(ALL);
    expect(idsIn(restart())).toEqual([]);
    set.mockRestore();

    expect(idsIn(restart())).toEqual([]);
    expect(storage.contains(DOWNLOAD_VIDEO_CARRIED_KEY)).toBe(true);
  });

  it("saves the progress of a title it has not reached", () => {
    const write = storage.set;
    const set = jest.spyOn(storage, "set").mockImplementation((key, value) => {
      if (key.includes("episode-source")) throw new Error("disk full");
      write.call(storage, key, value);
    });
    updateDownloadedItem("clip", watched(other));
    expect(getDownloadedItemById("clip")).toEqual(watched(other));
    set.mockRestore();
    relaunch();
    expect(getDownloadedItemById("clip")).toEqual(watched(other));
    expect(listedIds()).toHaveLength(4);
  });

  // The list gives such a subtitle as embedded, without its file: the record has to name it.
  it("keeps the subtitle file of a title it has not reached", () => {
    const text = download({ Id: "text", Type: "Movie" }, "text_2000.mp4", {
      mediaSource: {
        Id: "text-source",
        MediaStreams: [
          {
            Type: "Subtitle",
            Index: 2,
            IsExternal: false,
            DeliveryMethod: "External",
            DeliveryUrl: `${DOCUMENTS}/text_2000_subtitle_2.subrip`,
          },
        ],
      },
    });
    seed({ text });
    const write = storage.set;
    const set = jest.spyOn(storage, "set").mockImplementation((key, value) => {
      if (key.includes("movie-source")) throw new Error("disk full");
      write.call(storage, key, value);
    });
    const listedText = getDownloadedItemById("text") as DownloadedItem;
    updateDownloadedItem("text", watched(listedText));
    set.mockRestore();

    expect(getDownloadedItemById("text")).toEqual(watched(listedText));
    expect(
      listRecords()
        .find(({ itemId }) => itemId === "text")
        ?.files.map(({ relativePath }) => relativePath),
    ).toEqual(["text_2000.mp4", "text_2000_subtitle_2.subrip"]);
  });
});

describe("a phone too full to rewrite the index", () => {
  const refuseIndex = () => {
    const write = storage.set;
    return jest.spyOn(storage, "set").mockImplementation((key, value) => {
      if (key === DOWNLOAD_STORE_INDEX_KEY) throw new Error("disk full");
      write.call(storage, key, value);
    });
  };

  // The entry is gone by then: thrown, the error would leave its video with nothing to show it.
  it("still hands over the title being deleted", () => {
    getAllDownloadedItems();
    const set = refuseIndex();
    expect(removeDownloadedItem("movie")).toEqual(movie);
    set.mockRestore();
    relaunch();
    expect(listedIds()).toEqual(["episode", "special", "clip"]);
  });
});

it("keeps the file two titles share when one of them is deleted", () => {
  const twin = download({ Id: "twin", Type: "Movie" }, "movie_1999.mp4");
  seed({ twin });
  const removed = removeDownloadedItem("twin");
  deleteAllAssociatedFiles(removed as DownloadedItem);
  expect(fakeFiles.deleted()).toEqual([]);

  deleteAllAssociatedFiles(removeDownloadedItem("movie") as DownloadedItem);
  expect(fakeFiles.deleted()).toContain(movie.videoFilePath);
});

describe("a new download", () => {
  const added = download({ Id: "new", Type: "Movie" }, "new_2026.mp4");

  it("lands in the new store only", () => {
    const before = storage.getString(LEGACY_DOWNLOADS_KEY);
    addDownloadedItem(added);
    relaunch();
    expect(getDownloadedItemById("new")).toEqual(added);
    expect(storage.getString(LEGACY_DOWNLOADS_KEY)).toBe(before);
    expect(listedIds()).toEqual(["movie", "episode", "special", "clip", "new"]);
  });

  it("takes the place of the version downloaded before", () => {
    addDownloadedItem({ ...movie, mediaSource: { Id: "4k" } });
    relaunch();
    const versions = getAllDownloadedItems().filter(
      ({ item }) => item.Id === "movie",
    );
    expect(versions.map(({ mediaSource }) => mediaSource.Id)).toEqual(["4k"]);
    expect(
      listRequests().filter(({ itemId }) => itemId === "movie"),
    ).toHaveLength(1);
  });

  // A library scan can give an episode a new id. Both would be the same line on the page.
  it("takes the place of the same episode under an older id", () => {
    addDownloadedItem(
      download(episodeItem("rescanned", 1, 2), "series_s01e02.mp4"),
    );
    relaunch();
    expect(listedIds()).toEqual(["movie", "rescanned", "special", "clip"]);
  });

  // Reported as failed, a download that is stored would lose its notification and its refresh.
  it("is added even when the one it replaces cannot be removed", () => {
    getAllDownloadedItems();
    const remove = jest.spyOn(storage, "remove").mockReturnValue(false);
    expect(() =>
      addDownloadedItem({ ...movie, mediaSource: { Id: "4k" } }),
    ).not.toThrow();
    remove.mockRestore();
    relaunch();
    expect(
      getAllDownloadedItems().map(({ mediaSource }) => mediaSource.Id),
    ).toContain("4k");
  });

  it("leaves alone another episode that has no season number either", () => {
    addDownloadedItem(
      download(episodeItem("special-2", null, 3), "series_s00e03.mp4"),
    );
    expect(listedIds()).toContain("special");
    expect(listedIds()).toContain("special-2");
  });

  it("is ignored without an item id", () => {
    addDownloadedItem(download({ Type: "Movie" }, "nameless.mp4"));
    expect(listedIds()).toHaveLength(4);
  });

  it("files an episode with its series, in the order they are watched", () => {
    addDownloadedItem(added);
    addDownloadedItem(
      download(episodeItem("episode-1", 1, 1), "series_s01e01.mp4"),
    );
    expect(listedIds()).toEqual([
      "movie",
      "episode-1",
      "episode",
      "special",
      "clip",
      "new",
    ]);
  });
});

describe("watch progress", () => {
  it("survives a relaunch and changes nothing else", () => {
    updateDownloadedItem("movie", watched(movie));
    expect(getDownloadedItemById("movie")).toEqual(watched(movie));
    relaunch();
    expect(getDownloadedItemById("movie")).toEqual(watched(movie));
    expect(getDownloadedItemById("episode")).toEqual(episode);
  });

  it("does not bring back a title deleted while it played", () => {
    removeDownloadedItem("movie");
    updateDownloadedItem("movie", watched(movie));
    expect(getDownloadedItemById("movie")).toBeUndefined();
  });
});

// A season asked for as a whole wants its other episodes too: losing that request would leave
// them wanted by nothing, and free to be deleted.
it("keeps a request for more than the title being deleted", () => {
  getAllDownloadedItems();
  const record = listRecords().find(({ itemId }) => itemId === "episode");
  const season = {
    id: "season:S1",
    kind: "season",
    itemId: "S1",
    origin: "manual",
    allowMetered: true,
    createdAt: 1,
  } as const;
  attachRequest(season, [record?.id ?? ""]);
  removeDownloadedItem("episode");
  const ids = listRequests().map(({ id }) => id);
  expect(ids).toContain("season:S1");
  expect(ids).not.toContain("episode:episode:episode-source");
});

// The engine will write to the store too, and nothing tells this file when it does.
it("shows a change made to the store by something else", () => {
  getAllDownloadedItems();
  const [first] = listRecords();
  putRecord({
    ...first,
    files: first.files.map((file) => ({ ...file, sizeBytes: 5 })),
  });
  expect(getDownloadedItemById("movie")?.videoFileSize).toBe(5);
});

it("keeps the same objects while nothing changes, and for what did not", () => {
  const before = getAllDownloadedItems();
  expect(getAllDownloadedItems()).toBe(before);
  removeDownloadedItem("clip");
  expect(getAllDownloadedItems()[0]).toBe(before[0]);
});
