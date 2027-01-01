import type { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import {
  DOWNLOAD_RECORD_KEY_PREFIX,
  DOWNLOAD_SPEED_MIN_ELAPSED_MS,
  DOWNLOAD_VIDEO_CARRIED_KEY,
  DOWNLOAD_VIDEO_SETTLED_KEY,
  LEGACY_DOWNLOADS_KEY,
} from "@/constants/Downloads";
import { setJellyfinHeaders } from "@/test-utils/customHeaders";
import { given } from "@/test-utils/downloadDoor";
import { addDownloadedItem } from "@/test-utils/downloadedItems";
import {
  addFinished,
  findOnItsWay,
  forgetOnItsWay,
  putOnItsWay,
} from "@/test-utils/downloadsOnTheirWay";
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
  forgetPausedDownload: jest.fn(),
  getActiveDownloads: async () => [],
};
const mockStreamUrl = jest.fn();
jest.mock("@/utils/jellyfin/media/getStreamUrl", () => ({
  getDownloadStreamUrl: () => mockStreamUrl(),
}));
jest.mock("@/modules/background-downloader", () => ({
  __esModule: true,
  managedDownload: (options: unknown) => options,
  get default() {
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
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { storage } from "@/utils/mmkv";
import { store } from "@/utils/store";
import { isCancelledTransfer } from "../cancelledTransfers";
import {
  clearAllDownloadedItems,
  getAllDownloadedItems,
  getDownloadedItemById,
} from "../database";
import { stopDownloads } from "../door/account";
import { listOfOthers } from "../door/processes";
import { toRecord } from "../store/downloadedItem";
import {
  getRecord,
  listRecords,
  listRequests,
  putRecord,
  resetStoreCache,
} from "../store/store";
import type { DownloadedItem, JobStatus } from "../types";
import { getDownloadToastId } from "../utils";
import { useDownloadOperations } from "./useDownloadOperations";
import {
  addSpeedDataPoint,
  calculateSmoothedETA,
  calculateSpeed,
  getSpeedDataDebug,
  resetAllSpeedData,
} from "./useDownloadSpeedCalculator";

/** What downloadAdditionalAssets writes next to a video, which is named by its stem. */
const sidecarsOf = (stem: string) => [
  `${DOCUMENTS}/${stem}_subtitle_2.subrip`,
  `${DOCUMENTS}/${stem}_trickplay`,
  `${DOCUMENTS}/${stem}_trickplay/0.jpg`,
];
const SIDECARS = sidecarsOf("item-1.source-1");

const item: BaseItemDto = {
  Id: "item-1",
  Name: "Neverland",
  Type: "Episode",
  SeriesName: "Show",
  ParentIndexNumber: 1,
  IndexNumber: 1,
};
const mediaSource: MediaSourceInfo = {
  Id: "source-1",
  MediaStreams: [
    {
      Type: "Subtitle",
      DeliveryMethod: "External",
      Index: 2,
      Codec: "subrip",
      DeliveryUrl: SIDECARS[0],
    },
  ],
};
const url = "https://jellyfin.example/Items/item-1/Download";
const maxBitrate = { key: "Max", value: undefined };

const api = {
  basePath: "https://jellyfin.example",
  accessToken: "SECRET_TOKEN",
  deviceInfo: { id: "device-1" },
} as Api;

const renderOperations = async (
  initial: JobStatus[] = [],
  onDataChange?: () => void,
) => {
  let processes = initial;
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
      setProcesses,
      removeProcess,
      api,
      authHeader: "token",
      onDataChange,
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

interface AssetsInput {
  videoFileName: string;
  mediaSource: MediaSourceInfo;
}

/** What downloadAdditionalAssets does before the video is handed to native. */
const writeSidecars = (
  videoFileName = "item-1.source-1.mp4",
  source = mediaSource,
) => {
  const sidecars = sidecarsOf(videoFileName.replace(/\.mp4$/, ""));
  fakeFiles.add(...sidecars);
  return {
    updatedMediaSource: source,
    trickPlayData: { path: `${sidecars[1]}/`, size: 1 },
  };
};

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
  // The database caches what it parsed, so emptying the store alone would not reset it.
  clearAllDownloadedItems();
  fakeFiles.clear();
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-1" });
  setJellyfinHeaders();
  resetAllSpeedData();
  jest.clearAllMocks();
  mockDownloader.enqueueDownload.mockResolvedValue(7);
  mockBuildDownloadActivityMetadata.mockResolvedValue(undefined);
  mockDownloadAdditionalAssets.mockImplementation(
    async ({ videoFileName, mediaSource: source }: AssetsInput) =>
      writeSidecars(videoFileName, source),
  );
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
    expect(findOnItsWay("item-1")).toBeUndefined();
    expect(removeProcess).toHaveBeenCalledWith("item-1");
    expect(fakeFiles.remaining()).toEqual([]);
    expect(toast.info).toHaveBeenCalledWith(
      "home.downloads.toasts.download_cancelled",
    );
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
      const { operations } = await renderOperations();

      const started = operations.startBackgroundDownload(
        url,
        item,
        mediaSource,
        maxBitrate,
      );
      await waitFor(() =>
        expect(mockBuildDownloadActivityMetadata).toHaveBeenCalled(),
      );
      await act(() => operations.cancelDownload("item-1"));
      staging.release(undefined);
      await act(() => started);

      expect(mockDownloader.enqueueDownload).not.toHaveBeenCalled();
      expect(findOnItsWay("item-1")).toBeUndefined();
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
      enqueue.release(8);
      await act(() => started);

      expect(mockDownloader.cancelDownload).toHaveBeenCalledWith(8);
      // A completion of it that still arrives is told apart from the next start's by this.
      expect(isCancelledTransfer(8)).toBe(true);
      expect(findOnItsWay("item-1")).toBeUndefined();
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
      expect(findOnItsWay("item-1")).toBeUndefined();
    });

    // The cancelled start only notices once its staging step returns. Its cleanup used to run
    // then, and took the subtitles and trickplay sheets a new start of the item had reused.
    it("leaves the files of a new start of the item alone", async () => {
      const cancelledStaging = hold<undefined>();
      const nextStaging = hold<undefined>();
      mockBuildDownloadActivityMetadata
        .mockReturnValueOnce(cancelledStaging.promise)
        .mockReturnValueOnce(nextStaging.promise);
      const { operations } = await renderOperations();

      const cancelled = operations.startBackgroundDownload(
        url,
        item,
        mediaSource,
        maxBitrate,
      );
      await waitFor(() =>
        expect(mockBuildDownloadActivityMetadata).toHaveBeenCalledTimes(1),
      );
      await act(() => operations.cancelDownload("item-1"));

      const next = operations.startBackgroundDownload(
        url,
        item,
        mediaSource,
        maxBitrate,
      );
      await waitFor(() =>
        expect(mockBuildDownloadActivityMetadata).toHaveBeenCalledTimes(2),
      );
      cancelledStaging.release(undefined);
      await act(() => cancelled);
      nextStaging.release(undefined);
      await act(() => next);

      expect(mockDownloader.enqueueDownload).toHaveBeenCalledTimes(1);
      expect(findOnItsWay("item-1")).toMatchObject({ taskId: 7 });
      expect(fakeFiles.remaining()).toEqual(SIDECARS);
    });

    it("says once that the item started when it was cancelled and asked for again", async () => {
      const staging = hold<undefined>();
      mockBuildDownloadActivityMetadata.mockReturnValueOnce(staging.promise);
      const { operations } = await renderOperations();
      const ask = () =>
        operations.startBackgroundDownload(url, item, mediaSource, maxBitrate);
      const cancelled = ask();
      await waitFor(() =>
        expect(mockBuildDownloadActivityMetadata).toHaveBeenCalled(),
      );
      await act(() => operations.cancelDownload("item-1"));
      await act(ask);
      expect(toast.success).toHaveBeenCalledTimes(1);

      staging.release(undefined);
      await act(() => cancelled);

      expect(toast.success).toHaveBeenCalledTimes(1);
    });

    // Another version has other names, so nothing would come back for what this one wrote.
    it("removes what it wrote after the cancel when another version was started since", async () => {
      const assets = hold<undefined>();
      mockDownloadAdditionalAssets.mockImplementationOnce(
        async ({ videoFileName, mediaSource: source }: AssetsInput) => {
          await assets.promise;
          return writeSidecars(videoFileName, source);
        },
      );
      const { operations } = await renderOperations();
      const cancelled = operations.startBackgroundDownload(
        url,
        item,
        mediaSource,
        maxBitrate,
      );
      await waitFor(() =>
        expect(mockDownloadAdditionalAssets).toHaveBeenCalled(),
      );
      await act(() => operations.cancelDownload("item-1"));
      await act(() =>
        operations.startBackgroundDownload(
          url,
          item,
          { ...mediaSource, Id: "source-2" },
          maxBitrate,
        ),
      );

      assets.release(undefined);
      await act(() => cancelled);

      expect(findOnItsWay("item-1")?.videoFileName).toBe("item-1.source-2.mp4");
      expect(fakeFiles.remaining()).toEqual(sidecarsOf("item-1.source-2"));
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
      const { operations } = await renderOperations();
      const started = operations.startBackgroundDownload(
        url,
        item,
        mediaSource,
        maxBitrate,
      );
      await waitFor(() =>
        expect(mockBuildDownloadActivityMetadata).toHaveBeenCalled(),
      );
      await act(() => operations.cancelDownload("item-1"));
      staging.release(undefined);
      await act(() => started);

      await act(() =>
        operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
      );

      expect(mockDownloader.enqueueDownload).toHaveBeenCalledTimes(1);
      expect(findOnItsWay("item-1")).toMatchObject({ taskId: 7 });
      expect(fakeFiles.remaining()).toEqual(SIDECARS);
    });
  });
});

describe("startBackgroundDownload", () => {
  let getProcesses: () => JobStatus[];
  const start = async () => {
    const { operations, ...rendered } = await renderOperations();
    getProcesses = rendered.getProcesses;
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
  it("logs nothing of the ApiKey in the download URL", async () => {
    const { operations } = await renderOperations();

    await act(async () => {
      await operations.startBackgroundDownload(
        "/Items/item-1/Download?ApiKey=SECRET_TOKEN",
        item,
        mediaSource,
        maxBitrate,
      );
    });

    expect(mockDownloader.enqueueDownload.mock.calls[0][0]).toContain(
      "SECRET_TOKEN",
    );
    const logged = [console.log, console.warn, console.error]
      .flatMap((print) => jest.mocked(print).mock.calls.flat())
      .join(" ");
    expect(logged).not.toContain("SECRET_TOKEN");
  });

  it("keeps what it wrote for another try when native refuses the download", async () => {
    mockDownloader.enqueueDownload.mockRejectedValue(new Error("no session"));

    expect(await start()).toEqual(new Error("no session"));

    expect(findOnItsWay("item-1")).toBeUndefined();
    expect(getRecord("item-1.source-1")?.state).toBe("failed");
    expect(getProcesses()).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith(
      "home.downloads.toasts.failed_to_start_download",
      { description: "no session" },
    );
    expect(fakeFiles.remaining()).toEqual(SIDECARS);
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

  // Signed out and back in while its subtitles were being written: the opening of that return came
  // before the title was saved, and nothing else gave it to native until the next one.
  it("starts a title whose account left and came back while it was prepared", async () => {
    const newUrl = `${url}?api_key=NEW`;
    mockStreamUrl.mockResolvedValue({ url: newUrl, mediaSource });
    mockDownloadAdditionalAssets.mockImplementation(async () => {
      await stopDownloads();
      store.set(apiAtom, { ...api, accessToken: "NEW" } as Api);
      return writeSidecars();
    });
    expect(await start()).toBeUndefined();
    expect(mockDownloader.enqueueDownload).toHaveBeenCalledTimes(1);
    expect(mockDownloader.enqueueDownload.mock.calls[0][0]).toBe(newUrl);
  });

  it("says that native refused a title whose account left and came back", async () => {
    mockStreamUrl.mockResolvedValue({ url, mediaSource });
    mockDownloadAdditionalAssets.mockImplementation(async () => {
      await stopDownloads();
      store.set(apiAtom, { ...api, accessToken: "NEW" } as Api);
      return writeSidecars();
    });
    mockDownloader.enqueueDownload.mockRejectedValue(new Error("refused"));
    const { operations, getProcesses } = await renderOperations();

    await act(async () => {
      await expect(
        operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
      ).rejects.toThrow("refused");
    });

    expect(toast.error).toHaveBeenCalledWith(
      "home.downloads.toasts.failed_to_start_download",
      { description: "refused" },
    );
    expect(getProcesses()).toEqual([]);
  });

  // Their line only reads the store again when the downloads screen is told to.
  it("has the titles of other accounts counted again once one more waits", async () => {
    mockDownloadAdditionalAssets.mockImplementation(async () => {
      await stopDownloads();
      store.set(userAtom, { Id: "user-2" });
      return writeSidecars();
    });
    const waiting: number[] = [];
    const { operations } = await renderOperations([], () =>
      waiting.push(listOfOthers().length),
    );
    await act(() =>
      operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
    );
    expect(waiting).toEqual([1]);
  });

  it("says nothing of it to another account, and does not start it", async () => {
    mockDownloadAdditionalAssets.mockImplementation(async () => {
      await stopDownloads();
      store.set(userAtom, { Id: "user-2" });
      return writeSidecars();
    });
    await start();
    expect(getRecord("item-1.source-1")?.state).toBe("queued");
    expect(mockDownloader.enqueueDownload).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  // The video is named after the Jellyfin item id, which the server chooses: a separator in it
  // used to put the video outside Documents.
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
      "/documents/___escape.source-1.mp4",
    );
    expect(findOnItsWay("../escape")?.videoFileName).toBe(
      "___escape.source-1.mp4",
    );
  });

  // Cloudflare keeps an .mp4 in its cache by default, and cut a conversion of more than 512 MB on
  // the way. It leaves alone a request that carries Authorization.
  describe("sends native the headers of the video request", () => {
    const converted = "/Videos/item-1/stream.mp4?VideoBitrate=8000000";
    const authorization = {
      Authorization: 'MediaBrowser DeviceId="device-1", Token="SECRET_TOKEN"',
    };
    const headersSentFor = async (videoUrl: string) => {
      const { operations } = await renderOperations();
      await act(() =>
        operations.startBackgroundDownload(
          videoUrl,
          item,
          mediaSource,
          maxBitrate,
        ),
      );
      return mockDownloader.enqueueDownload.mock.calls[0][3];
    };

    it.each([converted, `https://jellyfin.example${converted}`])(
      "with Authorization, for %s",
      async (videoUrl) => {
        expect(await headersSentFor(videoUrl)).toEqual(authorization);
      },
    );

    it("with Authorization next to the user's proxy headers", async () => {
      setJellyfinHeaders({ "X-Proxy-Auth": "proxy" });

      expect(await headersSentFor(converted)).toEqual({
        "X-Proxy-Auth": "proxy",
        ...authorization,
      });
    });

    it("without any for another host", async () => {
      setJellyfinHeaders({ "X-Proxy-Auth": "proxy" });

      expect(
        await headersSentFor(`https://other.example${converted}`),
      ).toBeUndefined();
    });

    it("without writing the header to the disk", async () => {
      await headersSentFor(converted);

      const saved = storage.getAllKeys().map((key) => storage.getString(key));
      expect(saved.join()).toContain(converted);
      expect(saved.join()).not.toContain("Authorization");
    });
  });

  // A download that fails right away put its failure under the toast that said it started, and
  // the two overlapped: the failure takes that toast's place, by its id.
  // Native can report a failure before enqueueDownload's answer comes back: the error handler
  // then removed the record and put the reason under the item's toast id, which a "started"
  // toast would take over.
  it.each<[string, () => void]>([
    [
      "has failed",
      () => putRecord({ ...getRecord("item-1.source-1")!, state: "failed" }),
    ],
    ["is gone", () => forgetOnItsWay("item-1")],
  ])(
    "does not say a download started once it %s",
    async (_label, meanwhile) => {
      mockDownloader.enqueueDownload.mockImplementationOnce(async () => {
        meanwhile();
        return 7;
      });
      const { operations } = await renderOperations();

      await act(() =>
        operations.startBackgroundDownload(url, item, mediaSource, maxBitrate),
      );

      expect(toast.success).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["the server", { api: undefined }],
    ["the session", { authHeader: undefined }],
  ])("starts nothing without %s", async (_label, missing) => {
    const { result } = await renderHook(() =>
      useDownloadOperations({
        setProcesses: jest.fn(),
        removeProcess: jest.fn(),
        api,
        authHeader: "token",
        ...missing,
      }),
    );

    await expect(
      result.current.startBackgroundDownload(
        url,
        item,
        mediaSource,
        maxBitrate,
      ),
    ).rejects.toThrow("Missing required params");
    expect(mockDownloadAdditionalAssets).not.toHaveBeenCalled();
  });

  // A season is asked for title by title, from the screen of the account that asked: signed out in
  // the middle, the next titles would start for the next account, with the token of the first.
  it("starts nothing for an account that has left since", async () => {
    const { operations } = await renderOperations();
    const start = () =>
      operations.startBackgroundDownload(url, item, mediaSource, maxBitrate);

    store.set(apiAtom, null);
    await expect(start()).rejects.toThrow("account");
    store.set(apiAtom, { ...api, accessToken: "OTHER_TOKEN" } as Api);
    await expect(start()).rejects.toThrow("account");

    expect(mockDownloadAdditionalAssets).not.toHaveBeenCalled();
    expect(listRecords()).toEqual([]);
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
    putOnItsWay({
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
    expect(findOnItsWay("item-1")?.status).toBe("queued");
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

// The video used to be named after the title, so the second of two such downloads replaced the
// video of the first without a word: the first one then played the other's video.
describe("two downloads whose titles read the same", () => {
  const daily: BaseItemDto = {
    Id: "monday",
    Name: "2026-10-19",
    Type: "Episode",
    SeriesId: "series-1",
    SeriesName: "Daily",
    SeasonName: "Season Unknown",
  };
  const film: BaseItemDto = {
    Id: "film-1",
    Name: "Some Movie",
    Type: "Movie",
    ProductionYear: 1999,
  };
  /** Each with the name an older version gave both. */
  const pairs: [string, BaseItemDto, BaseItemDto, string][] = [
    [
      "episodes without a number",
      daily,
      { ...daily, Id: "tuesday", Name: "2026-10-20" },
      "daily_s00e00",
    ],
    [
      "movies of one title and year",
      film,
      { ...film, Id: "film-2" },
      "some_movie_1999",
    ],
  ];

  /** A download made by an older version: named after its title, as its record says. */
  const olderDownload = (of: BaseItemDto, stem: string) => ({
    item: of,
    mediaSource,
    videoFilePath: `${DOCUMENTS}/${stem}.mp4`,
    videoFileName: `${stem}.mp4`,
    videoFileSize: 1,
    trickPlayData: { path: `${sidecarsOf(stem)[1]}/`, size: 1 },
    userData: {
      audioStreamIndex: 0,
      subtitleStreamIndex: -1,
      isTranscoded: false,
    },
  });
  const olderFiles = (stem: string) => [
    `${DOCUMENTS}/${stem}.mp4`,
    ...sidecarsOf(stem),
  ];

  it.each(pairs)("get a file each: %s", async (_label, first, second) => {
    const { operations } = await renderOperations();

    for (const each of [first, second]) {
      await act(() =>
        operations.startBackgroundDownload(url, each, mediaSource, maxBitrate),
      );
    }

    const destinations = mockDownloader.enqueueDownload.mock.calls.map(
      ([, destination]) => destination,
    );
    expect(destinations).toEqual([
      `/documents/${first.Id}.source-1.mp4`,
      `/documents/${second.Id}.source-1.mp4`,
    ]);
    expect(
      [first, second].map(({ Id }) => findOnItsWay(Id ?? "")?.videoFileName),
    ).toEqual([`${first.Id}.source-1.mp4`, `${second.Id}.source-1.mp4`]);
    expect(fakeFiles.remaining()).toEqual([
      ...sidecarsOf(`${first.Id}.source-1`),
      ...sidecarsOf(`${second.Id}.source-1`),
    ]);
  });

  // The server names a source on every video. A download without one still needs a name.
  it("names a download without a media source id after the item alone", async () => {
    const { operations } = await renderOperations();

    await act(() =>
      operations.startBackgroundDownload(url, film, {}, maxBitrate),
    );

    expect(findOnItsWay("film-1")?.videoFileName).toBe("film-1.film-1.mp4");
  });

  it.each(pairs)(
    "do not share a fate when one is older and the new one is cancelled: %s",
    async (_label, older, newer, title) => {
      fakeFiles.add(...olderFiles(title));
      addDownloadedItem(olderDownload(older, title));
      const { operations } = await renderOperations();
      await act(() =>
        operations.startBackgroundDownload(url, newer, mediaSource, maxBitrate),
      );

      await act(() => operations.cancelDownload(newer.Id ?? ""));

      expect(fakeFiles.deleted()).toEqual([
        ...sidecarsOf(`${newer.Id}.source-1`).slice(0, 2),
      ]);
      expect(fakeFiles.remaining()).toEqual(olderFiles(title));
    },
  );

  it.each(pairs)(
    "do not share a fate when the older one is deleted: %s",
    async (_label, older, newer, title) => {
      fakeFiles.add(...olderFiles(title));
      addDownloadedItem(olderDownload(older, title));
      const { operations } = await renderOperations();
      await act(() =>
        operations.startBackgroundDownload(url, newer, mediaSource, maxBitrate),
      );
      const newerVideo = `${DOCUMENTS}/${newer.Id}.source-1.mp4`;
      fakeFiles.add(newerVideo);
      addFinished(
        {
          itemId: newer.Id ?? "",
          status: "downloading",
          enqueuedAt: "2026-10-04T12:00:00.000Z",
          inputUrl: url,
          videoFileName: `${newer.Id}.source-1.mp4`,
          item: newer,
          mediaSource,
          maxBitrate,
          deviceId: "device-1",
        },
        1,
      );

      await act(() => operations.deleteFile(older.Id ?? ""));

      expect(fakeFiles.remaining()).toEqual([
        ...sidecarsOf(`${newer.Id}.source-1`),
        newerVideo,
      ]);
      expect(getDownloadedItemById(newer.Id ?? "")?.videoFilePath).toBe(
        newerVideo,
      );
    },
  );

  // Two older downloads can still be on one file: the video that was replaced is gone, and the
  // one that is left belongs to both.
  it("keep the file two older ones share until both are deleted", async () => {
    const [, first, second] = pairs[0];
    fakeFiles.add(...olderFiles("daily_s00e00"));
    addDownloadedItem(olderDownload(first, "daily_s00e00"));
    addDownloadedItem(olderDownload(second, "daily_s00e00"));
    const { operations } = await renderOperations();

    await act(() => operations.deleteFile(first.Id ?? ""));
    expect(fakeFiles.deleted()).toEqual([]);

    await act(() => operations.deleteFile(second.Id ?? ""));
    expect(fakeFiles.remaining()).toEqual([]);
  });

  // The app was updated while this one was in flight.
  it("finish under the name an older version recorded, and delete whole", async () => {
    fakeFiles.add(...olderFiles("daily_s00e00"));
    addFinished(
      {
        itemId: "monday",
        status: "downloading",
        enqueuedAt: "2026-10-04T12:00:00.000Z",
        inputUrl: url,
        videoFileName: "daily_s00e00.mp4",
        item: daily,
        mediaSource,
        maxBitrate: { key: "Max", value: undefined },
        deviceId: "device-1",
      },
      1,
    );
    expect(getDownloadedItemById("monday")?.videoFilePath).toBe(
      `${DOCUMENTS}/daily_s00e00.mp4`,
    );
    const { operations } = await renderOperations();

    await act(() => operations.deleteFile("monday"));

    expect(fakeFiles.remaining()).toEqual([]);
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

  it.each([
    ["a new download", "item-1.source-1.mp4"],
    ["one an older version started", "show_s01e01.mp4"],
  ])("counts the video of %s while it arrives", async (_label, name) => {
    const arrived = (fileName: string) => {
      fakeFiles.add(`${DOCUMENTS}/${fileName}`);
      fakeFiles.setSize(`${DOCUMENTS}/${fileName}`, 100);
    };
    putOnItsWay({
      itemId: "item-1",
      status: "downloading",
      enqueuedAt: "2026-10-04T12:00:00.000Z",
      inputUrl: url,
      videoFileName: name,
      item,
      mediaSource,
      maxBitrate: { key: "Max", value: undefined },
      deviceId: "device-1",
    });
    arrived(name);
    const { operations } = await renderOperations([
      { id: "item-1", item } as JobStatus,
    ]);

    expect((await operations.appSizeUsage()).appSize).toBe(100);

    // Finished, it is counted with the others, and no longer here as well.
    forgetOnItsWay("item-1");
    given("done", { itemId: "finished" });
    arrived("finished.src.mkv");
    expect((await operations.appSizeUsage()).appSize).toBe(100);
  });

  it("counts the bytes Android has next to the final name", async () => {
    given("running");
    const partial = `${DOCUMENTS}/film.src.mkv.part`;
    fakeFiles.add(partial);
    fakeFiles.setSize(partial, 500);
    const { operations } = await renderOperations();

    expect((await operations.appSizeUsage()).appSize).toBe(500);
  });

  // iOS has them in a folder of its own.
  it("counts what a failed or a paused original kept, which no file shows", async () => {
    const resume = { keptBytes: 300, reachedBytes: 300, tries: 0 };
    given("failed", { itemId: "failed", resume });
    given("paused", { itemId: "paused", resume });
    const { operations } = await renderOperations();

    expect((await operations.appSizeUsage()).appSize).toBe(600);
  });
});

describe("deleteAllFiles", () => {
  const film = (Id: string, fileName = `${Id}.mp4`): DownloadedItem => ({
    item: { Id, Name: Id, Type: "Movie" },
    mediaSource: { Id: `${Id}-source` },
    videoFilePath: `${DOCUMENTS}/${fileName}`,
    videoFileName: fileName,
    videoFileSize: 100,
    userData: {
      subtitleStreamIndex: -1,
      audioStreamIndex: 1,
      isTranscoded: false,
    },
  });
  const pathOf = (id: string) => `${DOCUMENTS}/${id}.mp4`;
  const FILMS = ["first", "second", "third"];
  const listedIds = () => getAllDownloadedItems().map(({ item }) => item.Id);

  /** The storage refuses to remove the entry of this title. */
  const refuseRemoving = (id: string) => {
    const remove = storage.remove;
    return jest
      .spyOn(storage, "remove")
      .mockImplementation((key) =>
        key.startsWith(DOWNLOAD_RECORD_KEY_PREFIX) && key.includes(id)
          ? false
          : remove.call(storage, key),
      );
  };
  /** Downloads of the previous database, which the store has not taken in. */
  const seedPrevious = (...ids: string[]) =>
    storage.set(
      LEGACY_DOWNLOADS_KEY,
      JSON.stringify({
        movies: Object.fromEntries(ids.map((id) => [id, film(id)])),
        series: {},
        other: {},
      }),
    );

  beforeEach(() => {
    // Emptied again: the reset above marks the previous database as carried over.
    clearMmkv();
    resetStoreCache();
    fakeFiles.add(...FILMS.map(pathOf));
  });
  afterEach(() => jest.restoreAllMocks());

  it("removes every title and its files", async () => {
    for (const id of FILMS) addDownloadedItem(film(id));
    const onDataChange = jest.fn();
    const { operations } = await renderOperations([], onDataChange);

    await operations.deleteAllFiles();

    expect(listedIds()).toEqual([]);
    expect(fakeFiles.remaining()).toEqual([]);
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(onDataChange).toHaveBeenCalled();
  });

  // Nothing lists these on screen, and they keep their bytes for another try.
  it.each(["failed", "paused"] as const)(
    "takes the %s downloads along, with what they kept",
    async (state) => {
      addDownloadedItem(film("first"));
      const kept = `${DOCUMENTS}/stopped.src.mkv.part`;
      given(state, { itemId: "stopped" });
      given("running", { itemId: "live" });
      fakeFiles.add(kept);
      const { operations } = await renderOperations();

      await operations.deleteAllFiles();

      expect(listRecords().map(({ itemId }) => itemId)).toEqual(["live"]);
      expect(listRequests().map(({ itemId }) => itemId)).toEqual(["live"]);
      expect(fakeFiles.remaining()).not.toContain(kept);
      expect(mockDownloader.forgetPausedDownload).toHaveBeenCalledTimes(1);
    },
  );

  it("deletes the file a failed download shares with a finished one", async () => {
    addDownloadedItem(film("first", "stopped.src.mkv"));
    given("failed", { itemId: "stopped" });
    fakeFiles.add(`${DOCUMENTS}/stopped.src.mkv`);
    const { operations } = await renderOperations();

    await operations.deleteAllFiles();

    expect(fakeFiles.remaining()).not.toContain(`${DOCUMENTS}/stopped.src.mkv`);
  });

  // The titles removed before the refusal used to leave the list with their files still on the
  // disk, and nothing in the app could delete those any more.
  it("keeps only the title the storage refuses to remove, and finishes it the next time", async () => {
    for (const id of FILMS) addDownloadedItem(film(id));
    const onDataChange = jest.fn();
    const { operations } = await renderOperations([], onDataChange);

    const refusal = refuseRemoving("second");
    await expect(operations.deleteAllFiles()).rejects.toThrow();
    expect(listedIds()).toEqual(["second"]);
    expect(fakeFiles.remaining()).toEqual([pathOf("second")]);
    expect(toast.success).not.toHaveBeenCalled();
    expect(onDataChange).toHaveBeenCalled();
    refusal.mockRestore();

    await operations.deleteAllFiles();
    expect(listedIds()).toEqual([]);
    expect(fakeFiles.remaining()).toEqual([]);
  });

  it("does not announce a success while a failed download stays", async () => {
    addDownloadedItem(film("first"));
    given("failed", { itemId: "stopped" });
    const refusal = refuseRemoving("stopped");
    const { operations } = await renderOperations();

    await expect(operations.deleteAllFiles()).rejects.toThrow();

    expect(listRecords().map(({ itemId }) => itemId)).toEqual(["stopped"]);
    expect(toast.success).not.toHaveBeenCalled();
    refusal.mockRestore();
  });

  it("deletes the file two titles share, unless one of them stays", async () => {
    for (const id of ["first", "second"])
      addDownloadedItem(film(id, "third.mp4"));
    const { operations } = await renderOperations();

    const refusal = refuseRemoving("second");
    await expect(operations.deleteAllFiles()).rejects.toThrow();
    expect(fakeFiles.remaining()).toContain(pathOf("third"));
    refusal.mockRestore();

    addDownloadedItem(film("first", "third.mp4"));
    await operations.deleteAllFiles();
    expect(fakeFiles.remaining()).not.toContain(pathOf("third"));
  });

  // The phone someone empties because it is full is the one that refuses every write.
  it("deletes what a full phone kept out of the store", async () => {
    seedPrevious(...FILMS);
    const full = jest.spyOn(storage, "set").mockImplementation(() => {
      throw new Error("disk full");
    });
    const { operations } = await renderOperations();

    await operations.deleteAllFiles();
    expect(listedIds()).toEqual([]);
    expect(fakeFiles.remaining()).toEqual([]);
    full.mockRestore();

    // The room made lets the carry-over finish, without what was just deleted.
    resetStoreCache();
    expect(listedIds()).toEqual([]);
    expect(storage.getBoolean(DOWNLOAD_VIDEO_CARRIED_KEY)).toBe(true);
  });

  it("keeps a refused title when the carry-over had only reached that one", async () => {
    seedPrevious(...FILMS);
    const write = storage.set;
    const full = jest.spyOn(storage, "set").mockImplementation((key, value) => {
      const isReached = key.includes("first") || !key.includes("-source");
      if (!isReached || key === DOWNLOAD_VIDEO_CARRIED_KEY)
        throw new Error("disk full");
      write.call(storage, key, value);
    });
    const refusal = refuseRemoving("first");
    const { operations } = await renderOperations();

    await expect(operations.deleteAllFiles()).rejects.toThrow();
    expect(listedIds()).toEqual(["first"]);
    expect(fakeFiles.remaining()).toEqual([pathOf("first")]);
    refusal.mockRestore();
    full.mockRestore();

    await operations.deleteAllFiles();
    resetStoreCache();
    expect(listedIds()).toEqual([]);
    expect(fakeFiles.remaining()).toEqual([]);
  });

  // Two versions of one title are two entries: only the one the storage refused may stay.
  it("deletes the version it could remove when the storage refuses the other", async () => {
    const version = (source: string): DownloadedItem => ({
      ...film("first", `first.${source}.mp4`),
      mediaSource: { Id: source },
    });
    const path = (source: string) => pathOf(`first.${source}`);
    fakeFiles.clear();
    fakeFiles.add(path("hd"), path("4k"));
    const refusal = refuseRemoving("first.hd");
    addDownloadedItem(version("hd"));
    addDownloadedItem(version("4k"));
    expect(listedIds()).toEqual(["first", "first"]);
    const { operations } = await renderOperations();

    await expect(operations.deleteAllFiles()).rejects.toThrow();
    expect(fakeFiles.remaining()).toEqual([path("hd")]);
    expect(getDownloadedItemById("first")?.mediaSource.Id).toBe("hd");
    refusal.mockRestore();

    await operations.deleteAllFiles();
    expect(listedIds()).toEqual([]);
    expect(fakeFiles.remaining()).toEqual([]);
  });

  it("does not announce a title as deleted while one of its versions stays", async () => {
    const refusal = refuseRemoving("first.hd");
    for (const source of ["hd", "4k"]) {
      addDownloadedItem({
        ...film("first", `first.${source}.mp4`),
        mediaSource: { Id: source },
      });
    }
    const { operations } = await renderOperations();

    await expect(operations.deleteFile("first")).resolves.toBe(false);
    expect(listedIds()).toEqual(["first"]);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(1);
    refusal.mockRestore();
  });

  it("does not announce a success when a file could not be deleted", async () => {
    for (const id of FILMS) addDownloadedItem(film(id));
    fakeFiles.lock(pathOf("second"));
    const onDataChange = jest.fn();
    const { operations } = await renderOperations([], onDataChange);

    await expect(operations.deleteAllFiles()).rejects.toThrow();
    expect(toast.success).not.toHaveBeenCalled();
    expect(onDataChange).toHaveBeenCalled();
    expect(fakeFiles.remaining()).toEqual([pathOf("second")]);
  });
});

// The Downloads page deletes by type, and shows an error only when this rejects.
describe("deleteFileByType", () => {
  const film = (Id: string): DownloadedItem => ({
    item: { Id, Name: Id, Type: "Movie" },
    mediaSource: { Id: `${Id}-source` },
    videoFilePath: `${DOCUMENTS}/${Id}.mp4`,
    videoFileName: `${Id}.mp4`,
    videoFileSize: 100,
    userData: {
      subtitleStreamIndex: -1,
      audioStreamIndex: 1,
      isTranscoded: false,
    },
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    [
      "its file cannot be deleted",
      () => fakeFiles.lock("file:///documents/second.mp4"),
    ],
    [
      "the storage refuses to remove it",
      () => {
        const remove = storage.remove;
        jest
          .spyOn(storage, "remove")
          .mockImplementation((key) =>
            key.startsWith(DOWNLOAD_RECORD_KEY_PREFIX) && key.includes("second")
              ? false
              : remove.call(storage, key),
          );
      },
    ],
  ])(
    "does not announce a success for a title that stays because %s",
    async (_, refuse) => {
      for (const id of ["first", "second", "third"]) {
        fakeFiles.add(film(id).videoFilePath);
        addDownloadedItem(film(id));
      }
      refuse();
      const onDataChange = jest.fn();
      const { operations } = await renderOperations([], onDataChange);

      await expect(operations.deleteFileByType("Movie")).rejects.toThrow();
      expect(getAllDownloadedItems().map(({ item }) => item.Id)).toEqual([
        "second",
      ]);
      expect(toast.success).not.toHaveBeenCalled();
      expect(onDataChange).toHaveBeenCalled();
    },
  );

  it.each([
    ["alone", []],
    ["next to a finished one", ["first"]],
  ])(
    "does not announce a success while a failed download stays, %s",
    async (_, finished) => {
      for (const id of finished) addDownloadedItem(film(id));
      given("failed", { itemId: "stopped" });
      const remove = storage.remove;
      jest
        .spyOn(storage, "remove")
        .mockImplementation((key) =>
          key.includes("stopped") ? false : remove.call(storage, key),
        );
      const { operations } = await renderOperations();

      await expect(operations.deleteFileByType("Movie")).rejects.toThrow();

      expect(getAllDownloadedItems()).toEqual([]);
      expect(toast.success).not.toHaveBeenCalled();
    },
  );

  it("takes the failed downloads of that type along, and no other", async () => {
    addDownloadedItem({
      item: { Id: "done", Name: "Done", Type: "Movie" },
      mediaSource: { Id: "src" },
      videoFilePath: `${DOCUMENTS}/done.src.mp4`,
      videoFileSize: 1,
      userData: {
        subtitleStreamIndex: -1,
        audioStreamIndex: 0,
        isTranscoded: false,
      },
    });
    given("failed", { itemId: "movie" });
    const { media } = given("failed", { itemId: "episode" });
    putRecord({
      ...getRecord("episode.src")!,
      media: { ...media!, item: { ...media!.item, Type: "Episode" } },
    });
    const { operations } = await renderOperations();

    await operations.deleteFileByType("Movie");

    expect(listRecords().map(({ itemId }) => itemId)).toEqual(["episode"]);
    // The failed one was on no screen, so it is not counted.
    expect(toast.success).toHaveBeenCalledWith(
      "home.downloads.toasts.files_deleted_by_type",
    );
  });

  // The toast wrote the server's own word for the other types, "1 MusicVideo deleted".
  it.each([
    ["Movie", "common.movies"],
    ["Episode", "common.episodes"],
    ["MusicVideo", "library.item_types.items"],
  ] as const)("says in words what it deleted for %s", async (Type, label) => {
    const t = (key: string, options?: { type?: string }) =>
      options?.type ? `${key} ${options.type}` : key;
    jest
      .spyOn(jest.requireActual("react-i18next"), "useTranslation")
      .mockReturnValue({ t });
    const video = film("first");
    fakeFiles.add(video.videoFilePath);
    addDownloadedItem({ ...video, item: { ...video.item, Type } });
    const { operations } = await renderOperations();

    await operations.deleteFileByType(Type);

    expect(toast.success).toHaveBeenCalledWith(
      `home.downloads.toasts.files_deleted_by_type ${label}`,
    );
  });

  describe("with a title in two versions", () => {
    const version = (source: string, fileName: string): DownloadedItem => ({
      ...film("first"),
      mediaSource: { Id: source },
      videoFilePath: `${DOCUMENTS}/${fileName}`,
      videoFileName: fileName,
    });
    const sources = () =>
      getAllDownloadedItems().map(({ mediaSource }) => mediaSource.Id);

    // Once off the list, nothing in the app leads to the file that stayed.
    it.each([
      ["share a file", "shared.mp4", "shared.mp4", "shared.mp4"],
      ["have a file each", "hd.mp4", "4k.mp4", "hd.mp4"],
      ["have a file each, in the other order", "hd.mp4", "4k.mp4", "4k.mp4"],
    ])(
      "keeps the title until every file is deleted, when they %s",
      async (_, hd, uhd, locked) => {
        // As the carry-over leaves them: a new download would replace the other version.
        for (const video of [version("hd", hd), version("4k", uhd)]) {
          fakeFiles.add(video.videoFilePath);
          putRecord(toRecord(video, "first", Date.now()).record);
        }
        fakeFiles.lock(`${DOCUMENTS}/${locked}`);
        const { operations } = await renderOperations();

        await expect(operations.deleteFileByType("Movie")).rejects.toThrow();
        expect(sources()).toEqual(["hd", "4k"]);
        expect(fakeFiles.remaining()).toEqual([`${DOCUMENTS}/${locked}`]);

        // Unlocked.
        fakeFiles.clear();
        fakeFiles.add(`${DOCUMENTS}/${locked}`);
        await operations.deleteFileByType("Movie");
        expect(sources()).toEqual([]);
        expect(fakeFiles.remaining()).toEqual([]);
      },
    );
  });
});

describe("deleteFile and deleteItems", () => {
  // The title is off the list by then: the toast is all that says the file is still there. The
  // screens drop the promise, so a rejection here would go unhandled.
  it("says a file could not be deleted without rejecting, and goes on to the next title", async () => {
    const ids = ["first", "second", "third"];
    const pathOf = (id: string) => `${DOCUMENTS}/${id}.mp4`;
    for (const Id of ids) {
      fakeFiles.add(pathOf(Id));
      addDownloadedItem({
        item: { Id, Name: Id, Type: "Movie" },
        mediaSource: { Id: `${Id}-source` },
        videoFilePath: pathOf(Id),
        videoFileName: `${Id}.mp4`,
        videoFileSize: 100,
        userData: {
          subtitleStreamIndex: -1,
          audioStreamIndex: 1,
          isTranscoded: false,
        },
      });
    }
    fakeFiles.lock(pathOf("first"));
    fakeFiles.lock(pathOf("second"));
    const { operations } = await renderOperations();

    await expect(operations.deleteFile("first")).resolves.toBe(false);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(
      "home.settings.toasts.error_deleting_files",
    );

    await expect(operations.deleteItems(["second", "third"])).resolves.toBe(1);
    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(fakeFiles.remaining()).toEqual([pathOf("first"), pathOf("second")]);
    expect(getAllDownloadedItems()).toEqual([]);
  });
});

describe("deleting on a phone with no room left", () => {
  const film = (Id: string): DownloadedItem => ({
    item: { Id, Name: Id, Type: "Movie" },
    mediaSource: { Id: `${Id}-source` },
    videoFilePath: `${DOCUMENTS}/${Id}.mp4`,
    videoFileName: `${Id}.mp4`,
    videoFileSize: 100,
    userData: {
      subtitleStreamIndex: -1,
      audioStreamIndex: 1,
      isTranscoded: false,
    },
  });
  /** The titles a new launch lists: only the storage is left. */
  const idsAfterRestart = () => {
    let ids: unknown[] = [];
    jest.isolateModules(() => {
      jest.doMock("@/utils/mmkv", () => ({ storage }));
      const database: typeof import("../database") = require("../database");
      ids = database.getAllDownloadedItems().map(({ item }) => item.Id);
    });
    jest.dontMock("@/utils/mmkv");
    return ids;
  };

  beforeEach(() => {
    clearMmkv();
    resetStoreCache();
    storage.set(
      LEGACY_DOWNLOADS_KEY,
      JSON.stringify({ movies: { gone: film("gone"), kept: film("kept") } }),
    );
    fakeFiles.add(film("gone").videoFilePath, film("kept").videoFilePath);
  });
  afterEach(() => jest.restoreAllMocks());

  /** Refuses every write while the deleted title's video is there, then all but `allowed`. */
  const makeRoomFor = (allowed: (key: string) => boolean) => {
    const write = storage.set;
    return jest.spyOn(storage, "set").mockImplementation((key, value) => {
      const isGone = !fakeFiles
        .remaining()
        .includes(film("gone").videoFilePath);
      if (!isGone || !allowed(key)) throw new Error("disk full");
      write.call(storage, key, value);
    });
  };

  // Nothing was noted when the title was removed: its video was still taking the room.
  it.each([
    ["one title", "deleteFile", "gone", ["kept"]],
    ["all the films", "deleteFileByType", "Movie", []],
    ["everything", "deleteAllFiles", "", []],
  ] as const)(
    "notes it once the files are gone, for %s",
    async (_, action, argument, left) => {
      const room = makeRoomFor((key) => key === DOWNLOAD_VIDEO_SETTLED_KEY);
      const { operations } = await renderOperations();
      await operations[action](argument);
      expect(idsAfterRestart()).toEqual(left);
      room.mockRestore();
      expect(idsAfterRestart()).toEqual(left);
    },
  );

  // The list shows the episode once, so nothing else in the app leads to the second file.
  it.each([
    ["the title", "deleteFile", "twice"],
    ["all the episodes", "deleteFileByType", "Episode"],
    ["everything", "deleteAllFiles", ""],
  ] as const)(
    "deletes both files of an episode saved under two numbers, with %s",
    async (_, action, argument) => {
      const numbered = (IndexNumber: number): DownloadedItem => ({
        ...film("twice"),
        item: { Id: "twice", Name: "Twice", Type: "Episode", IndexNumber },
        videoFilePath: `${DOCUMENTS}/show_s01e0${IndexNumber}.mp4`,
        videoFileName: `show_s01e0${IndexNumber}.mp4`,
      });
      const entries = { 6: numbered(6), 7: numbered(7) };
      storage.set(
        LEGACY_DOWNLOADS_KEY,
        JSON.stringify({
          series: { show: { seasons: { 1: { episodes: entries } } } },
        }),
      );
      fakeFiles.clear();
      fakeFiles.add(entries[6].videoFilePath, entries[7].videoFilePath);
      jest.spyOn(storage, "set").mockImplementation(() => {
        throw new Error("disk full");
      });
      const { operations } = await renderOperations();
      expect(getAllDownloadedItems()).toHaveLength(1);

      await operations[action](argument);
      expect(getAllDownloadedItems()).toEqual([]);
      expect(fakeFiles.remaining()).toEqual([]);
    },
  );

  // Downloaded again after the server gave the episode another number and one more subtitle.
  it.each([
    ["the title", "deleteFile", "twice"],
    ["all the episodes", "deleteFileByType", "Episode"],
    ["everything", "deleteAllFiles", ""],
  ] as const)(
    "deletes the subtitle only the entry left out has, with %s",
    async (_, action, argument) => {
      const subtitle = `${DOCUMENTS}/twice_subtitle_3.srt`;
      const numbered = (
        IndexNumber: number,
        MediaStreams: MediaSourceInfo["MediaStreams"],
      ): DownloadedItem => ({
        ...film("twice"),
        item: { Id: "twice", Name: "Twice", Type: "Episode", IndexNumber },
        mediaSource: { Id: "twice-source", MediaStreams },
      });
      const entries = {
        6: numbered(6, []),
        7: numbered(7, [
          {
            Type: "Subtitle",
            Index: 3,
            Codec: "srt",
            IsExternal: true,
            DeliveryMethod: "External",
            DeliveryUrl: subtitle,
          },
        ]),
      };
      storage.set(
        LEGACY_DOWNLOADS_KEY,
        JSON.stringify({
          series: { show: { seasons: { 1: { episodes: entries } } } },
        }),
      );
      fakeFiles.clear();
      fakeFiles.add(entries[6].videoFilePath, subtitle);
      jest.spyOn(storage, "set").mockImplementation(() => {
        throw new Error("disk full");
      });
      const { operations } = await renderOperations();
      expect(getAllDownloadedItems()).toHaveLength(1);

      await operations[action](argument);
      expect(getAllDownloadedItems()).toEqual([]);
      expect(fakeFiles.remaining()).toEqual([]);
    },
  );

  it("deletes them too when the title before them finishes the carry-over", async () => {
    const copy = { ...film("kept"), videoFileName: "copy.mp4" };
    copy.videoFilePath = `${DOCUMENTS}/copy.mp4`;
    storage.set(
      LEGACY_DOWNLOADS_KEY,
      JSON.stringify({
        movies: { gone: film("gone"), kept: film("kept"), copy },
      }),
    );
    fakeFiles.add(copy.videoFilePath);
    makeRoomFor(() => true);
    const { operations } = await renderOperations();
    await operations.deleteFileByType("Movie");
    expect(storage.getBoolean(DOWNLOAD_VIDEO_CARRIED_KEY)).toBe(true);
    expect(getAllDownloadedItems()).toEqual([]);
    expect(fakeFiles.remaining()).toEqual([]);
  });

  it("finishes the carry-over with the room a deletion makes", async () => {
    const room = makeRoomFor(() => true);
    const { operations } = await renderOperations();
    await operations.deleteFile("gone");
    expect(storage.getBoolean(DOWNLOAD_VIDEO_CARRIED_KEY)).toBe(true);
    room.mockRestore();
    expect(idsAfterRestart()).toEqual(["kept"]);
  });

  it("finishes it too when only one version of a title could be deleted", async () => {
    const locked = {
      ...film("gone"),
      mediaSource: { Id: "gone-4k" },
      videoFilePath: `${DOCUMENTS}/gone.4k.mp4`,
      videoFileName: "gone.4k.mp4",
    };
    storage.set(
      LEGACY_DOWNLOADS_KEY,
      JSON.stringify({ movies: { gone: film("gone"), locked } }),
    );
    fakeFiles.add(locked.videoFilePath);
    fakeFiles.lock(locked.videoFilePath);
    makeRoomFor(() => true);
    const { operations } = await renderOperations();

    await expect(operations.deleteFileByType("Movie")).rejects.toThrow();
    expect(storage.getBoolean(DOWNLOAD_VIDEO_CARRIED_KEY)).toBe(true);
    expect(
      getAllDownloadedItems().map(({ videoFilePath }) => videoFilePath),
    ).toContain(locked.videoFilePath);
    expect(fakeFiles.remaining()).toContain(locked.videoFilePath);
  });
});
