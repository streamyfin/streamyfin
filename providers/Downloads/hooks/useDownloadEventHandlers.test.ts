import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { renderHook } from "@testing-library/react-native";
import { toast } from "sonner-native";
import type {
  DownloadCompleteEvent,
  DownloadErrorEvent,
  DownloadPausedEvent,
  DownloadProgressEvent,
  DownloadStartedEvent,
} from "@/modules";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";

// The pending records and the downloads database are real, over the MMKV double: together they
// are what says whether a completed file belongs to anything.
const mockListeners: {
  started?: (event: DownloadStartedEvent) => void;
  complete?: (event: DownloadCompleteEvent) => Promise<void>;
  error?: (event: DownloadErrorEvent) => Promise<void>;
  paused?: (event: DownloadPausedEvent) => void;
  progress?: (event: DownloadProgressEvent) => void;
} = {};
const mockCancelDownload = jest.fn();
jest.mock("@/modules", () => ({
  BackgroundDownloader: {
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
    addPausedListener: (listener: typeof mockListeners.paused) => {
      mockListeners.paused = listener;
      return { remove: () => {} };
    },
  },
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
import { clearAllDownloadedItems, getDownloadedItemById } from "../database";
import {
  finalizePendingDownload,
  getPendingDownload,
  type PendingDownload,
  savePendingDownload,
} from "../pendingDownloads";
import { forgetProgress } from "../progressCache";
import type { JobStatus } from "../types";
import { getDownloadToastId } from "../utils";
import { useDownloadEventHandlers } from "./useDownloadEventHandlers";

const VIDEO = `${DOCUMENTS}/show_s01e01.mp4`;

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
 * Mounts the hook and hands back the listener it registered, plus a rerender so a test can
 * change the card list while the hook stays mounted. A hook that registers none fails the
 * test: every "nothing was deleted" assertion below would otherwise pass on its own.
 */
const listenerFor = async <K extends keyof typeof mockListeners>(
  name: K,
  removeProcess = jest.fn(),
  { processes = [] as JobStatus[], updateProcess = jest.fn() } = {},
) => {
  const { rerender } = await renderHook(
    ({ processes }: { processes: JobStatus[] }) =>
      useDownloadEventHandlers({
        processes,
        updateProcess,
        removeProcess,
      }),
    { initialProps: { processes } },
  );
  const listener = mockListeners[name];
  if (!listener) throw new Error(`the hook registered no ${name} listener`);
  return {
    listener: listener as NonNullable<(typeof mockListeners)[K]>,
    rerender: (next: JobStatus[]) => rerender({ processes: next }),
  };
};

const complete = async (event: DownloadCompleteEvent) =>
  (await listenerFor("complete")).listener(event);

const start = async (event: DownloadStartedEvent) =>
  (await listenerFor("started")).listener(event);

beforeEach(() => {
  forgetProgress("item-1");
  mockListeners.started = undefined;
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

describe("a download that starts", () => {
  // A cancel of a queued download only has the queue to try. When native had just taken the
  // download out of it, the cancel found nothing, the record went, and the transfer ran to the
  // end with no card.
  it("is cancelled when its record is already gone", async () => {
    await start(started);

    expect(mockCancelDownload).toHaveBeenCalledWith(7);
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

  // iOS restarts a resumed transfer under a new task id when its saved resume data no longer
  // matches. The card still shows the old task's progress; the started event of the replacement
  // must reset it rather than leave a percentage the new file does not have.
  it("resets the progress of a transfer that restarted under a new task", async () => {
    savePendingDownload({
      ...record,
      status: "downloading",
      taskId: 6,
      progress: 60,
      bytesDownloaded: 600,
    });
    const updateProcess = jest.fn();
    const { listener: onStarted } = await listenerFor("started", jest.fn(), {
      updateProcess,
    });

    onStarted({ ...started, taskId: 7 });

    expect(getPendingDownload("item-1")).toMatchObject({
      status: "downloading",
      taskId: 7,
      progress: 0,
      bytesDownloaded: 0,
    });
    expect(updateProcess).toHaveBeenCalledWith(
      "item-1",
      expect.objectContaining({ progress: 0, bytesDownloaded: 0 }),
    );
  });

  // A resume of a paused download continues the bytes it kept: the started event must not drop
  // the card's progress back to zero.
  it("keeps a paused download's progress when its resume starts", async () => {
    savePendingDownload({
      ...record,
      status: "paused",
      taskId: undefined,
      progress: 40,
      bytesDownloaded: 400,
    });

    await start(started);

    expect(getPendingDownload("item-1")).toMatchObject({
      status: "downloading",
      progress: 40,
      bytesDownloaded: 400,
    });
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
    // The card is in the status the timer removes it from: an error card with no replacement.
    const { listener: error } = await listenerFor("error", removeProcess, {
      processes: [{ id: "item-1", status: "error" } as JobStatus],
    });

    await error(failed("HTTP error: 404"));
    expect(removeProcess).not.toHaveBeenCalled();
    jest.advanceTimersByTime(FAILED_DOWNLOAD_CARD_REMOVAL_DELAY_MS - 1);
    expect(removeProcess).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(removeProcess).toHaveBeenCalledTimes(1);
    expect(removeProcess).toHaveBeenCalledWith("item-1");
  });

  // The delayed removal runs seconds later against a shared item id: a download restarted
  // meanwhile must not lose its card (and its pause/cancel controls) to the old attempt's timer.
  // The card is in error when the timer is scheduled -- it would be removed -- and in
  // downloading when it fires: only a live read of the current list can tell, not the list
  // captured at scheduling time.
  it("leaves a download restarted meanwhile its card alone", async () => {
    savePendingDownload(record);
    const removeProcess = jest.fn();
    const { listener: error, rerender } = await listenerFor(
      "error",
      removeProcess,
      {
        processes: [{ id: "item-1", status: "error" } as JobStatus],
      },
    );

    await error(failed("HTTP error: 404"));
    await rerender([{ id: "item-1", status: "downloading" } as JobStatus]);
    jest.advanceTimersByTime(FAILED_DOWNLOAD_CARD_REMOVAL_DELAY_MS);

    expect(removeProcess).not.toHaveBeenCalled();
  });

  it("tells the user the server could not convert it", async () => {
    savePendingDownload({
      ...record,
      mediaSource: { TranscodingUrl: "/videos/item-1/master.m3u8" },
    });
    const { listener: error } = await listenerFor("error");

    await error(failed("HTTP error: 500 Internal Server Error"));

    expect(mockGetNotificationContent).toHaveBeenCalledWith(
      item,
      expect.any(Function),
      { kind: "conversion" },
    );
  });

  it("tells the user the server refused an original file, with the status", async () => {
    savePendingDownload(record);
    const { listener: error } = await listenerFor("error");

    await error(failed("HTTP error: 404"));

    expect(mockGetNotificationContent).toHaveBeenCalledWith(
      item,
      expect.any(Function),
      { kind: "refused", status: 404 },
    );
  });

  it("leaves telling the user to the notification when it is shown", async () => {
    savePendingDownload(record);
    const { listener: error } = await listenerFor("error");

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
    const { listener: error } = await listenerFor("error");

    await error(failed("HTTP error: 404"));

    // In place of the toast that said it started, long enough to read.
    expect(mockToastError).toHaveBeenCalledWith("Download failed", {
      id: getDownloadToastId("item-1"),
      description: "The server could not convert Neverland.",
      duration: DOWNLOAD_FAILURE_TOAST_DURATION_MS,
    });
  });
});

describe("a download that loses its connection", () => {
  const paused: DownloadPausedEvent = {
    taskId: 7,
    itemId: "item-1",
    reason: "connection",
    kept: true,
  };

  // The error path deleted the partial file, so leaving Wi-Fi mid-download, or resuming before
  // the connection was back, threw away what had been downloaded.
  // The progress comes from the last progress event, which may not have rendered yet.
  const lastProgress: DownloadProgressEvent = {
    taskId: 7,
    itemId: "item-1",
    bytesWritten: 400,
    totalBytes: 1000,
    progress: 0.4,
  };

  it("becomes a paused download that keeps its progress and files", async () => {
    savePendingDownload(record);
    fakeFiles.add(`${VIDEO}.part`, `${VIDEO}.part.validator`);
    const updateProcess = jest.fn();
    const { listener: onPaused } = await listenerFor("paused", jest.fn(), {
      updateProcess,
    });
    mockListeners.progress?.(lastProgress);

    onPaused(paused);

    expect(getPendingDownload("item-1")).toMatchObject({
      status: "paused",
      progress: 40,
      bytesDownloaded: 400,
      interruptedTaskId: 7,
    });
    expect(getPendingDownload("item-1")?.taskId).toBeUndefined();
    expect(updateProcess).toHaveBeenCalledWith(
      "item-1",
      expect.objectContaining({ status: "paused" }),
    );
    expect(toast.info).toHaveBeenCalledWith(
      "home.downloads.toasts.download_paused_connection_lost",
      { id: getDownloadToastId("item-1") },
    );
    expect(fakeFiles.deleted()).toEqual([]);
  });

  // iOS could not write the resume data: resuming starts over, so the card must not keep 40%.
  it("says it starts over when its bytes could not be kept", async () => {
    savePendingDownload(record);
    const { listener: onPaused } = await listenerFor("paused");
    mockListeners.progress?.(lastProgress);

    onPaused({ ...paused, kept: false });

    expect(getPendingDownload("item-1")).toMatchObject({
      status: "paused",
      progress: 0,
      bytesDownloaded: 0,
    });
    expect(toast.info).toHaveBeenCalledWith(
      "home.downloads.toasts.download_paused_connection_lost_restart",
      { id: getDownloadToastId("item-1") },
    );
  });

  // iOS handed a restored task back instead of retrying it without its headers: the toast
  // must say to resume, not that the connection is back or that it will restart on its own.
  it("offers a fresh resume when saved progress no longer matched", async () => {
    savePendingDownload(record);
    const { listener: onPaused } = await listenerFor("paused");

    onPaused({ ...paused, reason: "stale", kept: false });

    expect(getPendingDownload("item-1")).toMatchObject({
      status: "paused",
      progress: 0,
    });
    expect(toast.info).toHaveBeenCalledWith(
      "home.downloads.toasts.download_paused_stale",
      { id: getDownloadToastId("item-1") },
    );
  });

  // Task 7's 40% was thrown away (paused without its bytes) and task 9 resumed from zero. Task
  // 9 lost its connection before its first progress event, and the pause brought 40% back.
  it("uses only progress from the task that lost its connection", async () => {
    savePendingDownload({
      ...record,
      taskId: 9,
      progress: 0,
      bytesDownloaded: 0,
    });
    const { listener: onPaused } = await listenerFor("paused");
    mockListeners.progress?.(lastProgress);

    onPaused({ ...paused, taskId: 9 });

    expect(getPendingDownload("item-1")).toMatchObject({
      status: "paused",
      progress: 0,
      bytesDownloaded: 0,
    });
  });

  it("is ignored when the record waits on another transfer", async () => {
    savePendingDownload({ ...record, taskId: 8 });
    const { listener: onPaused } = await listenerFor("paused");

    onPaused(paused);

    expect(getPendingDownload("item-1")?.status).toBe("downloading");
    expect(toast.info).not.toHaveBeenCalled();
  });
});

describe("a completed download far smaller than expected", () => {
  // A length-less stream cut after its header (the server stalled, or the
  // stream was superseded) still reports completion to native, with only
  // the container header on disk. Finalizing it records an unplayable file
  // as downloaded; it must fail and be deleted instead.
  it("fails the download and deletes the truncated file instead of finalizing it", async () => {
    savePendingDownload({
      ...record,
      mediaSource: { Size: 100_000_000 },
    });
    fakeFiles.add(VIDEO);
    fakeFiles.setSize(VIDEO, 2048);

    await complete(completed);

    expect(getDownloadedItemById("item-1")).toBeUndefined();
    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(fakeFiles.remaining()).toEqual([]);
  });
});
