import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { renderHook, waitFor } from "@testing-library/react-native";
import { toast } from "sonner-native";
import { DOWNLOAD_FAILURE_TOAST_DURATION_MS } from "@/constants/Downloads";
import type { PendingDownload } from "../pendingDownloads";
import { getDownloadToastId } from "../utils";

const mockDownloader = {
  getActiveDownloads: jest.fn(),
  enqueueDownload: jest.fn(),
  cancelQueuedDownload: jest.fn(),
  restorePausedDownload: jest.fn(),
};
jest.mock("@/modules", () => ({
  get BackgroundDownloader() {
    return mockDownloader;
  },
}));
jest.mock("@/utils/customHeaders", () =>
  jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
);

/**
 * Reconciliation runs once per JS runtime, so each spec loads it, and the stores it reads, in a
 * registry of its own. The fakes come from that registry too: they keep their state per module
 * instance.
 */
const load = () => {
  let loaded!: {
    useDownloadReconciliation: typeof import("./useDownloadReconciliation").useDownloadReconciliation;
    pending: typeof import("../pendingDownloads");
    database: typeof import("../database");
    fakeFiles: typeof import("@/test-utils/fileSystem").fakeFiles;
    DOCUMENTS: string;
  };
  // The renderer is outside the registry, so the hook must use its React.
  const react = jest.requireActual("react");
  const reactNative = jest.requireActual("react-native");
  jest.isolateModules(() => {
    jest.doMock("react", () => react);
    jest.doMock("react-native", () => reactNative);
    const fileSystem = require("@/test-utils/fileSystem");
    require("@/test-utils/mmkv").clearMmkv();
    fileSystem.fakeFiles.clear();
    loaded = {
      useDownloadReconciliation: require("./useDownloadReconciliation")
        .useDownloadReconciliation,
      pending: require("../pendingDownloads"),
      database: require("../database"),
      fakeFiles: fileSystem.fakeFiles,
      DOCUMENTS: fileSystem.DOCUMENTS,
    };
  });
  return loaded;
};

const record = (
  itemId: string,
  status: PendingDownload["status"],
): PendingDownload => ({
  itemId,
  status,
  enqueuedAt: "2026-11-12T00:00:00.000Z",
  inputUrl: `https://jellyfin.example/Items/${itemId}/Download`,
  videoFileName: `${itemId}.mp4`,
  item: { Id: itemId, Name: itemId, Type: "Movie" } as BaseItemDto,
  mediaSource: {},
  maxBitrate: { key: "Max", value: undefined },
  deviceId: "device",
});

beforeEach(() => {
  jest.clearAllMocks();
  mockDownloader.getActiveDownloads.mockResolvedValue([]);
  mockDownloader.enqueueDownload.mockResolvedValue(-1);
  jest.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

// Android keeps its pauses in memory. After a process death the queued record was re-enqueued
// into a native queue that no longer knew of the pause, and started behind the user's back.
it("hands native a forgotten pause before it re-enqueues anything", async () => {
  const { useDownloadReconciliation, pending } = load();
  pending.savePendingDownload(record("queued-item", "queued"));
  pending.savePendingDownload(record("paused-item", "paused"));
  const setProcesses = jest.fn();

  await renderHook(() => useDownloadReconciliation({ setProcesses }));
  await waitFor(() => expect(setProcesses).toHaveBeenCalled());

  expect(mockDownloader.restorePausedDownload).toHaveBeenCalledWith(
    "paused-item",
    record("paused-item", "paused").inputUrl,
    expect.stringMatching(/paused-item\.mp4$/),
  );
  expect(
    mockDownloader.restorePausedDownload.mock.invocationCallOrder[0],
  ).toBeLessThan(mockDownloader.enqueueDownload.mock.invocationCallOrder[0]);
  const [update] = setProcesses.mock.calls[0];
  expect(
    update([]).map((job: { id: string; status: string }) => [
      job.id,
      job.status,
    ]),
  ).toEqual(
    expect.arrayContaining([
      ["paused-item", "paused"],
      ["queued-item", "queued"],
    ]),
  );
});

// A resume that native started just before the app died never got to mark the record as
// downloading. Its transfer finished while JS was dead; restoring the pause hid the finished
// video and offered to download it again.
it("finalizes a paused record whose video finished while the app was dead", async () => {
  const { useDownloadReconciliation, pending, database, fakeFiles, DOCUMENTS } =
    load();
  pending.savePendingDownload(record("finished-item", "paused"));
  fakeFiles.add(`${DOCUMENTS}/finished-item.mp4`);
  fakeFiles.setSize(`${DOCUMENTS}/finished-item.mp4`, 1234);
  const setProcesses = jest.fn();
  const onDataChange = jest.fn();

  await renderHook(() =>
    useDownloadReconciliation({ setProcesses, onDataChange }),
  );
  await waitFor(() => expect(onDataChange).toHaveBeenCalled());

  expect(pending.getPendingDownload("finished-item")).toBeUndefined();
  expect(
    database.getAllDownloadedItems().map((item) => item.videoFileSize),
  ).toEqual([1234]);
  expect(mockDownloader.restorePausedDownload).not.toHaveBeenCalled();
  expect(setProcesses).not.toHaveBeenCalled();
});

// A transfer that ended early while the app was dead (a length-less stream cut after its
// header) left a header-only file where the finished video should be. Finalizing it would
// record an unplayable file as downloaded; dropping it silently left the download vanishing
// on relaunch, so it fails like the live completion path does. Notification permission is
// undetermined in the double, so the failure reaches the user as the toast fallback.
it("tells the user a download that ended early while the app was dead failed", async () => {
  const { useDownloadReconciliation, pending, database, fakeFiles, DOCUMENTS } =
    load();
  pending.savePendingDownload({
    ...record("truncated-item", "downloading"),
    mediaSource: { Size: 100_000_000 },
  });
  fakeFiles.add(`${DOCUMENTS}/truncated-item.mp4`);
  fakeFiles.setSize(`${DOCUMENTS}/truncated-item.mp4`, 2048);

  renderHook(() => useDownloadReconciliation({ setProcesses: jest.fn() }));

  await waitFor(() =>
    expect(jest.mocked(toast.error)).toHaveBeenCalledWith(expect.any(String), {
      id: getDownloadToastId("truncated-item"),
      description: expect.any(String),
      duration: DOWNLOAD_FAILURE_TOAST_DURATION_MS,
    }),
  );
  expect(pending.getPendingDownload("truncated-item")).toBeUndefined();
  expect(database.getAllDownloadedItems()).toEqual([]);
  expect(fakeFiles.remaining()).toEqual([]);
});

// Android killed mid-transfer: no native task, no finished file, but the .part and validator
// its pause would have kept are on disk. Dropping the record here threw away a download that
// provably continues; it becomes a pause at the partial's progress instead.
it("pauses a download whose process died over a continuable partial", async () => {
  const { useDownloadReconciliation, pending, fakeFiles, DOCUMENTS } = load();
  pending.savePendingDownload({
    ...record("killed-item", "downloading"),
    mediaSource: { Size: 10_000 },
  });
  fakeFiles.add(
    `${DOCUMENTS}/killed-item.mp4.part`,
    `${DOCUMENTS}/killed-item.mp4.part.validator`,
  );
  fakeFiles.setSize(`${DOCUMENTS}/killed-item.mp4.part`, 4000);
  const setProcesses = jest.fn();

  await renderHook(() => useDownloadReconciliation({ setProcesses }));
  await waitFor(() => expect(setProcesses).toHaveBeenCalled());

  expect(pending.getPendingDownload("killed-item")).toMatchObject({
    status: "paused",
    progress: 40,
    bytesDownloaded: 4000,
  });
  expect(mockDownloader.restorePausedDownload).toHaveBeenCalledWith(
    "killed-item",
    record("killed-item", "downloading").inputUrl,
    expect.stringMatching(/killed-item\.mp4$/),
  );
  const [update] = setProcesses.mock.calls[0];
  expect(
    update([]).map((job: { id: string; status: string }) => [
      job.id,
      job.status,
    ]),
  ).toEqual([["killed-item", "paused"]]);
});

// A resume a previous process began and JS never recorded: the record still says paused while
// native reports the transfer running. Adopting it keeps one transfer; starting another on the
// next Resume tap would write two tasks to one destination.
it("adopts a running native task for a persisted pause", async () => {
  const { useDownloadReconciliation, pending } = load();
  const saved = { ...record("resumed-item", "paused"), interruptedTaskId: 5 };
  pending.savePendingDownload(saved);
  mockDownloader.getActiveDownloads.mockResolvedValue([
    {
      taskId: 7,
      itemId: "resumed-item",
      url: saved.inputUrl,
      state: "running",
    },
  ]);
  const setProcesses = jest.fn();

  await renderHook(() => useDownloadReconciliation({ setProcesses }));
  await waitFor(() => expect(setProcesses).toHaveBeenCalled());

  expect(pending.getPendingDownload("resumed-item")).toMatchObject({
    status: "downloading",
    taskId: 7,
  });
});

// JS paused the item after the native snapshot was taken (its connection dropped during this
// loop): the snapshot still calls the interrupted task running, but native has stopped it.
// Writing downloading back would resurrect a card for a transfer that holds the queue.
it("keeps a pause received after the native snapshot", async () => {
  const { useDownloadReconciliation, pending } = load();
  const saved = {
    ...record("paused-during-loop", "paused"),
    interruptedTaskId: 7,
  };
  pending.savePendingDownload(saved);
  mockDownloader.getActiveDownloads.mockResolvedValue([
    {
      taskId: 7,
      itemId: "paused-during-loop",
      url: saved.inputUrl,
      state: "running",
    },
  ]);
  const setProcesses = jest.fn();

  await renderHook(() => useDownloadReconciliation({ setProcesses }));
  await waitFor(() => expect(setProcesses).toHaveBeenCalled());

  expect(pending.getPendingDownload("paused-during-loop")).toMatchObject({
    status: "paused",
  });
  expect(
    pending.getPendingDownload("paused-during-loop")?.taskId,
  ).toBeUndefined();
  const [update] = setProcesses.mock.calls[0];
  expect(update([])[0]).toMatchObject({
    id: "paused-during-loop",
    status: "paused",
  });
});

// A pause native reported with nothing kept (a failed resume-data write, expired data): the
// record can still carry the percentage of a file that was replaced, and a later process would
// restore the card as paused at a progress the next resume cannot reach. The native snapshot is
// what says so, and both the persisted and the displayed progress are reset from it.
it("resets the progress of a pause that kept nothing", async () => {
  const { useDownloadReconciliation, pending } = load();
  pending.savePendingDownload({
    ...record("unkept-item", "paused"),
    progress: 60,
    bytesDownloaded: 600,
    estimatedTotalSizeBytes: 1000,
  });
  mockDownloader.getActiveDownloads.mockResolvedValue([
    {
      taskId: -1,
      itemId: "unkept-item",
      url: record("unkept-item", "paused").inputUrl,
      state: "paused",
      kept: false,
    },
  ]);
  const setProcesses = jest.fn();

  await renderHook(() => useDownloadReconciliation({ setProcesses }));
  await waitFor(() => expect(setProcesses).toHaveBeenCalled());

  expect(pending.getPendingDownload("unkept-item")).toMatchObject({
    status: "paused",
    progress: 0,
    bytesDownloaded: 0,
    // The size line is not progress: it still describes the file being resumed.
    estimatedTotalSizeBytes: 1000,
  });
  const [update] = setProcesses.mock.calls[0];
  expect(update([])[0]).toMatchObject({
    id: "unkept-item",
    status: "paused",
    progress: 0,
    bytesDownloaded: 0,
  });
});

it("keeps the progress of a pause that kept its bytes", async () => {
  const { useDownloadReconciliation, pending } = load();
  pending.savePendingDownload({
    ...record("kept-item", "paused"),
    progress: 60,
    bytesDownloaded: 600,
    estimatedTotalSizeBytes: 1000,
  });
  mockDownloader.getActiveDownloads.mockResolvedValue([
    {
      taskId: -1,
      itemId: "kept-item",
      url: record("kept-item", "paused").inputUrl,
      state: "paused",
      kept: true,
    },
  ]);
  const setProcesses = jest.fn();

  await renderHook(() => useDownloadReconciliation({ setProcesses }));
  await waitFor(() => expect(setProcesses).toHaveBeenCalled());

  expect(pending.getPendingDownload("kept-item")).toMatchObject({
    status: "paused",
    progress: 60,
    bytesDownloaded: 600,
  });
  const [update] = setProcesses.mock.calls[0];
  expect(update([])[0]).toMatchObject({
    id: "kept-item",
    status: "paused",
    progress: 60,
  });
});

// Android lost the pause with the process, so the record is the only claim about its progress.
// With no partial left on disk the next resume starts from zero: restoring the card at the old
// percentage would promise bytes that are gone.
it("resets a forgotten pause whose partial is gone", async () => {
  const { useDownloadReconciliation, pending } = load();
  pending.savePendingDownload({
    ...record("gone-partial", "paused"),
    progress: 60,
    bytesDownloaded: 600,
  });
  const setProcesses = jest.fn();

  await renderHook(() => useDownloadReconciliation({ setProcesses }));
  await waitFor(() => expect(setProcesses).toHaveBeenCalled());

  expect(pending.getPendingDownload("gone-partial")).toMatchObject({
    status: "paused",
    progress: 0,
    bytesDownloaded: 0,
  });
  const [update] = setProcesses.mock.calls[0];
  expect(update([])[0]).toMatchObject({ id: "gone-partial", progress: 0 });
});

// The same forgotten pause, but its .part and validator survived: resuming continues those
// bytes, so the card keeps their percentage.
it("keeps a forgotten pause's progress while its partial is on disk", async () => {
  const { useDownloadReconciliation, pending, fakeFiles, DOCUMENTS } = load();
  pending.savePendingDownload({
    ...record("kept-partial", "paused"),
    progress: 60,
    bytesDownloaded: 600,
  });
  fakeFiles.add(
    `${DOCUMENTS}/kept-partial.mp4.part`,
    `${DOCUMENTS}/kept-partial.mp4.part.validator`,
  );
  fakeFiles.setSize(`${DOCUMENTS}/kept-partial.mp4.part`, 600);
  const setProcesses = jest.fn();

  await renderHook(() => useDownloadReconciliation({ setProcesses }));
  await waitFor(() => expect(setProcesses).toHaveBeenCalled());

  expect(pending.getPendingDownload("kept-partial")).toMatchObject({
    status: "paused",
    progress: 60,
    bytesDownloaded: 600,
  });
});

// A transcode's .part has no validator beside it (the server offered no ranges), so its bytes
// belong to no continuable file: the lost-download drop is still what happens to it.
it("still drops a lost download whose partial has no validator", async () => {
  const { useDownloadReconciliation, pending, fakeFiles, DOCUMENTS } = load();
  pending.savePendingDownload({
    ...record("transcoded-item", "downloading"),
    mediaSource: { TranscodingUrl: "/videos/transcoded-item/stream.mp4" },
  });
  fakeFiles.add(`${DOCUMENTS}/transcoded-item.mp4.part`);
  fakeFiles.setSize(`${DOCUMENTS}/transcoded-item.mp4.part`, 4000);
  const setProcesses = jest.fn();

  renderHook(() => useDownloadReconciliation({ setProcesses }));

  await waitFor(() =>
    expect(pending.getPendingDownload("transcoded-item")).toBeUndefined(),
  );
  expect(setProcesses).not.toHaveBeenCalled();
  expect(fakeFiles.remaining()).toEqual([]);
});
