import { renderHook, waitFor } from "@testing-library/react-native";
import { toast } from "sonner-native";
import {
  type AskedDownload,
  addFinished,
  findOnItsWay,
  forgetOnItsWay,
  putOnItsWay,
} from "@/test-utils/downloadsOnTheirWay";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";
import { transcodedMp4 } from "@/test-utils/mp4";

const mockGetActiveDownloads = jest.fn();
const mockEnqueueDownload = jest.fn();
const mockCancelQueuedDownload = jest.fn();
// Not a jest.fn: the run is in beforeAll, and clearMocks would forget its calls.
const mockRejectedActivities: string[] = [];
jest.mock("@/modules/background-downloader", () => ({
  __esModule: true,
  managedDownload: (options: unknown) => options,
  default: {
    takeFailedDownloads: async () => [],
    cancelDownload: () => {},
    forgetPausedDownload: () => {},
    getActiveDownloads: () => mockGetActiveDownloads(),
    enqueueDownload: (...args: unknown[]) => mockEnqueueDownload(...args),
    cancelQueuedDownload: (url: string) => mockCancelQueuedDownload(url),
    rejectLiveActivity: (itemId: string) => mockRejectedActivities.push(itemId),
  },
}));
const mockHeaders = { "X-Proxy-Auth": "token" };
jest.mock("@/utils/customHeaders", () => ({
  ...jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
  getHeadersForUrl: (url: string) =>
    url.startsWith("https://proxied.example/") ? mockHeaders : undefined,
}));

import { DOWNLOAD_FAILURE_TOAST_DURATION_MS } from "@/constants/Downloads";
import { makeApi } from "@/test-utils/jellyfinApi";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { store } from "@/utils/store";
import {
  clearAllDownloadedItems,
  getAllDownloadedItems,
  getDownloadedItemById,
} from "../database";
import { listRecords, putRecord, resetStoreCache } from "../store/store";
import { getDownloadToastId } from "../utils";
import { useDownloadReconciliation } from "./useDownloadReconciliation";

const pending = (
  itemId: string,
  videoFileName: string,
  overrides: Partial<AskedDownload> = {},
): AskedDownload => ({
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

const episode = (itemId: string, videoFileName: string): AskedDownload =>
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

/** A direct download whose response had no length, so the size of its source is its measure. */
const direct = (itemId: string, videoFileName: string): AskedDownload =>
  pending(itemId, videoFileName, {
    status: "downloading",
    mediaSource: { Size: 100_000_000 },
    hasContentLength: false,
  });

/** A transcode of an hour: only its own media says how far it got. */
const transcode = (itemId: string): AskedDownload =>
  pending(itemId, `${itemId}.source-1.mp4`, {
    status: "downloading",
    item: { Id: itemId, Type: "Movie", RunTimeTicks: 36_000_000_000 },
    mediaSource: {
      Size: 100_000_000,
      Bitrate: 15_000_000,
      TranscodingUrl: `/videos/${itemId}/stream.mp4`,
    },
    maxBitrate: { key: "2 Mb/s", value: 2_000_000 },
  });

const documents = (name: string) => `${DOCUMENTS}/${name}`;

const addSized = (name: string, bytes: number) => {
  fakeFiles.add(documents(name));
  fakeFiles.setSize(documents(name), bytes);
};

/** The download of `itemId` fails, and the user starts one again while the run is waiting. */
const startAgain = (itemId: string, videoFileName: string) => {
  forgetOnItsWay(itemId);
  putOnItsWay(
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
  const failureToasts = new Map<unknown, unknown>();
  const completeMedia = transcodedMp4({ mediaSeconds: 3600 });

  beforeAll(async () => {
    clearMmkv();
    resetStoreCache();
    clearAllDownloadedItems();
    fakeFiles.clear();
    store.set(apiAtom, makeApi());
    store.set(userAtom, { Id: "user-1" });
    jest.spyOn(console, "log").mockImplementation(() => {});
    // Notification permission is undetermined in the double, so a failure falls back to a toast.
    jest.mocked(toast.error).mockImplementation((_title, options) => {
      failureToasts.set(options?.id, options);
      return "";
    });

    putOnItsWay(pending("restarted", "restarted.source-2.mp4"));
    putOnItsWay(pending("older", "some_movie_1999.mp4"));
    putOnItsWay(
      pending("proxied", "proxied.source-1.mp4", {
        inputUrl: "https://proxied.example/Items/proxied/Download",
      }),
    );
    putOnItsWay(episode("settled", "show_s01e01.mp4"));
    putOnItsWay(episode("replacing", "replacing.source-1.mp4"));
    // Named after its title by an older version, like the first copy of the episode.
    putOnItsWay(pending("same-name", "show_s01e01.mp4"));
    putOnItsWay(
      pending("other-version", "other-version.source-1.mp4", {
        status: "downloading",
      }),
    );
    putOnItsWay(
      pending("same-version", "same-version.source-1.mp4", {
        status: "downloading",
      }),
    );
    putOnItsWay(pending("refused", "refused.source-1.mp4"));
    putOnItsWay(pending("accepted", "accepted.source-1.mp4"));

    // Finished while the app was dead, whole or cut short.
    putOnItsWay(direct("cut", "cut.source-1.mp4"));
    addSized("cut.source-1.mp4", 2048);
    // Without a runtime there is nothing to compare its media with.
    putOnItsWay({
      ...transcode("no-runtime"),
      item: { Id: "no-runtime", Type: "Movie" },
    });
    addSized("no-runtime.source-1.mp4", 20_000_000);
    putOnItsWay(transcode("cut-transcode"));
    // It had its new try already.
    for (const cut of listRecords()) {
      if (cut.itemId === "cut-transcode") putRecord({ ...cut, attempts: 1 });
    }
    fakeFiles.add(documents("cut-transcode.source-1.mp4"));
    fakeFiles.setContent(
      documents("cut-transcode.source-1.mp4"),
      transcodedMp4({ mediaSeconds: 3 }),
    );
    putOnItsWay(transcode("whole-transcode"));
    fakeFiles.add(documents("whole-transcode.source-1.mp4"));
    fakeFiles.setContent(
      documents("whole-transcode.source-1.mp4"),
      completeMedia,
    );
    // Cut short too, but next to a finished download: the other version of its item, then
    // another movie an older version put on the same file.
    addFinished(pending("two-versions", "two-versions.source-1.mp4"), 1);
    addSized("two-versions.source-1.mp4", 1);
    putOnItsWay(direct("two-versions", "two-versions.source-2.mp4"));
    addSized("two-versions.source-2.mp4", 2048);
    addFinished(pending("same-title", "same_title_1999.mp4"), 1);
    putOnItsWay(direct("cut-same-title", "same_title_1999.mp4"));
    addSized("same_title_1999.mp4", 2048);

    mockGetActiveDownloads.mockImplementation(async () => {
      // Both copies of the episode finish, and the second takes the place of the first.
      addSized("show_s01e01.mp4", 1);
      addSized("replacing.source-1.mp4", 1);
      addFinished(episode("settled", "show_s01e01.mp4"), 1);
      addFinished(episode("replacing", "replacing.source-1.mp4"), 1);
      startAgain("other-version", "other-version.source-2.mp4");
      startAgain("same-version", "same-version.source-1.mp4");

      return [
        running(7, "restarted", "/documents/restarted.source-1.mp4"),
        {
          ...running(
            8,
            "older",
            "/old-container/Documents/some_movie_1999.mp4",
          ),
          url: "https://jellyfin.example/Items/older/Download",
        },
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

  afterAll(() => {
    store.set(apiAtom, null);
    store.set(userAtom, null);
    jest.restoreAllMocks();
  });

  // One version was cancelled and another started, and the app was killed before native had acted
  // on either.
  it("does not take a transfer for the download of another version of the item", () => {
    expect(enqueued.has("/documents/restarted.source-2.mp4")).toBe(true);
    expect(findOnItsWay("restarted")).toMatchObject({ taskId: 9 });
  });

  // iOS can move the app's container with an update, and the name was made from the title then.
  it("finds a transfer again under an older name and in an older container", () => {
    expect(findOnItsWay("older")).toMatchObject({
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
      expect(findOnItsWay(itemId)).toMatchObject({
        status: "queued",
        videoFileName,
      });
    },
  );

  it("does not give a download started during the run the task of the old one", () => {
    expect(findOnItsWay("accepted")).toMatchObject({
      videoFileName: "accepted.source-2.mp4",
    });
    expect(findOnItsWay("accepted")?.taskId).toBeUndefined();
  });

  it.each(["cut", "cut-transcode"])(
    "drops a download that is cut short and says so: %s",
    (itemId) => {
      expect(findOnItsWay(itemId)).toBeUndefined();
      expect(getDownloadedItemById(itemId)).toBeUndefined();
      expect(fakeFiles.remaining()).not.toContain(
        documents(`${itemId}.source-1.mp4`),
      );
      expect(failureToasts.get(getDownloadToastId(itemId))).toEqual({
        id: getDownloadToastId(itemId),
        description: expect.any(String),
        duration: DOWNLOAD_FAILURE_TOAST_DURATION_MS,
      });
      // Native may still show it as downloaded.
      expect(mockRejectedActivities).toContain(itemId);
    },
  );

  // A complete encode can weigh a fraction of its bitrate cap, and doubt is no proof of a cut.
  it.each([
    [
      "whose media reaches the runtime",
      "whole-transcode",
      completeMedia.length,
    ],
    ["that cannot be compared with a runtime", "no-runtime", 20_000_000],
  ])("finishes a transcode %s", (_label, itemId, videoFileSize) => {
    expect(findOnItsWay(itemId)).toBeUndefined();
    expect(getDownloadedItemById(itemId)).toMatchObject({ videoFileSize });
    expect(fakeFiles.remaining()).toContain(
      documents(`${itemId}.source-1.mp4`),
    );
    expect(failureToasts.has(getDownloadToastId(itemId))).toBe(false);
    expect(mockRejectedActivities).not.toContain(itemId);
  });

  it("keeps the finished version of an item when the other one is cut short", () => {
    expect(findOnItsWay("two-versions")).toBeUndefined();
    expect(getDownloadedItemById("two-versions")).toMatchObject({
      videoFileName: "two-versions.source-1.mp4",
    });
    expect(fakeFiles.remaining()).toContain(
      documents("two-versions.source-1.mp4"),
    );
    expect(fakeFiles.remaining()).not.toContain(
      documents("two-versions.source-2.mp4"),
    );
  });

  it("leaves a cut file on disk when a finished download is on it too", () => {
    expect(findOnItsWay("cut-same-title")).toBeUndefined();
    expect(getDownloadedItemById("same-title")).toBeDefined();
    expect(fakeFiles.remaining()).toContain(documents("same_title_1999.mp4"));
  });
});
