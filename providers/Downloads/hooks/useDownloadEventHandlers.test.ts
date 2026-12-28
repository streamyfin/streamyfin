import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { renderHook } from "@testing-library/react-native";
import { toast } from "sonner-native";
import type {
  DownloadCompleteEvent,
  DownloadErrorEvent,
  DownloadProgressEvent,
  DownloadStartedEvent,
} from "@/modules";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";
import { transcodedMp4 } from "@/test-utils/mp4";

// The pending records and the downloads database are real, over the MMKV double: together they
// are what says whether a completed file belongs to anything.
const mockListeners: {
  started?: (event: DownloadStartedEvent) => void;
  progress?: (event: DownloadProgressEvent) => void;
  complete?: (event: DownloadCompleteEvent) => Promise<void>;
  error?: (event: DownloadErrorEvent) => Promise<void>;
} = {};
const mockCancelDownload = jest.fn();
const mockRejectLiveActivity = jest.fn();
jest.mock("@/modules", () => ({
  BackgroundDownloader: {
    rejectLiveActivity: (itemId: string) => mockRejectLiveActivity(itemId),
    cancelDownload: (taskId: number) => mockCancelDownload(taskId),
    addStartedListener: (listener: typeof mockListeners.started) => {
      mockListeners.started = listener;
      return { remove: () => {} };
    },
    addProgressListener: (listener: typeof mockListeners.progress) => {
      mockListeners.progress = listener;
      return { remove: () => {} };
    },
    addErrorListener: (listener: typeof mockListeners.error) => {
      mockListeners.error = listener;
      return { remove: () => {} };
    },
    addCompleteListener: (listener: typeof mockListeners.complete) => {
      mockListeners.complete = listener;
      return { remove: () => {} };
    },
  },
}));
// useDownloadOperations is here for its real cancel; the test starts nothing through it.
jest.mock("@/hooks/useImageStorage", () => ({
  __esModule: true,
  default: () => ({ saveImage: jest.fn() }),
}));
jest.mock("@/utils/download", () => ({
  __esModule: true,
  default: () => ({ saveSeriesPrimaryImage: jest.fn() }),
}));
const mockGetNotificationContent = jest.fn(() => ({ title: "", body: "" }));
const mockSendDownloadNotification = jest.fn(async () => true);
jest.mock("../notifications", () => ({
  getNotificationContent: (...args: unknown[]) =>
    mockGetNotificationContent(...(args as [])),
  sendDownloadNotification: () => mockSendDownloadNotification(),
}));
const mockToastError = jest.mocked(toast.error);
const mockToastDismiss = jest.mocked(toast.dismiss);

import {
  DOWNLOAD_FAILURE_TOAST_DURATION_MS,
  FAILED_DOWNLOAD_CARD_REMOVAL_DELAY_MS,
} from "@/constants/Downloads";
import { awaitStart } from "../cancelledTransfers";
import { clearAllDownloadedItems, getDownloadedItemById } from "../database";
import {
  finalizePendingDownload,
  getPendingDownload,
  type PendingDownload,
  savePendingDownload,
} from "../pendingDownloads";
import type { JobStatus } from "../types";
import { getDownloadToastId } from "../utils";
import { useDownloadEventHandlers } from "./useDownloadEventHandlers";
import { useDownloadOperations } from "./useDownloadOperations";

const VIDEO = `${DOCUMENTS}/show_s01e01.mp4`;
// One hour, in ticks: the runtime of every item below that carries one.
const HOUR = 36_000_000_000;

const item: BaseItemDto = {
  Id: "item-1",
  Name: "Neverland",
  Type: "Episode",
  SeriesName: "Show",
  ParentIndexNumber: 1,
  IndexNumber: 1,
};
const record: PendingDownload = {
  itemId: "item-1",
  status: "downloading",
  enqueuedAt: "2026-10-04T12:00:00.000Z",
  taskId: 7,
  inputUrl: "https://jellyfin.example/Items/item-1/Download",
  videoFileName: "show_s01e01.mp4",
  item,
  mediaSource: {},
  maxBitrate: { key: "Max", value: undefined },
  deviceId: "device",
};
const completed: DownloadCompleteEvent = {
  taskId: 7,
  // Native reports a plain path, not a file:// uri.
  filePath: "/documents/show_s01e01.mp4",
  url: record.inputUrl,
  itemId: "item-1",
};

const started: DownloadStartedEvent = {
  taskId: 7,
  url: record.inputUrl,
  itemId: "item-1",
};

/**
 * Mounts the hook and hands back the listener it registered. A hook that registers none fails
 * the test: every "nothing was deleted" assertion below would otherwise pass on its own.
 */
const listenerFor = async <K extends keyof typeof mockListeners>(
  name: K,
  removeProcess = jest.fn(),
) => {
  await renderHook(() =>
    useDownloadEventHandlers({
      processes: [],
      updateProcess: jest.fn(),
      removeProcess,
    }),
  );
  const listener = mockListeners[name];
  if (!listener) throw new Error(`the hook registered no ${name} listener`);
  return listener as NonNullable<(typeof mockListeners)[K]>;
};

const complete = async (event: DownloadCompleteEvent) =>
  (await listenerFor("complete"))(event);

const start = async (event: DownloadStartedEvent) =>
  (await listenerFor("started"))(event);

beforeEach(() => {
  mockListeners.started = undefined;
  mockListeners.progress = undefined;
  mockListeners.complete = undefined;
  mockCancelDownload.mockClear();
  clearMmkv();
  // The database caches what it parsed, so emptying the store alone would not reset it.
  clearAllDownloadedItems();
  fakeFiles.clear();
  jest.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe("a completed download with no pending record", () => {
  // The native cancel is asynchronous on iOS, so a transfer that finishes while it is on its way
  // is still moved into Documents and reported complete. The cancel has dropped the record and
  // cleaned up by then, which left the whole video on disk with nothing pointing at it.
  it("removes the video of a download that finished while it was being cancelled", async () => {
    fakeFiles.add(VIDEO);

    await complete(completed);

    expect(fakeFiles.remaining()).toEqual([]);
    expect(getDownloadedItemById("item-1")).toBeUndefined();
  });

  // useDownloadReconciliation finalizes a download it finds complete on disk, and the completion
  // event for it can still arrive afterwards. That file is a finished download, not a leftover.
  it("keeps a download that was finalized before its event arrived", async () => {
    fakeFiles.add(VIDEO);
    finalizePendingDownload(record, 1024);

    await complete(completed);

    expect(fakeFiles.deleted()).toEqual([]);
    expect(getDownloadedItemById("item-1")).toBeDefined();
  });

  // Music downloads go through the same native module without an item id, and AudioStorage
  // tracks them itself.
  it("leaves a download that is not a video download alone", async () => {
    fakeFiles.add(VIDEO);

    await complete({ ...completed, itemId: undefined });

    expect(fakeFiles.deleted()).toEqual([]);
  });
});

// The item was cancelled and started again, and the first transfer still finished: its event
// carries the item id the new record is filed under. Taken for the new download's completion,
// it finalized that download with the old file while its own transfer was still running.
describe("a completed download whose record waits on another task", () => {
  it("does not finalize the record of the new transfer", async () => {
    fakeFiles.add(VIDEO);
    savePendingDownload({ ...record, taskId: 8 });

    await complete(completed);

    expect(getPendingDownload("item-1")).toMatchObject({ taskId: 8 });
    expect(getDownloadedItemById("item-1")).toBeUndefined();
    // The new transfer replaces the file when it finishes.
    expect(fakeFiles.deleted()).toEqual([]);
  });

  // A record that was never told its task id (the started event went to a dead runtime) is
  // completed by whichever transfer reports for the item.
  it("finalizes a record that has no task id yet", async () => {
    fakeFiles.add(VIDEO);
    fakeFiles.setSize(VIDEO, 1024);
    savePendingDownload({ ...record, status: "queued", taskId: undefined });
    // The handler takes the card down on a timer, which would outlive the test.
    jest.useFakeTimers();

    await complete(completed);
    jest.runOnlyPendingTimers();
    jest.useRealTimers();

    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(getDownloadedItemById("item-1")).toBeDefined();
  });
});

// The same version again writes to the same file, and a record that waits in the queue has no task
// id: neither tells the two transfers apart. Taken for the new download's completion, the event
// finished it with the old bytes and removed the files of the copy it was going to replace.
describe("a completed download that was cancelled, then started again", () => {
  const FINISHED_COPY = `${DOCUMENTS}/item-2.source-9.mp4`;
  const CANCELLED_VIDEO = `${DOCUMENTS}/item-1.source-1.mp4`;
  const first: PendingDownload = {
    ...record,
    videoFileName: "item-1.source-1.mp4",
    item: { ...item, SeriesId: "series-1" },
  };
  const again: PendingDownload = {
    ...first,
    status: "queued",
    enqueuedAt: "2026-10-04T12:00:01.000Z",
    taskId: undefined,
  };
  const lateFrom = (taskId: number): DownloadCompleteEvent => ({
    ...completed,
    taskId,
    filePath: "/documents/item-1.source-1.mp4",
  });

  /** The same episode in another library, downloaded before. */
  const addFinishedCopy = () => {
    fakeFiles.add(FINISHED_COPY);
    finalizePendingDownload(
      {
        ...first,
        itemId: "item-2",
        videoFileName: "item-2.source-9.mp4",
        item: { ...first.item, Id: "item-2" },
      },
      1024,
    );
  };

  const expectStillWaiting = () => {
    expect(getPendingDownload("item-1")).toEqual(again);
    expect(getDownloadedItemById("item-1")).toBeUndefined();
    expect(getDownloadedItemById("item-2")).toBeDefined();
    expect(fakeFiles.remaining()).toContain(FINISHED_COPY);
  };

  // Each test has a task id of its own: a cancelled one stays cancelled for the whole session.
  it("leaves the new one waiting when the user cancelled the first", async () => {
    addFinishedCopy();
    savePendingDownload({ ...first, taskId: 21 });
    const { result } = await renderHook(() =>
      useDownloadOperations({
        processes: [],
        setProcesses: jest.fn(),
        removeProcess: jest.fn(),
        api: undefined,
      }),
    );
    await result.current.cancelDownload("item-1");
    expect(mockCancelDownload).toHaveBeenCalledWith(21);

    fakeFiles.add(CANCELLED_VIDEO);
    savePendingDownload(again);
    await complete(lateFrom(21));

    expectStillWaiting();
  });

  it("leaves the new one waiting when the first was cancelled as it started", async () => {
    addFinishedCopy();
    await start({ ...started, taskId: 22 });
    expect(mockCancelDownload).toHaveBeenCalledWith(22);

    fakeFiles.add(CANCELLED_VIDEO);
    savePendingDownload(again);
    await complete(lateFrom(22));

    expectStillWaiting();
  });

  it("still finishes the new one with its own transfer", async () => {
    addFinishedCopy();
    await start({ ...started, taskId: 23 });
    fakeFiles.add(CANCELLED_VIDEO);
    savePendingDownload(again);
    await complete(lateFrom(23));
    fakeFiles.setSize(CANCELLED_VIDEO, 1024);
    jest.useFakeTimers();

    await complete(lateFrom(24));
    jest.runOnlyPendingTimers();
    jest.useRealTimers();

    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(getDownloadedItemById("item-1")).toBeDefined();
    expect(fakeFiles.remaining()).toEqual([CANCELLED_VIDEO]);
  });
});

// Another version of the item has a file of its own. A queued record has no task id to tell the
// two transfers apart, so the first one's completion finished the second, whose video was not there.
describe("a completed download of another version than the record's", () => {
  const OTHER_VERSION = `${DOCUMENTS}/item-1.source-1.mp4`;
  const late: DownloadCompleteEvent = {
    ...completed,
    filePath: "/documents/item-1.source-1.mp4",
  };
  const queued: PendingDownload = {
    ...record,
    status: "queued",
    taskId: undefined,
    videoFileName: "item-1.source-2.mp4",
    item: { ...item, SeriesId: "series-1" },
  };

  it("leaves the queued record waiting and removes the leftover", async () => {
    fakeFiles.add(OTHER_VERSION);
    savePendingDownload(queued);

    await complete(late);

    expect(getPendingDownload("item-1")).toEqual(queued);
    expect(getDownloadedItemById("item-1")).toBeUndefined();
    expect(fakeFiles.remaining()).toEqual([]);
  });

  it("keeps the finished copy the queued one is going to replace", async () => {
    fakeFiles.add(VIDEO, OTHER_VERSION);
    finalizePendingDownload(
      { ...record, itemId: "item-2", item: { ...queued.item, Id: "item-2" } },
      1024,
    );
    savePendingDownload(queued);

    await complete(late);

    expect(getDownloadedItemById("item-2")).toBeDefined();
    expect(fakeFiles.remaining()).toEqual([VIDEO]);
  });

  it("keeps its own file while a finished download is on it", async () => {
    fakeFiles.add(OTHER_VERSION);
    finalizePendingDownload(
      { ...queued, videoFileName: "item-1.source-1.mp4" },
      1024,
    );
    savePendingDownload(queued);

    await complete(late);

    expect(getPendingDownload("item-1")).toEqual(queued);
    expect(getDownloadedItemById("item-1")?.videoFileName).toBe(
      "item-1.source-1.mp4",
    );
    expect(fakeFiles.deleted()).toEqual([]);
  });

  it("keeps its own file while another queued download is going to write it", async () => {
    fakeFiles.add(OTHER_VERSION);
    savePendingDownload(queued);
    savePendingDownload({
      ...queued,
      itemId: "item-2",
      videoFileName: "item-1.source-1.mp4",
    });

    await complete(late);

    expect(getPendingDownload("item-1")).toEqual(queued);
    expect(fakeFiles.deleted()).toEqual([]);
  });

  // An update can move the app's container on iOS, and the name was made from the title then.
  it("does not mistake an older name in an older container for one", async () => {
    fakeFiles.add(VIDEO);
    savePendingDownload({ ...record, taskId: undefined });
    jest.useFakeTimers();

    await complete({
      ...completed,
      filePath: "/old-container/Documents/show_s01e01.mp4",
    });
    jest.runOnlyPendingTimers();
    jest.useRealTimers();

    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(getDownloadedItemById("item-1")?.videoFileName).toBe(
      "show_s01e01.mp4",
    );
  });
});

describe("a download that starts", () => {
  // A cancel of a queued download only has the queue to try. When native had just taken the
  // download out of it, the cancel found nothing, the record went, and the transfer ran to the
  // end with no card.
  it("is cancelled when its record is already gone", async () => {
    // An id of its own: a cancelled one stays cancelled for the whole session.
    await start({ ...started, taskId: 25 });

    expect(mockCancelDownload).toHaveBeenCalledWith(25);
  });

  it("gets its task id when its record is there", async () => {
    savePendingDownload({ ...record, status: "queued", taskId: undefined });

    await start(started);

    expect(mockCancelDownload).not.toHaveBeenCalled();
    expect(getPendingDownload("item-1")).toMatchObject({
      status: "downloading",
      taskId: 7,
    });
  });

  // Its start can still be on its way when it is cancelled and the item handed to native again.
  // Taken for the new download's, it showed it as running and aimed its cancel at the old task.
  it("does not mark a new download as running when it was cancelled", async () => {
    await start({ ...started, taskId: 29 });
    expect(mockCancelDownload).toHaveBeenCalledWith(29);
    const again = { ...record, status: "queued", taskId: undefined } as const;
    savePendingDownload(again);

    await start({ ...started, taskId: 29 });

    expect(getPendingDownload("item-1")).toEqual(again);
  });

  // Music downloads go through the same native module without an item id.
  it("is left alone when it is not a video download", async () => {
    await start({ ...started, itemId: undefined });

    expect(mockCancelDownload).not.toHaveBeenCalled();
  });
});

// A failed download only told the user it failed: the reason ("HTTP error: 500") was in the logs
// alone, and the card went away three seconds later.
describe("a download that fails", () => {
  beforeEach(() => {
    // The hook removes the card three seconds after a failure, on a timer the
    // spec must not leave running: a pending one keeps the Jest worker alive.
    jest.useFakeTimers();
    clearMmkv();
    fakeFiles.clear();
    mockGetNotificationContent.mockClear();
    mockSendDownloadNotification.mockClear();
    mockToastError.mockClear();
    mockToastDismiss.mockClear();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  const failed = (error: string): DownloadErrorEvent => ({
    taskId: 7,
    itemId: "item-1",
    error,
  });

  it("removes the failed download card after its delay", async () => {
    savePendingDownload(record);
    const removeProcess = jest.fn();
    const error = await listenerFor("error", removeProcess);

    await error(failed("HTTP error: 404"));
    expect(removeProcess).not.toHaveBeenCalled();
    jest.advanceTimersByTime(FAILED_DOWNLOAD_CARD_REMOVAL_DELAY_MS - 1);
    expect(removeProcess).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(removeProcess).toHaveBeenCalledTimes(1);
    expect(removeProcess).toHaveBeenCalledWith("item-1");
  });

  // Its card can be dismissed and the item started again before the delay is over. The timer
  // then took down the card of the new download, which went on with nothing on screen.
  it.each<[string, () => Promise<void>]>([
    [
      "native reported",
      async () => mockListeners.error?.(failed("HTTP error: 404")),
    ],
    [
      "found in the finished file",
      async () => {
        fakeFiles.add(VIDEO);
        fakeFiles.setSize(VIDEO, 0);
        await mockListeners.complete?.(completed);
      },
    ],
  ])(
    "leaves the card of a new start alone after a failure %s",
    async (_, fail) => {
      savePendingDownload(record);
      const removeProcess = jest.fn();
      const updateProcess = jest.fn();
      const card = (status: JobStatus["status"]): JobStatus => ({
        ...record,
        id: record.itemId,
        progress: 0,
        status,
        timestamp: new Date(),
      });
      const { rerender } = await renderHook(
        ({ processes }: { processes: JobStatus[] }) =>
          useDownloadEventHandlers({ processes, updateProcess, removeProcess }),
        { initialProps: { processes: [card("downloading")] } },
      );

      await fail();
      expect(updateProcess).toHaveBeenCalledWith("item-1", { status: "error" });
      await rerender({ processes: [] });
      // Failed again already, so that its status alone does not tell it from the first one.
      await rerender({ processes: [card("error")] });
      jest.advanceTimersByTime(FAILED_DOWNLOAD_CARD_REMOVAL_DELAY_MS);

      expect(removeProcess).not.toHaveBeenCalled();
    },
  );

  // At launch, the reconciliation puts the card back and a refusal can come in before the screen
  // has drawn it. The card then stayed for good, spinning.
  it.each<[string, JobStatus["status"], number]>([
    ["takes down the card of the failure", "error", 1],
    ["leaves the card of a new start alone", "queued", 0],
  ])(
    "%s when no card was drawn yet as it failed",
    async (_, status, removals) => {
      savePendingDownload(record);
      const removeProcess = jest.fn();
      const updateProcess = jest.fn();
      const initialProps: { processes: JobStatus[] } = { processes: [] };
      const { rerender } = await renderHook(
        ({ processes }: { processes: JobStatus[] }) =>
          useDownloadEventHandlers({ processes, updateProcess, removeProcess }),
        { initialProps },
      );

      await mockListeners.error?.(failed("HTTP error: 401"));
      await rerender({
        processes: [
          {
            ...record,
            id: record.itemId,
            progress: 0,
            status,
            timestamp: new Date(),
          },
        ],
      });
      jest.advanceTimersByTime(FAILED_DOWNLOAD_CARD_REMOVAL_DELAY_MS);

      expect(removeProcess).toHaveBeenCalledTimes(removals);
    },
  );

  // The item was cancelled and started again before the first transfer's error came in. Taken for
  // the new download's, it removed its record and its files, and said it had failed.
  it.each<[string, number, Partial<PendingDownload>]>([
    ["waits in the queue", 26, { status: "queued", taskId: undefined }],
    ["runs as another task", 27, { taskId: 28 }],
  ])(
    "leaves the new download alone when it %s and the cancelled one reports an error",
    async (_, cancelledTaskId, restarted) => {
      await start({ ...started, taskId: cancelledTaskId });
      expect(mockCancelDownload).toHaveBeenCalledWith(cancelledTaskId);
      const again = { ...record, ...restarted };
      savePendingDownload(again);
      fakeFiles.add(VIDEO);
      const error = await listenerFor("error");

      await error({ ...failed("HTTP error: 500"), taskId: cancelledTaskId });

      expect(getPendingDownload("item-1")).toEqual(again);
      expect(fakeFiles.deleted()).toEqual([]);
      expect(mockSendDownloadNotification).not.toHaveBeenCalled();
    },
  );

  // Replaced without a cancel this session knows of, as after a relaunch.
  it("leaves the record alone when another task than its own reports an error", async () => {
    savePendingDownload({ ...record, taskId: 8 });
    const error = await listenerFor("error");

    await error(failed("HTTP error: 500"));

    expect(getPendingDownload("item-1")).toMatchObject({ taskId: 8 });
    expect(mockSendDownloadNotification).not.toHaveBeenCalled();
  });

  describe("when its record has no task id yet", () => {
    const waiting = { ...record, status: "queued", taskId: undefined } as const;

    beforeEach(() => {
      savePendingDownload(waiting);
      fakeFiles.add(VIDEO);
    });

    // iOS can report the transfer of the previous session once the download was handed back. It
    // removed the record, and the new transfer was then cancelled as it started.
    it("is left alone after it was handed back, until its new transfer starts", async () => {
      awaitStart("item-1");
      const error = await listenerFor("error");

      await error({ ...failed("HTTP error: 500"), taskId: 30 });

      expect(getPendingDownload("item-1")).toEqual(waiting);
      expect(fakeFiles.deleted()).toEqual([]);
      expect(mockSendDownloadNotification).not.toHaveBeenCalled();

      await start({ ...started, taskId: 31 });
      await error({ ...failed("HTTP error: 500"), taskId: 31 });

      expect(getPendingDownload("item-1")).toBeUndefined();
      expect(mockSendDownloadNotification).toHaveBeenCalledTimes(1);
    });

    // iOS starts the next one of its queue at launch, before the app listens: its start is missed.
    it("fails when native had started it by itself", async () => {
      const error = await listenerFor("error");

      await error({ ...failed("HTTP error: 403"), taskId: 32 });

      expect(getPendingDownload("item-1")).toBeUndefined();
      expect(mockSendDownloadNotification).toHaveBeenCalledTimes(1);
    });
  });

  // A completion can arrive before reconciliation has put the card back.
  it("leaves the card of a new start alone when the failed one had none", async () => {
    savePendingDownload(record);
    const removeProcess = jest.fn();
    const { rerender } = await renderHook(
      ({ processes }: { processes: JobStatus[] }) =>
        useDownloadEventHandlers({
          processes,
          updateProcess: jest.fn(),
          removeProcess,
        }),
      { initialProps: { processes: [] as JobStatus[] } },
    );

    await mockListeners.error?.(failed("HTTP error: 404"));
    await rerender({
      processes: [
        {
          ...record,
          id: record.itemId,
          progress: 0,
          status: "downloading",
          timestamp: new Date(),
        },
      ],
    });
    jest.advanceTimersByTime(FAILED_DOWNLOAD_CARD_REMOVAL_DELAY_MS);

    expect(removeProcess).not.toHaveBeenCalled();
  });

  it("tells the user the server could not convert it", async () => {
    savePendingDownload({
      ...record,
      mediaSource: { TranscodingUrl: "/videos/item-1/master.m3u8" },
    });
    const error = await listenerFor("error");

    await error(failed("HTTP error: 500 Internal Server Error"));

    expect(mockGetNotificationContent).toHaveBeenCalledWith(
      item,
      expect.any(Function),
      { kind: "conversion" },
    );
  });

  it("tells the user the server refused an original file, with the status", async () => {
    savePendingDownload(record);
    const error = await listenerFor("error");

    await error(failed("HTTP error: 404"));

    expect(mockGetNotificationContent).toHaveBeenCalledWith(
      item,
      expect.any(Function),
      { kind: "refused", status: 404 },
    );
  });

  it("leaves telling the user to the notification when it is shown", async () => {
    savePendingDownload(record);
    const error = await listenerFor("error");

    await error(failed("HTTP error: 404"));

    expect(mockSendDownloadNotification).toHaveBeenCalled();
    expect(mockToastError).not.toHaveBeenCalled();
    // Still on screen under the notification, the toast that said it started is no longer true.
    expect(mockToastDismiss).toHaveBeenCalledWith(getDownloadToastId("item-1"));
  });

  // A user who did not allow notifications was told nothing at all: the scheduling was refused
  // ("Source is not authorized") and the card went away.
  it("says it in the app when the notification cannot be shown", async () => {
    mockGetNotificationContent.mockReturnValueOnce({
      title: "Download failed",
      body: "The server could not convert Neverland.",
    });
    mockSendDownloadNotification.mockResolvedValueOnce(false);
    savePendingDownload(record);
    const error = await listenerFor("error");

    await error(failed("HTTP error: 404"));

    // In place of the toast that said it started, long enough to read.
    expect(mockToastError).toHaveBeenCalledWith("Download failed", {
      id: getDownloadToastId("item-1"),
      description: "The server could not convert Neverland.",
      duration: DOWNLOAD_FAILURE_TOAST_DURATION_MS,
    });
  });
});

describe("a completed download that is not all there", () => {
  // A transcode of an hour-long item at 2 Mb/s: its size estimate is 990 MB,
  // but an estimate is a cap, never a completeness check.
  const transcoded = (): PendingDownload => ({
    ...record,
    item: { ...item, RunTimeTicks: HOUR },
    mediaSource: {
      Size: 10_000_000_000,
      Bitrate: 15_000_000,
      TranscodingUrl: "/videos/item-1/stream.mp4",
    },
    maxBitrate: { key: "2 Mb/s", value: 2_000_000 },
  });

  // A length-less stream cut after its header (the server stalled, or the
  // stream was superseded) still reports completion to native, with only
  // part of the media on disk. Finalizing it records an unplayable file as
  // downloaded; it must fail, be deleted and be reported instead.
  describe("a direct download of 2 KB, for a source of 100 MB", () => {
    const finish = async (progress?: Partial<DownloadProgressEvent>) => {
      savePendingDownload({ ...record, mediaSource: { Size: 100_000_000 } });
      fakeFiles.add(VIDEO);
      fakeFiles.setSize(VIDEO, 2048);
      // The handler takes the card down on a timer, which would outlive the test.
      jest.useFakeTimers();
      const listener = await listenerFor("complete");
      if (progress) {
        mockListeners.progress?.({
          taskId: 7,
          itemId: "item-1",
          bytesWritten: 2048,
          totalBytes: -1,
          progress: 0,
          ...progress,
        });
      }
      await listener(completed);
      jest.runOnlyPendingTimers();
      jest.useRealTimers();
    };

    it("fails when the response had no length", async () => {
      await finish({ totalBytes: -1 });

      expect(getDownloadedItemById("item-1")).toBeUndefined();
      expect(getPendingDownload("item-1")).toBeUndefined();
      expect(fakeFiles.remaining()).toEqual([]);
      // Native had already announced it as downloaded.
      expect(mockRejectLiveActivity).toHaveBeenCalledWith("item-1");
      // The started toast is replaced by the failure the notification carries.
      expect(mockToastDismiss).toHaveBeenCalledWith(
        getDownloadToastId("item-1"),
      );
    });

    // The source was replaced by a small file since the last library scan: the HTTP stack
    // already checked the length, and the scanned size is the one that is wrong.
    it("is kept when the response had a length", async () => {
      await finish({ totalBytes: 2048, progress: 1 });

      expect(getDownloadedItemById("item-1")).toBeDefined();
      expect(fakeFiles.remaining()).toEqual([VIDEO]);
    });

    // The last events of a transfer that was cancelled and started again.
    it("is not judged on the response of another transfer", async () => {
      await finish({ taskId: 6, totalBytes: -1 });

      expect(getDownloadedItemById("item-1")).toBeDefined();
    });
  });

  // The cut file goes, and nothing of what was already downloaded.
  it.each([
    ["the same episode from another library", "item-2"],
    ["another version of the item", "item-1"],
  ])("keeps the finished download of %s", async (_label, finishedId) => {
    const FINISHED = `${DOCUMENTS}/${finishedId}.source-9.mp4`;
    const CUT = `${DOCUMENTS}/item-1.source-1.mp4`;
    const episode = { ...item, SeriesId: "series-1" };
    fakeFiles.add(FINISHED, CUT);
    fakeFiles.setSize(CUT, 2048);
    finalizePendingDownload(
      {
        ...record,
        itemId: finishedId,
        videoFileName: `${finishedId}.source-9.mp4`,
        item: { ...episode, Id: finishedId },
      },
      1024,
    );
    savePendingDownload({
      ...record,
      videoFileName: "item-1.source-1.mp4",
      item: episode,
      mediaSource: { Size: 100_000_000 },
      hasContentLength: false,
    });
    jest.useFakeTimers();

    await complete({
      ...completed,
      filePath: "/documents/item-1.source-1.mp4",
    });
    jest.runOnlyPendingTimers();
    jest.useRealTimers();

    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(getDownloadedItemById(finishedId)?.videoFileName).toBe(
      `${finishedId}.source-9.mp4`,
    );
    expect(fakeFiles.remaining()).toEqual([FINISHED]);
  });

  // A transcode has no Content-Length and its estimate is a cap: the file's
  // own fragment timeline is what says how far the encode got.
  it("fails a transcode whose media timeline ends far short of the runtime", async () => {
    savePendingDownload(transcoded());
    fakeFiles.add(VIDEO);
    fakeFiles.setContent(VIDEO, transcodedMp4({ mediaSeconds: 3 }));
    jest.useFakeTimers();

    await complete(completed);
    jest.runOnlyPendingTimers();
    jest.useRealTimers();

    expect(getDownloadedItemById("item-1")).toBeUndefined();
    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(fakeFiles.remaining()).toEqual([]);
    expect(mockGetNotificationContent).toHaveBeenCalledWith(
      expect.objectContaining({ Id: "item-1" }),
      expect.any(Function),
      { kind: "conversion" },
    );
    expect(mockRejectLiveActivity).toHaveBeenCalledWith("item-1");
  });

  // A CRF encode of simple content lands far below its cap - here a fraction
  // of a percent of it. Only the timeline can tell that from an early end,
  // and it says the media is complete, so the file must be finalized.
  it("finalizes a complete transcode far below its estimate", async () => {
    savePendingDownload(transcoded());
    fakeFiles.add(VIDEO);
    fakeFiles.setContent(VIDEO, transcodedMp4({ mediaSeconds: 3600 }));
    jest.useFakeTimers();

    await complete(completed);
    jest.runOnlyPendingTimers();
    jest.useRealTimers();

    expect(getDownloadedItemById("item-1")).toBeDefined();
    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(fakeFiles.remaining()).toEqual([VIDEO]);
    expect(mockToastError).not.toHaveBeenCalled();
    expect(mockRejectLiveActivity).not.toHaveBeenCalled();
  });

  // The second event has to find the record gone, not report the download again.
  it("settles a download once when two completion events overlap", async () => {
    savePendingDownload(transcoded());
    fakeFiles.add(VIDEO);
    fakeFiles.setContent(VIDEO, transcodedMp4({ mediaSeconds: 3600 }));
    jest.useFakeTimers();

    const listener = await listenerFor("complete");
    await Promise.all([listener(completed), listener(completed)]);
    jest.runOnlyPendingTimers();
    jest.useRealTimers();

    expect(mockSendDownloadNotification).toHaveBeenCalledTimes(1);
    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(getDownloadedItemById("item-1")).toBeDefined();
    expect(fakeFiles.remaining()).toEqual([VIDEO]);
  });

  // A file whose media cannot be read (another container, a damaged header)
  // is kept: doubt is not evidence of an early end.
  it("keeps a transcode whose media cannot be read", async () => {
    savePendingDownload(transcoded());
    fakeFiles.add(VIDEO);
    fakeFiles.setSize(VIDEO, 20_000_000);
    jest.useFakeTimers();

    await complete(completed);
    jest.runOnlyPendingTimers();
    jest.useRealTimers();

    expect(getDownloadedItemById("item-1")).toBeDefined();
    expect(fakeFiles.remaining()).toEqual([VIDEO]);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  // The item carries no RunTimeTicks, so there is no runtime for the media
  // timeline to be compared with: the download stands rather than being
  // guessed away.
  it("keeps a transcode without runtime", async () => {
    savePendingDownload({
      ...record,
      item: { ...item, RunTimeTicks: undefined },
      mediaSource: {
        Size: 100_000_000,
        Bitrate: 15_000_000,
        TranscodingUrl: "/videos/item-1/stream.mp4",
      },
      maxBitrate: { key: "2 Mb/s", value: 2_000_000 },
    });
    fakeFiles.add(VIDEO);
    fakeFiles.setSize(VIDEO, 20_000_000);
    // The handler takes the card down on a timer, which would outlive the test.
    jest.useFakeTimers();

    await complete(completed);
    jest.runOnlyPendingTimers();
    jest.useRealTimers();

    expect(getDownloadedItemById("item-1")).toBeDefined();
    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(fakeFiles.remaining()).toEqual([VIDEO]);
    expect(mockToastError).not.toHaveBeenCalled();
  });
});
