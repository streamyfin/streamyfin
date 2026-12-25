import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { File, Paths } from "expo-file-system";
import type { Bitrate } from "@/components/BitrateSelector";
import type { DownloadActivityMetadata } from "@/modules/background-downloader";
import { logAndCaptureError } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { addDownloadedItem } from "./database";
import type { DownloadRecord } from "./store/types";
import type { DownloadedItem, MediaTimeSegment, TrickPlayData } from "./types";
import { isPlainFileName } from "./utils";

/**
 * Persisted record of an in-flight download, written at enqueue time and removed on completion.
 *
 * This is what lets a download survive the death of the JS runtime. The native layer keeps
 * transferring after the app is killed and moves the file into place on relaunch, but the
 * downloads database entry used to be assembled from in-memory React state — so a download that
 * finished while JS was dead produced a file on disk the app never learned about. Everything the
 * final `DownloadedItem` needs is known at enqueue time except the file size, which is read from
 * the file itself; persisting it here makes completion bookkeeping possible at any later point,
 * including a cold start (see `useDownloadReconciliation`).
 */
export interface PendingDownload {
  /** Jellyfin item id; the record key, and how native events are correlated back. */
  itemId: string;
  /** `queued` until the native started event fires, then `downloading`. */
  status: "queued" | "downloading";
  enqueuedAt: string;
  /** Native task id, known once the download actually starts. */
  taskId?: number;
  /**
   * Whether the response said how long it is, known from its first progress event. Kept here
   * because a file that finished while JS was dead is judged after the relaunch.
   */
  hasContentLength?: boolean;
  inputUrl: string;
  /**
   * File name inside the app Documents directory. Deliberately never an absolute path — the iOS
   * container path changes between app updates, so absolute paths go stale.
   */
  videoFileName: string;
  item: BaseItemDto;
  mediaSource: MediaSourceInfo;
  maxBitrate: Bitrate;
  deviceId: string;
  trickPlayData?: TrickPlayData;
  introSegments?: MediaTimeSegment[];
  creditSegments?: MediaTimeSegment[];
  recapSegments?: MediaTimeSegment[];
  commercialSegments?: MediaTimeSegment[];
  previewSegments?: MediaTimeSegment[];
  audioStreamIndex?: number;
  subtitleStreamIndex?: number;
  /** Metadata originally handed to native; reused when re-enqueueing after a relaunch. */
  activityMetadata?: DownloadActivityMetadata;
}

const PENDING_DOWNLOADS_KEY = "downloads.pending.v1.json";

// readAll runs on every accessor call, so report corruption only once per
// session instead of flooding the log and Sentry.
let reportedCorruptStore = false;

function readAll(): Record<string, PendingDownload> {
  const raw = storage.getString(PENDING_DOWNLOADS_KEY);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, PendingDownload>;
  } catch (error) {
    // Falling back to {} forgets every in-flight download, so make the
    // corruption visible instead of losing them silently.
    if (!reportedCorruptStore) {
      reportedCorruptStore = true;
      logAndCaptureError("Pending-downloads store is corrupt", error);
    }
    return {};
  }
}

function writeAll(records: Record<string, PendingDownload>): void {
  storage.set(PENDING_DOWNLOADS_KEY, JSON.stringify(records));
}

export function getPendingDownloads(): PendingDownload[] {
  return Object.values(readAll());
}

export function getPendingDownload(
  itemId: string,
): PendingDownload | undefined {
  return readAll()[itemId];
}

export function savePendingDownload(record: PendingDownload): void {
  const records = readAll();
  records[record.itemId] = record;
  writeAll(records);
}

export function updatePendingDownload(
  itemId: string,
  patch: Partial<PendingDownload>,
): void {
  const records = readAll();
  const existing = records[itemId];
  if (!existing) return;
  records[itemId] = { ...existing, ...patch };
  writeAll(records);
}

export function removePendingDownload(itemId: string): void {
  const records = readAll();
  if (!(itemId in records)) return;
  delete records[itemId];
  writeAll(records);
}

/**
 * Forgets what a record was carried over from, for a title the user gives up: the previous version
 * would download it again. Told by the file, as another version of the item can have waited there.
 */
export function removePendingDownloadOf({
  itemId,
  files,
}: DownloadRecord): void {
  const video = files.find(({ role }) => role === "media")?.relativePath;
  if (video && getPendingDownload(itemId)?.videoFileName === video) {
    removePendingDownload(itemId);
  }
}

/**
 * URI of the video file a pending download writes to (derived, never stored).
 *
 * Throws when the stored name is not a plain file name. A record saved before the name builders
 * cleaned what the server sends can still carry a path, and this URI is where native writes the
 * video and what a finished download later deletes.
 */
export function pendingDownloadFileUri(record: PendingDownload): string {
  if (!isPlainFileName(record.videoFileName)) {
    throw new Error("Pending download has an unsafe video file name");
  }
  return new File(Paths.document, record.videoFileName).uri;
}

/**
 * Whether a native transfer to `filePath` is the one `record` waits for. The item id alone does
 * not tell: one version of an item can be cancelled and another started before native has let go
 * of the first. Only the name counts, since an update can move the iOS container.
 */
export function isTransferOf(
  record: PendingDownload,
  filePath: string,
): boolean {
  return filePath.split("/").pop() === record.videoFileName;
}

/**
 * Turns a pending record into a permanent downloads-database entry and removes the record.
 *
 * `isTranscoded` can be passed when the live progress events already told us (no Content-Length);
 * after a relaunch that signal is gone and the presence of a TranscodingUrl is the fallback.
 *
 * Returns the downloads it took the place of in the database. Their files are still on disk:
 * `finishDownload` removes them.
 */
export function finalizePendingDownload(
  record: PendingDownload,
  videoFileSize: number,
  isTranscoded?: boolean,
): DownloadedItem[] {
  const downloadedItem: DownloadedItem = {
    item: record.item,
    mediaSource: record.mediaSource,
    videoFilePath: pendingDownloadFileUri(record),
    videoFileSize,
    videoFileName: record.videoFileName,
    trickPlayData: record.trickPlayData,
    introSegments: record.introSegments,
    creditSegments: record.creditSegments,
    recapSegments: record.recapSegments,
    commercialSegments: record.commercialSegments,
    previewSegments: record.previewSegments,
    userData: {
      audioStreamIndex: record.audioStreamIndex ?? 0,
      subtitleStreamIndex: record.subtitleStreamIndex ?? -1,
      isTranscoded: isTranscoded ?? !!record.mediaSource.TranscodingUrl,
    },
  };

  const replaced = addDownloadedItem(downloadedItem);
  removePendingDownload(record.itemId);

  return replaced;
}
