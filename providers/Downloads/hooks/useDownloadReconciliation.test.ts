import { renderHook, waitFor } from "@testing-library/react-native";
import { fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";

const mockGetActiveDownloads = jest.fn();
const mockEnqueueDownload = jest.fn();
jest.mock("@/modules", () => ({
  BackgroundDownloader: {
    getActiveDownloads: () => mockGetActiveDownloads(),
    enqueueDownload: (...args: unknown[]) => mockEnqueueDownload(...args),
  },
}));

import {
  getPendingDownload,
  type PendingDownload,
  savePendingDownload,
} from "../pendingDownloads";
import { useDownloadReconciliation } from "./useDownloadReconciliation";

const pending = (itemId: string, videoFileName: string): PendingDownload => ({
  itemId,
  status: "queued",
  enqueuedAt: "2026-10-04T12:00:00.000Z",
  inputUrl: `https://jellyfin.example/Items/${itemId}/Download`,
  videoFileName,
  item: { Id: itemId, Type: "Movie" },
  mediaSource: {},
  maxBitrate: { key: "Max", value: undefined },
  deviceId: "device-1",
});

// The hook settles the records once per JS runtime, so both cases share its one run.
describe("a transfer native still runs after a relaunch", () => {
  // Jest clears the mocks before each test, so what the run enqueued is kept here.
  const enqueued: unknown[] = [];

  beforeAll(async () => {
    clearMmkv();
    fakeFiles.clear();
    jest.spyOn(console, "log").mockImplementation(() => {});
    savePendingDownload(pending("restarted", "restarted.source-2.mp4"));
    savePendingDownload(pending("older", "some_movie_1999.mp4"));
    mockGetActiveDownloads.mockResolvedValue([
      {
        taskId: 7,
        itemId: "restarted",
        url: "",
        state: "running",
        destinationPath: "/documents/restarted.source-1.mp4",
      },
      {
        taskId: 8,
        itemId: "older",
        url: "",
        state: "running",
        destinationPath: "/old-container/Documents/some_movie_1999.mp4",
      },
    ]);
    mockEnqueueDownload.mockImplementation(async (_url, destination) => {
      enqueued.push(destination);
      return 9;
    });

    const setProcesses = jest.fn();
    await renderHook(() => useDownloadReconciliation({ setProcesses }));
    await waitFor(() => expect(setProcesses).toHaveBeenCalled());
  });

  afterAll(() => jest.restoreAllMocks());

  // One version was cancelled and another started, and the app was killed before native had acted
  // on either.
  it("is not taken for the download of another version of the item", () => {
    expect(enqueued).toEqual(["/documents/restarted.source-2.mp4"]);
    expect(getPendingDownload("restarted")).toMatchObject({ taskId: 9 });
  });

  // iOS can move the app's container with an update, and the name was made from the title then.
  it("is found again under an older name and in an older container", () => {
    expect(getPendingDownload("older")).toMatchObject({
      status: "downloading",
      taskId: 8,
    });
  });
});
