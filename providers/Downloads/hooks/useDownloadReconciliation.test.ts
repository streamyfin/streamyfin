import { act, renderHook, waitFor } from "@testing-library/react-native";
import { toast } from "sonner-native";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";
import { transcodedMp4 } from "@/test-utils/mp4";
import { stubReactNative } from "@/test-utils/reactNative";

const mockGetActiveDownloads = jest.fn();
const mockEnqueueDownload = jest.fn();
const mockCancelQueuedDownload = jest.fn();
const mockCancelDownload = jest.fn();
// Not a jest.fn: the run is in beforeAll, and clearMocks would forget its calls.
const mockRejectedActivities: string[] = [];
jest.mock("@/modules", () => ({
  BackgroundDownloader: {
    getActiveDownloads: () => mockGetActiveDownloads(),
    enqueueDownload: (...args: unknown[]) => mockEnqueueDownload(...args),
    cancelQueuedDownload: (url: string) => mockCancelQueuedDownload(url),
    cancelDownload: (taskId: number) => mockCancelDownload(taskId),
    rejectLiveActivity: (itemId: string) => mockRejectedActivities.push(itemId),
  },
}));
const mockHeaders = { "X-Proxy-Auth": "token" };
/** What the settings hold now: a function that throws is a read iOS refuses. */
let mockReadHeaders = (): Record<string, string> | undefined => mockHeaders;
jest.mock("@/utils/customHeaders", () => ({
  ...jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
  getHeadersForUrl: (url: string) => {
    // iOS refuses the read while the phone has not been unlocked since it started.
    if (url.startsWith("https://locked.example/")) throw new Error("locked");
    return url.startsWith("https://proxied.example/")
      ? mockReadHeaders()
      : undefined;
  },
}));

import { DOWNLOAD_FAILURE_TOAST_DURATION_MS } from "@/constants/Downloads";
import {
  clearAllDownloadedItems,
  getAllDownloadedItems,
  getDownloadedItemById,
} from "../database";
import { finishDownload } from "../finishDownload";
import {
  getPendingDownload,
  type PendingDownload,
  removePendingDownload,
  savePendingDownload,
} from "../pendingDownloads";
import type { JobStatus } from "../types";
import { getDownloadToastId, subtitleFileName } from "../utils";
import { useDownloadReconciliation } from "./useDownloadReconciliation";

const pending = (
  itemId: string,
  videoFileName: string,
  overrides: Partial<PendingDownload> = {},
): PendingDownload => ({
  itemId,
  status: "queued",
  enqueuedAt: "2026-10-04T12:00:00.000Z",
  inputUrl: `https://jellyfin.example/Items/${itemId}/Download`,
  videoFileName,
  item: { Id: itemId, Type: "Movie" },
  mediaSource: {},
  maxBitrate: { key: "Max", value: undefined },
  deviceId: "device-1",
  ...overrides,
});

const episode = (itemId: string, videoFileName: string): PendingDownload =>
  pending(itemId, videoFileName, {
    status: "downloading",
    item: {
      Id: itemId,
      Type: "Episode",
      SeriesId: "series-1",
      ParentIndexNumber: 1,
      IndexNumber: 1,
    },
  });

/** A direct download whose response had no length, so the size of its source is its measure. */
const direct = (itemId: string, videoFileName: string): PendingDownload =>
  pending(itemId, videoFileName, {
    status: "downloading",
    mediaSource: { Size: 100_000_000 },
    hasContentLength: false,
  });

/** A transcode of an hour: only its own media says how far it got. */
const transcode = (itemId: string): PendingDownload =>
  pending(itemId, `${itemId}.source-1.mp4`, {
    status: "downloading",
    item: { Id: itemId, Type: "Movie", RunTimeTicks: 36_000_000_000 },
    mediaSource: {
      Size: 100_000_000,
      Bitrate: 15_000_000,
      TranscodingUrl: `/videos/${itemId}/stream.mp4`,
    },
    maxBitrate: { key: "2 Mb/s", value: 2_000_000 },
  });

const documents = (name: string) => `${DOCUMENTS}/${name}`;

const addSized = (name: string, bytes: number) => {
  fakeFiles.add(documents(name));
  fakeFiles.setSize(documents(name), bytes);
};

/** The download of `itemId` fails, and the user starts one again while the run is waiting. */
const startAgain = (itemId: string, videoFileName: string) => {
  removePendingDownload(itemId);
  savePendingDownload(
    pending(itemId, videoFileName, { enqueuedAt: "2026-10-04T12:05:00.000Z" }),
  );
};

const running = (taskId: number, itemId: string, destinationPath: string) => ({
  taskId,
  itemId,
  url: "",
  state: "running",
  destinationPath,
});

// The hook settles the records once per JS runtime, so every case shares its one run.
describe("the downloads a relaunch finds", () => {
  // Jest clears the mocks before each test, so what the run enqueued is kept here.
  const enqueued = new Map<string, unknown>();
  const cancelled: number[] = [];
  const failureToasts = new Map<unknown, unknown>();
  const completeMedia = transcodedMp4({ mediaSeconds: 3600 });

  beforeAll(async () => {
    clearMmkv();
    clearAllDownloadedItems();
    fakeFiles.clear();
    jest.spyOn(console, "log").mockImplementation(() => {});
    // Notification permission is undetermined in the double, so a failure falls back to a toast.
    jest.mocked(toast.error).mockImplementation((_title, options) => {
      failureToasts.set(options?.id, options);
      return "";
    });

    savePendingDownload(pending("restarted", "restarted.source-2.mp4"));
    savePendingDownload(pending("older", "some_movie_1999.mp4"));
    savePendingDownload(
      pending("proxied", "proxied.source-1.mp4", {
        inputUrl: "https://proxied.example/Items/proxied/Download",
      }),
    );
    savePendingDownload(episode("settled", "show_s01e01.mp4"));
    savePendingDownload(episode("replacing", "replacing.source-1.mp4"));
    // Named after its title by an older version, like the first copy of the episode.
    savePendingDownload(pending("same-name", "show_s01e01.mp4"));
    savePendingDownload(
      pending("other-version", "other-version.source-1.mp4", {
        status: "downloading",
      }),
    );
    savePendingDownload(
      pending("same-version", "same-version.source-1.mp4", {
        status: "downloading",
      }),
    );
    savePendingDownload(pending("refused", "refused.source-1.mp4"));
    savePendingDownload(pending("accepted", "accepted.source-1.mp4"));

    // Finished while the app was dead, whole or cut short.
    savePendingDownload(direct("cut", "cut.source-1.mp4"));
    addSized("cut.source-1.mp4", 2048);
    // Without a runtime there is nothing to compare its media with.
    savePendingDownload({
      ...transcode("no-runtime"),
      item: { Id: "no-runtime", Type: "Movie" },
    });
    addSized("no-runtime.source-1.mp4", 20_000_000);
    savePendingDownload(transcode("cut-transcode"));
    fakeFiles.add(documents("cut-transcode.source-1.mp4"));
    fakeFiles.setContent(
      documents("cut-transcode.source-1.mp4"),
      transcodedMp4({ mediaSeconds: 3 }),
    );
    savePendingDownload(transcode("whole-transcode"));
    fakeFiles.add(documents("whole-transcode.source-1.mp4"));
    fakeFiles.setContent(
      documents("whole-transcode.source-1.mp4"),
      completeMedia,
    );
    // Cut short too, but next to a finished download: the other version of its item, then
    // another movie an older version put on the same file.
    finishDownload(pending("two-versions", "two-versions.source-1.mp4"), 1);
    addSized("two-versions.source-1.mp4", 1);
    savePendingDownload(direct("two-versions", "two-versions.source-2.mp4"));
    addSized("two-versions.source-2.mp4", 2048);
    finishDownload(pending("same-title", "same_title_1999.mp4"), 1);
    savePendingDownload(direct("cut-same-title", "same_title_1999.mp4"));
    addSized("same_title_1999.mp4", 2048);

    // Asked again once the queued one is taken out: the older transfer of its file still runs.
    mockGetActiveDownloads.mockResolvedValue([
      running(6, "proxied", "/documents/proxied.source-1.mp4"),
    ]);
    mockGetActiveDownloads.mockImplementationOnce(async () => {
      // Both copies of the episode finish, and the second takes the place of the first.
      addSized("show_s01e01.mp4", 1);
      addSized("replacing.source-1.mp4", 1);
      finishDownload(episode("settled", "show_s01e01.mp4"), 1);
      finishDownload(episode("replacing", "replacing.source-1.mp4"), 1);
      startAgain("other-version", "other-version.source-2.mp4");
      startAgain("same-version", "same-version.source-1.mp4");

      return [
        running(7, "restarted", "/documents/restarted.source-1.mp4"),
        running(8, "older", "/old-container/Documents/some_movie_1999.mp4"),
        running(6, "proxied", "/documents/proxied.source-1.mp4"),
        {
          ...running(-1, "proxied", "/documents/proxied.source-1.mp4"),
          state: "queued",
        },
      ];
    });
    mockCancelDownload.mockImplementation((id) => cancelled.push(id));
    mockEnqueueDownload.mockImplementation(
      async (_url, destination, _metadata, headers) => {
        enqueued.set(destination, headers);
        if (destination.includes("refused")) {
          startAgain("refused", "refused.source-2.mp4");
          throw new Error("refused");
        }
        if (destination.includes("accepted")) {
          startAgain("accepted", "accepted.source-2.mp4");
        }
        return 9;
      },
    );

    const setProcesses = jest.fn();
    await renderHook(() => useDownloadReconciliation({ setProcesses }));
    await waitFor(() => expect(setProcesses).toHaveBeenCalled());
  });

  afterAll(() => jest.restoreAllMocks());

  // One version was cancelled and another started, and the app was killed before native had acted
  // on either.
  it("does not take a transfer for the download of another version of the item", () => {
    expect(enqueued.has("/documents/restarted.source-2.mp4")).toBe(true);
    expect(getPendingDownload("restarted")).toMatchObject({ taskId: 9 });
  });

  // iOS can move the app's container with an update, and the name was made from the title then.
  it("finds a transfer again under an older name and in an older container", () => {
    expect(getPendingDownload("older")).toMatchObject({
      status: "downloading",
      taskId: 8,
    });
  });

  // The same version was cancelled and started again. The queued transfer has lost its headers.
  it("goes by the queued transfer when an older one of the same file still runs", () => {
    expect(enqueued.get("/documents/proxied.source-1.mp4")).toEqual(
      mockHeaders,
    );
    expect(cancelled).toEqual([6]);
  });

  it("keeps the copy that took the place of a download finished during the run", () => {
    expect(
      getAllDownloadedItems()
        .filter(({ item }) => item.Type === "Episode")
        .map(({ item }) => item.Id),
    ).toEqual(["replacing"]);
    expect(fakeFiles.remaining()).toContain(
      `${DOCUMENTS}/replacing.source-1.mp4`,
    );
  });

  it.each([
    ["another version of the item", "other-version.source-2.mp4"],
    ["the same version", "same-version.source-1.mp4"],
    [
      "another version, when native refuses the old one",
      "refused.source-2.mp4",
    ],
  ])(
    "keeps the record of a download started during the run, for %s",
    (_label, videoFileName) => {
      const [itemId] = videoFileName.split(".");
      expect(getPendingDownload(itemId)).toMatchObject({
        status: "queued",
        videoFileName,
      });
    },
  );

  it("does not give a download started during the run the task of the old one", () => {
    expect(getPendingDownload("accepted")).toMatchObject({
      videoFileName: "accepted.source-2.mp4",
    });
    expect(getPendingDownload("accepted")?.taskId).toBeUndefined();
  });

  it.each(["cut", "cut-transcode"])(
    "drops a download that is cut short and says so: %s",
    (itemId) => {
      expect(getPendingDownload(itemId)).toBeUndefined();
      expect(getDownloadedItemById(itemId)).toBeUndefined();
      expect(fakeFiles.remaining()).not.toContain(
        documents(`${itemId}.source-1.mp4`),
      );
      expect(failureToasts.get(getDownloadToastId(itemId))).toEqual({
        id: getDownloadToastId(itemId),
        description: expect.any(String),
        duration: DOWNLOAD_FAILURE_TOAST_DURATION_MS,
      });
      // Native may still show it as downloaded.
      expect(mockRejectedActivities).toContain(itemId);
    },
  );

  // A complete encode can weigh a fraction of its bitrate cap, and doubt is no proof of a cut.
  it.each([
    [
      "whose media reaches the runtime",
      "whole-transcode",
      completeMedia.length,
    ],
    ["that cannot be compared with a runtime", "no-runtime", 20_000_000],
  ])("finishes a transcode %s", (_label, itemId, videoFileSize) => {
    expect(getPendingDownload(itemId)).toBeUndefined();
    expect(getDownloadedItemById(itemId)).toMatchObject({ videoFileSize });
    expect(fakeFiles.remaining()).toContain(
      documents(`${itemId}.source-1.mp4`),
    );
    expect(failureToasts.has(getDownloadToastId(itemId))).toBe(false);
    expect(mockRejectedActivities).not.toContain(itemId);
  });

  it("keeps the finished version of an item when the other one is cut short", () => {
    expect(getPendingDownload("two-versions")).toBeUndefined();
    expect(getDownloadedItemById("two-versions")).toMatchObject({
      videoFileName: "two-versions.source-1.mp4",
    });
    expect(fakeFiles.remaining()).toContain(
      documents("two-versions.source-1.mp4"),
    );
    expect(fakeFiles.remaining()).not.toContain(
      documents("two-versions.source-2.mp4"),
    );
  });

  it("leaves a cut file on disk when a finished download is on it too", () => {
    expect(getPendingDownload("cut-same-title")).toBeUndefined();
    expect(getDownloadedItemById("same-title")).toBeDefined();
    expect(fakeFiles.remaining()).toContain(documents("same_title_1999.mp4"));
  });
});

describe("a download that was running when the app was killed", () => {
  const lost = (itemId: string, overrides: Partial<PendingDownload> = {}) =>
    pending(itemId, `${itemId}.source-1.mp4`, {
      status: "downloading",
      taskId: 3,
      ...overrides,
    });

  type LoadedApp = {
    disk: typeof import("@/test-utils/fileSystem");
    transfers: typeof import("../cancelledTransfers");
    database: typeof import("../database");
    store: typeof import("../pendingDownloads");
    hook: typeof import("./useDownloadReconciliation");
  };

  type Relaunch = {
    isTV?: boolean;
    os?: "android" | "ios";
    files?: string[];
    /** What native answers for each download handed back to it. One at a time runs, by default. */
    enqueue?: (destination: string, store: LoadedApp["store"]) => number;
    /** What native lists, when the records change while it answers. */
    list?: (store: LoadedApp["store"]) => unknown[];
  };

  /**
   * One launch over `records`. The hook runs once per JS runtime, so each launch loads it, and the
   * stores it reads, in a registry of its own. Only React is shared, with the renderer.
   */
  const relaunch = async (
    records: PendingDownload[],
    { isTV = false, os = "ios", files = [], enqueue, list }: Relaunch = {},
  ) => {
    const react = jest.requireActual("react");
    stubReactNative({ isTV, OS: os });
    let app!: LoadedApp;
    jest.isolateModules(() => {
      jest.doMock("react", () => react);
      app = {
        disk: require("@/test-utils/fileSystem"),
        transfers: require("../cancelledTransfers"),
        database: require("../database"),
        store: require("../pendingDownloads"),
        hook: require("./useDownloadReconciliation"),
      };
    });
    for (const name of files) {
      app.disk.fakeFiles.add(documents(name));
      app.disk.fakeFiles.setSize(documents(name), 1);
    }
    for (const record of records) app.store.savePendingDownload(record);

    if (list)
      mockGetActiveDownloads.mockImplementation(async () => list(app.store));
    const enqueued: { destination: string; headers: unknown }[] = [];
    mockEnqueueDownload.mockImplementation(
      async (_url, destination, _metadata, headers) => {
        enqueued.push({ destination, headers });
        if (enqueue) return enqueue(destination, app.store);
        return enqueued.length === 1 ? 9 : -1;
      },
    );

    let cards: JobStatus[] = [];
    await renderHook(() =>
      app.hook.useDownloadReconciliation({
        setProcesses: (update) => {
          cards = update(cards);
        },
      }),
    );
    // The run is not awaited by the hook: let it go through its records.
    await act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
    });

    return {
      enqueued,
      cards: cards.map(({ id, status }) => [id, status]),
      record: app.store.getPendingDownload,
      isAwaitingStart: app.transfers.isAwaitingStart,
      finished: app.database.getAllDownloadedItems().map(({ item }) => item.Id),
      files: app.disk.fakeFiles
        .remaining()
        .map((path) => path.slice(DOCUMENTS.length + 1)),
    };
  };

  beforeEach(() => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    mockGetActiveDownloads.mockReset().mockResolvedValue([]);
    mockCancelQueuedDownload.mockReset();
    mockCancelDownload.mockReset();
    mockReadHeaders = () => mockHeaders;
  });

  afterEach(() => jest.restoreAllMocks());

  // #1701: it was dropped without a word, and its partial file with it.
  it("is handed back to native and shown as running", async () => {
    const app = await relaunch([lost("movie")]);

    expect(app.enqueued).toEqual([
      { destination: "/documents/movie.source-1.mp4", headers: undefined },
    ]);
    expect(app.record("movie")).toMatchObject({
      status: "downloading",
      taskId: 9,
    });
    expect(app.cards).toEqual([["movie", "downloading"]]);
  });

  it("keeps the subtitles that were written before its video", async () => {
    const subtitle = {
      Type: "Subtitle",
      DeliveryMethod: "External",
      Index: 2,
      Codec: "srt",
    } as const;
    const name = subtitleFileName("movie.source-1.mp4", subtitle);

    const app = await relaunch(
      [lost("movie", { mediaSource: { MediaStreams: [subtitle] } })],
      { files: [name] },
    );

    expect(app.files).toEqual([name]);
  });

  it("is sent with the proxy headers of its server", async () => {
    const app = await relaunch([
      lost("movie", { inputUrl: "https://proxied.example/movie" }),
    ]);

    expect(app.enqueued).toMatchObject([{ headers: mockHeaders }]);
  });

  // The headers can be edited in the settings while an earlier download is handed back.
  describe("when the proxy headers change before its turn", () => {
    const changeDuringFirst = (read: typeof mockReadHeaders) =>
      relaunch(
        [
          lost("first"),
          lost("movie", { inputUrl: "https://proxied.example/movie" }),
        ],
        {
          enqueue: () => {
            mockReadHeaders = read;
            return -1;
          },
        },
      );

    it.each([
      ["the new ones", { "X-Proxy-Auth": "rotated" }],
      ["none once they are removed", undefined],
    ])("is sent with %s", async (_label, headers) => {
      const app = await changeDuringFirst(() => headers);

      expect(app.enqueued[1]).toEqual({
        destination: "/documents/movie.source-1.mp4",
        headers,
      });
    });

    it("waits for the next launch when they can no longer be read", async () => {
      const app = await changeDuringFirst(() => {
        throw new Error("locked");
      });

      expect(app.enqueued).toHaveLength(1);
      expect(app.record("movie")).toMatchObject({ taskId: 3 });
      expect(app.cards).toContainEqual(["movie", "downloading"]);
    });
  });

  // A cancel goes by the task id when there is one: with the dead transfer's, it would miss the
  // download in the queue, which would then start.
  it("forgets the dead transfer while it waits for its turn", async () => {
    const app = await relaunch([lost("movie")], { enqueue: () => -1 });

    expect(app.record("movie")).toMatchObject({ status: "queued" });
    expect(app.record("movie")?.taskId).toBeUndefined();
    expect(app.cards).toEqual([["movie", "queued"]]);
  });

  // Until it starts, an error reported for it is the dead transfer's.
  it("awaits its new start, unlike a download left to its transfer", async () => {
    mockGetActiveDownloads.mockResolvedValue([
      running(5, "live", "/documents/live.source-1.mp4"),
    ]);

    const app = await relaunch([lost("movie"), lost("live")]);

    expect(app.isAwaitingStart("movie")).toBe(true);
    expect(app.isAwaitingStart("live")).toBe(false);
  });

  // Android only reports a start with the first byte: a refused address fails without one, and
  // that error has to reach the user. The dead transfer went with its process.
  it("does not wait for a start on Android, where a refusal comes without one", async () => {
    const app = await relaunch([lost("movie")], { os: "android" });

    expect(app.enqueued).toHaveLength(1);
    expect(app.isAwaitingStart("movie")).toBe(false);
  });

  // The start is told while an earlier download is handed back. A cancel goes by that task.
  it("keeps the task of a queued one that native starts during the run", async () => {
    mockGetActiveDownloads.mockResolvedValue([
      {
        ...running(-1, "waiting", "/documents/waiting.source-1.mp4"),
        url: "https://jellyfin.example/Items/waiting/Download",
        state: "queued",
      },
    ]);

    const app = await relaunch([lost("movie"), lost("waiting")], {
      os: "android",
      enqueue: (_destination, store) => {
        store.updatePendingDownload("waiting", {
          status: "downloading",
          taskId: 5,
        });
        return -1;
      },
    });

    expect(app.enqueued).toHaveLength(1);
    expect(app.record("waiting")).toMatchObject({ taskId: 5 });
    expect(app.cards).toContainEqual(["waiting", "downloading"]);
  });

  // Native leaves a transfer that runs alone, and its progress says only once whether the response
  // has a length: forgotten here, a cut file would pass for a whole one.
  it("keeps what native says of a queued one behind a proxy that starts during the run", async () => {
    const inputUrl = "https://proxied.example/waiting";
    mockGetActiveDownloads.mockResolvedValue([
      {
        ...running(-1, "waiting", "/documents/waiting.source-1.mp4"),
        url: inputUrl,
        state: "queued",
      },
    ]);

    const app = await relaunch([lost("movie"), lost("waiting", { inputUrl })], {
      os: "android",
      enqueue: (destination, store) => {
        if (destination.includes("waiting")) return 5;
        store.updatePendingDownload("waiting", {
          status: "downloading",
          taskId: 5,
          hasContentLength: false,
        });
        return -1;
      },
    });

    expect(app.record("waiting")).toMatchObject({
      status: "downloading",
      taskId: 5,
      hasContentLength: false,
    });
    expect(app.enqueued).toHaveLength(1);
    expect(app.cards).toContainEqual(["waiting", "downloading"]);
  });

  // It says how a cut file is recognised, and the next response can be another kind.
  it("forgets whether the dead transfer's response had a length", async () => {
    const app = await relaunch([lost("movie", { hasContentLength: false })]);

    expect(app.record("movie")?.taskId).toBe(9);
    expect(app.record("movie")?.hasContentLength).toBeUndefined();
  });

  it("goes back in the queue in the order the downloads were started", async () => {
    const app = await relaunch([
      lost("first"),
      pending("second", "second.source-1.mp4"),
      lost("third"),
    ]);

    expect(app.enqueued.map(({ destination }) => destination)).toEqual([
      "/documents/first.source-1.mp4",
      "/documents/second.source-1.mp4",
      "/documents/third.source-1.mp4",
    ]);
    expect(app.cards).toEqual([
      ["first", "downloading"],
      ["second", "queued"],
      ["third", "queued"],
    ]);
  });

  it("is dropped with its files when native refuses it, and the next one still goes", async () => {
    const app = await relaunch([lost("refused"), lost("movie")], {
      files: ["refused.source-1.mp4.part"],
      enqueue: (destination) => {
        if (destination.includes("refused")) throw new Error("refused");
        return 9;
      },
    });

    expect(app.record("refused")).toBeUndefined();
    expect(app.files).toEqual([]);
    expect(app.cards).toEqual([["movie", "downloading"]]);
  });

  it("is dropped when its stored file name has a path in it", async () => {
    const app = await relaunch([
      lost("movie", { videoFileName: "../Library/movie.mp4" }),
    ]);

    expect(app.enqueued).toEqual([]);
    expect(app.record("movie")).toBeUndefined();
    expect(app.cards).toEqual([]);
  });

  it("is finished, not downloaded again, when its video is on disk", async () => {
    const app = await relaunch([lost("movie")], {
      files: ["movie.source-1.mp4"],
    });

    expect(app.enqueued).toEqual([]);
    expect(app.finished).toEqual(["movie"]);
    expect(app.record("movie")).toBeUndefined();
  });

  // The state of a native task is optional in its type.
  it("is left to its transfer when native lists it without a state", async () => {
    mockGetActiveDownloads.mockResolvedValue([
      {
        ...running(5, "movie", "/documents/movie.source-1.mp4"),
        state: undefined,
      },
    ]);

    const app = await relaunch([lost("movie")]);

    expect(app.enqueued).toEqual([]);
    expect(app.record("movie")).toMatchObject({ taskId: 5 });
  });

  // iOS starts the next queued download by itself once the interrupted one is reported gone. It has
  // lost its headers, so it must be out of the queue before anything else is waited for.
  it("leaves nothing in the native queue that could start without its headers", async () => {
    const inputUrl = "https://proxied.example/waiting";
    const nativeQueue = new Set([inputUrl]);
    mockGetActiveDownloads.mockResolvedValue([
      {
        ...running(-1, "waiting", "/documents/waiting.source-1.mp4"),
        url: inputUrl,
        state: "queued",
      },
    ]);
    mockCancelQueuedDownload.mockImplementation((url) =>
      nativeQueue.delete(url),
    );
    const startable: string[][] = [];

    const app = await relaunch(
      [lost("movie"), pending("waiting", "waiting.source-1.mp4", { inputUrl })],
      {
        enqueue: () => {
          startable.push([...nativeQueue]);
          return -1;
        },
      },
    );

    expect(startable).toEqual([[], []]);
    expect(app.enqueued).toEqual([
      { destination: "/documents/movie.source-1.mp4", headers: undefined },
      { destination: "/documents/waiting.source-1.mp4", headers: mockHeaders },
    ]);
  });

  // Native can start it between its list and the cancel, which then finds nothing in the queue.
  describe("when native starts a queued one before it is taken out of the queue", () => {
    const inputUrl = "https://proxied.example/waiting";
    const waiting = pending("waiting", "waiting.source-1.mp4", { inputUrl });
    const transfer = (taskId: number, state: string) => ({
      ...running(taskId, "waiting", "/documents/waiting.source-1.mp4"),
      url: inputUrl,
      state,
    });

    it("stops that transfer, which has no headers, and sends it once with them", async () => {
      mockGetActiveDownloads
        .mockResolvedValueOnce([transfer(-1, "queued")])
        .mockResolvedValue([transfer(4, "running")]);

      const app = await relaunch([waiting]);

      expect(mockCancelDownload.mock.calls).toEqual([[4]]);
      expect(app.enqueued).toEqual([
        {
          destination: "/documents/waiting.source-1.mp4",
          headers: mockHeaders,
        },
      ]);
      expect(app.record("waiting")).toMatchObject({ taskId: 9 });
    });

    it("leaves it for the next launch when native cannot say whether it did", async () => {
      mockGetActiveDownloads
        .mockResolvedValueOnce([transfer(-1, "queued")])
        .mockRejectedValue(new Error("no list"));

      const app = await relaunch([waiting]);

      expect(app.enqueued).toEqual([]);
      expect(app.record("waiting")).toMatchObject({ status: "queued" });
      expect(app.cards).toEqual([["waiting", "queued"]]);
    });
  });

  it("leaves alone a download started again while an earlier one was handed back", async () => {
    const again = pending("again", "again.source-1.mp4", {
      enqueuedAt: "2026-10-04T12:05:00.000Z",
    });

    const app = await relaunch([lost("movie"), lost("again")], {
      enqueue: (_destination, store) => {
        store.savePendingDownload(again);
        return 9;
      },
    });

    expect(app.enqueued.map(({ destination }) => destination)).toEqual([
      "/documents/movie.source-1.mp4",
    ]);
    expect(app.record("again")).toEqual(again);
  });

  // It has the same URL, which is all a cancel in the queue goes by.
  it("does not take a download started again while native answered out of the queue", async () => {
    const inputUrl = "https://proxied.example/movie";

    await relaunch([lost("movie", { inputUrl })], {
      list: (store) => {
        store.savePendingDownload(
          pending("movie", "movie.source-1.mp4", {
            inputUrl,
            enqueuedAt: "2026-10-04T12:05:00.000Z",
          }),
        );
        return [
          {
            ...running(-1, "movie", "/documents/movie.source-1.mp4"),
            state: "queued",
          },
        ];
      },
    });

    expect(mockCancelQueuedDownload).not.toHaveBeenCalled();
  });

  describe("when native cannot say what still runs", () => {
    beforeEach(() =>
      mockGetActiveDownloads.mockRejectedValue(new Error("no list")),
    );

    // iOS keeps a transfer going without the app, and without the list a live one looks lost.
    it("is shown, and left for the next launch", async () => {
      const app = await relaunch([
        lost("movie"),
        pending("waiting", "waiting.source-1.mp4"),
      ]);

      expect(app.enqueued).toEqual([]);
      expect(app.record("movie")).toMatchObject({
        status: "downloading",
        taskId: 3,
      });
      expect(app.record("waiting")).toMatchObject({ status: "queued" });
      expect(app.cards).toEqual([
        ["movie", "downloading"],
        ["waiting", "queued"],
      ]);
    });

    it("is still finished when its video is on disk", async () => {
      const app = await relaunch([lost("movie")], {
        files: ["movie.source-1.mp4"],
      });

      expect(app.finished).toEqual(["movie"]);
    });
  });

  it("waits for the next launch when its headers cannot be read, and the next one still goes", async () => {
    const app = await relaunch([
      lost("locked", { inputUrl: "https://locked.example/movie" }),
      lost("movie"),
    ]);

    expect(app.enqueued.map(({ destination }) => destination)).toEqual([
      "/documents/movie.source-1.mp4",
    ]);
    expect(app.record("locked")).toMatchObject({ taskId: 3 });
    expect(app.cards).toEqual([
      ["locked", "downloading"],
      ["movie", "downloading"],
    ]);
  });

  it("is not touched on TV, which has no downloads", async () => {
    const app = await relaunch([lost("movie")], { isTV: true });

    expect(app.enqueued).toEqual([]);
    expect(app.record("movie")).toMatchObject({ taskId: 3 });
  });
});
