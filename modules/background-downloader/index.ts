import type { EventSubscription } from "expo-modules-core";
import { Platform } from "react-native";
import type {
  ActiveDownload,
  DownloadActivityMetadata,
  DownloadCompleteEvent,
  DownloadErrorEvent,
  DownloadPausedEvent,
  DownloadProgressEvent,
  DownloadStartedEvent,
  PauseDownloadResult,
} from "./src/BackgroundDownloader.types";
import BackgroundDownloaderModule from "./src/BackgroundDownloaderModule";

export interface BackgroundDownloader {
  /**
   * @param headers Custom proxy auth headers for a server behind an access
   * gateway. Not persisted natively, so a queued download that outlives the
   * process has to be restarted from the app.
   */
  startDownload(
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
  ): Promise<number>;
  cancelDownload(taskId: number): void;
  cancelQueuedDownload(url: string): void;
  cancelAllDownloads(): void;
  /**
   * Stops a running transfer. The answer says whether its bytes were kept: resuming continues
   * from them, or starts from the first byte when they were not. A paused download holds the
   * queue behind it until it is resumed or cancelled.
   */
  pauseDownload(taskId: number): Promise<PauseDownloadResult>;
  /**
   * Continues a paused download, or starts it again when its bytes could not be kept. Takes what
   * the download was enqueued with. On Android the pause must still be known to native: after a
   * process death call `restorePausedDownload` first (the app's reconciliation does), because a
   * resume with no known pause is rejected there rather than resurrecting a cancelled download.
   * On iOS pauses are persisted and survive an app kill. Resolves with the new task id.
   */
  resumeDownload(
    itemId: string,
    url: string,
    destinationPath?: string,
    metadata?: DownloadActivityMetadata,
    headers?: Record<string, string>,
  ): Promise<number>;
  /**
   * Drops a paused download and what it saved, and lets the queue move on. Async on Android,
   * where it also stops and waits out a transfer a racing resume just started; callers that
   * cancel from JS do not need to await it.
   */
  cancelPausedDownload(itemId: string, destinationPath?: string): Promise<void>;
  /**
   * Tells native of a pause it no longer knows (Android forgets them with the process), so it
   * holds the queue again. No-op when native already has it.
   */
  restorePausedDownload(
    itemId: string,
    url: string,
    destinationPath?: string,
  ): void;
  getActiveDownloads(): Promise<ActiveDownload[]>;

  /** iOS only; no-op elsewhere. Ends any live activity when turned off. */
  setLiveActivityEnabled(enabled: boolean): void;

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

  addStartedListener(
    listener: (event: DownloadStartedEvent) => void,
  ): EventSubscription;

  /**
   * Native paused a download because its connection was lost. Read `kept` on the event rather
   * than assuming the partial file survived: the bytes so far are only kept when it is true.
   */
  addPausedListener(
    listener: (event: DownloadPausedEvent) => void,
  ): EventSubscription;
}

const BackgroundDownloader: BackgroundDownloader = {
  async startDownload(
    url: string,
    destinationPath?: string,
    metadata?: DownloadActivityMetadata,
    headers?: Record<string, string>,
  ): Promise<number> {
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
  ): Promise<number> {
    return await BackgroundDownloaderModule.enqueueDownload(
      url,
      destinationPath,
      metadata,
      headers,
    );
  },

  setLiveActivityEnabled(enabled: boolean): void {
    if (Platform.OS !== "ios") return;
    BackgroundDownloaderModule.setLiveActivityEnabled?.(enabled);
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

  async pauseDownload(taskId: number): Promise<PauseDownloadResult> {
    return await BackgroundDownloaderModule.pauseDownload(taskId);
  },

  async resumeDownload(
    itemId: string,
    url: string,
    destinationPath?: string,
    metadata?: DownloadActivityMetadata,
    headers?: Record<string, string>,
  ): Promise<number> {
    return await BackgroundDownloaderModule.resumeDownload(
      itemId,
      url,
      destinationPath,
      metadata,
      headers,
    );
  },

  async cancelPausedDownload(
    itemId: string,
    destinationPath?: string,
  ): Promise<void> {
    await BackgroundDownloaderModule.cancelPausedDownload(
      itemId,
      destinationPath,
    );
  },

  restorePausedDownload(
    itemId: string,
    url: string,
    destinationPath?: string,
  ): void {
    BackgroundDownloaderModule.restorePausedDownload(
      itemId,
      url,
      destinationPath,
    );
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

  addStartedListener(
    listener: (event: DownloadStartedEvent) => void,
  ): EventSubscription {
    return BackgroundDownloaderModule.addListener(
      "onDownloadStarted",
      listener,
    );
  },

  addPausedListener(
    listener: (event: DownloadPausedEvent) => void,
  ): EventSubscription {
    return BackgroundDownloaderModule.addListener("onDownloadPaused", listener);
  },
};

export default BackgroundDownloader;

export type {
  ActiveDownload,
  DownloadActivityMetadata,
  DownloadCompleteEvent,
  DownloadErrorEvent,
  DownloadPausedEvent,
  DownloadProgressEvent,
  DownloadStartedEvent,
  PauseDownloadResult,
};
