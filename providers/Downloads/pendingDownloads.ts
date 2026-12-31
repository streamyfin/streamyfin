import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { File, Paths } from "expo-file-system";
import type { Bitrate } from "@/components/BitrateSelector";
import { LEGACY_PENDING_DOWNLOADS_KEY } from "@/constants/Downloads";
import type { DownloadActivityMetadata } from "@/modules/background-downloader";
import { logAndCaptureError } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import type { DownloadRecord } from "./store/types";
import type { MediaTimeSegment, TrickPlayData } from "./types";
import { isPlainFileName } from "./utils";

/**
 * What a version before the store kept of a download in flight. It is only read, to carry the
 * download over into the store (`door/carryPending.ts`). A finished title stays in it, so that going
 * back to that version finds its file; one the user gives up leaves it.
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

// readAll runs on every accessor call, so report corruption only once per
// session instead of flooding the log and Sentry.
let reportedCorruptStore = false;

function readAll(): Record<string, PendingDownload> {
  const raw = storage.getString(LEGACY_PENDING_DOWNLOADS_KEY);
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
  storage.set(LEGACY_PENDING_DOWNLOADS_KEY, JSON.stringify(records));
}

export function getPendingDownloads(): PendingDownload[] {
  return Object.values(readAll());
}

export function getPendingDownload(
  itemId: string,
): PendingDownload | undefined {
  return readAll()[itemId];
}

function removePendingDownload(itemId: string): void {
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
