import {
  conversion,
  given,
  ID,
  request,
  transfer,
  urlOf,
} from "@/test-utils/downloadDoor";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";
import { userAtom } from "@/utils/atoms/api";
import { store } from "@/utils/store";
import {
  deleteRecord,
  getRecord,
  getRequest,
  putRecord,
  putRequest,
  resetStoreCache,
} from "../store/store";
import type { DownloadRecordState } from "../store/types";
import type { JobStatus } from "../types";
import {
  cancelOfOthers,
  listJobs,
  listOfOthers,
  toJobStatus,
} from "./processes";
import { deleteTransfer, putTransfer } from "./transferStore";

jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
  fakeFiles.clear();
  store.set(userAtom, { Id: "user-1" });
});

const jobOf = (state: DownloadRecordState) => {
  const job = toJobStatus(given(state));
  if (!job) throw new Error("No card");
  return job;
};

describe("the card of a download", () => {
  // The cards of today only know these: a wait and a pause read as queued.
  test.each([
    ["queued", "queued"],
    ["running", "downloading"],
    ["waiting", "queued"],
    ["paused", "queued"],
    ["failed", "error"],
    ["done", "completed"],
  ] as const)("says for one that is %s: %s", (state, status) => {
    expect(jobOf(state).status).toBe(status);
  });

  test("goes by its item, and says what is downloaded", () => {
    const record = given("running", { source: conversion });
    const segments = [{ startTime: 1, endTime: 2, text: "Intro" }];
    record.media = { ...record.media!, introSegments: segments };
    putTransfer(ID, {
      ...transfer(),
      maxBitrate: { key: "8 Mb/s", value: 8_000_000 },
    });

    expect(toJobStatus(record)).toMatchObject({
      id: "film",
      itemId: "film",
      inputUrl: urlOf("film"),
      deviceId: "device-1",
      item: { Id: "film", Name: "A film" },
      mediaSource: conversion,
      maxBitrate: { value: 8_000_000 },
      introSegments: segments,
      audioStreamIndex: 1,
      subtitleStreamIndex: 3,
      progress: 0,
      bytesDownloaded: 0,
    });
  });

  test("keeps the bitrate asked for while it has no address", () => {
    const record = given("queued", { source: conversion });
    const asked = getRequest(record.wantedBy[0]!)!;
    putRequest({ ...asked, quality: { bitrate: 10_000_000, original: false } });
    deleteTransfer(ID);

    expect(toJobStatus(record)).toMatchObject({
      inputUrl: "",
      maxBitrate: { key: "10 Mbps", value: 10_000_000 },
    });
  });

  test("is not there for a title nothing describes", () => {
    expect(toJobStatus(given("queued", { media: undefined }))).toBeUndefined();
  });
});

describe("the cards on screen", () => {
  const ids = (jobs: JobStatus[]) => jobs.map(({ id }) => id);

  test("are the titles on their way, neither the finished nor the failed", () => {
    given("running", { itemId: "a" });
    given("done", { itemId: "b" });
    given("waiting", { itemId: "c" });
    given("failed", { itemId: "d" });
    given("paused", { itemId: "e" });
    expect(ids(listJobs([]))).toEqual(["a", "c", "e"]);
  });

  test("keep their place and what was measured", () => {
    given("queued", { itemId: "a" });
    given("running", { itemId: "b" });
    const [a, b] = listJobs([]) as [JobStatus, JobStatus];
    const measured = {
      ...b,
      progress: 40,
      bytesDownloaded: 400,
      speed: 10,
      isTranscoding: true,
    };
    given("queued", { itemId: "c" });

    const jobs = listJobs([measured, a]);

    expect(ids(jobs)).toEqual(["b", "a", "c"]);
    expect(jobs[0]).toEqual(measured);
  });

  test("take the state of the store", () => {
    const record = given("queued");
    const before = listJobs([]);
    putRecord({ ...record, state: "running" });

    const [job] = listJobs(before);

    expect(job?.status).toBe("downloading");
    expect(job?.timestamp).toBe(before[0]?.timestamp);
    // What says since when it is quiet, until its first byte.
    expect(job?.startTime).toBeInstanceOf(Date);
  });

  // Else the new try reads as stalled for as long as its server prepares the file.
  test("forget how the try before went when a new one starts", () => {
    const record = given("waiting");
    const before = {
      ...(listJobs([])[0] as JobStatus),
      progress: 40,
      bytesDownloaded: 400,
      speed: 10,
      startTime: new Date(0),
      lastProgressUpdateTime: new Date(1),
    };
    putRecord({ ...record, state: "running" });

    const [job] = listJobs([before]);

    expect(job?.speed).toBeUndefined();
    expect(job?.lastProgressUpdateTime).toBeUndefined();
    expect(job?.startTime?.getTime()).toBeGreaterThan(1);
    // Native goes on from the bytes it kept.
    expect(job).toMatchObject({ progress: 40, bytesDownloaded: 400 });
  });

  test("leave when their title does, but for one that shows how it ended", () => {
    given("running", { itemId: "gone" });
    given("running", { itemId: "over" });
    const [gone, over] = listJobs([]) as [JobStatus, JobStatus];
    deleteRecord("gone.src");
    deleteRecord("over.src");
    expect(ids(listJobs([gone, { ...over, status: "error" }]))).toEqual([
      "over",
    ]);
  });

  test("start over for a title asked for again after it ended", () => {
    const ended: JobStatus = {
      ...jobOf("running"),
      status: "error",
      progress: 80,
      timestamp: new Date(0),
    };

    const [job] = listJobs([ended]);

    expect(job).toMatchObject({ status: "downloading", progress: 0 });
    expect(job?.timestamp).not.toEqual(new Date(0));
  });

  test("are the same list when nothing changed", () => {
    given("running");
    const jobs = listJobs([]);
    expect(listJobs(jobs)).toBe(jobs);
  });
});

describe("the titles of another account", () => {
  const givenOfOther = (state: DownloadRecordState, itemId: string) => {
    given(state, { itemId });
    putRequest(request(itemId, { userId: "user-2" }));
    fakeFiles.add(`${DOCUMENTS}/${itemId}.src.mkv.part`);
  };

  test("have no card, and are told apart while they wait", () => {
    given("queued");
    givenOfOther("queued", "second");
    givenOfOther("paused", "third");
    givenOfOther("failed", "fourth");
    givenOfOther("done", "fifth");
    expect(listJobs([]).map(({ id }) => id)).toEqual(["film"]);
    expect(listOfOthers().map(({ itemId }) => itemId)).toEqual([
      "second",
      "third",
    ]);
  });

  test("lose the card they had once their account has left", () => {
    given("queued");
    const cards = listJobs([]);
    store.set(userAtom, { Id: "user-2" });
    expect(listJobs(cards)).toEqual([]);
  });

  test("go with the bytes they kept, and nothing else does", () => {
    given("queued");
    fakeFiles.add(`${DOCUMENTS}/film.src.mkv.part`);
    givenOfOther("queued", "second");
    givenOfOther("done", "third");
    cancelOfOthers();
    expect(listOfOthers()).toEqual([]);
    expect(getRecord("second.src")).toBeUndefined();
    expect(getRequest("movie:second:src")).toBeUndefined();
    expect(getRecord(ID)?.state).toBe("queued");
    expect(getRecord("third.src")?.state).toBe("done");
    expect(fakeFiles.remaining()).toEqual([
      `${DOCUMENTS}/film.src.mkv.part`,
      `${DOCUMENTS}/third.src.mkv.part`,
    ]);
  });
});
