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
import {
  deleteAllAssociatedFiles,
  deleteReplacedDownload,
} from "./fileOperations";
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
    expect(removeDownloadedItem("movie")).toEqual([movie]);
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
    expect(removed).toEqual([movie]);
    removed.forEach(deleteAllAssociatedFiles);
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
    expect(removeDownloadedItem("movie")).toEqual([movie]);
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

  // An episode renumbered on the server is in the previous database once under each number.
  describe("the same episode twice, in two versions", () => {
    const version = (number: number, source: string) =>
      download(episodeItem("twice", 1, number), `series_s01e0${number}.mp4`, {
        mediaSource: { Id: source },
      });
    const [first, second] = [version(5, "version-a"), version(6, "version-b")];
    const seedVersions = (movies: Record<string, unknown> = {}) => {
      storage.set(
        LEGACY_DOWNLOADS_KEY,
        JSON.stringify({
          movies,
          series: {
            series: { seasons: { 1: { episodes: { 5: first, 6: second } } } },
          },
          other: {},
        }),
      );
      fakeFiles.add(first.videoFilePath, second.videoFilePath);
    };
    const refuseSecond = () => {
      const write = storage.set;
      return jest.spyOn(storage, "set").mockImplementation((key, value) => {
        if (key.includes("version-b")) throw new Error("disk full");
        write.call(storage, key, value);
      });
    };
    const versionsIn = (database: Pick<Database, "getAllDownloadedItems">) =>
      database.getAllDownloadedItems().map(({ mediaSource }) => mediaSource.Id);

    // Not listed, the second one did not count as using its file: deleting the other title took it.
    it("keeps the file of the one it has not reached when another title shares it", () => {
      const twin = download({ Id: "twin", Type: "Movie" }, "series_s01e06.mp4");
      seedVersions({ twin });
      const set = refuseSecond();
      for (const removed of removeDownloadedItem("twin")) {
        deleteAllAssociatedFiles(removed);
      }
      expect(versionsIn({ getAllDownloadedItems })).toEqual([
        "version-a",
        "version-b",
      ]);
      expect(fakeFiles.remaining()).toContain(second.videoFilePath);
      set.mockRestore();

      const database = restart();
      expect(versionsIn(database)).toEqual(["version-a", "version-b"]);
    });

    // One entry can be left without its file, and the other then holds the only copy.
    it("lists the entry that has the file when the one it reached has none", () => {
      const found = version(6, "version-a");
      storage.set(
        LEGACY_DOWNLOADS_KEY,
        JSON.stringify({
          series: {
            series: { seasons: { 1: { episodes: { 5: first, 6: found } } } },
          },
        }),
      );
      fakeFiles.clear();
      fakeFiles.add(found.videoFilePath);
      const write = storage.set;
      const set = jest
        .spyOn(storage, "set")
        .mockImplementation((key, value) => {
          // The found file replaces the record the first entry made.
          if (String(value).includes("series_s01e06")) throw new Error("full");
          write.call(storage, key, value);
        });
      expect(getDownloadedItemById("twice")?.videoFilePath).toBe(
        found.videoFilePath,
      );
      // In place of the one without a file, not next to it.
      expect(listedIds()).toEqual(["twice"]);
      set.mockRestore();
    });

    describe("numbered three times, with the first file gone", () => {
      const [found, later] = [version(6, "version-a"), version(7, "version-a")];
      beforeEach(() => {
        storage.set(
          LEGACY_DOWNLOADS_KEY,
          JSON.stringify({
            series: {
              series: {
                seasons: { 1: { episodes: { 5: first, 6: found, 7: later } } },
              },
            },
          }),
        );
        fakeFiles.clear();
        fakeFiles.add(found.videoFilePath, later.videoFilePath);
      });

      // The entry shown has to be the one the progress goes to, and the one carried over.
      it.each([
        ["reached the first", "series_s01e06"],
        ["reached none", "series_s01e0"],
      ])("lists one entry when the carry-over %s", (_, refused) => {
        const write = storage.set;
        const set = jest
          .spyOn(storage, "set")
          .mockImplementation((key, value) => {
            if (String(value).includes(refused)) throw new Error("full");
            write.call(storage, key, value);
          });
        expect(getAllDownloadedItems()).toEqual([found]);
        set.mockRestore();

        updateDownloadedItem("twice", watched(found));
        relaunch();
        expect(getAllDownloadedItems()).toEqual([watched(found)]);
      });
    });

    // The entry the storage keeps has no file, and the one listed in its place has: once the
    // title is noted as deleted, nothing would lead to that file any more.
    it.each([
      ["the title", () => removeDownloadedItem("twice")],
      ["everything", () => clearAllDownloadedItems()],
    ])(
      "hands over the file found when the entry without one is refused, for %s",
      (_, removeIt) => {
        const found = version(6, "version-a");
        storage.set(
          LEGACY_DOWNLOADS_KEY,
          JSON.stringify({
            series: {
              series: { seasons: { 1: { episodes: { 5: first, 6: found } } } },
            },
          }),
        );
        fakeFiles.clear();
        fakeFiles.add(found.videoFilePath);
        const write = storage.set;
        const set = jest
          .spyOn(storage, "set")
          .mockImplementation((key, value) => {
            if (String(value).includes("series_s01e06")) {
              throw new Error("full");
            }
            write.call(storage, key, value);
          });
        const remove = storage.remove;
        const refusal = jest
          .spyOn(storage, "remove")
          .mockImplementation((key) =>
            key.startsWith(DOWNLOAD_RECORD_KEY_PREFIX)
              ? false
              : remove.call(storage, key),
          );
        expect(getAllDownloadedItems()).toEqual([found]);
        const removed = removeIt();
        expect(removed).toEqual([found]);
        removed.forEach(deleteAllAssociatedFiles);
        expect(fakeFiles.remaining()).toEqual([]);
        // The entry it kept is still there to be deleted again.
        expect(listedIds()).toEqual(["twice"]);
        set.mockRestore();
        refusal.mockRestore();
      },
    );

    // The carry-over stops at a title in between, which leaves room for the smaller save.
    it("keeps the progress of the entry that has the file", () => {
      const found = version(7, "version-a");
      storage.set(
        LEGACY_DOWNLOADS_KEY,
        JSON.stringify({
          series: {
            series: {
              seasons: { 1: { episodes: { 5: first, 6: episode, 7: found } } },
            },
          },
        }),
      );
      fakeFiles.clear();
      fakeFiles.add(episode.videoFilePath, found.videoFilePath);
      const write = storage.set;
      const set = jest
        .spyOn(storage, "set")
        .mockImplementation((key, value) => {
          if (key.includes("episode-source")) throw new Error("full");
          write.call(storage, key, value);
        });
      const listed = getDownloadedItemById("twice") as DownloadedItem;
      expect(listed.videoFilePath).toBe(found.videoFilePath);
      updateDownloadedItem("twice", watched(listed));
      set.mockRestore();

      // Not restart(): the files would be gone for the database it loads.
      relaunch();
      const saved = getDownloadedItemById("twice");
      expect(saved?.videoFilePath).toBe(found.videoFilePath);
      expect(saved?.item.UserData?.PlaybackPositionTicks).toBe(42);
    });

    it.each([
      ["carried over", false],
      ["not carried over", true],
    ])("deletes the files of both when the second is %s", (_, isRefused) => {
      seedVersions();
      const set = isRefused ? refuseSecond() : undefined;
      for (const removed of removeDownloadedItem("twice")) {
        deleteAllAssociatedFiles(removed);
      }
      expect(listedIds()).toEqual([]);
      expect(fakeFiles.remaining()).not.toContain(first.videoFilePath);
      expect(fakeFiles.remaining()).not.toContain(second.videoFilePath);
      set?.mockRestore();
    });
  });

  // The entry listed is not the one the storage keeps, but both name the one video there is.
  it.each([
    ["the title", () => removeDownloadedItem("movie")],
    ["everything", () => clearAllDownloadedItems()],
  ])(
    "keeps a video that came back when its entry is refused, for %s",
    (_, removeIt) => {
      fakeFiles.clear();
      const write = storage.set;
      let isFull = false;
      const set = jest
        .spyOn(storage, "set")
        .mockImplementation((key, value) => {
          if (isFull || key.includes("clip-source")) throw new Error("full");
          write.call(storage, key, value);
        });
      getAllDownloadedItems();
      const stored = listRecords().find(({ itemId }) => itemId === "movie");
      expect(stored?.state).toBe("failed");

      isFull = true;
      fakeFiles.add(movie.videoFilePath);
      relaunch();
      const refusal = jest
        .spyOn(storage, "remove")
        .mockImplementation((key) => !key.includes("movie-source"));
      removeIt().forEach(deleteAllAssociatedFiles);
      expect(getDownloadedItemById("movie")?.videoFilePath).toBe(
        movie.videoFilePath,
      );
      expect(fakeFiles.remaining()).toContain(movie.videoFilePath);
      set.mockRestore();
      refusal.mockRestore();
    },
  );

  // The entry left out has a subtitle of its own, but its video is the one the title still plays.
  it.each([
    ["the title", () => removeDownloadedItem("twice")],
    ["everything", () => clearAllDownloadedItems()],
  ])(
    "keeps the video two entries share when the title is refused, for %s",
    (_, removeIt) => {
      const [first, second] = [5, 6].map((number) =>
        download(episodeItem("twice", 1, number), "twice.mp4", {
          mediaSource: {
            Id: "twice-source",
            MediaStreams: [
              {
                Type: "Subtitle",
                Index: number,
                DeliveryUrl: `${DOCUMENTS}/twice_subtitle_${number}.srt`,
              },
            ],
          },
        }),
      );
      storage.set(
        LEGACY_DOWNLOADS_KEY,
        JSON.stringify({
          series: {
            series: { seasons: { 1: { episodes: { 5: first, 6: second } } } },
          },
          other: { clip: other },
        }),
      );
      fakeFiles.add(first.videoFilePath);
      const write = storage.set;
      const set = jest
        .spyOn(storage, "set")
        .mockImplementation((key, value) => {
          if (key.includes("clip-source")) throw new Error("full");
          write.call(storage, key, value);
        });
      const refusal = jest
        .spyOn(storage, "remove")
        .mockImplementation((key) => !key.includes("twice-source"));
      expect(listedIds()).toContain("twice");
      removeIt().forEach(deleteAllAssociatedFiles);
      expect(listedIds()).toContain("twice");
      expect(fakeFiles.remaining()).toContain(first.videoFilePath);
      set.mockRestore();
      refusal.mockRestore();
    },
  );

  // The files of a version that was replaced are deleted, so there is nothing of it to list.
  it("does not list a replaced version when that could not be noted", () => {
    const write = storage.set;
    const set = jest.spyOn(storage, "set").mockImplementation((key, value) => {
      if (key.includes("movie-source") || key === DOWNLOAD_VIDEO_SETTLED_KEY) {
        throw new Error("disk full");
      }
      write.call(storage, key, value);
    });
    const newer = download({ Id: "movie", Type: "Movie" }, "movie.4k.mkv", {
      mediaSource: { Id: "movie-4k" },
    });
    for (const old of addDownloadedItem(newer)) deleteReplacedDownload(old);
    expect(fakeFiles.deleted()).toContain(movie.videoFilePath);

    const database = restart();
    expect(idsIn(database).filter((id) => id === "movie")).toHaveLength(1);
    expect(database.getDownloadedItemById("movie")?.mediaSource.Id).toBe(
      "movie-4k",
    );
    set.mockRestore();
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
    expect(removeDownloadedItem("movie")).toEqual([movie]);
    set.mockRestore();
    relaunch();
    expect(listedIds()).toEqual(["episode", "special", "clip"]);
  });
});

// Key by key what the first version of the store saved: its carry-over cut before "late", and
// "gone" deleted since. Spelled out, so that a change to a name or a shape fails here.
it("reads what the first version of the store saved", () => {
  const plain = (id: string, fileName: string) =>
    download({ Id: id, Type: "Movie" }, fileName);
  const [old, gone, late] = [
    plain("old", "old_1999.mp4"),
    plain("gone", "gone_2000.mp4"),
    plain("late", "late_2001.mp4"),
  ];
  const saved = {
    "downloads.v2.json": { movies: { old, gone, late } },
    "downloads.v3.index": {
      records: ["old.old-source"],
      requests: ["movie:old:old-source", "movie:late:late-source"],
    },
    "downloads.v3.request.movie:old:old-source": {
      id: "movie:old:old-source",
      kind: "movie",
      itemId: "old",
      mediaSourceId: "old-source",
      origin: "manual",
      allowMetered: true,
      createdAt: 1798214988636,
    },
    "downloads.v3.record.old.old-source": {
      id: "old.old-source",
      itemId: "old",
      mediaSourceId: "old-source",
      state: "done",
      files: [
        {
          location: "internal",
          relativePath: "old_1999.mp4",
          role: "media",
          extension: "mkv",
          sizeBytes: 100,
        },
      ],
      attempts: 0,
      wantedBy: ["movie:old:old-source"],
      media: {
        item: { Id: "old", Type: "Movie" },
        mediaSource: { Id: "old-source", Path: "/media/old.mkv" },
        userData: {
          subtitleStreamIndex: -1,
          audioStreamIndex: 1,
          isTranscoded: false,
        },
      },
      createdAt: 1798214988636,
      updatedAt: 1798214988636,
    },
    "downloads.v3.settled.video": ["gone"],
  };
  clearMmkv();
  for (const [key, value] of Object.entries(saved)) {
    storage.set(key, JSON.stringify(value));
  }
  fakeFiles.add(old.videoFilePath, late.videoFilePath);

  expect(restart().getAllDownloadedItems()).toEqual([old, late]);
  // Carried over in full by now: the next launch reads the records alone.
  expect(storage.getBoolean("downloads.v3.carried.video")).toBe(true);
  expect(restart().getAllDownloadedItems()).toEqual([old, late]);
});

it("keeps the file two titles share when one of them is deleted", () => {
  const twin = download({ Id: "twin", Type: "Movie" }, "movie_1999.mp4");
  seed({ twin });
  removeDownloadedItem("twin").forEach(deleteAllAssociatedFiles);
  expect(fakeFiles.deleted()).toEqual([]);

  removeDownloadedItem("movie").forEach(deleteAllAssociatedFiles);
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
