import { File } from "expo-file-system";
import { nativeDownloads } from "@/test-utils/backgroundDownloader";
import {
  conversion,
  given,
  ID,
  original,
  REQUEST,
  transfer,
} from "@/test-utils/downloadDoor";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv, fillDisk } from "@/test-utils/mmkv";
import { transcodedMp4 } from "@/test-utils/mp4";
import { getAllDownloadedItems, getDownloadedItemById } from "../database";
import { canRetry } from "../engine/transitions";
import {
  getRecord,
  getRequest,
  listRecords,
  resetStoreCache,
} from "../store/store";
import { finishTransfer } from "./finishTransfer";
import { getTransfer, putTransfer } from "./transferStore";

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

const VIDEO = `${DOCUMENTS}/film.src.mkv`;
const HOUR_TICKS = 36_000_000_000;

function arrived(uri = VIDEO, bytes = 1024): File {
  fakeFiles.add(uri);
  fakeFiles.setSize(uri, bytes);
  return new File(uri);
}

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
  fakeFiles.clear();
  nativeDownloads.clear();
});

describe("a transfer that ends", () => {
  test("is a download the app lists, with its size, and needs its address no more", () => {
    given("running", {
      taskId: 7,
      attempts: 2,
      lastError: { code: "cut", at: 1 },
      resume: { keptBytes: 40, reachedBytes: 40, tries: 1 },
    });

    expect(finishTransfer(getRecord(ID)!, arrived())?.state).toBe("done");

    const record = getRecord(ID);
    expect(record).toMatchObject({ state: "done", attempts: 0 });
    expect(record?.resume).toBeUndefined();
    expect(record?.lastError).toBeUndefined();
    expect(getTransfer(ID)).toBeUndefined();
    expect(getDownloadedItemById("film")).toMatchObject({
      videoFilePath: VIDEO,
      videoFileSize: 1024,
    });
  });

  test("keeps who wants it and when it was asked for", () => {
    given("running", {
      wantedBy: ["season:s1", REQUEST],
      createdAt: 5,
    });

    finishTransfer(getRecord(ID)!, arrived());

    expect(getRecord(ID)).toMatchObject({
      wantedBy: ["season:s1", REQUEST],
      createdAt: 5,
    });
    expect(getRequest(REQUEST)).toBeDefined();
  });

  test("keeps the files that came with the video", () => {
    const { files } = given("running");
    const subtitle = {
      role: "subtitle" as const,
      location: "internal" as const,
      relativePath: "film.src.3.srt",
      extension: "srt",
      sizeBytes: 0,
    };
    given("running", { files: [...files, subtitle] });

    finishTransfer(getRecord(ID)!, arrived());

    expect(getRecord(ID)?.files).toEqual([
      { ...files[0], sizeBytes: 1024 },
      subtitle,
    ]);
  });

  test.each([
    { source: original, hasContentLength: undefined, isTranscoded: false },
    { source: original, hasContentLength: false, isTranscoded: true },
    { source: original, hasContentLength: true, isTranscoded: false },
    { source: conversion, hasContentLength: undefined, isTranscoded: true },
  ])(
    "says whether it was converted: $isTranscoded with a length $hasContentLength",
    ({ source, hasContentLength, isTranscoded }) => {
      given("running", { source });
      putTransfer(ID, { ...transfer(), hasContentLength });
      const file = arrived();
      if (source.TranscodingUrl) {
        fakeFiles.setContent(VIDEO, transcodedMp4({ mediaSeconds: 60 }));
      }

      finishTransfer(getRecord(ID)!, file);

      expect(getDownloadedItemById("film")?.userData?.isTranscoded).toBe(
        isTranscoded,
      );
    },
  );

  test("takes the place of the same episode under its older id, files included", () => {
    const episode = { seriesId: "series", seasonNumber: 1, episodeNumber: 2 };
    const media = (itemId: string) => ({
      item: { Id: itemId, Type: "Episode" as const, SeriesId: "series" },
      mediaSource: original,
      userData: {
        audioStreamIndex: 0,
        subtitleStreamIndex: -1,
        isTranscoded: false,
      },
    });
    given("done", { itemId: "old", ...episode, media: media("old") });
    arrived(`${DOCUMENTS}/old.src.mkv`);
    given("running", { ...episode, media: media("film") });

    finishTransfer(getRecord(ID)!, arrived());

    expect(listRecords().map(({ id }) => id)).toEqual([ID]);
    expect(fakeFiles.remaining()).toEqual([VIDEO]);
  });
});

describe("a storage that refuses the end of a transfer", () => {
  test("leaves everything as it was, for the next look at the disk to finish", () => {
    const before = given("running", { taskId: 7 });
    const file = arrived();
    const { freeSpace } = fillDisk();

    expect(finishTransfer(getRecord(ID)!, file)).toBeUndefined();

    expect(getRecord(ID)).toEqual(before);
    expect(getTransfer(ID)?.taskId).toBe(7);
    expect(fakeFiles.deleted()).toEqual([]);
    expect(getAllDownloadedItems()).toEqual([]);

    freeSpace();
    resetStoreCache();
    finishTransfer(getRecord(ID)!, file);

    expect(getRecord(ID)?.state).toBe("done");
    expect(getTransfer(ID)).toBeUndefined();
  });

  test("keeps what the title was to replace", () => {
    given("done", { id: "film.other", mediaSourceId: "other" });
    given("running");
    const file = arrived();
    fillDisk();

    finishTransfer(getRecord(ID)!, file);

    expect(getRecord("film.other")?.state).toBe("done");
    expect(fakeFiles.deleted()).toEqual([]);
  });

  test("keeps a file cut short, to be judged again", () => {
    const before = given("running", { source: conversion });
    const file = arrived(VIDEO, 0);
    fillDisk();

    expect(finishTransfer(getRecord(ID)!, file)).toBeUndefined();

    expect(getRecord(ID)).toEqual(before);
    expect(getTransfer(ID)).toBeDefined();
    expect(fakeFiles.deleted()).toEqual([]);
  });
});

describe("a transfer that ends short", () => {
  const long = { ...conversion, RunTimeTicks: HOUR_TICKS };

  const arrivedShort = () => {
    const file = arrived();
    fakeFiles.setContent(VIDEO, transcodedMp4({ mediaSeconds: 600 }));
    return file;
  };

  test("goes back in line once when the server converts it, to start over", () => {
    given("running", { source: long, taskId: 7 });

    expect(finishTransfer(getRecord(ID)!, arrivedShort())?.state).toBe(
      "queued",
    );

    const record = getRecord(ID)!;
    expect(record).toMatchObject({
      state: "queued",
      attempts: 1,
      lastError: { code: "incomplete" },
      resume: { keptBytes: 0 },
    });
    // It waits for nothing: whoever settles it hands it over at once.
    expect(record.waitReason).toBeUndefined();
    expect(record.resume?.retryAt).toBeUndefined();
    // The next one is another conversion, with an address of its own.
    expect(getTransfer(ID)).toBeUndefined();
    expect(fakeFiles.remaining()).toEqual([]);
    expect(getAllDownloadedItems()).toEqual([]);
    expect(nativeDownloads.calls()).toEqual([["rejectLiveActivity", "film"]]);
  });

  test("stays paused when the user paused it meanwhile", () => {
    given("paused", { source: long });

    expect(finishTransfer(getRecord(ID)!, arrivedShort())?.state).toBe(
      "paused",
    );
    expect(fakeFiles.remaining()).toEqual([]);
  });

  test("is a failure the second time, to try again from the start, without its file", () => {
    given("running", { source: long, taskId: 7, attempts: 1 });

    expect(finishTransfer(getRecord(ID)!, arrivedShort())?.state).toBe(
      "failed",
    );

    const record = getRecord(ID)!;
    expect(record.lastError?.code).toBe("incomplete");
    expect(record.resume?.keptBytes).toBe(0);
    expect(canRetry(record)).toBe(true);
    expect(getTransfer(ID)).toBeUndefined();
    expect(fakeFiles.remaining()).toEqual([]);
    expect(getAllDownloadedItems()).toEqual([]);
    expect(nativeDownloads.calls()).toEqual([["rejectLiveActivity", "film"]]);
  });

  test("keeps the files next to the video, which a new try needs", () => {
    const { files } = given("running", { source: long });
    given("running", {
      source: long,
      files: [
        ...files,
        {
          role: "trickplay",
          location: "internal",
          relativePath: "film.src_trickplay",
          extension: "jpg",
          sizeBytes: 1,
        },
      ],
    });
    const sheets = `${DOCUMENTS}/film.src_trickplay`;
    fakeFiles.add(sheets);

    finishTransfer(getRecord(ID)!, arrived(VIDEO, 0));

    expect(fakeFiles.remaining()).toEqual([sheets]);
  });

  // An older version of the app named files after the title, so two films could be on one.
  test("leaves the video to a download that is on the same file", () => {
    const { files } = given("done", { itemId: "namesake" });
    given("running", { source: long, files, attempts: 1 });
    const shared = `${DOCUMENTS}/namesake.src.mkv`;

    finishTransfer(getRecord(ID)!, arrived(shared, 0));

    expect(getRecord(ID)?.state).toBe("failed");
    expect(fakeFiles.remaining()).toEqual([shared]);
  });

  test("is finished when nothing can be read of it, as a proof is missing", () => {
    given("running", { source: long });

    expect(finishTransfer(getRecord(ID)!, arrived())?.state).toBe("done");

    expect(fakeFiles.remaining()).toEqual([VIDEO]);
  });

  // An original that says nothing of its length would download gigabytes again at each try.
  test("is judged by its length only when the server gave none", () => {
    const source = { ...original, Size: 10_000 };
    given("running", { source });
    putTransfer(ID, { ...transfer(), hasContentLength: false });

    expect(finishTransfer(getRecord(ID)!, arrived())?.state).toBe("failed");

    given("running", { source });
    putTransfer(ID, { ...transfer(), hasContentLength: true });

    expect(finishTransfer(getRecord(ID)!, arrived())?.state).toBe("done");
  });
});
