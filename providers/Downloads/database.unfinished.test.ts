import { LEGACY_DOWNLOADS_KEY } from "@/constants/Downloads";
import { addDownloadedItem } from "@/test-utils/downloadedItems";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";
import { storage } from "@/utils/mmkv";
import {
  clearAllDownloadedItems,
  ensureCarriedOver,
  getAllDownloadedItems,
  removeDownloadedItem,
} from "./database";
import { FILE_MISSING_ERROR } from "./store/downloadedItem";
import { getRecord, putRecord, resetStoreCache } from "./store/store";
import type { DownloadRecord } from "./store/types";
import type { DownloadedItem } from "./types";

const media: DownloadRecord["media"] = {
  item: { Id: "film", Name: "A film", Type: "Movie" },
  mediaSource: { Id: "4k" },
  userData: {
    audioStreamIndex: 1,
    subtitleStreamIndex: -1,
    isTranscoded: false,
  },
};

const record = (overrides: Partial<DownloadRecord> = {}): DownloadRecord => ({
  id: "film.4k",
  itemId: "film",
  mediaSourceId: "4k",
  state: "running",
  files: [],
  attempts: 0,
  wantedBy: ["movie:film:4k"],
  media,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const finished: DownloadedItem = {
  ...media,
  mediaSource: { Id: "hd" },
  videoFilePath: `${DOCUMENTS}/film.hd.mkv`,
  videoFileName: "film.hd.mkv",
  videoFileSize: 10,
};

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
  fakeFiles.clear();
  fakeFiles.add(finished.videoFilePath);
});

afterEach(() => jest.restoreAllMocks());

// The door fills in `media` as soon as a title is asked for, long before there is a file to play.
describe("a title still on its way", () => {
  test.each(["queued", "running", "waiting", "paused", "failed"] as const)(
    "is not listed as downloaded while %s",
    (state) => {
      putRecord(record({ state }));
      expect(getAllDownloadedItems()).toEqual([]);
    },
  );

  test("stays when another version of it is deleted", () => {
    addDownloadedItem(finished);
    putRecord(record());
    expect(
      removeDownloadedItem("film").map(({ videoFileName }) => videoFileName),
    ).toEqual(["film.hd.mkv"]);
    expect(getRecord("film.hd")).toBeUndefined();
    expect(getRecord("film.4k")).toEqual(record());
  });

  test("is not dropped by another version that finishes first", () => {
    putRecord(record());
    expect(addDownloadedItem(finished)).toEqual([]);
    expect(getRecord("film.4k")).toEqual(record());
  });

  test("is left to its transfer when every download is deleted", () => {
    addDownloadedItem(finished);
    putRecord(record());
    expect(clearAllDownloadedItems()).toHaveLength(1);
    expect(getRecord("film.4k")).toEqual(record());
  });

  // The carry-over will list it, as nothing else lets the user delete it.
  test("does not hide a version without its file that a full phone kept out of the store", () => {
    putRecord(record());
    fakeFiles.clear();
    storage.set(
      LEGACY_DOWNLOADS_KEY,
      JSON.stringify({ movies: { film: finished } }),
    );
    const refusal = jest.spyOn(storage, "set").mockImplementation(() => {
      throw new Error("disk full");
    });
    const listedVersions = () =>
      getAllDownloadedItems().map(({ mediaSource }) => mediaSource.Id);
    expect(listedVersions()).toEqual(["hd"]);

    refusal.mockRestore();
    expect(ensureCarriedOver()).toBe(true);
    expect(listedVersions()).toEqual(["hd"]);
  });

  test("takes the place of the same version without its file, as once it is carried over", () => {
    putRecord(
      record({
        id: "film.hd",
        mediaSourceId: "hd",
        media: { ...media!, mediaSource: { Id: "hd" } },
      }),
    );
    fakeFiles.clear();
    storage.set(
      LEGACY_DOWNLOADS_KEY,
      JSON.stringify({ movies: { film: finished } }),
    );
    const refusal = jest.spyOn(storage, "set").mockImplementation(() => {
      throw new Error("disk full");
    });
    expect(getAllDownloadedItems()).toEqual([]);

    refusal.mockRestore();
    expect(ensureCarriedOver()).toBe(true);
    expect(getAllDownloadedItems()).toEqual([]);
  });
});

// Carried over from the previous version without its file: only the list lets the user delete it.
test("a finished download whose file is gone stays listed", () => {
  putRecord(
    record({
      state: "failed",
      lastError: { code: FILE_MISSING_ERROR, at: 1 },
    }),
  );
  expect(getAllDownloadedItems()).toHaveLength(1);
});
