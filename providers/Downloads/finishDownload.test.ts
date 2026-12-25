import { LEGACY_DOWNLOADS_KEY } from "@/constants/Downloads";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";
import { storage } from "@/utils/mmkv";

import { clearAllDownloadedItems, getAllDownloadedItems } from "./database";
import { finishDownload } from "./finishDownload";
import type { PendingDownload } from "./pendingDownloads";
import { resetStoreCache } from "./store/store";

// The database keeps one download per episode number of a season, so a second copy of an episode
// takes the entry of the first. Both used to be named alike, and its video replaced the other's.
describe("a finished download that takes another one's place in the database", () => {
  const copy = (itemId: string, videoFileName: string): PendingDownload => ({
    itemId,
    status: "downloading",
    enqueuedAt: "2026-10-04T12:00:00.000Z",
    inputUrl: `https://jellyfin.example/Items/${itemId}/Download`,
    videoFileName,
    item: {
      Id: itemId,
      Type: "Episode",
      SeriesId: "series-1",
      ParentIndexNumber: 1,
      IndexNumber: 1,
    },
    mediaSource: {
      MediaStreams: [
        {
          Type: "Subtitle",
          DeliveryMethod: "External",
          Index: 2,
          Codec: "srt",
        },
      ],
    },
    maxBitrate: { key: "Max", value: undefined },
    deviceId: "device-1",
  });
  const filesOf = (stem: string) => [
    `${DOCUMENTS}/${stem}.mp4`,
    `${DOCUMENTS}/${stem}_subtitle_2.srt`,
    `${DOCUMENTS}/${stem}_trickplay`,
  ];

  beforeEach(() => {
    clearMmkv();
    // The database caches what it parsed, so emptying the store alone would not reset it.
    clearAllDownloadedItems();
    fakeFiles.clear();
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => jest.restoreAllMocks());

  it.each([
    ["new", "item-1.source-1"],
    ["older", "show_s01e01"],
  ])("removes the files of the %s one it replaced", (_label, stem) => {
    fakeFiles.add(...filesOf(stem), ...filesOf("item-2.source-2"));
    finishDownload(copy("item-1", `${stem}.mp4`), 1);
    expect(fakeFiles.deleted()).toEqual([]);

    finishDownload(copy("item-2", "item-2.source-2.mp4"), 1);

    expect(getAllDownloadedItems().map(({ item }) => item.Id)).toEqual([
      "item-2",
    ]);
    expect(fakeFiles.remaining()).toEqual(filesOf("item-2.source-2"));
  });

  it.each([
    ["the same item", "item-1"],
    ["another copy an older version started", "item-2"],
  ])("keeps files it uses itself, for %s", (_label, itemId) => {
    fakeFiles.add(...filesOf("show_s01e01"));
    finishDownload(copy("item-1", "show_s01e01.mp4"), 1);

    finishDownload(copy(itemId, "show_s01e01.mp4"), 1);

    expect(fakeFiles.deleted()).toEqual([]);
  });

  // A full phone stops the carry-over, so the old copy can be in the previous database only.
  it.each([
    ["already carried over", "item-3"],
    ["only in the previous database", "item-1"],
  ])("removes the files of an old one that is %s", (_label, refused) => {
    const inPrevious = (itemId: string, stem: string, episode: number) => {
      const { item, mediaSource } = copy(itemId, `${stem}.mp4`);
      return {
        item: { ...item, IndexNumber: episode },
        mediaSource,
        videoFilePath: `${DOCUMENTS}/${stem}.mp4`,
        videoFileName: `${stem}.mp4`,
      };
    };
    clearMmkv();
    resetStoreCache();
    storage.set(
      LEGACY_DOWNLOADS_KEY,
      JSON.stringify({
        movies: {},
        series: {
          "series-1": {
            seasons: {
              1: {
                episodes: {
                  1: inPrevious("item-1", "show_s01e01", 1),
                  2: inPrevious("item-3", "show_s01e02", 2),
                },
              },
            },
          },
        },
      }),
    );
    const write = storage.set;
    jest.spyOn(storage, "set").mockImplementation((key, value) => {
      if (key.includes(refused)) throw new Error("disk full");
      write.call(storage, key, value);
    });
    fakeFiles.add(
      ...filesOf("show_s01e01"),
      ...filesOf("show_s01e02"),
      ...filesOf("item-2.source-2"),
    );

    finishDownload(copy("item-2", "item-2.source-2.mp4"), 1);

    expect(fakeFiles.deleted().sort()).toEqual(filesOf("show_s01e01").sort());
  });

  it("keeps the files of an old one the storage refuses to remove", () => {
    fakeFiles.add(...filesOf("item-1.source-1"));
    finishDownload(copy("item-1", "item-1.source-1.mp4"), 1);
    jest.spyOn(storage, "remove").mockReturnValue(false);

    finishDownload(copy("item-2", "item-2.source-2.mp4"), 1);

    expect(getAllDownloadedItems().map(({ item }) => item.Id)).toContain(
      "item-1",
    );
    expect(fakeFiles.deleted()).toEqual([]);
  });

  it("is finished all the same when an old file cannot be removed", () => {
    fakeFiles.add(...filesOf("item-1.source-1"));
    fakeFiles.lock(`${DOCUMENTS}/item-1.source-1.mp4`);
    finishDownload(copy("item-1", "item-1.source-1.mp4"), 1);

    expect(() =>
      finishDownload(copy("item-2", "item-2.source-2.mp4"), 1),
    ).not.toThrow();

    expect(getAllDownloadedItems().map(({ item }) => item.Id)).toEqual([
      "item-2",
    ]);
  });
});
