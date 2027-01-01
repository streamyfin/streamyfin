import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";

/**
 * Audio Storage Types
 *
 * Shared foundation supporting both:
 * - Look-ahead cache (auto-managed, ephemeral)
 * - Future full music downloads (user-initiated, permanent)
 */

/** What a stored file is: a song, or one part of an audiobook. */
export type StoredTrackKind = "song" | "audiobook";

export interface StoredTrackInfo {
  itemId: string;
  localPath: string;
  size: number;
  storedAt: number;
  permanent: boolean; // true = user download, false = cache
  /** Left out for a song: every file stored before audiobooks was one. */
  kind?: StoredTrackKind;
}

export interface AudioStorageIndex {
  tracks: Record<string, StoredTrackInfo>;
  totalCacheSize: number;
  totalPermanentSize: number;
}

export interface DownloadOptions {
  permanent: boolean;
  /** A song when left out. */
  kind?: StoredTrackKind;
  container?: string; // File extension/format (e.g., "mp3", "flac", "m4a")
  /** The song, kept with a user download: the downloads screen lists it without a server. */
  song?: BaseItemDto;
  /** Custom proxy auth headers for a Jellyfin behind an access gateway. */
  headers?: Record<string, string>;
}

export interface DownloadCompleteEvent {
  itemId: string;
  localPath: string;
  permanent: boolean;
}

export interface DownloadErrorEvent {
  itemId: string;
  error: string;
  /** A download the user asked for; the look-ahead cache fails unseen. */
  permanent: boolean;
  kind: StoredTrackKind;
}

export interface TrackRemovedEvent {
  itemId: string;
}

export interface TrackChangedEvent {
  itemId: string;
}

/** A song the user downloaded, or is downloading. */
export interface SongDownload {
  song: BaseItemDto;
  isDownloading: boolean;
  /** Bytes on the device, 0 until the file is there. */
  size: number;
  /** When the file arrived, in ms; 0 until it is there. */
  storedAt: number;
}

export interface DownloadProgressEvent {
  itemId: string;
  progress: number; // 0-1
  bytesWritten?: number;
  totalBytes?: number;
}
