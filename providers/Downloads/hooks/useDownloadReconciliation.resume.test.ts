import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { renderHook, waitFor } from "@testing-library/react-native";
import type { ActiveDownload } from "@/modules";
import { clearMmkv } from "@/test-utils/mmkv";
import { stubReactNative } from "@/test-utils/reactNative";
import {
  getPendingDownload,
  type PendingDownload,
  savePendingDownload,
} from "../pendingDownloads";

const mockCancelQueued = jest.fn();
const mockEnqueue = jest.fn(async (..._args: unknown[]) => -1);
let mockActive: ActiveDownload[] = [];
jest.mock("@/modules", () => ({
  BackgroundDownloader: {
    cancelQueuedDownload: (url: string) => mockCancelQueued(url),
    enqueueDownload: (...args: unknown[]) => mockEnqueue(...args),
    getActiveDownloads: async () => mockActive,
  },
}));

let mockHeaders: Record<string, string> | undefined;
jest.mock("@/utils/customHeaders", () => ({
  getHeadersForUrl: () => mockHeaders,
}));

const URL = "https://jellyfin.example/Items/item-1/Download";
const HEADERS = { "X-Proxy": "secret" };

// It was running when the process died, so native has it back in its queue, with what it had
// downloaded, and the task it had is gone.
const record: PendingDownload = {
  itemId: "item-1",
  status: "downloading",
  taskId: 1,
  enqueuedAt: "2026-12-23T10:00:00.000Z",
  inputUrl: URL,
  videoFileName: "film.mkv",
  item: { Id: "item-1", Name: "Film", Type: "Movie" } as BaseItemDto,
  mediaSource: { Id: "item-1" },
  deviceId: "device",
} as PendingDownload;

/**
 * A new launch of the app. The hook works once per JS runtime, so each launch loads it anew, with
 * the React and the records of this file.
 */
async function relaunch() {
  const setProcesses = jest.fn();
  const shared = {
    react: jest.requireActual("react"),
    reactNative: jest.requireActual("react-native"),
    pendingDownloads: jest.requireActual("../pendingDownloads"),
  };
  let useDownloadReconciliation: typeof import("./useDownloadReconciliation").useDownloadReconciliation;
  jest.isolateModules(() => {
    jest.doMock("react", () => shared.react);
    jest.doMock("react-native", () => shared.reactNative);
    jest.doMock("../pendingDownloads", () => shared.pendingDownloads);
    ({ useDownloadReconciliation } = require("./useDownloadReconciliation"));
  });
  await renderHook(() => useDownloadReconciliation({ setProcesses }));
  await waitFor(() => expect(setProcesses).toHaveBeenCalled());
}

beforeEach(() => {
  clearMmkv();
  mockCancelQueued.mockClear();
  mockEnqueue.mockClear();
  mockHeaders = undefined;
  mockActive = [{ taskId: -1, url: URL, itemId: "item-1", state: "queued" }];
  savePendingDownload(record);
});

describe("a download that native still has in its queue", () => {
  // Android deletes the partial file of a download that is cancelled.
  test("takes its headers on Android without losing what it has", async () => {
    stubReactNative({ OS: "android" });
    mockHeaders = HEADERS;
    await relaunch();

    expect(mockEnqueue.mock.calls[0]?.[0]).toBe(URL);
    expect(mockEnqueue.mock.calls[0]?.[3]).toEqual(HEADERS);
    expect(mockCancelQueued).not.toHaveBeenCalled();
  });

  // iOS adds a second one instead of refreshing the first.
  test("is taken out of the iOS queue before it goes back with its headers", async () => {
    stubReactNative({ OS: "ios" });
    mockHeaders = HEADERS;
    await relaunch();

    expect(mockCancelQueued).toHaveBeenCalledWith(URL);
    expect(mockEnqueue).toHaveBeenCalledTimes(1);
  });

  // Task ids start over with the process: a cancel would stop another download.
  test("no longer goes by the task of the last process", async () => {
    stubReactNative({ OS: "android" });
    await relaunch();

    expect(getPendingDownload("item-1")).toMatchObject({ status: "queued" });
    expect(getPendingDownload("item-1")?.taskId).toBeUndefined();
  });

  // Native could not read its address back, and waits for the app to give it again.
  test("is asked for again when native lost its address", async () => {
    stubReactNative({ OS: "android" });
    mockActive = [{ taskId: -1, url: "", itemId: "item-1", state: "queued" }];
    await relaunch();

    expect(mockEnqueue.mock.calls[0]?.[0]).toBe(URL);
    expect(getPendingDownload("item-1")).toMatchObject({ status: "queued" });
  });
});
