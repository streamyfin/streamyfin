import { renderHook, waitFor } from "@testing-library/react-native";
import { File } from "expo-file-system";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";

const mockGetActiveDownloads = jest.fn();
const mockEnqueueDownload = jest.fn();
const mockCancelQueuedDownload = jest.fn();
jest.mock("@/modules", () => ({
  BackgroundDownloader: {
    getActiveDownloads: () => mockGetActiveDownloads(),
    enqueueDownload: (...args: unknown[]) => mockEnqueueDownload(...args),
    cancelQueuedDownload: (url: string) => mockCancelQueuedDownload(url),
  },
}));
const mockHeaders = { "X-Proxy-Auth": "token" };
jest.mock("@/utils/customHeaders", () => ({
  ...jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
  getHeadersForUrl: (url: string) =>
    url.startsWith("https://proxied.example/") ? mockHeaders : undefined,
}));

import { clearAllDownloadedItems, getAllDownloadedItems } from "../database";
import { finishDownload } from "../finishDownload";
import {
  getPendingDownload,
  type PendingDownload,
  removePendingDownload,
  savePendingDownload,
} from "../pendingDownloads";
import { useDownloadReconciliation } from "./useDownloadReconciliation";

const pending = (
  itemId: string,
  videoFileName: string,
  overrides: Partial<PendingDownload> = {},
): PendingDownload => ({
  itemId,
  status: "queued",
  enqueuedAt: "2026-10-04T12:00:00.000Z",
  inputUrl: `https://jellyfin.example/Items/${itemId}/Download`,
  videoFileName,
  item: { Id: itemId, Type: "Movie" },
  mediaSource: {},
  maxBitrate: { key: "Max", value: undefined },
  deviceId: "device-1",
  ...overrides,
});

const episode = (itemId: string, videoFileName: string): PendingDownload =>
  pending(itemId, videoFileName, {
    status: "downloading",
    item: {
      Id: itemId,
      Type: "Episode",
      SeriesId: "series-1",
      ParentIndexNumber: 1,
      IndexNumber: 1,
    },
  });

/** The download of `itemId` fails, and the user starts one again while the run is waiting. */
const startAgain = (itemId: string, videoFileName: string) => {
  removePendingDownload(itemId);
  savePendingDownload(
    pending(itemId, videoFileName, { enqueuedAt: "2026-10-04T12:05:00.000Z" }),
  );
};

const running = (taskId: number, itemId: string, destinationPath: string) => ({
  taskId,
  itemId,
  url: "",
  state: "running",
  destinationPath,
});

// The hook settles the records once per JS runtime, so every case shares its one run.
describe("the downloads a relaunch finds", () => {
  // Jest clears the mocks before each test, so what the run enqueued is kept here.
  const enqueued = new Map<string, unknown>();

  beforeAll(async () => {
    clearMmkv();
    clearAllDownloadedItems();
    fakeFiles.clear();
    jest.spyOn(console, "log").mockImplementation(() => {});
    // The double has no sizes, and an empty file does not count as a finished download.
    Object.defineProperty(File.prototype, "size", { get: () => 1 });

    savePendingDownload(pending("restarted", "restarted.source-2.mp4"));
    savePendingDownload(pending("older", "some_movie_1999.mp4"));
    savePendingDownload(
      pending("proxied", "proxied.source-1.mp4", {
        inputUrl: "https://proxied.example/Items/proxied/Download",
      }),
    );
    savePendingDownload(episode("settled", "show_s01e01.mp4"));
    savePendingDownload(episode("replacing", "replacing.source-1.mp4"));
    // Named after its title by an older version, like the first copy of the episode.
    savePendingDownload(pending("same-name", "show_s01e01.mp4"));
    savePendingDownload(
      pending("other-version", "other-version.source-1.mp4", {
        status: "downloading",
      }),
    );
    savePendingDownload(
      pending("same-version", "same-version.source-1.mp4", {
        status: "downloading",
      }),
    );
    savePendingDownload(pending("refused", "refused.source-1.mp4"));
    savePendingDownload(pending("accepted", "accepted.source-1.mp4"));

    mockGetActiveDownloads.mockImplementation(async () => {
      // Both copies of the episode finish, and the second takes the place of the first.
      fakeFiles.add(
        `${DOCUMENTS}/show_s01e01.mp4`,
        `${DOCUMENTS}/replacing.source-1.mp4`,
      );
      finishDownload(episode("settled", "show_s01e01.mp4"), 1);
      finishDownload(episode("replacing", "replacing.source-1.mp4"), 1);
      startAgain("other-version", "other-version.source-2.mp4");
      startAgain("same-version", "same-version.source-1.mp4");

      return [
        running(7, "restarted", "/documents/restarted.source-1.mp4"),
        running(8, "older", "/old-container/Documents/some_movie_1999.mp4"),
        running(6, "proxied", "/documents/proxied.source-1.mp4"),
        {
          ...running(-1, "proxied", "/documents/proxied.source-1.mp4"),
          state: "queued",
        },
      ];
    });
    mockEnqueueDownload.mockImplementation(
      async (_url, destination, _metadata, headers) => {
        enqueued.set(destination, headers);
        if (destination.includes("refused")) {
          startAgain("refused", "refused.source-2.mp4");
          throw new Error("refused");
        }
        if (destination.includes("accepted")) {
          startAgain("accepted", "accepted.source-2.mp4");
        }
        return 9;
      },
    );

    const setProcesses = jest.fn();
    await renderHook(() => useDownloadReconciliation({ setProcesses }));
    await waitFor(() => expect(setProcesses).toHaveBeenCalled());
  });

  afterAll(() => jest.restoreAllMocks());

  // One version was cancelled and another started, and the app was killed before native had acted
  // on either.
  it("does not take a transfer for the download of another version of the item", () => {
    expect(enqueued.has("/documents/restarted.source-2.mp4")).toBe(true);
    expect(getPendingDownload("restarted")).toMatchObject({ taskId: 9 });
  });

  // iOS can move the app's container with an update, and the name was made from the title then.
  it("finds a transfer again under an older name and in an older container", () => {
    expect(getPendingDownload("older")).toMatchObject({
      status: "downloading",
      taskId: 8,
    });
  });

  // The same version was cancelled and started again. The queued transfer has lost its headers.
  it("goes by the queued transfer when an older one of the same file still runs", () => {
    expect(enqueued.get("/documents/proxied.source-1.mp4")).toEqual(
      mockHeaders,
    );
  });

  it("keeps the copy that took the place of a download finished during the run", () => {
    expect(
      getAllDownloadedItems()
        .filter(({ item }) => item.Type === "Episode")
        .map(({ item }) => item.Id),
    ).toEqual(["replacing"]);
    expect(fakeFiles.remaining()).toContain(
      `${DOCUMENTS}/replacing.source-1.mp4`,
    );
  });

  it.each([
    ["another version of the item", "other-version.source-2.mp4"],
    ["the same version", "same-version.source-1.mp4"],
    [
      "another version, when native refuses the old one",
      "refused.source-2.mp4",
    ],
  ])(
    "keeps the record of a download started during the run, for %s",
    (_label, videoFileName) => {
      const [itemId] = videoFileName.split(".");
      expect(getPendingDownload(itemId)).toMatchObject({
        status: "queued",
        videoFileName,
      });
    },
  );

  it("does not give a download started during the run the task of the old one", () => {
    expect(getPendingDownload("accepted")).toMatchObject({
      videoFileName: "accepted.source-2.mp4",
    });
    expect(getPendingDownload("accepted")?.taskId).toBeUndefined();
  });
});
