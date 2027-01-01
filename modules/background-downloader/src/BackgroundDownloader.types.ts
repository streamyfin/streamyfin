import type { EventSubscription } from "expo-modules-core";
import type { TransferFailure } from "@/providers/Downloads/engine/types";

export interface DownloadProgressEvent {
  taskId: number;
  bytesWritten: number;
  totalBytes: number;
  progress: number;
  /** Jellyfin item id, echoed from the metadata passed at enqueue time (absent without metadata). */
  itemId?: string;
}

export interface DownloadCompleteEvent {
  taskId: number;
  filePath: string;
  url: string;
  /** Jellyfin item id, echoed from the metadata passed at enqueue time (absent without metadata). */
  itemId?: string;
}

/** The download is over. Native does not try it again by itself. */
export interface DownloadErrorEvent {
  taskId: number;
  error: string;
  /** Why, as a kind. Absent where the native side only has a sentence. */
  failure?: TransferFailure;
  /** What a new start can resume from, 0 for nothing. */
  keptBytes?: number;
  /** Jellyfin item id, echoed from the metadata passed at enqueue time (absent without metadata). */
  itemId?: string;
}

/**
 * The transfer stopped and native starts it again by itself, under the same task id. Only a
 * download enqueued with {@link ManagedDownloadOptions} gets one.
 */
export interface DownloadRetryingEvent {
  taskId: number;
  failure: TransferFailure;
  keptBytes: number;
  /** When the next try is due, in ms since the epoch. Absent when it waits for something else. */
  retryAt?: number;
  /** Jellyfin item id, echoed from the metadata passed at enqueue time (absent without metadata). */
  itemId?: string;
}

/** How native tries a download again, with the app closed as well. */
export interface DownloadRetryPolicy {
  /** New tries in a row for a transfer that broke while the server was there. */
  limit: number;
  delaysMs: number[];
  /** Between two tries once the delays above are used up. */
  intervalMs: number;
  /** A cut this recent is put down to the network when the network goes. */
  networkLossGraceMs: number;
}

/** What makes native keep a download going instead of reporting its first failure. */
export interface ManagedDownloadOptions {
  /** Whether the server converts the file: such a transfer starts over each time. */
  transcoded: boolean;
  /**
   * Where to resume. At 0, the app no longer counts on what an earlier transfer left. For a
   * download already in the queue, native may still resume from it once it has checked that the
   * server's file is the same.
   */
  keptBytes: number;
  allowMetered: boolean;
  retry: DownloadRetryPolicy;
}

/** A download that failed for good, kept for an app that was not there to hear it. */
export interface FailedDownload {
  itemId?: string;
  destinationPath: string;
  failure: TransferFailure;
  keptBytes: number;
  /** In ms since the epoch. */
  failedAt: number;
}

export interface DownloadStartedEvent {
  taskId: number;
  url: string;
  /** Jellyfin item id, echoed from the metadata passed at enqueue time (absent without metadata). */
  itemId?: string;
}

export interface ActiveDownload {
  /** Native task id; `-1` for queued entries, which have no task yet. */
  taskId: number;
  /** Empty when Android can no longer read it back: the download waits to be enqueued again. */
  url: string;
  /** Jellyfin item id, echoed from the metadata passed at enqueue time (absent without metadata). */
  itemId?: string;
  destinationPath?: string;
  /**
   * `running` for the transfer in flight, `queued` for entries waiting behind it, `waiting` for
   * one that waits for its server, a network or room. Only a download enqueued with
   * {@link ManagedDownloadOptions} waits.
   */
  state?: "running" | "queued" | "waiting";
}

/**
 * Everything the iOS Live Activity and the Android notification need in order to render without a JS
 * runtime.
 *
 * Both are driven from native code, which keeps working once the JS runtime is gone — so nothing here
 * can be resolved lazily later. In particular `labels` carries pre-translated strings, keeping i18n
 * in `translations/*.json` instead of duplicating it in native code.
 */
export interface DownloadActivityMetadata {
  itemId: string;
  title: string;
  /** iOS only. */
  subtitle: string;
  /** iOS only. File name inside the directory returned by `getLiveActivityDirectory()`. */
  posterFileName?: string;
  /** Fallback total used when the server sends no Content-Length (transcoded downloads). */
  estimatedTotalBytes?: number;
  /**
   * Localized labels keyed by state: `downloading` | `completed` | `failed` | `queued` |
   * `waiting_server` | `no_space` | `stalled` (iOS only). On Android, `channel` names the notification channel.
   */
  labels: Record<string, string>;
  /** iOS only. How long a transfer goes without a byte before it is said to be stalled. */
  stallAfterMs?: number;
}

export interface BackgroundDownloaderModuleType {
  startDownload(
    url: string,
    destinationPath?: string,
    metadata?: DownloadActivityMetadata,
    headers?: Record<string, string>,
  ): Promise<number>;
  /** Android only. */
  startCacheDownload?(
    url: string,
    destinationPath?: string,
    metadata?: DownloadActivityMetadata,
    headers?: Record<string, string>,
  ): Promise<number>;
  enqueueDownload(
    url: string,
    destinationPath?: string,
    metadata?: DownloadActivityMetadata,
    headers?: Record<string, string>,
    options?: ManagedDownloadOptions,
  ): Promise<number>;
  pauseDownload(taskId: number): Promise<number | null>;
  pauseDownloadTo(destinationPath: string): Promise<number | null>;
  takeFailedDownloads(): Promise<FailedDownload[]>;
  cancelDownload(taskId: number): void;
  cancelQueuedDownload(url: string): void;
  cancelAllDownloads(): void;
  getActiveDownloads(): Promise<ActiveDownload[]>;
  /** iOS only — absent from the Android module. */
  forgetPausedDownload?(destinationPath: string): void;
  /** iOS only — absent from the Android module. */
  setLiveActivityEnabled?(enabled: boolean): void;
  /** iOS only — absent from the Android module. */
  rejectLiveActivity?(itemId: string): void;
  /** iOS only — absent from the Android module. */
  getLiveActivityDirectory?(): string | null;
  addListener(
    eventName: string,
    listener: (event: any) => void,
  ): EventSubscription;
}
