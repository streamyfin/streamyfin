import type { EventSubscription } from "expo-modules-core";
import { Platform } from "react-native";
import {
  DOWNLOAD_NETWORK_LOSS_GRACE_MS,
  DOWNLOAD_RETRY_DELAYS_MS,
  DOWNLOAD_RETRY_INTERVAL_MS,
} from "@/constants/Downloads";
import { retryLimit } from "@/providers/Downloads/engine/retryPolicy";
import type {
  ActiveDownload,
  DownloadActivityMetadata,
  DownloadCompleteEvent,
  DownloadErrorEvent,
  DownloadProgressEvent,
  DownloadRetryingEvent,
  DownloadStartedEvent,
  FailedDownload,
  ManagedDownloadOptions,
} from "./src/BackgroundDownloader.types";
import BackgroundDownloaderModule from "./src/BackgroundDownloaderModule";

/**
 * The options of a download that native keeps going by itself. The delays and limits are read
 * here, so that a try made with the app closed follows the same policy as the engine.
 *
 * @param triesMade New tries the title already had, which native does not know of.
 */
export const managedDownload = (
  options: Omit<ManagedDownloadOptions, "retry">,
  triesMade = 0,
): ManagedDownloadOptions => ({
  ...options,
  retry: {
    limit: Math.max(0, retryLimit(options.transcoded) - triesMade),
    delaysMs: DOWNLOAD_RETRY_DELAYS_MS,
    intervalMs: DOWNLOAD_RETRY_INTERVAL_MS,
    networkLossGraceMs: DOWNLOAD_NETWORK_LOSS_GRACE_MS,
  },
});

export interface BackgroundDownloader {
  /**
   * @param headers Custom proxy auth headers for a server behind an access
   * gateway. They are not kept: this download ends with the process.
   * @param userInitiated Whether the user explicitly requested the file.
   */
  startDownload(
    url: string,
    destinationPath?: string,
    metadata?: DownloadActivityMetadata,
    headers?: Record<string, string>,
    userInitiated?: boolean,
  ): Promise<number>;
  /**
   * Adds a download to the queue, which runs one at a time. A destination already waiting in it
   * keeps its place and takes the new address and headers; one already running is left alone.
   * Rejects when another item already has that destination.
   *
   * @param headers Custom proxy auth headers for a server behind an access gateway. Android keeps
   * them with the queue, encrypted, in a private file that is never backed up, until the download
   * ends. iOS does not: a download that outlives the process waits, as `queued`, for the app to
   * enqueue it again with them. `Authorization` is not one of them, iOS makes it again from the
   * address.
   * @param options From {@link managedDownload}. Without them, the first failure is final.
   */
  enqueueDownload(
    url: string,
    destinationPath?: string,
    metadata?: DownloadActivityMetadata,
    headers?: Record<string, string>,
    options?: ManagedDownloadOptions,
  ): Promise<number>;
  /**
   * Takes a download out of the native queue and keeps what can be resumed: one that runs, which is
   * stopped first, or one that waits between two tries.
   *
   * @returns the bytes kept, or `null` when native does not have that task (any more).
   */
  pauseDownload(taskId: number): Promise<number | null>;
  /**
   * {@link pauseDownload} for a download known by its file, which also finds one that has no task
   * yet: still in line, or put back in it by a relaunch.
   *
   * @returns the bytes kept, 0 for nothing, or `null` when the queue has no such file.
   */
  pauseDownloadTo(destinationPath: string): Promise<number | null>;
  /**
   * The managed downloads that failed for good, with or without the app there to hear it. Each is
   * returned once.
   */
  takeFailedDownloads(): Promise<FailedDownload[]>;
  /**
   * iOS only; no-op elsewhere. Deletes the bytes kept for a download the user gives up while it is
   * paused, or after it failed for good with `keptBytes` above 0: it is in no native queue, so the
   * cancel calls do not find it. On Android those bytes are a partial file the app can delete. Does
   * nothing for a download still in the queue.
   */
  forgetPausedDownload(destinationPath: string): void;
  cancelDownload(taskId: number): void;
  /** Also takes out a download that waits. */
  cancelQueuedDownload(url: string): void;
  cancelAllDownloads(): void;
  getActiveDownloads(): Promise<ActiveDownload[]>;

  /** iOS only; no-op elsewhere. Ends any live activity when turned off. */
  setLiveActivityEnabled(enabled: boolean): void;

  /** iOS only; no-op elsewhere. Takes back the "Downloaded" of a file JS rejected. */
  rejectLiveActivity(itemId: string): void;

  /**
   * iOS only. Absolute path of the App Group directory the Live Activity extension can read, or
   * `null` when unavailable. Poster images must be staged here — the extension has no access to the
   * app's Documents directory.
   */
  getLiveActivityDirectory(): string | null;

  addProgressListener(
    listener: (event: DownloadProgressEvent) => void,
  ): EventSubscription;

  addCompleteListener(
    listener: (event: DownloadCompleteEvent) => void,
  ): EventSubscription;

  addErrorListener(
    listener: (event: DownloadErrorEvent) => void,
  ): EventSubscription;

  addRetryingListener(
    listener: (event: DownloadRetryingEvent) => void,
  ): EventSubscription;

  addStartedListener(
    listener: (event: DownloadStartedEvent) => void,
  ): EventSubscription;
}

const BackgroundDownloader: BackgroundDownloader = {
  async startDownload(
    url: string,
    destinationPath?: string,
    metadata?: DownloadActivityMetadata,
    headers?: Record<string, string>,
    userInitiated = true,
  ): Promise<number> {
    if (!userInitiated && BackgroundDownloaderModule.startCacheDownload) {
      return await BackgroundDownloaderModule.startCacheDownload(
        url,
        destinationPath,
        metadata,
        headers,
      );
    }
    return await BackgroundDownloaderModule.startDownload(
      url,
      destinationPath,
      metadata,
      headers,
    );
  },

  async enqueueDownload(
    url: string,
    destinationPath?: string,
    metadata?: DownloadActivityMetadata,
    headers?: Record<string, string>,
    options?: ManagedDownloadOptions,
  ): Promise<number> {
    // Expo refuses a call with more arguments than the native function declares, and a trailing
    // `undefined` counts as one: options are only sent when there are some.
    if (!options) {
      return await BackgroundDownloaderModule.enqueueDownload(
        url,
        destinationPath,
        metadata,
        headers,
      );
    }
    return await BackgroundDownloaderModule.enqueueDownload(
      url,
      destinationPath,
      metadata,
      headers,
      options,
    );
  },

  async pauseDownload(taskId: number): Promise<number | null> {
    return (await BackgroundDownloaderModule.pauseDownload(taskId)) ?? null;
  },

  async pauseDownloadTo(destinationPath: string): Promise<number | null> {
    return (
      (await BackgroundDownloaderModule.pauseDownloadTo(destinationPath)) ??
      null
    );
  },

  async takeFailedDownloads(): Promise<FailedDownload[]> {
    return await BackgroundDownloaderModule.takeFailedDownloads();
  },

  forgetPausedDownload(destinationPath: string): void {
    if (Platform.OS !== "ios") return;
    BackgroundDownloaderModule.forgetPausedDownload?.(destinationPath);
  },

  setLiveActivityEnabled(enabled: boolean): void {
    if (Platform.OS !== "ios") return;
    BackgroundDownloaderModule.setLiveActivityEnabled?.(enabled);
  },

  rejectLiveActivity(itemId: string): void {
    if (Platform.OS !== "ios") return;
    BackgroundDownloaderModule.rejectLiveActivity?.(itemId);
  },

  getLiveActivityDirectory(): string | null {
    if (Platform.OS !== "ios") return null;
    return BackgroundDownloaderModule.getLiveActivityDirectory?.() ?? null;
  },

  cancelDownload(taskId: number): void {
    BackgroundDownloaderModule.cancelDownload(taskId);
  },

  cancelQueuedDownload(url: string): void {
    BackgroundDownloaderModule.cancelQueuedDownload(url);
  },

  cancelAllDownloads(): void {
    BackgroundDownloaderModule.cancelAllDownloads();
  },

  async getActiveDownloads(): Promise<ActiveDownload[]> {
    return await BackgroundDownloaderModule.getActiveDownloads();
  },

  addProgressListener(
    listener: (event: DownloadProgressEvent) => void,
  ): EventSubscription {
    return BackgroundDownloaderModule.addListener(
      "onDownloadProgress",
      listener,
    );
  },

  addCompleteListener(
    listener: (event: DownloadCompleteEvent) => void,
  ): EventSubscription {
    return BackgroundDownloaderModule.addListener(
      "onDownloadComplete",
      listener,
    );
  },

  addErrorListener(
    listener: (event: DownloadErrorEvent) => void,
  ): EventSubscription {
    return BackgroundDownloaderModule.addListener("onDownloadError", listener);
  },

  addRetryingListener(
    listener: (event: DownloadRetryingEvent) => void,
  ): EventSubscription {
    return BackgroundDownloaderModule.addListener(
      "onDownloadRetrying",
      listener,
    );
  },

  addStartedListener(
    listener: (event: DownloadStartedEvent) => void,
  ): EventSubscription {
    return BackgroundDownloaderModule.addListener(
      "onDownloadStarted",
      listener,
    );
  },
};

export default BackgroundDownloader;

export type {
  ActiveDownload,
  DownloadActivityMetadata,
  DownloadCompleteEvent,
  DownloadErrorEvent,
  DownloadProgressEvent,
  DownloadRetryingEvent,
  DownloadStartedEvent,
  FailedDownload,
  ManagedDownloadOptions,
};
