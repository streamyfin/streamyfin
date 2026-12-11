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

// Reconciliation runs once per JS runtime (see `hasReconciled` in the hook), so
// this spec can only settle one relaunch: the truncated one, which is the
// regression. Notification permission is undetermined in the double, so the
// failure has to reach the user as the toast fallback, as it does live.
describe("a download that ended early while the app was dead", () => {
  it("tells the user it failed instead of dropping it silently", async () => {
    savePendingDownload(record);
    fakeFiles.add(VIDEO);
    fakeFiles.setSize(VIDEO, 2048);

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
    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(getDownloadedItemById("item-1")).toBeUndefined();
    expect(fakeFiles.remaining()).toEqual([]);
  });
});
