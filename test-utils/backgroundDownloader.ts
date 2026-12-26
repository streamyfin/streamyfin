import type {
  ActiveDownload,
  BackgroundDownloaderModuleType,
  FailedDownload,
} from "@/modules/background-downloader/src/BackgroundDownloader.types";

type Call = [name: string, ...args: unknown[]];
type Listener = (event: unknown) => void;

let calls: Call[] = [];
let active: ActiveDownload[] = [];
let failed: FailedDownload[] = [];
let answer: (url: string) => number | Promise<number> = () => -1;
let pausedBytes: (path: string) => number | null | Promise<number | null> =
  () => null;
const listeners = new Map<string, Set<Listener>>();

/** What a spec sets up and reads back of {@link nativeDownloaderModule}. */
export const nativeDownloads = {
  /** Every call that changes something natively, in order. Queries are not in it. */
  calls: () => calls,
  callsTo: (name: string) => calls.filter(([called]) => called === name),
  /** The task the next downloads get: -1, the default, for one that waits its turn. */
  answerEnqueue: (next: typeof answer) => {
    answer = next;
  },
  /** The bytes a pause keeps of a file: null, the default, for one the queue does not have. */
  answerPause: (next: typeof pausedBytes) => {
    pausedBytes = next;
  },
  setActive: (downloads: ActiveDownload[]) => {
    active = downloads;
  },
  setFailed: (downloads: FailedDownload[]) => {
    failed = downloads;
  },
  emit: (event: string, payload: unknown) => {
    for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
  },
  clear: () => {
    calls = [];
    active = [];
    failed = [];
    answer = () => -1;
    pausedBytes = () => null;
    listeners.clear();
  },
};

const note =
  (name: string) =>
  (...args: unknown[]) => {
    calls.push([name, ...args]);
  };

/**
 * The native half of `modules/background-downloader`, so that a spec runs its real JS half:
 *
 *   jest.mock("@/modules/background-downloader/src/BackgroundDownloaderModule", () =>
 *     jest.requireActual("@/test-utils/backgroundDownloader").nativeDownloaderModule(),
 *   );
 */
export const nativeDownloaderModule = (): {
  __esModule: true;
  default: BackgroundDownloaderModuleType;
} => ({
  __esModule: true,
  default: {
    startDownload: async (...args) => {
      note("startDownload")(...args);
      return answer(args[0]);
    },
    enqueueDownload: async (...args) => {
      note("enqueueDownload")(...args);
      return answer(args[0]);
    },
    pauseDownload: async (taskId) => {
      note("pauseDownload")(taskId);
      return null;
    },
    pauseDownloadTo: async (destinationPath) => {
      note("pauseDownloadTo")(destinationPath);
      return pausedBytes(destinationPath);
    },
    takeFailedDownloads: async () => {
      const taken = failed;
      failed = [];
      return taken;
    },
    cancelDownload: note("cancelDownload"),
    cancelQueuedDownload: note("cancelQueuedDownload"),
    cancelAllDownloads: note("cancelAllDownloads"),
    getActiveDownloads: async () => active,
    forgetPausedDownload: note("forgetPausedDownload"),
    rejectLiveActivity: note("rejectLiveActivity"),
    setLiveActivityEnabled: () => {},
    getLiveActivityDirectory: () => null,
    addListener: (event, listener) => {
      const known = listeners.get(event) ?? new Set();
      listeners.set(event, known.add(listener));
      return { remove: () => known.delete(listener) } as ReturnType<
        BackgroundDownloaderModuleType["addListener"]
      >;
    },
  },
});
