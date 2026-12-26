import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { renderHook, waitFor } from "@testing-library/react-native";
import { toast } from "sonner-native";
import type {
  ActiveDownload,
  FailedDownload,
} from "@/modules/background-downloader";
import { given } from "@/test-utils/downloadDoor";
import {
  type AskedDownload,
  findOnItsWay,
  putOnItsWay,
} from "@/test-utils/downloadsOnTheirWay";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import { stubReactNative } from "@/test-utils/reactNative";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { store } from "@/utils/store";
import { clearAllDownloadedItems, getDownloadedItemById } from "../database";
import { getRecord, resetStoreCache } from "../store/store";
import type { JobStatus } from "../types";
import { getDownloadToastId } from "../utils";
import { useDownloadReconciliation } from "./useDownloadReconciliation";

const mockCancelQueued = jest.fn();
const mockEnqueue = jest.fn(async (..._args: unknown[]) => -1);
let mockActive: ActiveDownload[] = [];
let mockFailed: FailedDownload[] = [];
let mockQueries = 0;
let mockCannotList = false;
jest.mock("@/modules/background-downloader", () => ({
  __esModule: true,
  managedDownload: (options: unknown) => options,
  default: {
    cancelQueuedDownload: (url: string) => mockCancelQueued(url),
    enqueueDownload: (...args: unknown[]) => mockEnqueue(...args),
    takeFailedDownloads: async () => mockFailed,
    cancelDownload: () => {},
    forgetPausedDownload: () => {},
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
  ...jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
  getHeadersForUrl: () => mockHeaders,
}));

const URL = "https://jellyfin.example/Items/item-1/Download";
const FILM = `${DOCUMENTS}/film.mkv`;
const HEADERS = { "X-Proxy": "secret" };

// It was running when the process died, so native has it back in its queue, with what it had
// downloaded, and the task it had is gone.
const record: AskedDownload = {
  itemId: "item-1",
  status: "downloading",
  taskId: 1,
  enqueuedAt: "2026-12-23T10:00:00.000Z",
  inputUrl: URL,
  videoFileName: "film.mkv",
  item: { Id: "item-1", Name: "Film", Type: "Movie" } as BaseItemDto,
  mediaSource: { Id: "item-1" },
  deviceId: "device",
} as AskedDownload;

async function relaunch() {
  const setProcesses = jest.fn();
  await renderHook(() => useDownloadReconciliation({ setProcesses }));
  await waitFor(() => expect(setProcesses).toHaveBeenCalled());
}

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
  clearAllDownloadedItems();
  fakeFiles.clear();
  mockCancelQueued.mockClear();
  mockEnqueue.mockReset().mockResolvedValue(-1);
  mockHeaders = undefined;
  mockFailed = [];
  mockCannotList = false;
  store.set(apiAtom, makeApi());
  store.set(userAtom, { Id: "user-1" });
  mockActive = [{ taskId: -1, url: URL, itemId: "item-1", state: "queued" }];
  putOnItsWay(record);
});

describe("a download that native still has in its queue", () => {
  // Android deletes the partial file of a download that is cancelled.
  test("is left alone on Android, which keeps its headers with it", async () => {
    stubReactNative({ OS: "android" });
    mockHeaders = HEADERS;
    await relaunch();

    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(mockCancelQueued).not.toHaveBeenCalled();
  });

  test("takes its headers on iOS without leaving its place", async () => {
    stubReactNative({ OS: "ios" });
    mockHeaders = HEADERS;
    await relaunch();

    expect(mockCancelQueued).not.toHaveBeenCalled();
    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    expect(mockEnqueue.mock.calls[0]?.[0]).toBe(URL);
    expect(mockEnqueue.mock.calls[0]?.[3]).toEqual(HEADERS);
  });

  // Task ids start over with the process: a cancel would stop another download.
  test("no longer goes by the task of the last process", async () => {
    stubReactNative({ OS: "android" });
    await relaunch();

    expect(findOnItsWay("item-1")).toMatchObject({ status: "queued" });
    expect(findOnItsWay("item-1")?.taskId).toBeUndefined();
  });

  // Native could not read its address back, and waits for the app to give it again.
  test("is asked for again when native lost its address", async () => {
    stubReactNative({ OS: "android" });
    mockActive = [{ taskId: -1, url: "", itemId: "item-1", state: "queued" }];
    await relaunch();

    expect(mockEnqueue.mock.calls[0]?.[0]).toBe(URL);
    expect(findOnItsWay("item-1")).toMatchObject({ status: "queued" });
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
    const first = await renderHook(() => useDownloadReconciliation(props));
    await waitFor(() => expect(processes).toHaveLength(1));
    // Nothing ended, so there is no list to refresh.
    expect(onDataChange).not.toHaveBeenCalled();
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
    expect(findOnItsWay("item-1")).toBeUndefined();
    expect(onDataChange).toHaveBeenCalled();
  });

  // Its response had no length, so only the size of its source tells.
  test("a download that was cut short meanwhile is not in the library, and says so", async () => {
    await openTwice(() => {
      mockActive = [];
      putOnItsWay({
        ...record,
        mediaSource: { Id: "item-1", Size: 100_000_000 },
        hasContentLength: false,
      });
      fakeFiles.add(FILM);
      fakeFiles.setSize(FILM, 2048);
    });

    await waitFor(() => expect(processes).toEqual([]));
    expect(getDownloadedItemById("item-1")).toBeUndefined();
    expect(findOnItsWay("item-1")).toBeUndefined();
    expect(fakeFiles.remaining()).not.toContain(FILM);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          id: getDownloadToastId("item-1"),
          description: "home.downloads.failure.connection",
        }),
      ),
    );
  });

  // The screens never left, so their listeners heard everything.
  test("a language change is not the screens coming back", async () => {
    const props = { setProcesses };
    const screens = await renderHook(() => useDownloadReconciliation(props));
    await waitFor(() => expect(processes).toHaveLength(1));
    mockQueries = 0;
    mockTranslate = (key) => key;
    await screens.rerender(undefined);

    expect(mockQueries).toBe(0);
  });

  test("a download that failed meanwhile does not stay on screen, and says so", async () => {
    await openTwice(() => {
      mockActive = [];
      mockFailed = [
        {
          itemId: "item-1",
          destinationPath: `/documents/${record.videoFileName}`,
          failure: { kind: "http", status: 404 },
          keptBytes: 0,
          failedAt: Date.now(),
        },
      ];
    });

    await waitFor(() => expect(processes).toEqual([]));
    expect(findOnItsWay("item-1")).toBeUndefined();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ id: getDownloadToastId("item-1") }),
      ),
    );
  });

  // A record does not have to say what it downloads.
  test("a failure that cannot be named does not hide the next one", async () => {
    const failure = { kind: "http", status: 404 } as const;
    await openTwice(() => {
      mockActive = [];
      given("running", { itemId: "nameless", media: undefined });
      // Put again, as they are told in the order of the store.
      putOnItsWay(record);
      mockFailed = [
        {
          itemId: "nameless",
          destinationPath: "/documents/nameless.src.mkv",
          failure,
          keptBytes: 0,
          failedAt: Date.now(),
        },
        {
          itemId: "item-1",
          destinationPath: `/documents/${record.videoFileName}`,
          failure,
          keptBytes: 0,
          failedAt: Date.now(),
        },
      ];
    });

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ id: getDownloadToastId("item-1") }),
      ),
    );
    expect(getRecord("nameless.src")?.state).toBe("failed");
  });

  // Swiped away on iOS, or its queue unreadable: it used to be given up without a word.
  test("a download native lost meanwhile is asked for again", async () => {
    await openTwice(() => {
      mockActive = [];
    });

    await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
    expect(processes).toMatchObject([{ id: "item-1", status: "queued" }]);
  });

  test("a download that still runs keeps its progress and is not asked for again", async () => {
    await openTwice(() => {
      processes = processes.map((process) => ({ ...process, progress: 42 }));
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(processes).toMatchObject([{ id: "item-1", progress: 42 }]);
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  test("a version asked for again does not take the transfer of the older one", async () => {
    await openTwice(() => {
      putOnItsWay({
        ...record,
        videoFileName: "item-1.newer.mp4",
        status: "queued",
        taskId: undefined,
      });
      mockActive = [
        {
          taskId: 1,
          url: URL,
          itemId: "item-1",
          state: "running",
          destinationPath: `/documents/${record.videoFileName}`,
        },
      ];
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(findOnItsWay("item-1")).toMatchObject({ status: "queued" });
    expect(findOnItsWay("item-1")?.taskId).toBeUndefined();
  });

  // The app saves a download before it hands it over: native may be about to know it, and takes a
  // second one to the same file for the first.
  test("a download that native does not know yet stays in line", async () => {
    await openTwice(() => {
      mockActive = [];
      putOnItsWay({ ...record, status: "queued", taskId: undefined });
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(mockEnqueue.mock.calls.map(([, path]) => path)).toEqual([
      `/documents/${record.videoFileName}`,
    ]);
    expect(mockCancelQueued).not.toHaveBeenCalled();
    expect(processes).toMatchObject([{ id: "item-1", status: "queued" }]);
    expect(findOnItsWay("item-1")).toMatchObject({ status: "queued" });
  });

  // The launch could not tell whether it still ran, so its absence now proves no failure.
  test("a download the launch could not ask about is not dropped, but asked for again", async () => {
    mockCannotList = true;
    await openTwice(() => {
      expect(mockEnqueue).not.toHaveBeenCalled();
      mockCannotList = false;
      mockActive = [];
    });

    await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
    expect(findOnItsWay("item-1")).toMatchObject({ status: "queued" });
    expect(processes).toMatchObject([{ id: "item-1", status: "queued" }]);
  });

  // It is in no native queue until its turn comes, which is not a failure either.
  test("a download that the launch has yet to hand back is not dropped, nor asked for twice", async () => {
    mockActive = [];
    putOnItsWay({ ...record, itemId: "item-2", videoFileName: "film-2.mkv" });
    let answer = (_taskId: number) => {};
    mockEnqueue.mockImplementation(async (_url, path) => {
      mockActive.push({
        taskId: -1,
        url: URL,
        itemId: path === "/documents/film.mkv" ? "item-1" : "item-2",
        state: "queued",
      });
      return -1;
    });
    mockEnqueue.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const props = { setProcesses };
    const first = await renderHook(() => useDownloadReconciliation(props));
    await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
    await first.unmount();
    await renderHook(() => useDownloadReconciliation(props));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    mockActive.push({
      taskId: -1,
      url: URL,
      itemId: "item-1",
      state: "queued",
    });
    answer(-1);

    await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockEnqueue.mock.calls.map(([, path]) => path)).toEqual([
      "/documents/film.mkv",
      "/documents/film-2.mkv",
    ]);
    expect(findOnItsWay("item-1")).toMatchObject({ status: "queued" });
    expect(findOnItsWay("item-2")).toMatchObject({ status: "queued" });
  });
});
