import {
  DOWNLOAD_PENDING_CARRIED_KEY,
  DOWNLOAD_RECORD_KEY_PREFIX,
} from "@/constants/Downloads";
import { nativeDownloads } from "@/test-utils/backgroundDownloader";
import {
  context,
  conversion,
  enqueued,
  film,
  given,
  ID,
  original,
  REQUEST,
  SERVER,
  urlOf,
} from "@/test-utils/downloadDoor";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv, fillDisk } from "@/test-utils/mmkv";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { removeDownloadedItem } from "../database";
import {
  getPendingDownload,
  type PendingDownload,
  savePendingDownload,
} from "../pendingDownloads";
import { FILE_MISSING_ERROR } from "../store/downloadedItem";
import {
  getRecord,
  getRequest,
  listRecords,
  listRequests,
  resetStoreCache,
} from "../store/store";
import { carryOverPending } from "./carryPending";
import { cancelDownload } from "./door";
import { applyCompleted, applyStarted } from "./nativeEvents";
import { reconcile } from "./reconcile";
import { getTransfer, listTransferIds } from "./transferStore";

jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);
// The barrel loads every native module of the app. Only this one is there.
jest.mock("@/modules", () => ({
  get BackgroundDownloader() {
    return jest.requireActual("@/modules/background-downloader").default;
  },
}));
jest.mock("@/utils/customHeaders", () => ({
  ...jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
  getHeadersForUrl: () => undefined,
}));

const PENDING_KEY = "downloads.pending.v1.json";
const ASKED_AT = "2026-12-20T10:00:00.000Z";
const OLD_NAME = "a_film_1999.mp4";
const OLD_FILE = `/documents/${OLD_NAME}`;

/** What the previous version kept of a title it had not finished. */
const pending = (
  overrides: Partial<PendingDownload> = {},
): PendingDownload => ({
  itemId: "film",
  status: "queued",
  enqueuedAt: ASKED_AT,
  inputUrl: urlOf("film"),
  videoFileName: OLD_NAME,
  item: film,
  mediaSource: original,
  maxBitrate: { key: "Max", value: undefined },
  deviceId: "device-1",
  ...overrides,
});
const show = pending({
  itemId: "show",
  status: "downloading",
  taskId: 4,
  inputUrl: urlOf("show"),
  videoFileName: "a_show_s01e02.mp4",
  item: {
    Id: "show",
    Type: "Episode",
    SeriesId: "series",
    ParentIndexNumber: 1,
    IndexNumber: 2,
  },
});

const seed = (entries: Record<string, unknown>) =>
  storage.set(PENDING_KEY, JSON.stringify(entries));
const isCarried = () => storage.getBoolean(DOWNLOAD_PENDING_CARRIED_KEY);
const relaunch = () => resetStoreCache();

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
  fakeFiles.clear();
  nativeDownloads.clear();
  jest.mocked(writeErrorLog).mockClear();
});

describe("a download the previous version left", () => {
  test("becomes a request, a transfer and a record in line, under its old name", () => {
    const activityMetadata = {
      itemId: "film",
      title: "A film",
      subtitle: "",
      labels: {},
    };
    const segments = [{ startTime: 1, endTime: 2, text: "Intro" }];
    savePendingDownload(
      pending({
        mediaSource: conversion,
        maxBitrate: { key: "8 Mb/s", value: 8_000_000 },
        hasContentLength: false,
        audioStreamIndex: 1,
        subtitleStreamIndex: 3,
        introSegments: segments,
        activityMetadata,
      }),
    );

    expect(carryOverPending(context)).toEqual({
      read: 1,
      created: 1,
      skipped: 0,
      invalid: 0,
    });

    expect(getRequest(REQUEST)).toEqual({
      id: REQUEST,
      kind: "movie",
      itemId: "film",
      mediaSourceId: "src",
      userId: "user-1",
      quality: { bitrate: 8_000_000, original: false },
      origin: "manual",
      allowMetered: true,
      createdAt: Date.parse(ASKED_AT),
    });
    expect(getTransfer(ID)).toEqual({
      url: urlOf("film"),
      hasContentLength: false,
      deviceId: "device-1",
      maxBitrate: { key: "8 Mb/s", value: 8_000_000 },
      audioStreamIndex: 1,
      subtitleStreamIndex: 3,
      activityMetadata,
    });
    expect(getRecord(ID)).toMatchObject({
      state: "queued",
      attempts: 0,
      wantedBy: [REQUEST],
      files: [{ role: "media", relativePath: OLD_NAME, extension: "mp4" }],
      media: {
        item: film,
        mediaSource: conversion,
        introSegments: segments,
        userData: {
          audioStreamIndex: 1,
          subtitleStreamIndex: 3,
          isTranscoded: true,
        },
      },
    });
    expect(getRecord(ID)?.lastError).toBeUndefined();
  });

  test("is an episode in its place, without the task of the last process", () => {
    savePendingDownload(show);

    carryOverPending(context);

    expect(getRequest("episode:show:src")?.kind).toBe("episode");
    expect(getRecord("show.src")).toMatchObject({
      state: "queued",
      seriesId: "series",
      seasonNumber: 1,
      episodeNumber: 2,
      // An original is named .mp4 whatever it holds.
      files: [{ relativePath: "a_show_s01e02.mp4", extension: "mkv" }],
    });
    expect(getTransfer("show.src")).toEqual(
      expect.not.objectContaining({ taskId: expect.anything() }),
    );
  });

  test("goes to the file the previous version gave native", async () => {
    savePendingDownload(pending());
    savePendingDownload(show);

    carryOverPending(context);
    await reconcile(context);

    expect(enqueued().map(({ url, path }) => [url, path])).toEqual([
      [urlOf("film"), OLD_FILE],
      [urlOf("show"), "/documents/a_show_s01e02.mp4"],
    ]);
  });

  test("goes on where native has it", async () => {
    savePendingDownload(show);
    nativeDownloads.setActive([
      {
        taskId: 9,
        state: "running",
        url: urlOf("show"),
        itemId: "show",
        destinationPath: "/documents/a_show_s01e02.mp4",
      },
    ]);

    carryOverPending(context);
    await reconcile(context);

    expect(getRecord("show.src")?.state).toBe("running");
    expect(getTransfer("show.src")?.taskId).toBe(9);
    expect(nativeDownloads.calls()).toEqual([]);
  });
});

describe("the account of the request", () => {
  const accountOf = () => {
    const { serverId, userId } = getRequest(REQUEST) ?? {};
    return { serverId, userId };
  };
  const item = { ...film, ServerId: "server-1" };

  test("is the connected one when the address is on its server", () => {
    savePendingDownload(pending({ item }));
    carryOverPending(context);
    expect(accountOf()).toEqual({ serverId: "server-1", userId: "user-1" });
  });

  test.each([
    [
      "of another server",
      pending({ item, inputUrl: "https://other.example/v" }),
      context,
    ],
    ["with nobody signed in", pending({ item }), { ...context, api: null }],
  ])("is not known %s", (_, entry, session) => {
    savePendingDownload(entry);
    carryOverPending(session);
    expect(accountOf()).toEqual({ serverId: undefined, userId: undefined });
  });
});

describe("carrying over", () => {
  test("happens once: a title that left the store since does not come back", () => {
    savePendingDownload(pending());
    carryOverPending(context);
    expect(isCarried()).toBe(true);
    savePendingDownload(show);

    expect(carryOverPending(context)).toBeUndefined();

    expect(listRecords().map(({ id }) => id)).toEqual([ID]);
  });

  test("is over at once when nothing waited", () => {
    expect(carryOverPending(context)).toMatchObject({ read: 0 });
    expect(isCarried()).toBe(true);
    expect(storage.contains(PENDING_KEY)).toBe(false);
  });

  test("leaves the previous version's file as it was", async () => {
    seed({ film: pending(), broken: null, show });
    const before = storage.getString(PENDING_KEY);

    carryOverPending(context);
    await reconcile(context);

    expect(storage.getString(PENDING_KEY)).toBe(before);
  });

  // What the app was doing when it was killed, from the first write to the last.
  test.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10])(
    "cut after %i writes is finished by the next launch",
    (writes) => {
      seed({ film: pending(), show });
      const set = storage.set.bind(storage);
      let left = writes;
      const spy = jest.spyOn(storage, "set").mockImplementation((...args) => {
        if (left-- <= 0) throw new Error("killed");
        set(...args);
      });
      expect(() => carryOverPending(context)).toThrow("killed");
      spy.mockRestore();
      expect(isCarried()).toBeUndefined();
      relaunch();

      // A record is only there with all it needs.
      for (const { id, wantedBy } of listRecords()) {
        expect(getTransfer(id)).toBeDefined();
        expect(getRequest(wantedBy[0])).toBeDefined();
      }
      const done = listRecords().length;
      expect(carryOverPending(context)).toMatchObject({
        created: 2 - done,
        skipped: done,
      });

      expect(listRecords().map(({ id }) => id)).toEqual([ID, "show.src"]);
      expect(listRequests()).toHaveLength(2);
      expect(isCarried()).toBe(true);
    },
  );

  test("refused by the storage throws, and is not marked as done", () => {
    savePendingDownload(pending());
    const { freeSpace } = fillDisk();

    expect(() => carryOverPending(context)).toThrow();
    expect(isCarried()).toBeUndefined();

    freeSpace();
    relaunch();
    expect(carryOverPending(context)).toMatchObject({ created: 1 });
    expect(isCarried()).toBe(true);
  });

  test("skips and counts what it cannot read, and says so without the address", () => {
    seed({
      nothing: null,
      nameless: { ...pending(), itemId: undefined },
      addressless: pending({ itemId: "a", inputUrl: undefined }),
      itemless: { ...pending({ itemId: "b" }), item: undefined },
      sourceless: { ...pending({ itemId: "c" }), mediaSource: undefined },
      outside: pending({ itemId: "d", videoFileName: "../film.mp4" }),
      show,
    });

    expect(carryOverPending(context)).toEqual({
      read: 7,
      created: 1,
      skipped: 0,
      invalid: 6,
    });

    expect(listRecords().map(({ id }) => id)).toEqual(["show.src"]);
    expect(listTransferIds()).toEqual(["show.src"]);
    expect(listRequests()).toHaveLength(1);
    expect(isCarried()).toBe(true);
    expect(writeErrorLog).toHaveBeenCalledTimes(6);
    expect(JSON.stringify(jest.mocked(writeErrorLog).mock.calls)).not.toContain(
      SERVER,
    );
  });
});

describe("a title the store already has", () => {
  test("is not asked for again once it is here", () => {
    given("done");
    savePendingDownload(pending());

    expect(carryOverPending(context)).toMatchObject({ created: 0, skipped: 1 });

    expect(getRecord(ID)?.state).toBe("done");
    expect(getTransfer(ID)).toBeUndefined();
  });

  test("whose file went missing was being downloaded again, and is", () => {
    given("failed", {
      lastError: { code: FILE_MISSING_ERROR, at: 1 },
      wantedBy: [REQUEST, "season:s1"],
    });
    savePendingDownload(pending());

    expect(carryOverPending(context)).toMatchObject({ created: 1 });

    expect(getRecord(ID)).toMatchObject({
      state: "queued",
      wantedBy: [REQUEST, "season:s1"],
      files: [{ relativePath: OLD_NAME }],
    });
    expect(getRecord(ID)?.lastError).toBeUndefined();
  });

  test("keeps its other version until the one that waited is there", () => {
    given("done");
    savePendingDownload(pending({ mediaSource: { ...original, Id: "4k" } }));

    expect(carryOverPending(context)).toMatchObject({ created: 1 });

    expect(getRecord(ID)?.state).toBe("done");
    expect(getRecord("film.4k")?.state).toBe("queued");
  });

  // Asked for in this version while the storage refused the carry-over.
  test("on its way in another version stays the only one", () => {
    given("running", { taskId: 3 });
    savePendingDownload(pending({ mediaSource: { ...original, Id: "4k" } }));

    expect(carryOverPending(context)).toMatchObject({ created: 0, skipped: 1 });

    expect(listRecords().map(({ id }) => id)).toEqual([ID]);
  });
});

describe("going back to the previous version", () => {
  test("does not bring back a title cancelled since", () => {
    seed({ film: pending(), show });
    carryOverPending(context);

    cancelDownload(ID);

    expect(getPendingDownload("film")).toBeUndefined();
    expect(getPendingDownload("show")).toEqual(show);
  });

  test("finds the video of a title finished since, until it is deleted", () => {
    savePendingDownload(pending());
    carryOverPending(context);
    fakeFiles.add(`${DOCUMENTS}/${OLD_NAME}`);
    fakeFiles.setSize(`${DOCUMENTS}/${OLD_NAME}`, 1024);

    applyCompleted({ itemId: "film", taskId: 5, filePath: OLD_FILE, url: "" });
    expect(getRecord(ID)?.state).toBe("done");
    expect(getPendingDownload("film")).toEqual(pending());

    removeDownloadedItem("film");
    expect(getPendingDownload("film")).toBeUndefined();
  });

  test("keeps the title when it is another version that was cancelled", () => {
    savePendingDownload(pending());
    given("queued", { id: "film.4k", mediaSourceId: "4k" });

    cancelDownload("film.4k");

    expect(getPendingDownload("film")).toEqual(pending());
  });
});

describe("a transfer that starts while the storage refuses to carry it over", () => {
  const started = { itemId: "film", taskId: 5, url: urlOf("film") };
  const refuse = () => {
    savePendingDownload(pending());
    const { freeSpace } = fillDisk();
    expect(() => carryOverPending(context)).toThrow();
    freeSpace();
    relaunch();
  };

  test("is left alone, by its event and by the comparison", async () => {
    refuse();
    nativeDownloads.setActive([
      { ...started, state: "running", destinationPath: OLD_FILE },
    ]);

    applyStarted(started, context);
    await reconcile(context);
    expect(nativeDownloads.calls()).toEqual([]);

    carryOverPending(context);
    applyStarted(started, context);
    expect(getRecord(ID)?.state).toBe("running");
  });

  test("is stopped when its title was cancelled between two tries", () => {
    seed({ film: pending(), show });
    // Room for the first title only.
    const set = storage.set.bind(storage);
    const spy = jest.spyOn(storage, "set").mockImplementation((key, value) => {
      if (key === `${DOWNLOAD_RECORD_KEY_PREFIX}show.src`) {
        throw new Error("disk full");
      }
      set(key, value);
    });
    expect(() => carryOverPending(context)).toThrow("disk full");
    spy.mockRestore();

    cancelDownload(ID);
    applyStarted(started, context);
    expect(nativeDownloads.callsTo("cancelDownload")).toEqual([
      ["cancelDownload", 5],
    ]);

    expect(carryOverPending(context)).toMatchObject({ read: 1, created: 1 });
    expect(getRecord(ID)).toBeUndefined();
  });
});
