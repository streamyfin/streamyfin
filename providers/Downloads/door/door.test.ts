import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import { Directory, File } from "expo-file-system";
import { DOWNLOAD_QUEUE_PAUSED_KEY } from "@/constants/Downloads";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { nativeDownloads } from "@/test-utils/backgroundDownloader";
import {
  context,
  conversion,
  enqueued,
  FILE,
  film,
  given,
  ID,
  kept,
  original,
  REQUEST,
  request,
  SERVER,
  transfer,
  urlOf,
} from "@/test-utils/downloadDoor";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv, fillDisk } from "@/test-utils/mmkv";
import * as log from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { resolveFileUri } from "../store/files";
import {
  getRecord,
  getRequest,
  listRecords,
  listRequests,
  putRecord,
  putRequest,
  resetStoreCache,
} from "../store/store";
import { detachRequest } from "../store/wants";
import { cancelForServer } from "./account";
import {
  cancelDownload,
  cancelItem,
  cancelStopped,
  finishRemovals,
  pauseDownloads,
  type RequestDownloadInput,
  removeDownload,
  requestDownload,
  resumeDownloads,
  retryDownload,
} from "./door";
import { deleteTransfer, getTransfer } from "./transferStore";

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
const mockAssets = jest.fn();
jest.mock("../additionalDownloads", () => ({
  downloadAdditionalAssets: (...args: unknown[]) => mockAssets(...args),
}));
const mockStreamUrl = jest.fn();
jest.mock("@/utils/jellyfin/media/getStreamUrl", () => ({
  getDownloadStreamUrl: (...args: unknown[]) => mockStreamUrl(...args),
}));

const input = (
  overrides: Partial<RequestDownloadInput> = {},
): RequestDownloadInput => ({
  url: urlOf("film"),
  item: film,
  mediaSource: original,
  maxBitrate: { key: "Max", value: undefined },
  audioStreamIndex: 1,
  subtitleStreamIndex: 3,
  saveImage: async () => {},
  saveSeriesImage: async () => {},
  ...overrides,
});

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
  fakeFiles.clear();
  nativeDownloads.clear();
  mockAssets.mockReset();
  mockAssets.mockImplementation(async ({ mediaSource }) => ({
    updatedMediaSource: mediaSource,
  }));
  mockStreamUrl.mockReset();
});

describe("asking for a title", () => {
  test("saves who wants it and what it is, then hands it to native", async () => {
    expect(await requestDownload(input(), context)).toEqual({
      outcome: "started",
    });
    expect(getRequest(REQUEST)).toMatchObject({
      kind: "movie",
      itemId: "film",
      userId: "user-1",
      mediaSourceId: "src",
      quality: { original: true },
      origin: "manual",
      allowMetered: true,
    });
    expect(getRecord(ID)).toMatchObject({
      state: "queued",
      wantedBy: [REQUEST],
      files: [{ role: "media", relativePath: "film.src.mkv" }],
      media: { userData: { audioStreamIndex: 1, subtitleStreamIndex: 3 } },
    });
    expect(getRecord(ID)?.lastError).toBeUndefined();
    expect(getTransfer(ID)?.url).toBe(urlOf("film"));
    expect(enqueued()).toEqual([
      { url: urlOf("film"), path: FILE, keptBytes: 0 },
    ]);
    expect(nativeDownloads.callsTo("enqueueDownload")[0]?.[4]).toHaveProperty(
      "Authorization",
    );
  });

  // The player goes back to them after an episode that lacks the language.
  test("keeps which of its tracks were picked", async () => {
    const pickedTracks = { audio: true, at: 1000 };
    await requestDownload(input({ pickedTracks }), context);
    resetStoreCache();
    expect(getRecord(ID)?.media?.userData?.pickedTracks).toEqual(pickedTracks);
  });

  test("says that it is saved before native answers", async () => {
    let answer = (_taskId: number) => {};
    nativeDownloads.answerEnqueue(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const onSaved = jest.fn(() => getRecord(ID)?.state);
    const asked = requestDownload(input({ onSaved }), context);
    await new Promise(setImmediate);
    expect(enqueued()).toHaveLength(1);
    expect(onSaved).toHaveReturnedWith("queued");
    answer(7);
    await asked;
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  test("says nothing is saved when nothing is", async () => {
    const onSaved = jest.fn();
    given("running");
    await requestDownload(input({ onSaved }), context);
    clearMmkv();
    resetStoreCache();
    const disk = fillDisk();
    await requestDownload(input({ onSaved }), context);
    disk.freeSpace();
    expect(onSaved).not.toHaveBeenCalled();
  });

  test("names a conversion .mp4 and notes the quality asked for", async () => {
    await requestDownload(
      input({
        url: "/videos/film/stream.mp4",
        mediaSource: conversion,
        maxBitrate: { key: "4 Mb/s", value: 4_000_000 },
      }),
      context,
    );
    expect(enqueued()).toEqual([
      {
        url: `${SERVER}/videos/film/stream.mp4`,
        path: "/documents/film.src.mp4",
        keptBytes: 0,
      },
    ]);
    expect(getRequest(REQUEST)?.quality).toEqual({
      bitrate: 4_000_000,
      original: false,
    });
  });

  test("hands it over once when it is asked for twice", async () => {
    const answers = await Promise.all([
      requestDownload(input(), context),
      requestDownload(input(), context),
    ]);
    expect(answers.map(({ outcome }) => outcome)).toEqual([
      "started",
      "already",
    ]);
    expect(enqueued()).toHaveLength(1);
  });

  test.each(["queued", "running", "waiting", "paused", "done"] as const)(
    "adds the request to a title already %s, and nothing else",
    async (state) => {
      const before = given(state, { wantedBy: ["season:s1"] });
      putRequest(request("film", { id: "season:s1", itemId: "s1" }));
      expect(await requestDownload(input(), context)).toEqual({
        outcome: "already",
      });
      expect(getRecord(ID)).toEqual({
        ...before,
        wantedBy: ["season:s1", REQUEST],
        updatedAt: expect.any(Number),
      });
      expect(nativeDownloads.calls()).toEqual([]);
      expect(mockAssets).not.toHaveBeenCalled();
    },
  );

  // Native names a title by its item alone in most events: two at once could not be told apart.
  test("refuses a second version while the first is on its way", async () => {
    given("running");
    const other = { ...original, Id: "hd" };
    expect(
      await requestDownload(input({ mediaSource: other }), context),
    ).toEqual({ outcome: "already" });
    expect(listRecords()).toHaveLength(1);
    expect(listRequests()).toHaveLength(1);
  });

  test("resumes a failed original, under its old name and with its new address", async () => {
    const [file] = given("failed").files;
    given("failed", {
      files: [{ ...file!, relativePath: "film.src.mp4" }],
      resume: { keptBytes: 512, reachedBytes: 512, tries: 3 },
      attempts: 5,
      lastError: { code: "cut", at: 1 },
    });
    fakeFiles.add(`${DOCUMENTS}/film.src.mp4.part`);
    const url = `${urlOf("film")}?again`;
    await requestDownload(input({ url }), context);
    expect(enqueued()).toEqual([
      { url, path: "/documents/film.src.mp4", keptBytes: 512 },
    ]);
    expect(getRecord(ID)).toMatchObject({ state: "queued", attempts: 0 });
    expect(getRecord(ID)?.lastError).toBeUndefined();
    expect(fakeFiles.deleted()).toEqual([]);
  });

  test.each([
    ["the server converts it this time", "cut", original, conversion],
    ["it was a conversion", "cut", conversion, original],
    ["the server had lost the file", "http_404", original, original],
  ])(
    "starts a failed title over when %s",
    async (_label, code, before, now) => {
      given("failed", {
        source: before,
        resume: { keptBytes: 512, reachedBytes: 512, tries: 0 },
        lastError: { code, at: 1 },
      });
      fakeFiles.add(
        `${DOCUMENTS}/film.src.mkv.part`,
        `${DOCUMENTS}/film.src.mkv.part.validator`,
      );
      await requestDownload(input({ mediaSource: now }), context);
      expect(nativeDownloads.calls().map(([name]) => name)).toEqual([
        "forgetPausedDownload",
        "enqueueDownload",
      ]);
      expect(enqueued()[0]?.keptBytes).toBe(0);
      expect(fakeFiles.remaining()).toEqual([]);
    },
  );

  test("drops the failed download of another version", async () => {
    given("failed");
    await requestDownload(
      input({ mediaSource: { ...original, Id: "hd" } }),
      context,
    );
    expect(listRecords().map(({ id }) => id)).toEqual(["film.hd"]);
    expect(listRequests().map(({ id }) => id)).toEqual(["movie:film:hd"]);
  });

  test("keeps it for later while the queue is paused", async () => {
    storage.set(DOWNLOAD_QUEUE_PAUSED_KEY, true);
    expect(await requestDownload(input(), context)).toEqual({
      outcome: "paused",
    });
    expect(getRecord(ID)?.state).toBe("paused");
    expect(nativeDownloads.calls()).toEqual([]);
  });

  test("shows as failed, with nothing to download it with, when native refuses it", async () => {
    nativeDownloads.answerEnqueue(() => Promise.reject(new Error("in use")));
    expect(await requestDownload(input(), context)).toMatchObject({
      outcome: "failed",
      error: new Error("in use"),
    });
    expect(getRecord(ID)).toMatchObject({
      state: "failed",
      lastError: { code: "other" },
    });
    expect(getTransfer(ID)).toBeUndefined();
  });

  test("hands the film over without the files that failed, and keeps the others", async () => {
    mockAssets.mockImplementation(
      jest.requireActual("../additionalDownloads").downloadAdditionalAssets,
    );
    const createFolder = jest
      .spyOn(Directory.prototype, "create")
      .mockImplementation(() => {
        throw new Error("No space left on device");
      });
    const subtitle = (Index: number, DeliveryUrl: string) => ({
      Type: "Subtitle" as const,
      DeliveryMethod: "External" as const,
      Codec: "srt",
      Index,
      DeliveryUrl,
    });
    const sheets = { Interval: 10_000, TileWidth: 10, TileHeight: 10 };
    const asked = input({
      mediaSource: {
        ...original,
        MediaStreams: [subtitle(2, "/subs/2.srt"), subtitle(3, "/subs/3.srt")],
      },
    });
    asked.item = {
      ...asked.item,
      RunTimeTicks: 60 * JELLYFIN_TICKS_PER_SECOND,
      Trickplay: { src: { "320": { ...sheets, Width: 320, Height: 180 } } },
    };
    const download = jest
      .spyOn(File, "downloadFileAsync")
      .mockRejectedValueOnce(new Error("HTTP 500"));
    try {
      expect(await requestDownload(asked, context)).toEqual({
        outcome: "started",
      });
      expect(createFolder).toHaveBeenCalled();
    } finally {
      createFolder.mockRestore();
      download.mockRestore();
    }
    expect(enqueued()).toHaveLength(1);
    expect(getRecord(ID)?.files.map(({ role }) => role)).toEqual([
      "media",
      "subtitle",
    ]);
  });

  test("leaves nothing behind when the storage refuses it", async () => {
    const subtitle = `${DOCUMENTS}/film.src_subtitle_2.srt`;
    const source: MediaSourceInfo = {
      ...original,
      MediaStreams: [{ Type: "Subtitle", Index: 2, Codec: "srt" }],
    };
    mockAssets.mockImplementation(async () => {
      fakeFiles.add(subtitle);
      fillDisk();
      return { updatedMediaSource: source };
    });
    expect(
      await requestDownload(input({ mediaSource: source }), context),
    ).toMatchObject({ outcome: "failed" });
    expect(fakeFiles.remaining()).toEqual([]);
    expect(listRecords()).toEqual([]);
    expect(nativeDownloads.calls()).toEqual([]);
  });

  // A removed server is told by it, and its titles have no address once their account has left.
  test("notes the account and the server it is asked for on", async () => {
    await requestDownload(input(), {
      ...context,
      serverId: "server-1",
      serverUrl: SERVER.replace("://", "://proxy:password@"),
    });
    expect(getRequest(REQUEST)).toMatchObject({
      userId: "user-1",
      serverId: "server-1",
      serverUrl: SERVER,
    });
  });

  // Signed out while the subtitles were being written: the title waits for its account like the
  // others, and its address must not come back after the door dropped them all.
  test("keeps the title and not its address when the account leaves meanwhile", async () => {
    const account = new AbortController();
    mockAssets.mockImplementation(async ({ mediaSource }) => {
      account.abort();
      return { updatedMediaSource: mediaSource };
    });
    const TranscodingUrl = "/videos/film/stream.mp4?ApiKey=SECRET";
    await requestDownload(
      input({ mediaSource: { ...original, TranscodingUrl } }),
      { ...context, signal: account.signal },
    );
    expect(getRecord(ID)?.state).toBe("queued");
    expect(JSON.stringify(getRecord(ID))).not.toContain("SECRET");
    expect(getRequest(REQUEST)?.userId).toBe("user-1");
    expect(getTransfer(ID)).toBeUndefined();
    expect(nativeDownloads.calls()).toEqual([]);
  });

  // The files of the first start were still being written: the item stayed refused until they were,
  // to the next account as to the same one back.
  test.each([
    ["another account", "user-2"],
    ["the same account, back", "user-1"],
  ])(
    "starts it for %s while the start of one that left is not over",
    async (_label, userId) => {
      const account = new AbortController();
      let finish = () => {};
      mockAssets.mockImplementationOnce(
        ({ mediaSource }) =>
          new Promise((resolve) => {
            finish = () => resolve({ updatedMediaSource: mediaSource });
          }),
      );
      const first = requestDownload(input(), {
        ...context,
        signal: account.signal,
      });
      account.abort();

      expect(await requestDownload(input(), { ...context, userId })).toEqual({
        outcome: "started",
      });
      finish();
      expect(await first).toEqual({ outcome: "cancelled" });

      expect(getRequest(REQUEST)?.userId).toBe(userId);
      expect(getTransfer(ID)?.url).toBe(urlOf("film"));
      expect(enqueued()).toHaveLength(1);
    },
  );

  // The name is made of the item and the version: native not having the title at the next opening,
  // the old file would be taken for the new download.
  test("deletes a video that no title claims before it takes its name", async () => {
    fakeFiles.add(`${DOCUMENTS}/film.src.mkv`);
    let left: string[] = [];
    mockAssets.mockImplementation(async ({ mediaSource }) => {
      left = fakeFiles.remaining();
      return { updatedMediaSource: mediaSource };
    });
    await requestDownload(input(), context);
    expect(left).toEqual([]);
    expect(enqueued()).toHaveLength(1);
  });

  // It has no record yet, which is all the removal looked at.
  test("saves nothing for a server removed meanwhile", async () => {
    mockAssets.mockImplementation(async ({ mediaSource }) => {
      cancelForServer(SERVER);
      return { updatedMediaSource: mediaSource };
    });
    expect(await requestDownload(input(), context)).toEqual({
      outcome: "cancelled",
    });
    expect(listRecords()).toEqual([]);
    expect(nativeDownloads.calls()).toEqual([]);
  });
});

describe("asking for a title another account left in line", () => {
  /** As a sign-out leaves it: no address, and the bytes it had. */
  const leftBy = (
    account: Partial<ReturnType<typeof request>>,
    overrides: Parameters<typeof given>[1] = {},
  ) => {
    given("queued", {
      resume: { keptBytes: 512, reachedBytes: 512, tries: 2 },
      ...overrides,
    });
    putRequest(request("film", account));
    deleteTransfer(ID);
    fakeFiles.add(`${DOCUMENTS}/film.src.mkv.part`);
  };

  test.each([
    ["account", { userId: "user-2" }],
    ["server", { serverId: "server-2" }],
  ])(
    "starts it for this one, from the bytes kept (another %s)",
    async (_label, other) => {
      leftBy(other);
      const outcome = await requestDownload(input(), {
        ...context,
        serverId: "server-1",
      });
      expect(outcome).toEqual({ outcome: "started" });
      expect(enqueued()).toEqual([
        { url: urlOf("film"), path: FILE, keptBytes: 512 },
      ]);
      expect(getRequest(REQUEST)).toMatchObject({
        userId: "user-1",
        serverId: "server-1",
      });
      expect(getRecord(ID)?.resume).toEqual({
        keptBytes: 512,
        reachedBytes: 512,
        tries: 0,
      });
      expect(fakeFiles.deleted()).toEqual([]);
    },
  );

  test("starts one it had paused", async () => {
    leftBy({ userId: "user-2" });
    putRecord({ ...getRecord(ID)!, state: "paused" });
    await requestDownload(input(), context);
    expect(getRecord(ID)?.state).toBe("queued");
    expect(enqueued()).toHaveLength(1);
  });

  test("starts from nothing what is not sent as it was", async () => {
    leftBy({ userId: "user-2" });
    await requestDownload(input({ mediaSource: conversion }), context);
    expect(enqueued()).toEqual([
      expect.objectContaining({
        path: "/documents/film.src.mp4",
        keptBytes: 0,
      }),
    ]);
    expect(fakeFiles.remaining()).toEqual([]);
  });

  // One version of a title at a time is on its way, and a finished one is there for every account.
  test("in another version takes its place", async () => {
    leftBy({ userId: "user-2" });
    const outcome = await requestDownload(
      input({ mediaSource: { ...original, Id: "hd" } }),
      context,
    );
    expect(outcome).toEqual({ outcome: "started" });
    expect(listRecords().map(({ id }) => id)).toEqual(["film.hd"]);
    expect(fakeFiles.remaining()).toEqual([]);
  });

  test("in another version leaves it when that one cannot be saved", async () => {
    leftBy({ userId: "user-2" });
    const { freeSpace } = fillDisk();
    const { outcome } = await requestDownload(
      input({ mediaSource: { ...original, Id: "hd" } }),
      context,
    );
    freeSpace();
    expect(outcome).toBe("failed");
    expect(listRecords().map(({ id }) => id)).toEqual([ID]);
    expect(kept()).toBe(512);
    expect(fakeFiles.remaining()).toEqual([`${DOCUMENTS}/film.src.mkv.part`]);
  });

  test("starts nothing when it is finished: it is here for everybody", async () => {
    given("done");
    putRequest(request("film", { userId: "user-2" }));
    expect(await requestDownload(input(), context)).toEqual({
      outcome: "already",
    });
    expect(nativeDownloads.calls()).toEqual([]);
  });
});

describe("cancelling a title", () => {
  test.each([
    ["queued", undefined, ["cancelQueuedDownload", urlOf("film")]],
    ["running", 7, ["cancelDownload", 7]],
    ["waiting", 7, ["cancelDownload", 7]],
    // Restored by a relaunch: native has it, under no task.
    ["waiting", undefined, ["cancelQueuedDownload", urlOf("film")]],
    ["paused", undefined, ["forgetPausedDownload", FILE]],
    ["failed", undefined, ["forgetPausedDownload", FILE]],
  ] as const)("that is %s (task %s)", async (state, taskId, call) => {
    given(state, { taskId });
    fakeFiles.add(
      `${DOCUMENTS}/film.src.mkv.part`,
      `${DOCUMENTS}/film.src.mkv.part.validator`,
    );
    cancelDownload(ID);
    expect(nativeDownloads.calls()).toEqual([call]);
    expect(fakeFiles.remaining()).toEqual([]);
    expect(getRecord(ID)).toBeUndefined();
    expect(getRequest(REQUEST)).toBeUndefined();
    expect(getTransfer(ID)).toBeUndefined();
  });

  // What fills the phone is often this very title, and the user gives it up to make room.
  test("that fills the phone: it stops, and makes its room", () => {
    given("running", { taskId: 7 });
    fakeFiles.add(`${DOCUMENTS}/film.src.mkv.part`);
    const { freeSpace } = fillDisk();
    cancelDownload(ID);
    freeSpace();
    expect(nativeDownloads.calls()).toEqual([["cancelDownload", 7]]);
    expect(fakeFiles.remaining()).toEqual([]);
    expect(listRecords()).toEqual([]);
    expect(listRequests()).toEqual([]);
  });

  test("on a full phone leaves one that another request wants", () => {
    given("running", { taskId: 7, wantedBy: [REQUEST, "season:s1"] });
    putRequest(request("film", { id: "season:s1", itemId: "s1" }));
    const { freeSpace } = fillDisk();
    cancelDownload(ID);
    freeSpace();
    expect(nativeDownloads.calls()).toEqual([]);
    expect(getRecord(ID)?.state).toBe("running");
    expect(getRequest(REQUEST)).toBeUndefined();
  });

  test("leaves a finished one alone", () => {
    const record = given("done");
    cancelDownload(ID);
    expect(getRecord(ID)).toEqual(record);
    expect(getRequest(REQUEST)).toBeDefined();
    expect(nativeDownloads.calls()).toEqual([]);
  });

  test("stops nothing when another request wants it too", () => {
    given("running", { taskId: 7, wantedBy: [REQUEST, "season:s1"] });
    putRequest(request("film", { id: "season:s1", itemId: "s1" }));
    cancelDownload(ID);
    expect(nativeDownloads.calls()).toEqual([]);
    expect(getRecord(ID)).toMatchObject({
      state: "running",
      wantedBy: ["season:s1"],
    });
  });

  test("while its subtitles are being written, so it never reaches native", async () => {
    mockAssets.mockImplementation(async ({ mediaSource }) => {
      cancelDownload(ID);
      fakeFiles.add(`${DOCUMENTS}/film.src_trickplay`);
      return { updatedMediaSource: mediaSource };
    });
    expect(await requestDownload(input(), context)).toEqual({
      outcome: "cancelled",
    });
    expect(nativeDownloads.calls()).toEqual([]);
    expect(fakeFiles.remaining()).toEqual([]);
    expect(listRecords()).toEqual([]);
    expect(listRequests()).toEqual([]);
  });

  test.each([
    ["started", 7, ["cancelDownload", 7]],
    ["queued", -1, ["cancelQueuedDownload", urlOf("film")]],
  ] as const)(
    "while native was taking it, which had %s it",
    async (_label, taskId, call) => {
      nativeDownloads.answerEnqueue(() => {
        cancelDownload(ID);
        return taskId;
      });
      expect(await requestDownload(input(), context)).toEqual({
        outcome: "cancelled",
      });
      expect(nativeDownloads.calls().at(-1)).toEqual(call);
      expect(listRecords()).toEqual([]);
    },
  );
});

describe("cancelling by item", () => {
  test("stops the one on its way, not the finished version next to it", () => {
    putRequest(request("film", { id: "movie:film:hd", mediaSourceId: "hd" }));
    given("done", {
      id: "film.hd",
      mediaSourceId: "hd",
      wantedBy: ["movie:film:hd"],
    });
    given("running", { taskId: 71 });
    cancelItem("film");
    expect(listRecords().map(({ id }) => id)).toEqual(["film.hd"]);
    expect(nativeDownloads.calls()).toEqual([["cancelDownload", 71]]);
  });

  test("stops every version of it that is not finished, and no other item", () => {
    given("running", { taskId: 72 });
    putRequest(request("film", { id: "movie:film:hd", mediaSourceId: "hd" }));
    given("failed", {
      id: "film.hd",
      mediaSourceId: "hd",
      wantedBy: ["movie:film:hd"],
    });
    given("running", { itemId: "other", taskId: 73 });
    cancelItem("film");
    expect(listRecords().map(({ id }) => id)).toEqual(["other.src"]);
    expect(nativeDownloads.callsTo("cancelDownload")).toEqual([
      ["cancelDownload", 72],
    ]);
  });

  test("keeps a finished title whose file is gone", () => {
    given("failed", { lastError: { code: "file_missing", at: 1 } });
    cancelItem("film");
    cancelStopped();
    expect(listRecords()).toHaveLength(1);
  });

  test("stops one still being prepared", async () => {
    let finish = () => {};
    mockAssets.mockImplementation(
      ({ mediaSource }) =>
        new Promise((resolve) => {
          finish = () => resolve({ updatedMediaSource: mediaSource });
        }),
    );
    const asked = requestDownload(input(), context);
    cancelItem("film");
    finish();
    expect(await asked).toEqual({ outcome: "cancelled" });
    expect(listRecords()).toEqual([]);
    expect(nativeDownloads.calls()).toEqual([]);
  });

  test("leaves another item that is still being prepared alone", async () => {
    const asked = requestDownload(input(), context);
    const other = requestDownload(
      input({ item: { ...film, Id: "other" }, url: urlOf("other") }),
      context,
    );
    cancelItem("other");
    expect(await asked).toEqual({ outcome: "started" });
    expect(await other).toEqual({ outcome: "cancelled" });
    expect(listRecords().map(({ id }) => id)).toEqual([ID]);
  });
});

describe("cancelling what has stopped", () => {
  test("goes on past a title the storage refuses to remove", () => {
    const logged = jest.spyOn(log, "writeErrorLog").mockImplementation();
    given("failed", { itemId: "stuck" });
    given("failed");
    const remove = storage.remove;
    const refusal = jest
      .spyOn(storage, "remove")
      .mockImplementation((key) =>
        key.includes("stuck") ? false : remove.call(storage, key),
      );
    cancelStopped();
    refusal.mockRestore();
    expect(listRecords().map(({ itemId }) => itemId)).toEqual(["stuck"]);
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });
});

describe("pausing the queue", () => {
  test("holds for a title native refuses at that moment", async () => {
    given("failed", { lastError: { code: "cut", at: 1 } });
    mockStreamUrl.mockResolvedValue({
      url: urlOf("film"),
      mediaSource: original,
    });
    nativeDownloads.answerEnqueue(async () => {
      await pauseDownloads();
      throw new Error("refused");
    });

    await retryDownload(ID, context);

    expect(getRecord(ID)?.state).toBe("paused");
  });

  test("takes the last title out first, and the running one at the end", async () => {
    given("running", { itemId: "a", taskId: 1 });
    given("queued", { itemId: "b" });
    given("waiting", { itemId: "c", waitReason: "server" });
    given("queued", { itemId: "d" });
    nativeDownloads.answerPause((path) => (path.includes("/a.") ? 900 : 0));
    await pauseDownloads();
    expect(nativeDownloads.calls()).toEqual(
      ["d", "c", "b", "a"].map((id) => [
        "pauseDownloadTo",
        `/documents/${id}.src.mkv`,
      ]),
    );
    expect(listRecords().map(({ state }) => state)).toEqual(
      Array(4).fill("paused"),
    );
    expect(kept("a.src")).toBe(900);
    expect(getTransfer("a.src")).toEqual(transfer("a"));
  });

  // Android and iOS give back the bytes of a title between two tries, or back in line.
  test.each(["queued", "waiting"] as const)(
    "keeps the bytes native gives back for one %s",
    async (state) => {
      given(state);
      nativeDownloads.answerPause(() => 300);
      await pauseDownloads();
      expect(kept()).toBe(300);
    },
  );

  test("keeps the bytes it knew of when native no longer has the title", async () => {
    given("running", {
      resume: { keptBytes: 200, reachedBytes: 200, tries: 0 },
    });
    await pauseDownloads();
    expect(getRecord(ID)?.state).toBe("paused");
    expect(kept()).toBe(200);
  });

  test.each(["queued", "running"] as const)(
    "keeps nothing of a conversion that is %s",
    async (state) => {
      given(state, { source: conversion });
      nativeDownloads.answerPause(() => 300);
      await pauseDownloads();
      expect(kept()).toBe(0);
    },
  );

  test.each(["paused", "failed", "done"] as const)(
    "does nothing to one that is %s",
    async (state) => {
      const record = given(state);
      await pauseDownloads();
      expect(getRecord(ID)).toEqual(record);
      expect(nativeDownloads.calls()).toEqual([]);
    },
  );

  test("goes on with the others when native fails on one", async () => {
    given("running", { itemId: "a" });
    given("queued", { itemId: "b" });
    nativeDownloads.answerPause((path) =>
      path.includes("/b.") ? Promise.reject(new Error("busy")) : 5,
    );
    await pauseDownloads();
    expect(getRecord("b.src")?.state).toBe("queued");
    expect(getRecord("a.src")?.state).toBe("paused");
  });

  test("leaves nothing of a title cancelled while it was stopping", async () => {
    given("running", { taskId: 7 });
    nativeDownloads.answerPause(() => {
      cancelDownload(ID);
      fakeFiles.add(`${DOCUMENTS}/film.src.mkv.part`);
      return 400;
    });
    await pauseDownloads();
    expect(getRecord(ID)).toBeUndefined();
    expect(fakeFiles.remaining()).toEqual([]);
    expect(nativeDownloads.calls().at(-1)).toEqual([
      "forgetPausedDownload",
      FILE,
    ]);
  });
});

describe("resuming the queue", () => {
  test.each([
    ["an original from its bytes", original, 512],
    ["a conversion from the start", conversion, 0],
  ])("starts %s", async (_label, source, keptBytes) => {
    given("running", { source });
    nativeDownloads.answerPause(() => 512);
    await pauseDownloads();
    await resumeDownloads(context);
    expect(enqueued()).toEqual([{ url: urlOf("film"), path: FILE, keptBytes }]);
    expect(getRecord(ID)?.state).toBe("queued");
  });

  test("keeps the order, and holds after the app was closed", async () => {
    for (const itemId of ["a", "b", "c"]) given("queued", { itemId });
    await pauseDownloads();
    resetStoreCache();
    expect(await requestDownload(input(), context)).toEqual({
      outcome: "paused",
    });
    await resumeDownloads(context);
    expect(enqueued().map(({ url }) => url)).toEqual(
      ["a", "b", "c", "film"].map(urlOf),
    );
    expect(await requestDownload(input(), context)).toEqual({
      outcome: "already",
    });
  });

  test.each(["queued", "running", "waiting", "failed", "done"] as const)(
    "does nothing to one that is %s",
    async (state) => {
      const record = given(state);
      await resumeDownloads(context);
      expect(getRecord(ID)).toEqual(record);
      expect(nativeDownloads.calls()).toEqual([]);
    },
  );

  test("goes on with the others when native refuses one", async () => {
    given("paused", { itemId: "a" });
    given("paused", { itemId: "b" });
    nativeDownloads.answerEnqueue((url) =>
      url === urlOf("a") ? Promise.reject(new Error("in use")) : -1,
    );
    await resumeDownloads(context);
    expect(getRecord("a.src")?.state).toBe("failed");
    expect(getRecord("b.src")?.state).toBe("queued");
  });

  test("waits for the pause it follows, so no title stays paused", async () => {
    given("running");
    nativeDownloads.answerPause(() => 10);
    await Promise.all([pauseDownloads(), resumeDownloads(context)]);
    expect(getRecord(ID)?.state).toBe("queued");
    expect(enqueued()).toHaveLength(1);
  });

  test("takes back a title paused while native was taking it", async () => {
    given("paused");
    nativeDownloads.answerEnqueue(async () => {
      putRecord({ ...getRecord(ID)!, state: "paused" });
      return 7;
    });
    nativeDownloads.answerPause(() => 40);
    await resumeDownloads(context);
    expect(nativeDownloads.calls().at(-1)).toEqual(["pauseDownloadTo", FILE]);
    expect(kept()).toBe(40);
  });
});

describe("trying a failed title again", () => {
  const failed = (code: string, source = original) =>
    given("failed", {
      source,
      attempts: 5,
      resume: { keptBytes: 512, reachedBytes: 512, tries: 5 },
      lastError: { code, at: 1 },
    });
  const answer = (mediaSource: MediaSourceInfo) =>
    mockStreamUrl.mockResolvedValue({
      url: `${urlOf("film")}?new`,
      sessionId: null,
      mediaSource,
    });

  test("builds its address again and resumes from its bytes", async () => {
    failed("cut");
    putRequest(
      request("film", { quality: { bitrate: undefined, original: true } }),
    );
    answer(original);
    expect(await retryDownload(ID, context)).toBe(true);
    expect(mockStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        mediaSourceId: "src",
        audioStreamIndex: 1,
        subtitleStreamIndex: 3,
        maxStreamingBitrate: undefined,
      }),
      expect.any(AbortSignal),
    );
    expect(enqueued()).toEqual([
      { url: `${urlOf("film")}?new`, path: FILE, keptBytes: 512 },
    ]);
    expect(getRecord(ID)).toMatchObject({ state: "queued", attempts: 0 });
    expect(getTransfer(ID)?.url).toBe(`${urlOf("film")}?new`);
  });

  test("asks for the quality it was asked in", async () => {
    failed("other", conversion);
    putRequest(
      request("film", { quality: { bitrate: 4_000_000, original: false } }),
    );
    answer(conversion);
    await retryDownload(ID, context);
    expect(mockStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({ maxStreamingBitrate: 4_000_000 }),
      expect.any(AbortSignal),
    );
    expect(getTransfer(ID)?.maxBitrate.value).toBe(4_000_000);
  });

  test("starts over when the server now converts it", async () => {
    failed("cut");
    answer(conversion);
    await retryDownload(ID, context);
    expect(nativeDownloads.callsTo("enqueueDownload")[0]?.[5]).toMatchObject({
      transcoded: true,
      keptBytes: 0,
    });
    expect(kept()).toBeUndefined();
  });

  test("does not ask again for a file the server lost", async () => {
    const record = failed("http_404");
    expect(await retryDownload(ID, context)).toBe(false);
    expect(getRecord(ID)).toEqual(record);
    expect(mockStreamUrl).not.toHaveBeenCalled();
    expect(nativeDownloads.calls()).toEqual([]);
  });

  test("stays in line when its address cannot be built now", async () => {
    failed("cut");
    mockStreamUrl.mockRejectedValue(new Error("Network Error"));
    expect(await retryDownload(ID, context)).toBe(true);
    expect(getRecord(ID)?.state).toBe("queued");
    expect(kept()).toBe(512);
    expect(nativeDownloads.calls()).toEqual([]);
  });

  test("only leaves its failure while the queue is paused", async () => {
    failed("cut");
    storage.set(DOWNLOAD_QUEUE_PAUSED_KEY, true);
    expect(await retryDownload(ID, context)).toBe(true);
    expect(getRecord(ID)?.state).toBe("paused");
    expect(kept()).toBe(512);
    expect(nativeDownloads.calls()).toEqual([]);
  });

  test("goes nowhere when it was cancelled while its address was built", async () => {
    failed("cut");
    mockStreamUrl.mockImplementation(async () => {
      cancelDownload(ID);
      return { url: urlOf("film"), sessionId: null, mediaSource: original };
    });
    await retryDownload(ID, context);
    expect(nativeDownloads.callsTo("enqueueDownload")).toEqual([]);
    expect(getTransfer(ID)).toBeUndefined();
    expect(getRecord(ID)).toBeUndefined();
  });

  test.each(["queued", "running", "waiting", "paused", "done"] as const)(
    "does nothing to one that is %s",
    async (state) => {
      const record = given(state);
      expect(await retryDownload(ID, context)).toBe(false);
      expect(getRecord(ID)).toEqual(record);
      expect(nativeDownloads.calls()).toEqual([]);
    },
  );
});

describe("removing what a request asked for", () => {
  test.each([
    ["queued", undefined, "cancelQueuedDownload"],
    ["running", 7, "cancelDownload"],
    ["waiting", 7, "cancelDownload"],
    ["paused", undefined, "forgetPausedDownload"],
    ["failed", undefined, "forgetPausedDownload"],
  ] as const)("stops a title that is %s", (state, taskId, call) => {
    given(state, { taskId });
    removeDownload(REQUEST);
    expect(nativeDownloads.calls().map(([name]) => name)).toEqual([call]);
    expect(getRecord(ID)).toBeUndefined();
  });

  test("deletes the files of a finished title, without a word to native", () => {
    const source: MediaSourceInfo = {
      ...original,
      MediaStreams: [{ Type: "Subtitle", Index: 2, Codec: "srt" }],
    };
    const record = given("done", { source });
    fakeFiles.add(
      resolveFileUri(record.files[0]!),
      `${DOCUMENTS}/film.src_subtitle_2.srt`,
      `${DOCUMENTS}/film.src_trickplay`,
    );
    removeDownload(REQUEST);
    expect(fakeFiles.remaining()).toEqual([]);
    expect(getRecord(ID)).toBeUndefined();
    expect(nativeDownloads.calls()).toEqual([]);
  });

  test("keeps the files of a title another request wants", () => {
    const record = given("done", { wantedBy: [REQUEST, "season:s1"] });
    putRequest(request("film", { id: "season:s1", itemId: "s1" }));
    fakeFiles.add(resolveFileUri(record.files[0]!));
    removeDownload(REQUEST);
    expect(fakeFiles.deleted()).toEqual([]);
    expect(getRecord(ID)?.wantedBy).toEqual(["season:s1"]);
  });

  test("keeps the files another version of the title still uses", () => {
    const [file] = given("done").files;
    given("failed", {
      id: "film.hd",
      mediaSourceId: "hd",
      files: [file!],
      wantedBy: ["season:s1"],
    });
    putRequest(request("film", { id: "season:s1", itemId: "s1" }));
    fakeFiles.add(resolveFileUri(file!));
    removeDownload(REQUEST);
    expect(fakeFiles.remaining()).toHaveLength(1);
  });

  test("is finished later when the app was closed on the way", () => {
    given("running", { taskId: 7 });
    detachRequest(REQUEST);
    resetStoreCache();
    finishRemovals();
    expect(nativeDownloads.calls()).toEqual([["cancelDownload", 7]]);
    expect(getRecord(ID)).toBeUndefined();
    expect(getTransfer(ID)).toBeUndefined();
  });
});
