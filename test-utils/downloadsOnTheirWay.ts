import { isOnItsWay } from "@/providers/Downloads/door/processes";
import {
  getTransfer,
  putTransfer,
} from "@/providers/Downloads/door/transferStore";
import type { PendingDownload } from "@/providers/Downloads/pendingDownloads";
import {
  isFinished,
  toRecord,
} from "@/providers/Downloads/store/downloadedItem";
import { resolveFileUri } from "@/providers/Downloads/store/files";
import {
  deleteRecord,
  listRecords,
  putRecord,
  putRequest,
} from "@/providers/Downloads/store/store";
import type { DownloadedItem } from "@/providers/Downloads/types";
import { addDownloadedItem } from "./downloadedItems";

/** A download in one piece, for the specs of the hooks. The store keeps it in three. */
export type AskedDownload = PendingDownload;

/** What a spec compares of one: its files and its state, and the task native has it under. */
export const seenAs = ({
  itemId,
  status,
  taskId,
  videoFileName,
}: Pick<AskedDownload, "itemId" | "status" | "taskId" | "videoFileName">) => ({
  itemId,
  status,
  taskId,
  videoFileName,
});

const toItem = (asked: AskedDownload, videoFileSize: number) => {
  // The version is in the name of the file, but for an older one.
  const [, version, extension] = asked.videoFileName.split(".");
  const download: DownloadedItem = {
    ...asked,
    mediaSource: extension
      ? { Id: version, ...asked.mediaSource }
      : asked.mediaSource,
    videoFilePath: resolveFileUri({
      location: "internal",
      relativePath: asked.videoFileName,
    }),
    videoFileSize,
    userData: {
      audioStreamIndex: asked.audioStreamIndex ?? 0,
      subtitleStreamIndex: asked.subtitleStreamIndex ?? -1,
      isTranscoded: !!asked.mediaSource.TranscodingUrl,
    },
  };
  return download;
};

/** The title is no longer on its way, in any version. */
export function forgetOnItsWay(itemId: string): void {
  for (const record of listRecords()) {
    if (record.itemId === itemId && !isFinished(record)) {
      deleteRecord(record.id);
    }
  }
}

/**
 * Puts a title in the store as native has it, in place of another version of it on its way. Asked
 * for by `user-1`: one of another account than the one signed in would be left alone.
 */
export function putOnItsWay(asked: AskedDownload): void {
  forgetOnItsWay(asked.itemId);
  const { record, request } = toRecord(
    toItem(asked, 0),
    asked.itemId,
    Date.parse(asked.enqueuedAt),
  );
  putRequest({ ...request, userId: "user-1" });
  putTransfer(record.id, {
    url: asked.inputUrl,
    taskId: asked.taskId,
    hasContentLength: asked.hasContentLength,
    deviceId: asked.deviceId,
    maxBitrate: asked.maxBitrate,
    activityMetadata: asked.activityMetadata,
  });
  putRecord({
    ...record,
    state: asked.status === "downloading" ? "running" : "queued",
    lastError: undefined,
  });
}

/** The title as {@link seenAs} would show it. Undefined once it is over, failed included. */
export function findOnItsWay(
  itemId: string,
): ReturnType<typeof seenAs> | undefined {
  const record = listRecords().find(
    (each) => each.itemId === itemId && isOnItsWay(each),
  );
  if (!record) return undefined;
  const video = record.files.find(({ role }) => role === "media");
  return {
    itemId,
    status: record.state === "running" ? "downloading" : "queued",
    taskId: getTransfer(record.id)?.taskId,
    videoFileName: video?.relativePath ?? "",
  };
}

/** Lists a title as downloaded. Returns those it takes the place of. */
export const addFinished = (asked: AskedDownload, videoFileSize: number) =>
  addDownloadedItem(toItem(asked, videoFileSize));
