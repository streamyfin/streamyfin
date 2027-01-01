import { File } from "expo-file-system";
import {
  DOWNLOAD_VIDEO_CARRIED_KEY,
  DOWNLOAD_VIDEO_SETTLED_KEY,
  LEGACY_DOWNLOADS_KEY,
} from "@/constants/Downloads";
import {
  type AskedDownload,
  putOnItsWay,
} from "@/test-utils/downloadsOnTheirWay";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";
import { storage } from "@/utils/mmkv";

import { clearAllDownloadedItems, getAllDownloadedItems } from "../database";
import { isFinished } from "../store/downloadedItem";
import { listRecords, resetStoreCache } from "../store/store";
import { finishTransfer } from "./finishTransfer";

jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);
jest.mock("@/utils/customHeaders", () =>
  jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
);

/** Runs a download to its end: its video is on the disk by then. */
const finish = (asked: AskedDownload) => {
  putOnItsWay(asked);
  const record = listRecords().find(
    (each) => each.itemId === asked.itemId && !isFinished(each),
  )!;
  const video = `${DOCUMENTS}/${asked.videoFileName}`;
  fakeFiles.add(video);
  fakeFiles.setSize(video, 1024);
  return finishTransfer(record, new File(video))?.state;
};

// The database keeps one download per episode number of a season, so a second copy of an episode
// takes the entry of the first. Both used to be named alike, and its video replaced the other's.
describe("a finished download that takes another one's place in the database", () => {
  const copy = (itemId: string, videoFileName: string): AskedDownload => ({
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
    expect(finish(copy("item-1", `${stem}.mp4`))).toBe("done");
    expect(fakeFiles.deleted()).toEqual([]);

    expect(finish(copy("item-2", "item-2.source-2.mp4"))).toBe("done");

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
    expect(finish(copy("item-1", "show_s01e01.mp4"))).toBe("done");

    expect(finish(copy(itemId, "show_s01e01.mp4"))).toBe("done");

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

    expect(finish(copy("item-2", "item-2.source-2.mp4"))).toBe("done");

    expect(fakeFiles.deleted().sort()).toEqual(filesOf("show_s01e01").sort());
  });

  // A title that finishes is stored before the old one goes, so only then is there room.
  it("finishes the carry-over with the room the old one leaves", () => {
    const { item, mediaSource } = copy("item-1", "show_s01e01.mp4");
    const old = {
      item,
      mediaSource,
      videoFilePath: `${DOCUMENTS}/show_s01e01.mp4`,
      videoFileName: "show_s01e01.mp4",
    };
    clearMmkv();
    resetStoreCache();
    storage.set(
      LEGACY_DOWNLOADS_KEY,
      JSON.stringify({ movies: { "item-1": old } }),
    );
    fakeFiles.add(...filesOf("show_s01e01"));
    const write = storage.set;
    jest.spyOn(storage, "set").mockImplementation((key, value) => {
      const isFull = fakeFiles.remaining().includes(old.videoFilePath);
      const isCarryOver =
        key.includes("item-1") ||
        key === DOWNLOAD_VIDEO_CARRIED_KEY ||
        key === DOWNLOAD_VIDEO_SETTLED_KEY;
      if (isFull && isCarryOver) throw new Error("disk full");
      write.call(storage, key, value);
    });

    expect(finish(copy("item-2", "item-2.source-2.mp4"))).toBe("done");

    // Otherwise the next launch would list the old one again, without its file.
    expect(storage.getBoolean(DOWNLOAD_VIDEO_CARRIED_KEY)).toBe(true);
    expect(getAllDownloadedItems().map((each) => each.item.Id)).toEqual([
      "item-2",
    ]);
  });

  it("keeps the files of an old one the storage refuses to remove", () => {
    fakeFiles.add(...filesOf("item-1.source-1"));
    expect(finish(copy("item-1", "item-1.source-1.mp4"))).toBe("done");
    jest.spyOn(storage, "remove").mockReturnValue(false);

    expect(finish(copy("item-2", "item-2.source-2.mp4"))).toBe("done");

    expect(getAllDownloadedItems().map(({ item }) => item.Id)).toContain(
      "item-1",
    );
    expect(fakeFiles.deleted()).toEqual([]);
  });

  it("is finished all the same when an old file cannot be removed", () => {
    fakeFiles.add(...filesOf("item-1.source-1"));
    fakeFiles.lock(`${DOCUMENTS}/item-1.source-1.mp4`);
    expect(finish(copy("item-1", "item-1.source-1.mp4"))).toBe("done");

    expect(finish(copy("item-2", "item-2.source-2.mp4"))).toBe("done");

    expect(getAllDownloadedItems().map(({ item }) => item.Id)).toEqual([
      "item-2",
    ]);
  });
});
