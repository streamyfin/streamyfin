import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { renderHook, waitFor } from "@testing-library/react-native";
import { toast } from "sonner-native";
import type { ActiveDownload } from "@/modules";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";
import { stubReactNative } from "@/test-utils/reactNative";
import { clearAllDownloadedItems, getDownloadedItemById } from "../database";
import {
  getPendingDownload,
  type PendingDownload,
  savePendingDownload,
} from "../pendingDownloads";
import type { JobStatus } from "../types";
import { getDownloadToastId } from "../utils";

const mockCancelQueued = jest.fn();
const mockEnqueue = jest.fn(async (..._args: unknown[]) => -1);
let mockActive: ActiveDownload[] = [];
let mockQueries = 0;
let mockCannotList = false;
jest.mock("@/modules", () => ({
  BackgroundDownloader: {
    cancelQueuedDownload: (url: string) => mockCancelQueued(url),
    enqueueDownload: (...args: unknown[]) => mockEnqueue(...args),
    getActiveDownloads: async () => {
      mockQueries += 1;
      if (mockCannotList) throw new Error("no list");
      return mockActive;
    },
    rejectLiveActivity: () => {},
  },
}));

// A language change gives every screen another `t`.
let mockTranslate = (key: string) => key;
jest.mock("react-i18next", () => ({
  ...jest.requireActual("react-i18next"),
  useTranslation: () => ({ t: mockTranslate }),
}));

let mockHeaders: Record<string, string> | undefined;
jest.mock("@/utils/customHeaders", () => ({
  getHeadersForUrl: () => mockHeaders,
}));

const URL = "https://jellyfin.example/Items/item-1/Download";
const FILM = `${DOCUMENTS}/film.mkv`;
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
 * A new launch of the app. The hook knows the first screens of a JS runtime, so each launch loads
 * it anew, with the React, the records and the disk of this file.
 */
function launch() {
  const shared = {
    react: jest.requireActual("react"),
    reactNative: jest.requireActual("react-native"),
    fileSystem: jest.requireActual("expo-file-system"),
    toast: { toast },
    pendingDownloads: jest.requireActual("../pendingDownloads"),
  };
  let loaded!: typeof import("./useDownloadReconciliation");
  jest.isolateModules(() => {
    jest.doMock("react", () => shared.react);
    jest.doMock("react-native", () => shared.reactNative);
    jest.doMock("expo-file-system", () => shared.fileSystem);
    jest.doMock("sonner-native", () => shared.toast);
    jest.doMock("../pendingDownloads", () => shared.pendingDownloads);
    loaded = require("./useDownloadReconciliation");
  });
  return loaded.useDownloadReconciliation;
}

async function relaunch() {
  const setProcesses = jest.fn();
  const useDownloadReconciliation = launch();
  await renderHook(() => useDownloadReconciliation({ setProcesses }));
  await waitFor(() => expect(setProcesses).toHaveBeenCalled());
}

beforeEach(() => {
  clearMmkv();
  clearAllDownloadedItems();
  fakeFiles.clear();
  mockCancelQueued.mockClear();
  mockEnqueue.mockClear();
  mockHeaders = undefined;
  mockCannotList = false;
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

  // iOS has lost its headers: it must not start before it has them again.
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
    // Android goes on with it by itself.
    expect(mockEnqueue).not.toHaveBeenCalled();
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

// Swiped away while a download keeps the process alive, Android drops the screens and keeps the
// JS. What ended in between told nobody, as the listeners are part of the screens.
describe("the screens come back in the same JS", () => {
  let processes: JobStatus[];
  const setProcesses = (updater: (prev: JobStatus[]) => JobStatus[]) => {
    processes = updater(processes);
  };

  async function openTwice(whileAway: () => void) {
    const onDataChange = jest.fn();
    const props = { setProcesses, onDataChange };
    const useDownloadReconciliation = launch();
    const first = await renderHook(() => useDownloadReconciliation(props));
    await waitFor(() => expect(processes).toHaveLength(1));
    await first.unmount();
    whileAway();
    mockEnqueue.mockClear();
    await renderHook(() => useDownloadReconciliation(props));
    return onDataChange;
  }

  beforeEach(() => {
    stubReactNative({ OS: "android" });
    processes = [];
    mockActive = [{ taskId: 1, url: URL, itemId: "item-1", state: "running" }];
  });

  test("a download that ended meanwhile is in the library, no longer at its last percent", async () => {
    const onDataChange = await openTwice(() => {
      mockActive = [];
      fakeFiles.add(FILM);
      fakeFiles.setSize(FILM, 1);
    });

    await waitFor(() => expect(processes).toEqual([]));
    expect(getDownloadedItemById("item-1")).toBeDefined();
    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(onDataChange).toHaveBeenCalled();
  });

  // Its response had no length, so only the size of its source tells.
  test("a download that was cut short meanwhile is not in the library, and says so", async () => {
    await openTwice(() => {
      mockActive = [];
      savePendingDownload({
        ...record,
        mediaSource: { Id: "item-1", Size: 100_000_000 },
        hasContentLength: false,
      });
      fakeFiles.add(FILM);
      fakeFiles.setSize(FILM, 2048);
    });

    await waitFor(() => expect(processes).toEqual([]));
    expect(getDownloadedItemById("item-1")).toBeUndefined();
    expect(getPendingDownload("item-1")).toBeUndefined();
    expect(fakeFiles.remaining()).not.toContain(FILM);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ id: getDownloadToastId("item-1") }),
      ),
    );
  });

  // The screens never left, so their listeners heard everything.
  test("a language change is not the screens coming back", async () => {
    const useDownloadReconciliation = launch();
    const props = { setProcesses };
    const screens = await renderHook(() => useDownloadReconciliation(props));
    await waitFor(() => expect(processes).toHaveLength(1));
    mockQueries = 0;
    mockTranslate = (key) => key;
    await screens.rerender(undefined);

    expect(mockQueries).toBe(0);
  });

  test("a download that failed meanwhile does not stay on screen", async () => {
    await openTwice(() => {
      mockActive = [];
    });

    await waitFor(() => expect(processes).toEqual([]));
    expect(getPendingDownload("item-1")).toBeUndefined();
  });

  test("a download that still runs keeps its progress and is not asked for again", async () => {
    await openTwice(() => {
      processes = processes.map((process) => ({ ...process, progress: 42 }));
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(processes).toMatchObject([{ id: "item-1", progress: 42 }]);
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  // The app saves a download before it hands it over: native may be about to know it.
  test("a download that native does not know yet is left to the one who asked", async () => {
    await openTwice(() => {
      mockActive = [];
      savePendingDownload({ ...record, status: "queued", taskId: undefined });
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(getPendingDownload("item-1")).toMatchObject({ status: "queued" });
  });

  // The launch could not tell whether it still ran, so its absence now proves no failure.
  test("a download left for the next launch is still there for it", async () => {
    mockCannotList = true;
    await openTwice(() => {
      mockCannotList = false;
      mockActive = [];
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(getPendingDownload("item-1")).toEqual(record);
  });

  // It is in no native queue until its turn comes, which is not a failure either.
  test("a download that the launch has yet to hand back is not dropped", async () => {
    mockActive = [];
    savePendingDownload({ ...record, itemId: "item-2" });
    let answer = (_taskId: number) => {};
    mockEnqueue.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const useDownloadReconciliation = launch();
    const props = { setProcesses };
    const first = await renderHook(() => useDownloadReconciliation(props));
    await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
    await first.unmount();
    await renderHook(() => useDownloadReconciliation(props));
    await new Promise((resolve) => setTimeout(resolve, 50));
    answer(-1);

    await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(2));
    expect(getPendingDownload("item-1")).toMatchObject({ status: "queued" });
    expect(getPendingDownload("item-2")).toMatchObject({ status: "queued" });
  });
});
