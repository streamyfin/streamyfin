import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { DOWNLOAD_SPEED_MIN_ELAPSED_MS } from "@/constants/Downloads";
import {
  DISK_AVAILABLE,
  DISK_TOTAL,
  DOCUMENTS,
  fakeFiles,
} from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";

// The pending records are real, over the MMKV double: they are what cancel reads its files from.
const mockDownloader = {
  enqueueDownload: jest.fn(),
  cancelDownload: jest.fn(),
  cancelQueuedDownload: jest.fn(),
  pauseDownload: jest.fn(),
  resumeDownload: jest.fn(),
  cancelPausedDownload: jest.fn(),
};
jest.mock("@/modules", () => ({
  get BackgroundDownloader() {
    return mockDownloader;
  },
}));
const mockDownloadAdditionalAssets = jest.fn();
jest.mock("../additionalDownloads", () => ({
  downloadAdditionalAssets: (...args: unknown[]) =>
    mockDownloadAdditionalAssets(...args),
}));
const mockBuildDownloadActivityMetadata = jest.fn();
jest.mock("../liveActivity", () => ({
  buildDownloadActivityMetadata: () => mockBuildDownloadActivityMetadata(),
}));
jest.mock("@/hooks/useImageStorage", () => ({
  __esModule: true,
  default: () => ({ saveImage: jest.fn() }),
}));
jest.mock("@/utils/download", () => ({
  __esModule: true,
  default: () => ({ saveSeriesPrimaryImage: jest.fn() }),
}));
jest.mock("@/utils/customHeaders", () =>
  jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
);

import { toast } from "sonner-native";
import {
  getPendingDownload,
  removePendingDownload,
  savePendingDownload,
  updatePendingDownload,
} from "../pendingDownloads";
import { forgetProgress, rememberProgress } from "../progressCache";
import type { JobStatus } from "../types";
import { getDownloadToastId } from "../utils";
import { useDownloadOperations } from "./useDownloadOperations";
import {
  addSpeedDataPoint,
  calculateSmoothedETA,
  calculateSpeed,
  getSpeedDataDebug,
  resetAllSpeedData,
} from "./useDownloadSpeedCalculator";

const SUBTITLE = `${DOCUMENTS}/show_s01e01_subtitle_2.subrip`;
const TRICKPLAY = `${DOCUMENTS}/show_s01e01_trickplay`;
const SIDECARS = [SUBTITLE, TRICKPLAY, `${TRICKPLAY}/0.jpg`];

const item: BaseItemDto = {
  Id: "item-1",
  Name: "Neverland",
  Type: "Episode",
  SeriesName: "Show",
  ParentIndexNumber: 1,
  IndexNumber: 1,
};
const mediaSource: MediaSourceInfo = {
  MediaStreams: [
    {
      Type: "Subtitle",
      DeliveryMethod: "External",
      Index: 2,
      Codec: "subrip",
      DeliveryUrl: SUBTITLE,
    },
  ],
};
const url = "https://jellyfin.example/Items/item-1/Download";
const maxBitrate = { key: "Max", value: undefined };

const renderOperations = async () => {
  let processes: JobStatus[] = [];
  const removeProcess = jest.fn((id: string) => {
    processes = processes.filter((p) => p.id !== id);
  });
  const setProcesses = jest.fn(
    (updater: (prev: JobStatus[]) => JobStatus[]) => {
      processes = updater(processes);
    },
  );
  const { result } = await renderHook(() =>
    useDownloadOperations({
      processes: [],
      setProcesses,
      removeProcess,
      api: { basePath: "https://jellyfin.example" },
      authHeader: "token",
    }),
  );
  return {
    operations: result.current,
    removeProcess,
    setProcesses,
    getProcesses: () => processes,
  };
};

/** A step of the start that stays pending until the test lets it through. */
const hold = <T>() => {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

/** What downloadAdditionalAssets does before the video is handed to native. */
const writeSidecars = () => {
  fakeFiles.add(...SIDECARS);
  return {
    updatedMediaSource: mediaSource,
    trickPlayData: { path: `${TRICKPLAY}/`, size: 1 },
  };
};

beforeEach(() => {
  forgetProgress("item-1");
  clearMmkv();
  fakeFiles.clear();
  resetAllSpeedData();
  jest.clearAllMocks();
  mockDownloader.enqueueDownload.mockResolvedValue(7);
  mockBuildDownloadActivityMetadata.mockResolvedValue(undefined);
  mockDownloadAdditionalAssets.mockImplementation(async () => writeSidecars());
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe("cancelDownload", () => {
  // Cancelling only stopped the transfer and dropped the record: the subtitles and trickplay
  // sheets written before the video was enqueued stayed in Documents.
  it("removes the files the download had already written", async () => {
    const { operations, removeProcess } = await renderOperations();
    await act(() =>
      operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
    );
    expect(fakeFiles.remaining()).toEqual(SIDECARS);

    await act(() => operations.cancelDownload("item-1"));

    expect(mockDownloader.cancelDownload).toHaveBeenCalledWith(7);
    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(removeProcess).toHaveBeenCalledWith("item-1");
    expect(fakeFiles.remaining()).toEqual([]);
  });

  // A download that already finished has no pending record. Its card lingers for a moment, and
  // cancelling it then must not take the finished download's files.
  it("deletes nothing when there is no pending record", async () => {
    fakeFiles.add(...SIDECARS);
    const { operations } = await renderOperations();

    await act(() => operations.cancelDownload("item-1"));

    expect(fakeFiles.deleted()).toEqual([]);
  });

  // Cancelling left speed samples and the smoothed ETA cached for the item, so a
  // restart either logged a spurious bytes-decreased warning or blended with the
  // cancelled transfer.
  it("clears cached speed samples and smoothed ETA for the cancelled item", async () => {
    const MB = 1024 * 1024;
    const totalBytes = 200 * MB;
    const elapsedSec = DOWNLOAD_SPEED_MIN_ELAPSED_MS / 1000;
    let now = 1_700_000_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);

    const { operations } = await renderOperations();
    await act(() =>
      operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
    );

    const firstBytes = 10 * MB * elapsedSec;
    addSpeedDataPoint("item-1", 0);
    now += DOWNLOAD_SPEED_MIN_ELAPSED_MS;
    addSpeedDataPoint("item-1", firstBytes);

    expect(calculateSpeed("item-1")).toBeCloseTo(10 * MB, 2);
    expect(calculateSmoothedETA("item-1", firstBytes, totalBytes)).toBeCloseTo(
      (totalBytes - firstBytes) / (10 * MB),
      2,
    );

    await act(() => operations.cancelDownload("item-1"));

    expect(calculateSpeed("item-1")).toBeUndefined();
    expect(getSpeedDataDebug("item-1")).toBeUndefined();

    // A fresh transfer starting afterwards at 8 MB/s stays within the EMA reset
    // ratio of the cancelled transfer, so any retained EMA would blend with the
    // old estimate instead of matching the new transfer's raw ETA.
    const nextBytes = 8 * MB * elapsedSec;
    now += 500;
    addSpeedDataPoint("item-1", 0);
    now += DOWNLOAD_SPEED_MIN_ELAPSED_MS;
    addSpeedDataPoint("item-1", nextBytes);

    expect(calculateSpeed("item-1")).toBeCloseTo(8 * MB, 2);
    expect(calculateSmoothedETA("item-1", nextBytes, totalBytes)).toBeCloseTo(
      (totalBytes - nextBytes) / (8 * MB),
      2,
    );
    expect(console.warn).not.toHaveBeenCalled();
  });

  // The card, and its cancel button, is on screen before the pending record is saved: staging
  // the Live Activity poster sits in between. A cancel in that window found no record, so it
  // cancelled nothing, and the start then saved the record and enqueued a download that ran
  // with no card.
  describe("while the download is still being prepared", () => {
    it("enqueues nothing and removes what the start had written", async () => {
      const staging = hold<undefined>();
      mockBuildDownloadActivityMetadata.mockReturnValue(staging.promise);
      const { operations, setProcesses } = await renderOperations();

      const started = operations.startBackgroundDownload(
        url,
        item,
        mediaSource,
        maxBitrate,
      );
      await waitFor(() => expect(setProcesses).toHaveBeenCalled());
      await act(() => operations.cancelDownload("item-1"));
      staging.release(undefined);
      await act(() => started);

      expect(mockDownloader.enqueueDownload).not.toHaveBeenCalled();
      expect(getPendingDownload("item-1")).toBeUndefined();
      expect(fakeFiles.remaining()).toEqual([]);
      expect(toast.success).not.toHaveBeenCalled();
    });

    // Native has the download by the time enqueueDownload resolves, but the record carries no
    // task id until then, so the cancel could only try the queue.
    it("stops a download native started while it was being cancelled", async () => {
      const enqueue = hold<number>();
      mockDownloader.enqueueDownload.mockReturnValue(enqueue.promise);
      const { operations } = await renderOperations();

      const started = operations.startBackgroundDownload(
        url,
        item,
        mediaSource,
        maxBitrate,
      );
      await waitFor(() =>
        expect(mockDownloader.enqueueDownload).toHaveBeenCalled(),
      );
      await act(() => operations.cancelDownload("item-1"));
      expect(mockDownloader.cancelDownload).not.toHaveBeenCalled();
      enqueue.release(7);
      await act(() => started);

      expect(mockDownloader.cancelDownload).toHaveBeenCalledWith(7);
      expect(getPendingDownload("item-1")).toBeUndefined();
      expect(fakeFiles.remaining()).toEqual([]);
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("takes a download native queued while it was being cancelled back out", async () => {
      const enqueue = hold<number>();
      mockDownloader.enqueueDownload.mockReturnValue(enqueue.promise);
      const { operations } = await renderOperations();

      const started = operations.startBackgroundDownload(
        url,
        item,
        mediaSource,
        maxBitrate,
      );
      await waitFor(() =>
        expect(mockDownloader.enqueueDownload).toHaveBeenCalled(),
      );
      await act(() => operations.cancelDownload("item-1"));
      mockDownloader.cancelQueuedDownload.mockClear();
      // -1 is what native answers when the download waits behind another one.
      enqueue.release(-1);
      await act(() => started);

      expect(mockDownloader.cancelQueuedDownload).toHaveBeenCalledWith(url);
      expect(getPendingDownload("item-1")).toBeUndefined();
    });

    // The cancelled start only notices once its staging step returns. Its cleanup used to run
    // then, and took the subtitles and trickplay sheets a new start of the item had reused.
    it("leaves the files of a new start of the item alone", async () => {
      const cancelledStaging = hold<undefined>();
      const nextStaging = hold<undefined>();
      mockBuildDownloadActivityMetadata
        .mockReturnValueOnce(cancelledStaging.promise)
        .mockReturnValueOnce(nextStaging.promise);
      const { operations, setProcesses } = await renderOperations();

      const cancelled = operations.startBackgroundDownload(
        url,
        item,
        mediaSource,
        maxBitrate,
      );
      await waitFor(() => expect(setProcesses).toHaveBeenCalledTimes(1));
      await act(() => operations.cancelDownload("item-1"));
      expect(fakeFiles.remaining()).toEqual([]);

      const next = operations.startBackgroundDownload(
        url,
        item,
        mediaSource,
        maxBitrate,
      );
      await waitFor(() => expect(setProcesses).toHaveBeenCalledTimes(2));
      cancelledStaging.release(undefined);
      await act(() => cancelled);
      nextStaging.release(undefined);
      await act(() => next);

      expect(mockDownloader.enqueueDownload).toHaveBeenCalledTimes(1);
      expect(getPendingDownload("item-1")).toMatchObject({ taskId: 7 });
      expect(fakeFiles.remaining()).toEqual(SIDECARS);
    });

    // The user cancelled and was told so. A start that fails after that is not a failed start.
    it("does not report a failure when native refuses the cancelled download", async () => {
      let refuse!: (error: Error) => void;
      mockDownloader.enqueueDownload.mockReturnValue(
        new Promise<number>((_resolve, reject) => {
          refuse = reject;
        }),
      );
      const { operations } = await renderOperations();

      const started = operations.startBackgroundDownload(
        url,
        item,
        mediaSource,
        maxBitrate,
      );
      await waitFor(() =>
        expect(mockDownloader.enqueueDownload).toHaveBeenCalled(),
      );
      await act(() => operations.cancelDownload("item-1"));
      refuse(new Error("no session"));

      await expect(act(() => started)).resolves.not.toThrow();
      expect(toast.error).not.toHaveBeenCalled();
      expect(fakeFiles.remaining()).toEqual([]);
    });

    it("does not hold the cancel against the next download of the item", async () => {
      const staging = hold<undefined>();
      mockBuildDownloadActivityMetadata.mockReturnValueOnce(staging.promise);
      const { operations, setProcesses } = await renderOperations();
      const started = operations.startBackgroundDownload(
        url,
        item,
        mediaSource,
        maxBitrate,
      );
      await waitFor(() => expect(setProcesses).toHaveBeenCalled());
      await act(() => operations.cancelDownload("item-1"));
      staging.release(undefined);
      await act(() => started);

      await act(() =>
        operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
      );

      expect(mockDownloader.enqueueDownload).toHaveBeenCalledTimes(1);
      expect(getPendingDownload("item-1")).toMatchObject({ taskId: 7 });
      expect(fakeFiles.remaining()).toEqual(SIDECARS);
    });
  });
});

describe("startBackgroundDownload", () => {
  const start = async () => {
    const { operations } = await renderOperations();
    let failure: unknown;
    await act(async () => {
      try {
        await operations.startBackgroundDownload(
          url,
          item,
          mediaSource,
          maxBitrate,
        );
      } catch (error) {
        failure = error;
      }
    });
    return failure;
  };

  // A release build's console goes to logcat, where a log copied into an issue would hand out the
  // session's token with the download URL.
  it("logs the download URL without its ApiKey", async () => {
    const { operations } = await renderOperations();

    await act(async () => {
      await operations.startBackgroundDownload(
        "/Items/item-1/Download?ApiKey=SECRET_TOKEN",
        item,
        mediaSource,
        maxBitrate,
      );
    });

    const logged = jest.mocked(console.log).mock.calls.flat().join(" ");
    expect(logged).toContain("https://jellyfin.example/Items/item-1/Download");
    expect(logged).not.toContain("SECRET_TOKEN");
  });

  it("removes what it wrote when native refuses the download", async () => {
    mockDownloader.enqueueDownload.mockRejectedValue(new Error("no session"));

    expect(await start()).toEqual(new Error("no session"));

    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(fakeFiles.remaining()).toEqual([]);
  });

  // The pending record is only saved once every sidecar is in place, so a failure before that
  // has no record to say what was written.
  it("removes what it wrote when it fails before the record is saved", async () => {
    mockDownloadAdditionalAssets.mockImplementation(async () => {
      writeSidecars();
      throw new Error("disk full");
    });

    expect(await start()).toEqual(new Error("disk full"));

    expect(mockDownloader.enqueueDownload).not.toHaveBeenCalled();
    expect(fakeFiles.remaining()).toEqual([]);
  });

  // Until its assets are written a start has neither a card nor a pending record, so a second
  // start of the item got through. A cancel then only reached one of the two, and the other
  // enqueued a download that ran with no card.
  it("refuses a second start of an item that is still being prepared", async () => {
    const assets = hold<ReturnType<typeof writeSidecars>>();
    mockDownloadAdditionalAssets.mockReturnValueOnce(assets.promise);
    const { operations, getProcesses } = await renderOperations();

    const first = operations.startBackgroundDownload(
      url,
      item,
      mediaSource,
      maxBitrate,
    );
    await waitFor(() =>
      expect(mockDownloadAdditionalAssets).toHaveBeenCalled(),
    );
    await act(() =>
      operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
    );
    expect(toast.info).toHaveBeenCalledWith(
      "home.downloads.toasts.item_already_downloading",
    );

    assets.release(writeSidecars());
    await act(() => first);

    expect(mockDownloadAdditionalAssets).toHaveBeenCalledTimes(1);
    expect(getProcesses()).toHaveLength(1);
    expect(mockDownloader.enqueueDownload).toHaveBeenCalledTimes(1);
  });

  // For item types other than Movie and Episode the video is named after the Jellyfin item id,
  // which the server chooses: a separator in it used to put the video outside Documents.
  it("hands native a path directly in Documents for an item whose id has a separator", async () => {
    const hostile: BaseItemDto = { Id: "../escape", Type: "Video" };
    const { operations } = await renderOperations();

    await act(() =>
      operations.startBackgroundDownload(url, hostile, mediaSource, {
        key: "Max",
        value: undefined,
      }),
    );

    expect(mockDownloader.enqueueDownload.mock.calls[0][1]).toBe(
      "/documents/___escape.mp4",
    );
    expect(getPendingDownload("../escape")?.videoFileName).toBe(
      "___escape.mp4",
    );
  });

  // A download that fails right away put its failure under the toast that said it started, and
  // the two overlapped: the failure takes that toast's place, by its id.
  // Native can report a failure before enqueueDownload's answer comes back: the error handler
  // then removed the record and put the reason under the item's toast id, which a "started"
  // toast would take over.
  it("does not say a download started once it has failed", async () => {
    mockDownloader.enqueueDownload.mockImplementationOnce(async () => {
      removePendingDownload("item-1");
      return 7;
    });
    const { operations } = await renderOperations();

    await act(() =>
      operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
    );

    expect(toast.success).not.toHaveBeenCalled();
  });

  it("names the toast that says the download started after the item", async () => {
    const { operations } = await renderOperations();

    await act(() =>
      operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
    );

    expect(toast.success).toHaveBeenCalledWith(
      "home.downloads.toasts.download_started_for_item",
      { id: getDownloadToastId("item-1") },
    );
  });

  it("leaves a download of the same item that is already in flight alone", async () => {
    fakeFiles.add(...SIDECARS);
    savePendingDownload({
      itemId: "item-1",
      status: "downloading",
      enqueuedAt: "2026-10-04T12:00:00.000Z",
      inputUrl: url,
      videoFileName: "show_s01e01.mp4",
      item,
      mediaSource,
      maxBitrate: { key: "Max", value: undefined },
      deviceId: "device-1",
    });

    expect(await start()).toBeUndefined();

    expect(mockDownloadAdditionalAssets).not.toHaveBeenCalled();
    expect(fakeFiles.deleted()).toEqual([]);
  });

  // A download queued behind an active one used to start as "downloading", so it looked stalled
  // after waiting 15 seconds for the earlier transfer to finish.
  it("keeps a natively queued download in the queued state without a startTime", async () => {
    mockDownloader.enqueueDownload.mockResolvedValue(-1);
    const { operations, getProcesses } = await renderOperations();

    await act(() =>
      operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
    );

    expect(getProcesses()).toHaveLength(1);
    expect(getProcesses()[0]).toMatchObject({
      id: "item-1",
      status: "queued",
    });
    expect(getProcesses()[0].startTime).toBeUndefined();
    expect(getPendingDownload("item-1")?.status).toBe("queued");
  });

  it("transitions a download from queued to downloading once native starts it", async () => {
    const enqueue = hold<number>();
    mockDownloader.enqueueDownload.mockReturnValue(enqueue.promise);
    const { operations, getProcesses } = await renderOperations();

    const started = operations.startBackgroundDownload(
      url,
      item,
      mediaSource,
      maxBitrate,
    );
    await waitFor(() =>
      expect(mockDownloader.enqueueDownload).toHaveBeenCalled(),
    );
    expect(getProcesses()).toHaveLength(1);
    expect(getProcesses()[0]).toMatchObject({
      id: "item-1",
      status: "queued",
    });
    expect(getProcesses()[0].startTime).toBeUndefined();

    enqueue.release(7);
    await act(() => started);

    expect(getProcesses()).toHaveLength(1);
    expect(getProcesses()[0]).toMatchObject({
      id: "item-1",
      status: "downloading",
      startTime: expect.any(Date),
    });
  });

  it("keeps the startTime set by onDownloadStarted when it fires before enqueueDownload resolves", async () => {
    const enqueue = hold<number>();
    mockDownloader.enqueueDownload.mockReturnValue(enqueue.promise);
    const { operations, setProcesses, getProcesses } = await renderOperations();

    const started = operations.startBackgroundDownload(
      url,
      item,
      mediaSource,
      maxBitrate,
    );
    await waitFor(() =>
      expect(mockDownloader.enqueueDownload).toHaveBeenCalled(),
    );

    const startedAt = new Date("2026-10-04T12:00:00.000Z");
    setProcesses((prev) =>
      prev.map((p) =>
        p.id === "item-1"
          ? { ...p, status: "downloading", startTime: startedAt }
          : p,
      ),
    );

    enqueue.release(7);
    await act(() => started);

    expect(getProcesses()).toHaveLength(1);
    expect(getProcesses()[0]).toMatchObject({
      id: "item-1",
      status: "downloading",
      startTime: startedAt,
    });
  });
});

describe("appSizeUsage", () => {
  // Storage settings draw their bar from this: the volume downloads are
  // written to, and how much of it the app's downloads take.
  it("reports the size and free space of the volume downloads go to", async () => {
    const { operations } = await renderOperations();

    expect(await operations.appSizeUsage()).toEqual({
      total: DISK_TOTAL,
      remaining: DISK_AVAILABLE,
      appSize: 0,
    });
  });

  // Android stages a transfer in `<name>.part`: the bytes a paused download
  // holds are real disk usage and used to be invisible to the storage bar.
  it("counts the staged bytes of an unfinished download", async () => {
    const { operations } = await renderOperations();
    await act(() =>
      operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
    );
    const videoFileName = getPendingDownload("item-1")?.videoFileName;
    fakeFiles.add(`${DOCUMENTS}/${videoFileName}.part`);
    fakeFiles.setSize(`${DOCUMENTS}/${videoFileName}.part`, 2048);
    const { result } = await renderHook(() =>
      useDownloadOperations({
        processes: [{ id: "item-1", status: "paused", item } as JobStatus],
        setProcesses: jest.fn(),
        removeProcess: jest.fn(),
        api: { basePath: "https://jellyfin.example" },
        authHeader: "token",
      }),
    );

    expect((await result.current.appSizeUsage()).appSize).toBe(2048);
  });
});

describe("pauseDownload and resumeDownload", () => {
  const renderWithProcess = async () => {
    const setProcesses = jest.fn();
    const process = {
      id: "item-1",
      status: "downloading",
      progress: 42,
      bytesDownloaded: 420,
    } as JobStatus;
    const { result } = await renderHook(() =>
      useDownloadOperations({
        processes: [process],
        setProcesses,
        removeProcess: jest.fn(),
        api: { basePath: "https://jellyfin.example" },
        authHeader: "token",
      }),
    );
    // What the hook's setProcesses updates did to the card.
    const card = () =>
      setProcesses.mock.calls.reduce(
        (list: JobStatus[], [update]) => update(list),
        [process],
      )[0];
    return { operations: result.current, card };
  };

  const startDownloading = async () => {
    const { operations } = await renderOperations();
    await act(() =>
      operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
    );
    expect(getPendingDownload("item-1")?.taskId).toBe(7);
  };

  beforeEach(() => {
    mockDownloader.pauseDownload.mockResolvedValue("kept");
    mockDownloader.resumeDownload.mockResolvedValue(9);
  });

  it("pauses the running task and keeps where it got to", async () => {
    await startDownloading();
    const { operations, card } = await renderWithProcess();

    await act(() => operations.pauseDownload("item-1"));

    expect(mockDownloader.pauseDownload).toHaveBeenCalledWith(7);
    const record = getPendingDownload("item-1");
    expect(record?.status).toBe("paused");
    expect(record?.taskId).toBeUndefined();
    expect(record?.progress).toBe(42);
    expect(card()).toMatchObject({ status: "paused", progress: 42 });
    expect(toast.info).toHaveBeenCalledWith(
      "home.downloads.toasts.download_paused",
    );
    // Its files stay: resuming needs them.
    expect(fakeFiles.remaining()).toEqual(SIDECARS);
  });

  // The card's size line must survive a pause taken before any progress event: the pause
  // patch used to clear it, since it fell back only to the in-flight process.
  it("keeps the total size the record already knew", async () => {
    await startDownloading();
    updatePendingDownload("item-1", { estimatedTotalSizeBytes: 1234 });
    const { operations } = await renderWithProcess();

    await act(() => operations.pauseDownload("item-1"));

    expect(getPendingDownload("item-1")?.estimatedTotalSizeBytes).toBe(1234);
  });

  // A transcode is streamed as the server makes it, so nothing of it can be kept. Showing the
  // old percentage would promise a resume that starts again from zero.
  it("says so when a pause cannot keep the download's progress", async () => {
    mockDownloader.pauseDownload.mockResolvedValue("discarded");
    await startDownloading();
    const { operations, card } = await renderWithProcess();

    await act(() => operations.pauseDownload("item-1"));

    expect(getPendingDownload("item-1")?.progress).toBe(0);
    expect(card()).toMatchObject({ status: "paused", progress: 0 });
    expect(toast.info).toHaveBeenCalledWith(
      "home.downloads.toasts.download_paused_will_restart",
    );
  });

  it("leaves the download running when native had nothing to pause", async () => {
    mockDownloader.pauseDownload.mockResolvedValue("failed");
    await startDownloading();
    const { operations, card } = await renderWithProcess();

    await act(() => operations.pauseDownload("item-1"));

    expect(getPendingDownload("item-1")?.status).toBe("downloading");
    expect(card().status).toBe("downloading");
    expect(toast.error).toHaveBeenCalledWith(
      "home.downloads.toasts.could_not_pause_download",
    );
  });

  // The transfer finished while native was pausing it: the completion handler has finalized it
  // and told the user, so the pause says nothing.
  it("stays quiet when the download ended while it was being paused", async () => {
    mockDownloader.pauseDownload.mockImplementation(async () => {
      removePendingDownload("item-1");
      return "failed";
    });
    await startDownloading();
    const { operations } = await renderWithProcess();

    await act(() => operations.pauseDownload("item-1"));

    expect(toast.error).not.toHaveBeenCalled();
    expect(getPendingDownload("item-1")).toBeUndefined();
  });

  it("resumes with what the download was started with", async () => {
    await startDownloading();
    const { operations, card } = await renderWithProcess();
    await act(() => operations.pauseDownload("item-1"));

    await act(() => operations.resumeDownload("item-1"));

    const [itemId, resumeUrl, destinationPath] =
      mockDownloader.resumeDownload.mock.calls[0];
    expect([itemId, resumeUrl]).toEqual(["item-1", url]);
    expect(destinationPath).toBe(
      mockDownloader.enqueueDownload.mock.calls[0][1],
    );
    expect(getPendingDownload("item-1")).toMatchObject({
      status: "downloading",
      taskId: 9,
    });
    expect(card().status).toBe("downloading");
    expect(toast.info).toHaveBeenCalledWith(
      "home.downloads.toasts.download_resumed",
    );
  });

  it("stays paused when native cannot resume", async () => {
    mockDownloader.resumeDownload.mockRejectedValue(new Error("no session"));
    await startDownloading();
    const { operations } = await renderWithProcess();
    await act(() => operations.pauseDownload("item-1"));

    await act(() => operations.resumeDownload("item-1"));

    expect(getPendingDownload("item-1")?.status).toBe("paused");
    expect(toast.error).toHaveBeenCalledWith(
      "home.downloads.toasts.could_not_resume_download",
    );
  });

  // A paused download has no task to cancel; native holds its saved bytes and the queue behind it.
  it("cancels a paused download through native's paused list", async () => {
    await startDownloading();
    const { operations } = await renderWithProcess();
    await act(() => operations.pauseDownload("item-1"));

    await act(() => operations.cancelDownload("item-1"));

    expect(mockDownloader.cancelPausedDownload).toHaveBeenCalledWith(
      "item-1",
      mockDownloader.enqueueDownload.mock.calls[0][1],
    );
    expect(mockDownloader.cancelDownload).not.toHaveBeenCalled();
    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(fakeFiles.remaining()).toEqual([]);
  });

  // Native removes the pause before anything that can throw, so a rejection during its cleanup
  // is logged, not surfaced: the cancel the user was told about stands.
  it("keeps the cancel when native rejects while dropping the pause", async () => {
    await startDownloading();
    const { operations } = await renderWithProcess();
    await act(() => operations.pauseDownload("item-1"));
    mockDownloader.cancelPausedDownload.mockRejectedValue(
      new Error("cleanup failed"),
    );

    await act(() => operations.cancelDownload("item-1"));

    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(toast.info).toHaveBeenCalledWith(
      "home.downloads.toasts.download_cancelled",
    );
  });
});

describe("a second tap while native is still answering", () => {
  // The record stays paused until native answers, so a second tap used to pass the same check
  // and start a second transfer to the same file.
  it("resumes once", async () => {
    mockDownloader.pauseDownload.mockResolvedValue("kept");
    const { operations } = await renderOperations();
    await act(() =>
      operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
    );
    await act(() => operations.pauseDownload("item-1"));
    const resume = hold<number>();
    mockDownloader.resumeDownload.mockReturnValue(resume.promise);

    const first = operations.resumeDownload("item-1");
    await act(() => operations.resumeDownload("item-1"));
    resume.release(9);
    await act(() => first);

    expect(mockDownloader.resumeDownload).toHaveBeenCalledTimes(1);
    expect(getPendingDownload("item-1")).toMatchObject({
      status: "downloading",
      taskId: 9,
    });
  });
});

// Native refuses a resume the user cancelled while it waited; the cancel already said so.
it("stays quiet when a resume fails because the download was cancelled meanwhile", async () => {
  mockDownloader.pauseDownload.mockResolvedValue("kept");
  const { operations } = await renderOperations();
  await act(() =>
    operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
  );
  await act(() => operations.pauseDownload("item-1"));
  let refuse!: (error: Error) => void;
  mockDownloader.resumeDownload.mockReturnValue(
    new Promise<number>((_, reject) => {
      refuse = reject;
    }),
  );

  const resuming = operations.resumeDownload("item-1");
  await act(() => operations.cancelDownload("item-1"));
  await act(async () => {
    refuse(new Error("cancelled while resuming"));
    await resuming;
  });

  expect(toast.error).not.toHaveBeenCalled();
});

// Cancelled and started again while native was resuming the first attempt: its rejection is
// about a download that no longer exists, and must not toast (or log) against the new one.
it("stays quiet when a resume fails after the download was restarted meanwhile", async () => {
  mockDownloader.pauseDownload.mockResolvedValue("kept");
  const { operations } = await renderOperations();
  await act(() =>
    operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
  );
  await act(() => operations.pauseDownload("item-1"));
  const first = getPendingDownload("item-1");
  let refuse!: (error: Error) => void;
  mockDownloader.resumeDownload.mockReturnValue(
    new Promise<number>((_, reject) => {
      refuse = reject;
    }),
  );

  const resuming = operations.resumeDownload("item-1");
  await act(() => operations.cancelDownload("item-1"));
  savePendingDownload({
    ...(first as NonNullable<typeof first>),
    enqueuedAt: "2026-11-18T12:00:00.000Z",
    status: "paused",
    taskId: undefined,
  });
  (toast.error as jest.Mock).mockClear();
  await act(async () => {
    refuse(new Error("cancelled while resuming"));
    await resuming;
  });

  expect(toast.error).not.toHaveBeenCalled();
  expect(getPendingDownload("item-1")).toMatchObject({
    enqueuedAt: "2026-11-18T12:00:00.000Z",
    status: "paused",
  });
});

// Resumed while still offline: native starts the transfer, loses the connection at once and
// pauses it again before it has answered the resume. The resume must not then mark it running.
it("stays paused when the resumed transfer loses its connection before native answers", async () => {
  mockDownloader.pauseDownload.mockResolvedValue("kept");
  const { operations } = await renderOperations();
  await act(() =>
    operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
  );
  await act(() => operations.pauseDownload("item-1"));
  mockDownloader.resumeDownload.mockImplementation(async () => {
    // What the paused handler writes when native reports the lost connection.
    updatePendingDownload("item-1", {
      status: "paused",
      taskId: undefined,
      interruptedTaskId: 9,
    });
    return 9;
  });

  await act(() => operations.resumeDownload("item-1"));

  expect(mockDownloader.resumeDownload).toHaveBeenCalledTimes(1);
  expect(getPendingDownload("item-1")).toMatchObject({
    status: "paused",
    interruptedTaskId: 9,
  });
  expect(toast.info).not.toHaveBeenCalledWith(
    "home.downloads.toasts.download_resumed",
  );
});

// Android numbers its tasks from 1 in every process, so the task an earlier attempt lost its
// connection on can share its id with this attempt's. That old marker silenced a resume that
// worked.
it("confirms a resume whose task id matches an earlier attempt's interruption", async () => {
  mockDownloader.pauseDownload.mockResolvedValue("kept");
  const { operations } = await renderOperations();
  await act(() =>
    operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
  );
  await act(() => operations.pauseDownload("item-1"));
  updatePendingDownload("item-1", { interruptedTaskId: 9 });
  mockDownloader.resumeDownload.mockResolvedValue(9);

  await act(() => operations.resumeDownload("item-1"));

  expect(getPendingDownload("item-1")).toMatchObject({
    status: "downloading",
    taskId: 9,
  });
  expect(toast.info).toHaveBeenCalledWith(
    "home.downloads.toasts.download_resumed",
  );
});

describe("an answer from native that lands late", () => {
  // Progress kept arriving while native paused: the pause saved the percentage the card showed
  // when it was tapped, behind what had been downloaded.
  it("saves the progress from the moment native paused", async () => {
    const { operations } = await renderOperations();
    await act(() =>
      operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
    );
    rememberProgress("item-1", {
      taskId: 7,
      progress: 42,
      bytesDownloaded: 420,
    });
    mockDownloader.pauseDownload.mockImplementation(async () => {
      rememberProgress("item-1", {
        taskId: 7,
        progress: 45,
        bytesDownloaded: 450,
      });
      return "kept";
    });

    await act(() => operations.pauseDownload("item-1"));

    expect(getPendingDownload("item-1")).toMatchObject({
      status: "paused",
      progress: 45,
      bytesDownloaded: 450,
    });
  });

  // Cancelled and started again while native paused the first transfer: the late answer marked
  // the new download paused, with its task id gone, so nothing could stop its transfer.
  it("leaves a download started again meanwhile alone", async () => {
    const { operations } = await renderOperations();
    await act(() =>
      operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
    );
    const first = getPendingDownload("item-1");
    mockDownloader.pauseDownload.mockImplementation(async () => {
      removePendingDownload("item-1");
      savePendingDownload({
        ...(first as NonNullable<typeof first>),
        enqueuedAt: "2026-11-18T12:00:00.000Z",
        status: "downloading",
        taskId: 11,
      });
      return "kept";
    });

    await act(() => operations.pauseDownload("item-1"));

    expect(getPendingDownload("item-1")).toMatchObject({
      status: "downloading",
      taskId: 11,
    });
    expect(toast.info).not.toHaveBeenCalledWith(
      "home.downloads.toasts.download_paused",
    );
  });
});
