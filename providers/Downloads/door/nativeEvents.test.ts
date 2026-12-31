import {
  DOWNLOAD_PENDING_CARRIED_KEY,
  DOWNLOAD_QUEUE_PAUSED_KEY,
} from "@/constants/Downloads";
import type { ManagedDownloadOptions } from "@/modules/background-downloader";
import { nativeDownloads } from "@/test-utils/backgroundDownloader";
import {
  context,
  conversion,
  enqueued,
  FILE,
  given,
  ID,
  kept,
  original,
  transfer,
  urlOf,
} from "@/test-utils/downloadDoor";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv, fillDisk } from "@/test-utils/mmkv";
import { transcodedMp4 } from "@/test-utils/mp4";
import { savePendingDownload } from "@/test-utils/pendingDownloads";
import { storage } from "@/utils/mmkv";
import { canRetry } from "../engine/transitions";
import type { TransferFailure } from "../engine/types";
import { getRecord, listRecords, resetStoreCache } from "../store/store";
import type { DownloadRecord } from "../store/types";
import { cancelDownload, resumeDownloads } from "./door";
import {
  applyCompleted,
  applyError,
  applyLength,
  applyNetwork,
  applyRetrying,
  applyStarted,
} from "./nativeEvents";
import { getTransfer } from "./transferStore";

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
const mockStreamUrl = jest.fn();
jest.mock("@/utils/jellyfin/media/getStreamUrl", () => ({
  getDownloadStreamUrl: (...args: unknown[]) => mockStreamUrl(...args),
}));

const http = (status: number): TransferFailure => ({ kind: "http", status });
const offline = { ...context, network: "none" as const };
const NEW_URL = `${urlOf("film")}?api_key=token&again=1`;
const ANDROID_PARTIALS = [
  `${DOCUMENTS}/film.src.mkv.part`,
  `${DOCUMENTS}/film.src.mkv.part.validator`,
];

const started = (taskId = 7, itemId = "film") => ({
  taskId,
  itemId,
  url: urlOf(itemId),
});
const retrying = (
  failure: TransferFailure,
  keptBytes = 0,
  retryAt?: number,
) => ({ taskId: 7, itemId: "film", failure, keptBytes, retryAt });
const failed = (failure?: TransferFailure, keptBytes = 0, taskId = 7) => ({
  taskId,
  itemId: "film",
  error: "the words of the system",
  failure,
  keptBytes,
});

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
  fakeFiles.clear();
  nativeDownloads.clear();
  mockStreamUrl.mockReset();
  mockStreamUrl.mockResolvedValue({ url: NEW_URL, mediaSource: original });
});

// A cancelled task is remembered as long as the app runs: the specs that cancel one have their own.
describe("a transfer that starts", () => {
  test.each(["queued", "waiting"] as const)(
    "puts a %s title on its way and notes its task",
    (state) => {
      given(state, {
        waitReason: state === "waiting" ? "server" : undefined,
        resume: { keptBytes: 40, reachedBytes: 40, tries: 2, retryAt: 5 },
      });

      expect(applyStarted(started(), context)?.state).toBe("running");

      expect(getRecord(ID)).toMatchObject({ state: "running" });
      expect(getRecord(ID)?.waitReason).toBeUndefined();
      expect(getRecord(ID)?.resume?.retryAt).toBeUndefined();
      expect(kept()).toBe(40);
      expect(getTransfer(ID)?.taskId).toBe(7);
    },
  );

  test("again, under another task, takes the new number", () => {
    given("running", { taskId: 3 });

    applyStarted(started(), context);

    expect(getTransfer(ID)?.taskId).toBe(7);
  });

  test("leaves a paused title paused", () => {
    given("paused");

    expect(applyStarted(started(), context)).toBeUndefined();

    expect(getRecord(ID)?.state).toBe("paused");
    expect(getTransfer(ID)?.taskId).toBeUndefined();
  });

  test("without a record was cancelled while native started it: it is stopped", () => {
    expect(applyStarted(started(91), context)).toBeUndefined();

    expect(listRecords()).toEqual([]);
    expect(nativeDownloads.calls()).toEqual([["cancelDownload", 91]]);
  });

  test("is left alone while the previous version's download is not carried over", () => {
    savePendingDownload({
      ...transfer(),
      itemId: "film",
      status: "queued",
      enqueuedAt: "2026-12-25T10:00:00Z",
      inputUrl: urlOf("film"),
      videoFileName: "A film.mp4",
      item: { Id: "film" },
      mediaSource: original,
    });

    applyStarted(started(92), context);
    expect(nativeDownloads.calls()).toEqual([]);

    // Once carried over, what it says is only the backup of the previous version.
    storage.set(DOWNLOAD_PENDING_CARRIED_KEY, true);
    applyStarted(started(92), context);
    expect(nativeDownloads.calls()).toEqual([["cancelDownload", 92]]);
  });

  test("of a cancelled title does not bring it back", () => {
    given("running", { taskId: 21 });
    cancelDownload(ID);
    given("queued");

    expect(applyStarted(started(21), context)).toBeUndefined();

    expect(getRecord(ID)?.state).toBe("queued");
    expect(getTransfer(ID)?.taskId).toBeUndefined();
  });

  test("that no title of ours asked for is ignored", () => {
    expect(
      applyStarted({ taskId: 7, url: urlOf("song") }, context),
    ).toBeUndefined();
    expect(nativeDownloads.calls()).toEqual([]);
  });
});

describe("the length of a response", () => {
  const progress = (taskId: number, totalBytes: number) => ({
    itemId: "film",
    taskId,
    bytesWritten: 10,
    totalBytes,
    progress: 0,
  });

  test.each([
    [1024, true],
    [0, false],
    [-1, false],
    [Number.POSITIVE_INFINITY, false],
  ])("is noted from the transfer: %d", (totalBytes, hasContentLength) => {
    given("running", { taskId: 7 });
    expect(applyLength(progress(7, totalBytes))).toBe(true);
    expect(getTransfer(ID)).toMatchObject({ taskId: 7, hasContentLength });
  });

  test("is not taken from another transfer, nor from one not known yet", () => {
    given("running", { taskId: 8 });
    expect(applyLength(progress(7, 1024))).toBe(false);
    given("running");
    expect(applyLength(progress(7, 1024))).toBe(false);
    expect(getTransfer(ID)?.hasContentLength).toBeUndefined();
  });

  test("is not taken for a paused title", () => {
    given("paused", { taskId: 7 });
    expect(applyLength(progress(7, 1024))).toBe(false);
    expect(getTransfer(ID)?.hasContentLength).toBeUndefined();
  });

  test("is written once, and a full disk does not stop the events", () => {
    given("running", { taskId: 7 });
    applyLength(progress(7, 1024));
    const written = jest.spyOn(storage, "set");
    applyLength(progress(7, 1024));
    expect(written).not.toHaveBeenCalled();
    written.mockRestore();
    fillDisk();
    expect(() => applyLength(progress(7, -1))).not.toThrow();
  });
});

describe("a transfer native tries again", () => {
  test.each<
    [
      string,
      TransferFailure,
      Partial<DownloadRecord>,
      { source?: typeof original; keptBytes?: number },
    ]
  >([
    [
      "the server does not answer",
      { kind: "unreachable" },
      { state: "waiting", waitReason: "server", attempts: 0 },
      {},
    ],
    ...[408, 425, 429, 502, 503, 504].map(
      (status): [string, TransferFailure, Partial<DownloadRecord>, object] => [
        `the server answers ${status}`,
        http(status),
        { state: "waiting", waitReason: "server", attempts: 0 },
        {},
      ],
    ),
    [
      "the server answers 500",
      http(500),
      { state: "waiting", waitReason: "server", attempts: 1 },
      {},
    ],
    [
      "the original is cut",
      { kind: "cut" },
      { state: "waiting", waitReason: "server", attempts: 1 },
      {},
    ],
    [
      "the conversion is cut",
      { kind: "cut" },
      { state: "waiting", waitReason: "server", attempts: 1 },
      { source: conversion, keptBytes: 0 },
    ],
    [
      "the conversion stops early",
      { kind: "incomplete" },
      { state: "waiting", waitReason: "server", attempts: 1 },
      { source: conversion, keptBytes: 0 },
    ],
    [
      "the disk is full",
      { kind: "no_space" },
      { state: "waiting", waitReason: "space", attempts: 0 },
      {},
    ],
    [
      "the file changed on the server",
      { kind: "file_changed" },
      { state: "queued", waitReason: undefined, attempts: 0 },
      { keptBytes: 0 },
    ],
    [
      "the file is shorter than what is here",
      http(416),
      { state: "queued", waitReason: undefined, attempts: 0 },
      { keptBytes: 0 },
    ],
  ])("because %s", (_why, failure, expected, { source, keptBytes = 40 }) => {
    given("running", { source, taskId: 7 });

    const next = applyRetrying(retrying(failure, 40, 1_000), context);

    expect(next).toMatchObject(expected);
    expect(getRecord(ID)).toEqual(next);
    expect(kept()).toBe(keptBytes);
    // Native goes on with what it was given.
    expect(getTransfer(ID)).toEqual(transfer("film", 7));
    expect(nativeDownloads.calls()).toEqual([]);
  });

  test("says when the next try is due, as native has it", () => {
    given("running", { taskId: 7 });

    applyRetrying(retrying({ kind: "unreachable" }, 0, 123_456), context);
    expect(getRecord(ID)?.resume?.retryAt).toBe(123_456);

    applyRetrying(retrying({ kind: "cut" }), context);
    expect(getRecord(ID)?.resume?.retryAt).toBeUndefined();
  });

  test("waits for the network when there is none, and counts nothing", () => {
    given("running", { taskId: 7 });

    applyRetrying(retrying({ kind: "cut" }, 40), offline);

    expect(getRecord(ID)).toMatchObject({
      state: "waiting",
      waitReason: "network",
      attempts: 0,
    });
    expect(kept()).toBe(40);
  });

  test.each<[string, TransferFailure, Partial<DownloadRecord>]>([
    ["the last try was used up", http(500), { attempts: 5 }],
    ["trying again looks useless", { kind: "other" }, {}],
    [
      "the file changed twice",
      { kind: "file_changed" },
      {
        resume: { keptBytes: 0, reachedBytes: 0, tries: 0, restarted: true },
      },
    ],
    ["the server refuses it", http(401), {}],
  ])("never shows a failure, even when %s", (_why, failure, overrides) => {
    given("running", { taskId: 7, ...overrides });

    applyRetrying(retrying(failure), context);

    expect(getRecord(ID)).toMatchObject({
      state: "waiting",
      waitReason: "server",
    });
    expect(getRecord(ID)?.resume?.freshAddress).toBeUndefined();
    expect(getTransfer(ID)).toEqual(transfer("film", 7));
  });

  // Android stops a transfer by itself, or waits to know whether the network went: no try is used.
  test("counts nothing for a cut without a next try", () => {
    given("running", { taskId: 7, source: conversion });

    applyRetrying(retrying({ kind: "cut" }), context);

    expect(getRecord(ID)).toMatchObject({ state: "queued", attempts: 0 });
  });

  test("counts for a title whose start was not heard", () => {
    given("queued");

    applyRetrying(retrying({ kind: "cut" }, 40, 1_000), context);

    expect(getRecord(ID)).toMatchObject({ state: "waiting", attempts: 1 });
    expect(kept()).toBe(40);
  });

  test.each(["paused", "failed", "done"] as const)(
    "leaves a %s title as it is",
    (state) => {
      const before = given(state);

      expect(applyRetrying(retrying({ kind: "cut" }), context)).toBeUndefined();

      expect(getRecord(ID)).toEqual(before);
    },
  );
});

describe("a transfer native gives up", () => {
  test.each<[string, TransferFailure, string, boolean]>([
    ["cut once too often", { kind: "cut" }, "cut", true],
    [
      "a conversion that stops early",
      { kind: "incomplete" },
      "incomplete",
      true,
    ],
    ["another 5xx", http(500), "http_500", true],
    ["another 4xx", http(400), "http_400", true],
    ["a file the server no longer has", http(404), "http_404", false],
    [
      "a file that changed twice",
      { kind: "file_changed" },
      "file_changed",
      true,
    ],
    ["an unknown error", { kind: "other" }, "other", true],
    // The engine would wait for these. Native has the last word.
    ["a server out of reach", { kind: "unreachable" }, "unreachable", true],
    ["a full disk", { kind: "no_space" }, "no_space", true],
  ])("shows a failure: %s", async (_why, failure, code, retriable) => {
    given("running", { taskId: 7 });

    const next = await applyError(failed(failure), context);

    expect(next).toMatchObject({ state: "failed", lastError: { code } });
    expect(next?.waitReason).toBeUndefined();
    expect(getRecord(ID)).toEqual(next);
    expect(canRetry(getRecord(ID)!)).toBe(retriable);
    // Its address holds the token, and a new try asks for another.
    expect(getTransfer(ID)).toBeUndefined();
    expect(enqueued()).toEqual([]);
  });

  test("keeps the bytes of an original, for Retry", async () => {
    given("running", { taskId: 7 });
    fakeFiles.add(...ANDROID_PARTIALS);
    await applyError(failed({ kind: "cut" }, 40), context);
    expect(kept()).toBe(40);
    expect(fakeFiles.remaining()).toEqual(ANDROID_PARTIALS);
  });

  // Nothing resumes from those bytes, and no screen lists the title to delete them with.
  test("keeps nothing of a file the server no longer has", async () => {
    given("running", { taskId: 7 });
    fakeFiles.add(...ANDROID_PARTIALS);
    await applyError(failed(http(404), 40), context);
    expect(kept()).toBeUndefined();
    expect(fakeFiles.remaining()).toEqual([]);
    expect(nativeDownloads.calls()).toEqual([["forgetPausedDownload", FILE]]);
  });

  test("keeps nothing of a conversion", async () => {
    given("running", { taskId: 7, source: conversion });
    await applyError(failed({ kind: "cut" }, 40), context);
    expect(kept()).toBe(0);
  });

  test("shows a failure without a network too", async () => {
    given("running", { taskId: 7 });
    await applyError(failed({ kind: "cut" }), offline);
    expect(getRecord(ID)?.state).toBe("failed");
  });

  test("shows one that has only a sentence to say why", async () => {
    given("running", { taskId: 7 });
    await applyError(failed(undefined), context);
    expect(getRecord(ID)).toMatchObject({
      state: "failed",
      lastError: { code: "other" },
    });
  });

  test.each(["queued", "waiting"] as const)(
    "fails a %s title whose start was not heard",
    async (state) => {
      given(state);
      await applyError(failed({ kind: "other" }, 0, -1), context);
      expect(getRecord(ID)?.state).toBe("failed");
    },
  );

  test("creates nothing without a record", async () => {
    expect(await applyError(failed({ kind: "cut" }), context)).toBeUndefined();
    expect(listRecords()).toEqual([]);
  });

  test("does not bring a cancelled title back", async () => {
    given("running", { taskId: 93 });
    cancelDownload(ID);
    expect(
      await applyError(failed({ kind: "cut" }, 0, 93), context),
    ).toBeUndefined();
    expect(listRecords()).toEqual([]);
  });

  test("leaves the title asked for again since", async () => {
    given("running", { taskId: 8 });
    expect(await applyError(failed({ kind: "cut" }), context)).toBeUndefined();
    expect(getRecord(ID)?.state).toBe("running");
  });

  test("leaves a paused title paused", async () => {
    given("paused");
    expect(await applyError(failed({ kind: "cut" }), context)).toBeUndefined();
    expect(getRecord(ID)?.state).toBe("paused");
  });

  test("leaves the title for the next opening when the storage refuses", async () => {
    given("running", { taskId: 7 });
    const disk = fillDisk();
    expect(await applyError(failed({ kind: "cut" }), context)).toBeUndefined();
    disk.freeSpace();
    expect(getRecord(ID)?.state).toBe("running");
  });
});

describe("a transfer the server refuses", () => {
  test.each([401, 403])(
    "starts again with a new address after a %i",
    async (status) => {
      given("running", { taskId: 7 });
      nativeDownloads.answerEnqueue(() => 8);

      const next = await applyError(failed(http(status), 40), context);

      // Native has started it already.
      expect(next?.state).toBe("running");
      expect(enqueued()).toEqual([
        { url: NEW_URL, path: "/documents/film.src.mkv", keptBytes: 40 },
      ]);
      expect(getTransfer(ID)).toMatchObject({ url: NEW_URL, taskId: 8 });
    },
  );

  test("gives a conversion its own new try, whatever the original had used", async () => {
    given("running", { taskId: 7, attempts: 3 });
    mockStreamUrl.mockResolvedValue({ url: NEW_URL, mediaSource: conversion });

    await applyError(failed(http(403)), context);

    const [call] = nativeDownloads.callsTo("enqueueDownload");
    expect(call[5]).toMatchObject({ transcoded: true, retry: { limit: 1 } });
  });

  test("fails the second time", async () => {
    given("running", { taskId: 7 });
    nativeDownloads.answerEnqueue(() => 8);
    await applyError(failed(http(401)), context);
    applyStarted(started(8), context);

    await applyError(failed(http(401), 0, 8), context);

    expect(getRecord(ID)).toMatchObject({
      state: "failed",
      lastError: { code: "http_401" },
    });
    expect(enqueued()).toHaveLength(1);
    expect(getTransfer(ID)).toBeUndefined();
  });

  test("fails the second time even when that start was not heard", async () => {
    given("running", { taskId: 7 });
    await applyError(failed(http(403)), context);

    await applyError(failed(http(403)), context);

    expect(getRecord(ID)?.state).toBe("failed");
    expect(enqueued()).toHaveLength(1);
  });

  test("gets another new address once it went further", async () => {
    given("running", { taskId: 7 });
    await applyError(failed(http(401), 40), context);
    applyStarted(started(), context);
    applyRetrying(retrying({ kind: "cut" }, 90, 1_000), context);
    applyStarted(started(), context);

    await applyError(failed(http(401), 90), context);

    expect(getRecord(ID)?.state).toBe("queued");
    expect(enqueued()).toHaveLength(2);
  });

  test("stays in line when the new address cannot be asked for now", async () => {
    given("running", { taskId: 7 });
    mockStreamUrl.mockRejectedValue(new Error("Network Error"));

    await applyError(failed(http(401), 40), context);

    expect(getRecord(ID)?.state).toBe("queued");
    expect(kept()).toBe(40);
    // Without the refused address, so that the next opening asks for another.
    expect(getTransfer(ID)).toBeUndefined();
    expect(enqueued()).toEqual([]);
  });

  test("fails when the server refuses to give another address", async () => {
    given("running", { taskId: 7 });
    mockStreamUrl.mockRejectedValue(
      Object.assign(new Error("Forbidden"), {
        isAxiosError: true,
        response: { status: 403 },
      }),
    );

    await applyError(failed(http(403)), context);

    expect(getRecord(ID)).toMatchObject({
      state: "failed",
      lastError: { code: "http_403" },
    });
  });

  test("waits with the paused queue, then gets one new address, whatever the network does", async () => {
    given("running", { taskId: 7 });
    storage.set(DOWNLOAD_QUEUE_PAUSED_KEY, true);

    await applyError(failed(http(403), 40), context);
    applyNetwork("none");

    expect(getRecord(ID)?.state).toBe("paused");
    expect(enqueued()).toEqual([]);

    await resumeDownloads(context);

    expect(enqueued()).toMatchObject([{ url: NEW_URL, keptBytes: 40 }]);
    expect(mockStreamUrl).toHaveBeenCalledTimes(1);
  });

  test("is not handed over once cancelled while the address was asked for", async () => {
    given("running", { taskId: 7 });
    mockStreamUrl.mockImplementation(async () => {
      cancelDownload(ID);
      return { url: NEW_URL, mediaSource: original };
    });

    expect(await applyError(failed(http(401)), context)).toBeUndefined();

    expect(listRecords()).toEqual([]);
    expect(enqueued()).toEqual([]);
  });
});

describe("a transfer that completes", () => {
  const VIDEO = `${DOCUMENTS}/film.src.mkv`;
  const completed = (taskId = 7, name = "film.src.mkv") => ({
    taskId,
    itemId: "film",
    url: urlOf("film"),
    filePath: `/documents/${name}`,
  });

  beforeEach(() => {
    fakeFiles.add(VIDEO);
    fakeFiles.setSize(VIDEO, 1024);
  });

  // Paused as its last bytes came in: the whole file is there all the same.
  test.each(["queued", "running", "waiting", "paused"] as const)(
    "finishes a %s title",
    async (state) => {
      given(state);

      expect((await applyCompleted(completed(), context))?.state).toBe("done");

      expect(getRecord(ID)?.state).toBe("done");
      expect(getTransfer(ID)).toBeUndefined();
      expect(fakeFiles.deleted()).toEqual([]);
    },
  );

  test("leaves a title already finished as it is, with its file", async () => {
    const before = given("done");

    expect(await applyCompleted(completed(), context)).toBeUndefined();

    expect(getRecord(ID)).toEqual(before);
    expect(fakeFiles.remaining()).toEqual([VIDEO]);
  });

  test("deletes the video of a title cancelled as it ended", async () => {
    expect(await applyCompleted(completed(), context)).toBeUndefined();

    expect(listRecords()).toEqual([]);
    expect(fakeFiles.remaining()).toEqual([]);
  });

  test("does not finish a title with the file of another version", async () => {
    const other = `${DOCUMENTS}/film.other.mkv`;
    fakeFiles.add(other);
    given("running");

    expect(
      await applyCompleted(completed(7, "film.other.mkv"), context),
    ).toBeUndefined();

    expect(getRecord(ID)?.state).toBe("running");
    expect(fakeFiles.remaining()).toEqual([VIDEO]);
  });

  test("does not finish a title with a transfer it replaced", async () => {
    given("running", { taskId: 8 });

    expect(await applyCompleted(completed(7), context)).toBeUndefined();

    expect(getRecord(ID)?.state).toBe("running");
    expect(fakeFiles.remaining()).toEqual([VIDEO]);
  });

  test("leaves the title as it was when the file is not there", async () => {
    fakeFiles.clear();
    const before = given("running", { taskId: 7 });

    expect(await applyCompleted(completed(), context)).toBeUndefined();

    expect(getRecord(ID)).toEqual(before);
    expect(getTransfer(ID)?.taskId).toBe(7);
  });

  test("leaves the files of a transfer without an item id alone", async () => {
    expect(
      await applyCompleted({ ...completed(), itemId: undefined }, context),
    ).toBeUndefined();

    expect(fakeFiles.remaining()).toEqual([VIDEO]);
  });

  describe("cut short, for a conversion", () => {
    const long = { ...conversion, RunTimeTicks: 36_000_000_000 };
    const short = (taskId = 7) => {
      fakeFiles.add(VIDEO);
      fakeFiles.setContent(VIDEO, transcodedMp4({ mediaSeconds: 600 }));
      return applyCompleted(completed(taskId), context);
    };
    const limits = () =>
      nativeDownloads
        .callsTo("enqueueDownload")
        .map(
          ([, , , , , options]) =>
            (options as ManagedDownloadOptions).retry.limit,
        );

    beforeEach(() => {
      mockStreamUrl.mockResolvedValue({ url: NEW_URL, mediaSource: long });
      nativeDownloads.answerEnqueue(() => 8);
    });

    test("starts over once by itself, as another conversion", async () => {
      given("running", { source: long, taskId: 7 });

      expect((await short())?.state).toBe("running");

      expect(enqueued()).toEqual([
        { url: NEW_URL, path: "/documents/film.src.mkv", keptBytes: 0 },
      ]);
      expect(limits()).toEqual([0]);
      expect(getTransfer(ID)).toMatchObject({ url: NEW_URL, taskId: 8 });
      expect(fakeFiles.remaining()).toEqual([]);
    });

    test("fails the second time, and can be tried again", async () => {
      given("running", { source: long, taskId: 7 });
      await short();

      const record = await short(8);

      expect(record).toMatchObject({
        state: "failed",
        lastError: { code: "incomplete" },
      });
      expect(canRetry(record!)).toBe(true);
      expect(enqueued()).toHaveLength(1);
    });

    test("has no other try after one that native made for a cut", async () => {
      given("running", { source: long, taskId: 7 });
      applyRetrying(retrying({ kind: "cut" }, 0, 1_000), context);
      applyStarted(started(), context);

      expect((await short())?.state).toBe("failed");

      expect(enqueued()).toEqual([]);
    });

    test("is finished when the new one is whole", async () => {
      given("running", { source: long, taskId: 7 });
      await short();
      fakeFiles.add(VIDEO);
      fakeFiles.setContent(VIDEO, transcodedMp4({ mediaSeconds: 3600 }));

      expect((await applyCompleted(completed(8), context))?.state).toBe("done");

      expect(getRecord(ID)?.attempts).toBe(0);
      expect(fakeFiles.remaining()).toEqual([VIDEO]);
    });

    test("stays in line when its address cannot be asked for now", async () => {
      given("running", { source: long, taskId: 7 });
      mockStreamUrl.mockRejectedValue(new Error("Network Error"));

      expect((await short())?.state).toBe("queued");

      expect(enqueued()).toEqual([]);
    });

    test("does not tell the end of the same title asked for again meanwhile", async () => {
      given("running", { source: long, taskId: 7 });
      mockStreamUrl.mockImplementation(async () => {
        cancelDownload(ID);
        given("done", { source: long, createdAt: 2 });
        return { url: NEW_URL, mediaSource: long };
      });

      expect(await short()).toBeUndefined();

      expect(getRecord(ID)?.state).toBe("done");
    });

    test("waits with the others when the queue is paused", async () => {
      given("running", { source: long, taskId: 7 });
      storage.set(DOWNLOAD_QUEUE_PAUSED_KEY, true);

      expect((await short())?.state).toBe("paused");

      expect(enqueued()).toEqual([]);
    });

    test("is not handed over while the user has it paused", async () => {
      given("paused", { source: long });

      expect((await short())?.state).toBe("paused");

      expect(enqueued()).toEqual([]);
    });
  });
});
