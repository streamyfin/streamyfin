import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { renderHook, waitFor } from "@testing-library/react-native";
import { toast } from "sonner-native";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";

// The pending records and the downloads database are real, over the MMKV
// double, and so is the notification content; only the native queue and the
// OS boundaries (notifications, toasts) are doubled.
const mockGetActiveDownloads = jest.fn(async () => []);
jest.mock("@/modules", () => ({
  BackgroundDownloader: {
    getActiveDownloads: () => mockGetActiveDownloads(),
    enqueueDownload: jest.fn(),
    cancelQueuedDownload: jest.fn(),
  },
}));

import { DOWNLOAD_FAILURE_TOAST_DURATION_MS } from "@/constants/Downloads";
import { clearAllDownloadedItems, getDownloadedItemById } from "../database";
import {
  getPendingDownload,
  type PendingDownload,
  savePendingDownload,
} from "../pendingDownloads";
import { getDownloadToastId } from "../utils";
import { useDownloadReconciliation } from "./useDownloadReconciliation";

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
  mediaSource: { Size: 100_000_000 },
  maxBitrate: { key: "Max", value: undefined },
  deviceId: "device",
};

beforeEach(() => {
  clearMmkv();
  // The database caches what it parsed, so emptying the store alone would not reset it.
  clearAllDownloadedItems();
  fakeFiles.clear();
  jest.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

const TRANSCODED_VIDEO = `${DOCUMENTS}/show_s01e02.mp4`;

// No RunTimeTicks, as an item that reached the download path with only an ID
// can carry, so no transcode estimate exists to judge the file by.
const transcodedRecord: PendingDownload = {
  ...record,
  itemId: "item-2",
  videoFileName: "show_s01e02.mp4",
  item: { ...item, Id: "item-2", IndexNumber: 2 },
  mediaSource: {
    Size: 100_000_000,
    Bitrate: 15_000_000,
    TranscodingUrl: "/videos/item-2/stream.mp4",
  },
  maxBitrate: { key: "2 Mb/s", value: 2_000_000 },
};

// The same transcode with its runtime, so an estimate exists (990 MB for the
// hour at 2 Mb/s) and the file is judged at a tenth of it.
const TRANSCODED_RUNTIME_VIDEO = `${DOCUMENTS}/show_s01e03.mp4`;
const truncatedTranscodeRecord: PendingDownload = {
  ...transcodedRecord,
  itemId: "item-3",
  videoFileName: "show_s01e03.mp4",
  item: {
    ...item,
    Id: "item-3",
    IndexNumber: 3,
    RunTimeTicks: 36_000_000_000,
  },
};

// The estimate is a cap, not the size a CRF encode lands at, so a quarter of it
// is a complete file: it must be finalized and kept, not deleted as truncated.
const COMPLETE_TRANSCODE_VIDEO = `${DOCUMENTS}/show_s01e04.mp4`;
const quarterTranscodeRecord: PendingDownload = {
  ...truncatedTranscodeRecord,
  itemId: "item-4",
  videoFileName: "show_s01e04.mp4",
  item: {
    ...item,
    Id: "item-4",
    IndexNumber: 4,
    RunTimeTicks: 36_000_000_000,
  },
};

// Reconciliation runs once per JS runtime (see `hasReconciled` in the hook), so
// this spec can only settle one relaunch. Every outcome therefore rides on that
// single run: the truncated direct download and the truncated transcode, which
// the toast assertions pin, and the two complete transcodes below - one without
// runtime, one at a quarter of its estimate. Notification permission is
// undetermined in the double, so the failures have to reach the user as the
// toast fallback, as they do live.
describe("downloads that finished while the app was dead", () => {
  it("reports truncated downloads instead of dropping them silently, and finalizes complete transcodes", async () => {
    savePendingDownload(record);
    savePendingDownload(transcodedRecord);
    savePendingDownload(truncatedTranscodeRecord);
    savePendingDownload(quarterTranscodeRecord);
    fakeFiles.add(VIDEO);
    fakeFiles.setSize(VIDEO, 2048);
    fakeFiles.add(TRANSCODED_VIDEO);
    // A complete transcode at the chosen bitrate, far below the source Size.
    fakeFiles.setSize(TRANSCODED_VIDEO, 20_000_000);
    fakeFiles.add(TRANSCODED_RUNTIME_VIDEO);
    // A twentieth of the estimate: an early end, not a low-complexity encode.
    fakeFiles.setSize(TRANSCODED_RUNTIME_VIDEO, 50_000_000);
    fakeFiles.add(COMPLETE_TRANSCODE_VIDEO);
    // A quarter of the same estimate: what a CRF encode of the hour can weigh.
    fakeFiles.setSize(COMPLETE_TRANSCODE_VIDEO, 247_500_000);

    renderHook(() => useDownloadReconciliation({ setProcesses: jest.fn() }));

    await waitFor(() =>
      expect(jest.mocked(toast.error)).toHaveBeenCalledWith(
        expect.any(String),
        {
          id: getDownloadToastId("item-1"),
          description: expect.any(String),
          duration: DOWNLOAD_FAILURE_TOAST_DURATION_MS,
        },
      ),
    );
    await waitFor(() =>
      expect(jest.mocked(toast.error)).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ id: getDownloadToastId("item-3") }),
      ),
    );
    await waitFor(() =>
      expect(getDownloadedItemById("item-2")).toMatchObject({
        videoFileSize: 20_000_000,
      }),
    );
    await waitFor(() =>
      expect(getDownloadedItemById("item-4")).toMatchObject({
        videoFileSize: 247_500_000,
      }),
    );
    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(getDownloadedItemById("item-1")).toBeUndefined();
    expect(getPendingDownload("item-2")).toBeUndefined();
    expect(getPendingDownload("item-3")).toBeUndefined();
    expect(getDownloadedItemById("item-3")).toBeUndefined();
    expect(getPendingDownload("item-4")).toBeUndefined();
    for (const id of ["item-2", "item-4"]) {
      expect(jest.mocked(toast.error)).not.toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ id: getDownloadToastId(id) }),
      );
    }
    expect(fakeFiles.remaining()).toEqual([
      TRANSCODED_VIDEO,
      COMPLETE_TRANSCODE_VIDEO,
    ]);
  });
});
