import { File } from "expo-file-system";
import { Platform } from "react-native";
import {
  DOWNLOAD_PENDING_CARRIED_KEY,
  DOWNLOAD_QUEUE_PAUSED_KEY,
} from "@/constants/Downloads";
import type {
  ActiveDownload,
  FailedDownload,
} from "@/modules/background-downloader";
import {
  nativeDownloaderModule,
  nativeDownloads,
} from "@/test-utils/backgroundDownloader";
import {
  context,
  conversion,
  enqueued,
  FILE,
  given,
  ID,
  kept,
  original,
  REQUEST,
  transfer,
  urlOf,
} from "@/test-utils/downloadDoor";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv, fillDisk } from "@/test-utils/mmkv";
import { transcodedMp4 } from "@/test-utils/mp4";
import { savePendingDownload } from "@/test-utils/pendingDownloads";
import { storage } from "@/utils/mmkv";
import type { PendingDownload } from "../pendingDownloads";
import {
  deleteRequest,
  getRecord,
  putRecord,
  resetStoreCache,
} from "../store/store";
import { cancelDownload, resumeDownloads } from "./door";
import { applyCompleted, applyError, applyStarted } from "./nativeEvents";
import { giveToNative } from "./nativeQueue";
import { reconcile } from "./reconcile";
import {
  deleteTransfer,
  getTransfer,
  putTransfer,
  resetTransferTasks,
} from "./transferStore";

jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);
let mockProxyHeaders: Record<string, string> | undefined;
jest.mock("@/utils/customHeaders", () => ({
  ...jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
  getHeadersForUrl: () => mockProxyHeaders,
}));
const mockStreamUrl = jest.fn();
jest.mock("@/utils/jellyfin/media/getStreamUrl", () => ({
  getDownloadStreamUrl: (...args: unknown[]) => mockStreamUrl(...args),
}));

const native: ReturnType<typeof nativeDownloaderModule>["default"] =
  jest.requireMock(
    "@/modules/background-downloader/src/BackgroundDownloaderModule",
  ).default;

const NEW_URL = `${urlOf("film")}?api_key=token&again=1`;
const VIDEO = `${DOCUMENTS}/film.src.mkv`;

const listed = (
  state: ActiveDownload["state"],
  taskId = -1,
  overrides: Partial<ActiveDownload> = {},
): ActiveDownload => ({
  taskId,
  state,
  url: urlOf("film"),
  itemId: "film",
  destinationPath: FILE,
  ...overrides,
});
const failure = (
  status: number,
  failedAt = 10,
  keptBytes = 0,
): FailedDownload => ({
  itemId: "film",
  destinationPath: FILE,
  failure: { kind: "http", status },
  keptBytes,
  failedAt,
});
const arrived = (uri = VIDEO, bytes = 1024) => {
  fakeFiles.add(uri);
  fakeFiles.setSize(uri, bytes);
};
const pausedInNative = () =>
  nativeDownloads.callsTo("pauseDownloadTo").map(([, path]) => path);

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
  fakeFiles.clear();
  nativeDownloads.clear();
  mockProxyHeaders = undefined;
  mockStreamUrl.mockReset();
  mockStreamUrl.mockResolvedValue({ url: NEW_URL, mediaSource: original });
});
afterEach(() => jest.restoreAllMocks());

describe("a title native has", () => {
  test.each(["queued", "running", "waiting"] as const)(
    "is on its way when it runs, whatever it was: %s",
    async (state) => {
      given(state, { taskId: 3 });
      nativeDownloads.setActive([listed("running", 7)]);

      await reconcile(context);

      expect(getRecord(ID)?.state).toBe("running");
      expect(getTransfer(ID)?.taskId).toBe(7);
      expect(nativeDownloads.calls()).toEqual([]);
    },
  );

  test.each(["queued", "running", "waiting"] as const)(
    "is in line again without the task of the last process: %s",
    async (state) => {
      given(state, {
        taskId: 3,
        waitReason: state === "waiting" ? "server" : undefined,
        resume: {
          keptBytes: 40,
          reachedBytes: 40,
          tries: 1,
          retryAt: state === "waiting" ? 5 : undefined,
        },
      });
      nativeDownloads.setActive([listed("queued")]);

      await reconcile(context);

      expect(getRecord(ID)?.state).toBe("queued");
      expect(getRecord(ID)?.waitReason).toBeUndefined();
      expect(getRecord(ID)?.resume?.retryAt).toBeUndefined();
      expect(kept()).toBe(40);
      expect(getTransfer(ID)).toMatchObject({ url: urlOf("film") });
      expect(getTransfer(ID)?.taskId).toBeUndefined();
      expect(nativeDownloads.calls()).toEqual([]);
    },
  );

  test("waits for its server, and can be cancelled without a task", async () => {
    given("running", { taskId: 3 });
    nativeDownloads.setActive([listed("waiting")]);

    await reconcile(context);
    expect(getRecord(ID)).toMatchObject({
      state: "waiting",
      waitReason: "server",
    });

    cancelDownload(ID);
    expect(nativeDownloads.calls()).toEqual([
      ["cancelQueuedDownload", urlOf("film")],
    ]);
  });

  test("still waits for room when that is what it waited for", async () => {
    given("waiting", { waitReason: "space" });
    nativeDownloads.setActive([listed("waiting", 7)]);

    await reconcile(context);

    expect(getRecord(ID)?.waitReason).toBe("space");
  });

  test("waits for the network when there is none", async () => {
    given("queued");
    nativeDownloads.setActive([listed("queued")]);

    await reconcile({ ...context, network: "none" });

    expect(getRecord(ID)).toMatchObject({
      state: "waiting",
      waitReason: "network",
    });
  });

  test("is not written again when nothing changed", async () => {
    const record = given("running", { taskId: 7 });
    nativeDownloads.setActive([listed("running", 7)]);

    await reconcile(context);

    expect(getRecord(ID)).toBe(record);
  });

  test("goes by the later transfer of its file", async () => {
    given("queued");
    nativeDownloads.setActive([listed("running", 7), listed("queued")]);

    await reconcile(context);

    expect(getRecord(ID)?.state).toBe("queued");
    expect(nativeDownloads.calls()).toEqual([]);
  });

  test("is known by its item when native does not say its file", async () => {
    given("queued");
    nativeDownloads.setActive([
      listed("running", 7, { destinationPath: undefined }),
    ]);

    await reconcile(context);

    expect(getTransfer(ID)?.taskId).toBe(7);
    expect(nativeDownloads.calls()).toEqual([]);
  });

  test("is given again when native cannot read its address back", async () => {
    given("queued");
    nativeDownloads.setActive([listed("queued", -1, { url: "" })]);

    await reconcile(context);

    expect(enqueued()).toMatchObject([{ url: urlOf("film"), path: FILE }]);
    expect(mockStreamUrl).not.toHaveBeenCalled();
  });

  test("gets a new address when neither side has one", async () => {
    given("queued");
    deleteTransfer(ID);
    nativeDownloads.setActive([listed("queued", -1, { url: "" })]);

    await reconcile(context);

    expect(enqueued()).toMatchObject([{ url: NEW_URL, path: FILE }]);
  });
});

describe("a title in line behind a proxy", () => {
  beforeEach(() => {
    mockProxyHeaders = { "X-Proxy-Auth": "token" };
  });

  // Native keeps the smaller of the two counts, and the record can have missed the last one.
  test("gets its headers on iOS, in its place and with all it has", async () => {
    jest.replaceProperty(Platform, "OS", "ios");
    given("queued", { resume: { keptBytes: 0, reachedBytes: 0, tries: 0 } });
    nativeDownloads.setActive([listed("queued")]);

    await reconcile(context);

    expect(nativeDownloads.calls().map(([name]) => name)).toEqual([
      "enqueueDownload",
    ]);
    expect(nativeDownloads.calls()[0]?.[4]).toMatchObject({
      "X-Proxy-Auth": "token",
    });
    expect(enqueued()[0]?.keptBytes).toBe(Number.MAX_SAFE_INTEGER);
  });

  // It can have a task and still wait for its next try.
  test("is not said to run because native has a task for it", async () => {
    jest.replaceProperty(Platform, "OS", "ios");
    given("queued");
    nativeDownloads.setActive([listed("queued")]);
    nativeDownloads.answerEnqueue(() => 7);

    await reconcile(context);

    expect(enqueued()).toHaveLength(1);
    expect(getRecord(ID)?.state).toBe("queued");
  });

  test("is left alone on Android, which keeps them", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    given("queued");
    nativeDownloads.setActive([listed("queued")]);

    await reconcile(context);

    expect(nativeDownloads.calls()).toEqual([]);
  });

  test("is left alone on iOS once it runs", async () => {
    jest.replaceProperty(Platform, "OS", "ios");
    given("queued");
    nativeDownloads.setActive([listed("running", 7)]);

    await reconcile(context);

    expect(nativeDownloads.calls()).toEqual([]);
  });
});

describe("a title native does not have", () => {
  test.each(["queued", "running", "waiting"] as const)(
    "goes back with the bytes it kept, and is not cancelled first: %s",
    async (state) => {
      given(state, {
        taskId: 3,
        resume: { keptBytes: 40, reachedBytes: 40, tries: 1 },
      });

      await reconcile(context);

      expect(nativeDownloads.calls().map(([name]) => name)).toEqual([
        "enqueueDownload",
      ]);
      expect(enqueued()).toEqual([
        { url: urlOf("film"), path: FILE, keptBytes: 40 },
      ]);
      expect(getRecord(ID)?.state).toBe("queued");
      expect(getTransfer(ID)?.taskId).toBeUndefined();
    },
  );

  test("goes back in the order the titles were asked for", async () => {
    given("queued", { itemId: "one" });
    given("running", { itemId: "two" });

    await reconcile(context);

    expect(enqueued().map(({ url }) => url)).toEqual([
      urlOf("one"),
      urlOf("two"),
    ]);
  });

  test("is over when its whole video is on the disk", async () => {
    given("running", { taskId: 3 });
    arrived();

    const settled = await reconcile(context);

    expect(getRecord(ID)?.state).toBe("done");
    expect(settled?.finished.map(({ id }) => id)).toEqual([ID]);
    expect(nativeDownloads.calls()).toEqual([]);
  });

  test("is over as well when its last bytes came in during a pause", async () => {
    given("paused");
    arrived();

    await reconcile(context);

    expect(getRecord(ID)?.state).toBe("done");
  });

  test("failed when that video is cut short", async () => {
    given("running", { source: { ...original, Size: 100_000_000 } });
    putTransfer(ID, { ...transfer(), hasContentLength: false });
    arrived();

    const settled = await reconcile(context);

    expect(getRecord(ID)).toMatchObject({
      state: "failed",
      lastError: { code: "incomplete" },
    });
    expect(settled?.failed.map(({ id }) => id)).toEqual([ID]);
    expect(enqueued()).toEqual([]);
    expect(new File(VIDEO).exists).toBe(false);
  });

  describe("whose conversion ended short", () => {
    const long = { ...conversion, RunTimeTicks: 36_000_000_000 };
    const endedShort = (attempts = 0) => {
      given("running", { source: long, taskId: 3, attempts });
      arrived();
      fakeFiles.setContent(VIDEO, transcodedMp4({ mediaSeconds: 600 }));
      mockStreamUrl.mockResolvedValue({ url: NEW_URL, mediaSource: long });
    };

    test("starts over once, and nobody is told", async () => {
      endedShort();

      const settled = await reconcile(context);

      expect(settled).toEqual({ finished: [], failed: [] });
      expect(getRecord(ID)).toMatchObject({ state: "queued", attempts: 1 });
      expect(enqueued()).toEqual([{ url: NEW_URL, path: FILE, keptBytes: 0 }]);
      expect(new File(VIDEO).exists).toBe(false);
    });

    test("failed when it had its new try", async () => {
      endedShort(1);

      const settled = await reconcile(context);

      expect(getRecord(ID)?.state).toBe("failed");
      expect(settled?.failed.map(({ id }) => id)).toEqual([ID]);
      expect(enqueued()).toEqual([]);
    });

    test("waits with the others when the queue is paused", async () => {
      endedShort();
      storage.set(DOWNLOAD_QUEUE_PAUSED_KEY, true);

      await reconcile(context);

      expect(getRecord(ID)?.state).toBe("paused");
      expect(enqueued()).toEqual([]);
    });
  });

  test("stays paused, and is not told as failed, when it is cut short during a pause", async () => {
    given("paused", { source: { ...original, Size: 100_000_000 } });
    putTransfer(ID, { ...transfer(), hasContentLength: false });
    arrived();

    const settled = await reconcile(context);

    expect(getRecord(ID)?.state).toBe("paused");
    expect(settled).toEqual({ finished: [], failed: [] });
    expect(new File(VIDEO).exists).toBe(false);
  });

  test("keeps its video, and is not asked for again, when the end cannot be saved", async () => {
    given("running");
    arrived();
    const { freeSpace } = fillDisk();

    await reconcile(context);
    expect(enqueued()).toEqual([]);
    expect(new File(VIDEO).exists).toBe(true);

    freeSpace();
    await reconcile(context);
    expect(getRecord(ID)?.state).toBe("done");
  });

  // The token can have changed since: a first refusal only puts the title back in line.
  test("is told as failed once it is, and not at a first refusal of its address", async () => {
    given("queued");
    deleteTransfer(ID);
    mockStreamUrl.mockRejectedValue(
      Object.assign(new Error("Forbidden"), {
        isAxiosError: true,
        response: { status: 403 },
      }),
    );

    const first = await reconcile(context);
    expect(getRecord(ID)?.state).toBe("queued");
    expect(first?.failed).toEqual([]);

    const second = await reconcile(context);
    expect(getRecord(ID)?.state).toBe("failed");
    expect(second?.failed.map(({ id }) => id)).toEqual([ID]);
  });

  test("does not hold the next ones back when it cannot be handed over", async () => {
    given("queued", { itemId: "one" });
    given("queued", { itemId: "two" });
    nativeDownloads.answerEnqueue((url) => {
      if (url === urlOf("one")) throw new Error("refused");
      return -1;
    });

    const settled = await reconcile(context);

    expect(enqueued()).toHaveLength(2);
    expect(settled?.failed.map(({ itemId }) => itemId)).toEqual(["one"]);
  });
});

describe("a paused title", () => {
  test("is not handed over", async () => {
    given("paused");

    await reconcile(context);

    expect(nativeDownloads.calls()).toEqual([]);
    expect(getRecord(ID)?.state).toBe("paused");
  });

  test("is stopped when native has it all the same", async () => {
    given("paused");
    nativeDownloads.setActive([listed("running", 7)]);
    nativeDownloads.answerPause(() => 60);

    await reconcile(context);

    expect(pausedInNative()).toEqual([FILE]);
    expect(kept()).toBe(60);
  });

  test("is what a title in line becomes when the pause was cut short", async () => {
    given("queued");
    storage.set(DOWNLOAD_QUEUE_PAUSED_KEY, true);

    await reconcile(context);

    expect(enqueued()).toEqual([]);
    expect(getRecord(ID)?.state).toBe("paused");
  });
});

// Android numbers its tasks from 1 again in each process.
describe("before the first comparison of a new process", () => {
  const showUrl = urlOf("show");
  /** The film ran as 201 when the process died. Now the show has that number. */
  const relaunch = () => {
    given("running", { taskId: 201 });
    given("queued", { itemId: "show" });
    resetStoreCache();
    resetTransferTasks();
    nativeDownloads.setActive([
      listed("running", 201, {
        itemId: "show",
        url: showUrl,
        destinationPath: "/documents/show.src.mkv",
      }),
      listed("running", 202),
    ]);
  };

  test("a cancel does not stop the title that has its old number", async () => {
    relaunch();
    cancelDownload(ID);
    expect(nativeDownloads.callsTo("cancelDownload")).toEqual([]);

    await reconcile(context);

    expect(nativeDownloads.callsTo("cancelDownload")).toEqual([
      ["cancelDownload", 202],
    ]);
    expect(getRecord("show.src")?.state).toBe("running");
    expect(getTransfer("show.src")?.taskId).toBe(201);
  });

  test("a video that ends under a new number is not taken for a leftover", async () => {
    relaunch();
    arrived();
    await applyCompleted(
      { itemId: "film", taskId: 203, filePath: FILE, url: "" },
      context,
    );
    expect(getRecord(ID)?.state).toBe("done");
    expect(new File(VIDEO).exists).toBe(true);
  });
});

// The app was killed between the record and the address, which holds the token.
test.each(["done", "failed"] as const)(
  "a title that is %s keeps no address",
  async (state) => {
    given(state);
    putTransfer(ID, transfer());

    await reconcile(context);

    expect(getTransfer(ID)).toBeUndefined();
    expect(getRecord(ID)?.state).toBe(state);
  },
);

describe("a transfer nothing wants", () => {
  test("is stopped by its task", async () => {
    nativeDownloads.setActive([
      listed("running", 101, {
        itemId: "gone",
        destinationPath: "/d/gone.mkv",
      }),
    ]);

    await reconcile(context);

    expect(nativeDownloads.calls()).toEqual([["cancelDownload", 101]]);
  });

  // By its file: its address can be the one of a title that is wanted, or be unreadable.
  test("is taken out of the line by its file, and leaves nothing", async () => {
    jest.replaceProperty(Platform, "OS", "ios");
    const partial = `${DOCUMENTS}/gone.mkv.part`;
    fakeFiles.add(partial);
    nativeDownloads.setActive([
      listed("queued", -1, {
        url: "",
        itemId: "gone",
        destinationPath: "/documents/gone.mkv",
      }),
    ]);

    await reconcile(context);

    expect(nativeDownloads.calls()).toEqual([
      ["pauseDownloadTo", "/documents/gone.mkv"],
      ["forgetPausedDownload", "/documents/gone.mkv"],
    ]);
    expect(new File(partial).exists).toBe(false);
  });

  test("is the older version of a title that is wanted", async () => {
    given("queued");
    nativeDownloads.setActive([
      listed("running", 102, { destinationPath: "/documents/film.old.mkv" }),
    ]);

    await reconcile(context);

    expect(nativeDownloads.callsTo("cancelDownload")).toEqual([
      ["cancelDownload", 102],
    ]);
    expect(enqueued()).toHaveLength(1);
    expect(getTransfer(ID)?.taskId).toBeUndefined();
  });

  test("is not a music download", async () => {
    nativeDownloads.setActive([
      listed("running", 103, { itemId: undefined, destinationPath: "/d/a" }),
    ]);

    await reconcile(context);

    expect(nativeDownloads.calls()).toEqual([]);
  });

  test("is not one the previous version of the app left to carry over", async () => {
    savePendingDownload({
      itemId: "older",
      videoFileName: "older.mp4",
    } as PendingDownload);
    const active = [
      listed("running", 104, {
        itemId: "older",
        destinationPath: "/documents/older.mp4",
      }),
    ];
    nativeDownloads.setActive(active);

    await reconcile(context);
    expect(nativeDownloads.calls()).toEqual([]);

    storage.set(DOWNLOAD_PENDING_CARRIED_KEY, true);
    await reconcile(context);
    expect(nativeDownloads.calls()).toEqual([["cancelDownload", 104]]);
  });
});

test("a removal cut short is finished, with the task native has now", async () => {
  given("running", { taskId: 3 });
  deleteRequest(REQUEST);
  nativeDownloads.setActive([listed("running", 105)]);

  await reconcile(context);

  expect(nativeDownloads.calls()).toEqual([["cancelDownload", 105]]);
  expect(getRecord(ID)).toBeUndefined();
});

describe("a failure nobody heard", () => {
  test("shows, with the bytes it kept, and the title is not handed over", async () => {
    given("queued");
    nativeDownloads.setFailed([failure(500, 10, 60)]);

    const settled = await reconcile(context);

    expect(getRecord(ID)).toMatchObject({
      state: "failed",
      lastError: { code: "http_500" },
    });
    expect(kept()).toBe(60);
    expect(settled?.failed.map(({ id }) => id)).toEqual([ID]);
    expect(enqueued()).toEqual([]);
  });

  test("shows as well when it came at a later opening", async () => {
    given("running", { taskId: 7 });
    nativeDownloads.setActive([listed("running", 7)]);
    await reconcile(context);

    nativeDownloads.setActive([]);
    nativeDownloads.setFailed([failure(500)]);
    await reconcile(context);

    expect(getRecord(ID)?.state).toBe("failed");
  });

  test("gives one more try, with a new address, after a first refusal", async () => {
    given("running", { taskId: 3 });
    nativeDownloads.setFailed([failure(403)]);

    const settled = await reconcile(context);

    expect(enqueued()).toMatchObject([{ url: NEW_URL }]);
    expect(getRecord(ID)?.state).toBe("queued");
    expect(settled?.failed).toEqual([]);
  });

  test("waits with the paused queue after a first refusal, then gets one new address", async () => {
    given("running", { taskId: 3 });
    storage.set(DOWNLOAD_QUEUE_PAUSED_KEY, true);
    nativeDownloads.setFailed([failure(403)]);

    const settled = await reconcile(context);

    expect(enqueued()).toEqual([]);
    expect(getRecord(ID)?.state).toBe("paused");
    expect(settled?.failed).toEqual([]);

    await resumeDownloads(context);

    expect(enqueued()).toMatchObject([{ url: NEW_URL }]);
    expect(mockStreamUrl).toHaveBeenCalledTimes(1);
  });

  test("gets a new address once resumed when it was paused before the refusal was told", async () => {
    given("paused");
    nativeDownloads.setFailed([failure(403)]);

    await reconcile(context);

    expect(enqueued()).toEqual([]);
    expect(getRecord(ID)?.state).toBe("paused");

    await resumeDownloads(context);

    expect(enqueued()).toMatchObject([{ url: NEW_URL }]);
    expect(mockStreamUrl).toHaveBeenCalledTimes(1);
  });

  test("is not counted twice when its event was heard", async () => {
    given("queued", {
      lastError: { code: "http_403", at: 20 },
      resume: {
        keptBytes: 0,
        reachedBytes: 0,
        tries: 0,
        freshAddress: "needed",
      },
    });
    nativeDownloads.setFailed([failure(403, 10)]);

    await reconcile(context);

    expect(getRecord(ID)?.state).toBe("queued");
  });

  test("of another version is not the title's", async () => {
    given("queued");
    nativeDownloads.setActive([listed("queued")]);
    nativeDownloads.setFailed([
      { ...failure(500), destinationPath: "/documents/film.old.mkv" },
    ]);

    await reconcile(context);

    expect(getRecord(ID)?.state).toBe("queued");
  });
});

describe("a title native starts at once", () => {
  const giveAnswering = (answer: () => void) => {
    given("queued");
    nativeDownloads.answerEnqueue(() => {
      answer();
      return 7;
    });
    return giveToNative(ID, context);
  };

  test("runs, and is not written again when its start was heard first", async () => {
    const written = jest.spyOn(storage, "set");
    await giveAnswering(() => {
      applyStarted({ itemId: "film", taskId: 7, url: urlOf("film") }, context);
      written.mockClear();
    });
    expect(getRecord(ID)?.state).toBe("running");
    expect(written).not.toHaveBeenCalled();
  });

  test("is started all the same when the disk is full", async () => {
    expect(await giveAnswering(fillDisk)).toEqual({ outcome: "started" });
  });
});

describe("what happens while native answers", () => {
  test.each(["getActiveDownloads", "takeFailedDownloads"] as const)(
    "%s fails: nothing is settled before the next opening",
    async (query) => {
      const record = given("running", { taskId: 7 });
      jest.spyOn(native, query).mockRejectedValueOnce(new Error("busy"));

      expect(await reconcile(context)).toBeUndefined();
      expect(getRecord(ID)).toBe(record);
      expect(nativeDownloads.calls()).toEqual([]);

      await reconcile(context);
      expect(enqueued()).toHaveLength(1);
    },
  );

  test("keeps the failures for the next opening when the list cannot be read", async () => {
    given("running", { taskId: 7 });
    nativeDownloads.setFailed([failure(500)]);
    jest
      .spyOn(native, "getActiveDownloads")
      .mockRejectedValueOnce(new Error("busy"));

    await reconcile(context);
    await reconcile(context);

    expect(getRecord(ID)?.state).toBe("failed");
  });

  test("a title that changed meanwhile is left as it is", async () => {
    given("queued");
    jest
      .spyOn(native, "getActiveDownloads")
      .mockImplementationOnce(async () => {
        putRecord({ ...getRecord(ID)!, state: "running" });
        return [];
      });

    await reconcile(context);

    expect(getRecord(ID)?.state).toBe("running");
    expect(nativeDownloads.calls()).toEqual([]);
  });

  test("a title asked for meanwhile is neither handed over again nor stopped", async () => {
    jest
      .spyOn(native, "getActiveDownloads")
      .mockImplementationOnce(async () => {
        given("queued");
        return [listed("queued")];
      });

    await reconcile(context);

    expect(nativeDownloads.calls()).toEqual([]);
  });

  test("a title cancelled while the one before was handed over is not", async () => {
    given("queued", { itemId: "one" });
    given("queued");
    nativeDownloads.answerEnqueue((url) => {
      if (url === urlOf("one")) cancelDownload(ID);
      return -1;
    });

    await reconcile(context);

    expect(enqueued().map(({ url }) => url)).toEqual([urlOf("one")]);
  });

  test("two openings in a row settle once", async () => {
    given("queued", { source: conversion });

    await Promise.all([reconcile(context), reconcile(context)]);

    expect(enqueued()).toHaveLength(1);
  });
});

test("a title already being given a new address does not get a second one", async () => {
  given("queued");
  deleteTransfer(ID);
  let answers = 0;
  // Slow enough for the comparison to ask as well.
  mockStreamUrl.mockImplementation(async () => {
    const url = `${NEW_URL}${++answers}`;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { url, mediaSource: original };
  });
  await Promise.all([giveToNative(ID, context), reconcile(context)]);

  expect(answers).toBe(2);
  expect(new Set(enqueued().map(({ url }) => url)).size).toBe(1);
  expect(nativeDownloads.callsTo("cancelDownload")).toEqual([]);
  expect(nativeDownloads.callsTo("cancelQueuedDownload")).toEqual([]);
  expect(getTransfer(ID)?.url).toBe(enqueued()[0]?.url);
});

test("a late refusal of a second new address leaves the download that got one alone", async () => {
  given("queued");
  deleteTransfer(ID);
  let asked = 0;
  mockStreamUrl.mockImplementation(async () => {
    if (++asked > 1) return { url: NEW_URL, mediaSource: original };
    await new Promise((resolve) => setTimeout(resolve, 20));
    throw Object.assign(new Error("gone"), {
      isAxiosError: true,
      response: { status: 404 },
    });
  });
  const outcomes = await Promise.all([
    giveToNative(ID, context),
    giveToNative(ID, context),
  ]);

  expect(outcomes).toEqual([{ outcome: "started" }, { outcome: "started" }]);
  expect(enqueued()).toHaveLength(1);
  expect(getRecord(ID)?.state).toBe("queued");
  expect(getTransfer(ID)?.url).toBe(NEW_URL);
});

// The first refusal asks for one more address, the second fails the title and deletes what it had.
test("refusals that come once the account has left do not count against its title", async () => {
  const resume = { keptBytes: 40, reachedBytes: 40, tries: 0 };
  given("queued", { resume });
  deleteTransfer(ID);
  fakeFiles.add(VIDEO);
  for (const status of [403, 404]) {
    const account = new AbortController();
    mockStreamUrl.mockImplementationOnce(async () => {
      account.abort();
      throw Object.assign(new Error("refused"), {
        isAxiosError: true,
        response: { status },
      });
    });
    expect(
      await giveToNative(ID, { ...context, signal: account.signal }),
    ).toEqual({ outcome: "started" });
  }

  expect(mockStreamUrl).toHaveBeenCalledTimes(2);
  expect(getRecord(ID)).toMatchObject({ state: "queued", resume });
  expect(getRecord(ID)?.lastError).toBeUndefined();
  expect(fakeFiles.remaining()).toEqual([VIDEO]);
  expect(nativeDownloads.calls()).toEqual([]);
});

describe("an address asked for before another one", () => {
  const OLD_URL = `${urlOf("film")}?api_key=token&old=1`;
  type Answer = { url: string; mediaSource: typeof original };
  let requests: {
    answer: (answer: Answer) => void;
    refuse: (status: number) => void;
  }[];
  /** Until every step that does not wait for the server is done. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    requests = [];
    mockStreamUrl.mockImplementation(
      () =>
        new Promise<Answer>((resolve, reject) => {
          requests.push({
            answer: resolve,
            refuse: (status) =>
              reject(
                Object.assign(new Error("refused"), {
                  isAxiosError: true,
                  response: { status },
                }),
              ),
          });
        }),
    );
    given("queued");
    deleteTransfer(ID);
  });

  /** The first request still waits, the second one's download was refused, a third one is out. */
  const refusedOnce = async () => {
    const first = giveToNative(ID, context);
    const second = giveToNative(ID, context);
    await settle();
    nativeDownloads.answerEnqueue(() => 7);
    requests[1].answer({ url: NEW_URL, mediaSource: original });
    await second;
    const third = applyError(
      {
        itemId: "film",
        taskId: 7,
        error: "HTTP error: 403",
        failure: { kind: "http", status: 403 },
      },
      context,
    );
    await settle();
    expect(requests).toHaveLength(3);
    return { first, third };
  };

  test("does not fail the title when it is refused late", async () => {
    const { first, third } = await refusedOnce();

    requests[0].refuse(404);
    expect(await first).toEqual({ outcome: "started" });
    expect(getRecord(ID)?.state).toBe("queued");

    const last = `${NEW_URL}&last=1`;
    requests[2].answer({ url: last, mediaSource: original });
    await third;
    expect(enqueued().map(({ url }) => url)).toEqual([NEW_URL, last]);
    expect(getRecord(ID)?.state).toBe("running");
  });

  test("is not used when it comes late", async () => {
    const { first, third } = await refusedOnce();

    requests[0].answer({ url: OLD_URL, mediaSource: original });
    expect(await first).toEqual({ outcome: "started" });
    expect(getTransfer(ID)).toBeUndefined();

    requests[2].answer({ url: NEW_URL, mediaSource: original });
    await third;
    expect(enqueued().map(({ url }) => url)).toEqual([NEW_URL, NEW_URL]);
  });

  test("does not touch the title cancelled and asked for again since", async () => {
    const first = giveToNative(ID, context);
    await settle();
    cancelDownload(ID);
    given("queued");
    deleteTransfer(ID);

    requests[0].refuse(404);
    expect(await first).toEqual({ outcome: "started" });
    expect(getRecord(ID)?.state).toBe("queued");
  });
});
