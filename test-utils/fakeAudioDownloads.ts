import { fakeFiles } from "@/test-utils/fileSystem";

/**
 * `@/modules` double for the audio storage's downloads: a spec says when a
 * file moves on, arrives or fails, by the item it was started for.
 */

type Listener = (event: Record<string, unknown>) => void;
const listeners: Record<string, Listener | undefined> = {};
const tasks = new Map<string, { taskId: number; path: string }>();
let lastTaskId = 0;

const taskOf = (itemId: string) => {
  const task = tasks.get(itemId);
  if (!task) throw new Error(`${itemId} was not started`);
  return task;
};

const listenTo = (type: string) => (listener: Listener) => {
  listeners[type] = listener;
  return { remove() {} };
};

export const audioDownloadsModule = {
  BackgroundDownloader: {
    startDownload: async (_url: string, path: string) => {
      lastTaskId += 1;
      const itemId = path.split("/").pop()?.split(".")[0] ?? "";
      tasks.set(itemId, { taskId: lastTaskId, path });
      return lastTaskId;
    },
    cancelDownload: (taskId: number) => {
      for (const [itemId, task] of tasks)
        if (task.taskId === taskId) tasks.delete(itemId);
    },
    addCompleteListener: listenTo("complete"),
    addErrorListener: listenTo("error"),
    addProgressListener: listenTo("progress"),
  },
};

export const fakeAudioDownloads = {
  /** The items native still works on. */
  running: () => [...tasks.keys()],
  progress: (itemId: string, progress: number) =>
    listeners.progress?.({ taskId: taskOf(itemId).taskId, progress }),
  complete: (itemId: string) => {
    const { taskId, path } = taskOf(itemId);
    tasks.delete(itemId);
    fakeFiles.add(`file://${path}`);
    listeners.complete?.({ taskId, filePath: path });
  },
  fail: (itemId: string) => {
    const { taskId } = taskOf(itemId);
    tasks.delete(itemId);
    listeners.error?.({ taskId, error: "connection lost" });
  },
};
