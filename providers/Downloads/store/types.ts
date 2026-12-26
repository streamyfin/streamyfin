import type { DownloadedItem } from "../types";

export type DownloadRequestKind =
  | "movie"
  | "episode"
  | "season"
  | "series-rule"
  | "album"
  | "playlist"
  | "track"
  | "book"
  | "cache";

export type DownloadRequestOrigin = "manual" | "rule" | "cache";

/** What someone asked for: a film in 1080p, the next episodes of a series, a playlist. */
export interface DownloadRequest {
  /** From `requestId(kind, itemId, mediaSourceId?)`. */
  id: string;
  kind: DownloadRequestKind;
  itemId: string;
  /** Absent on a download carried over from the previous database, which never kept it. */
  serverId?: string;
  /** Absent for the same reason as {@link serverId}. */
  userId?: string;
  /** An address on that server, without the query, which holds the token. */
  serverUrl?: string;
  mediaSourceId?: string;
  quality?: { maxHeight?: number; bitrate?: number; original: boolean };
  audioLanguage?: string;
  subtitleLanguage?: string;
  origin: DownloadRequestOrigin;
  /** Whether this download may run on mobile data. */
  allowMetered: boolean;
  createdAt: number;
}

export type DownloadRecordState =
  | "queued"
  | "running"
  | "paused"
  | "waiting"
  | "failed"
  | "done";

/** What a `waiting` record waits for. Waiting is never a failure, it starts again by itself. */
export type DownloadWaitReason = "wifi" | "network" | "space" | "server";

/** Where a file is kept. Named, so that another storage can be added without a migration. */
export type DownloadLocationId = "internal";

export interface DownloadRecordFile {
  /** A `trickplay` entry is the folder that holds the sheets, not one file. */
  role: "media" | "subtitle" | "trickplay" | "image";
  location: DownloadLocationId;
  /** Never absolute: an iOS app update can move the directory the location stands for. */
  relativePath: string;
  /** What the content is, without a dot. An older download is named `.mp4` whatever it holds. */
  extension: string;
  sizeBytes: number;
}

/** One title on the disk, a single one per item and version, whoever asked for it. */
export interface DownloadRecord {
  /** From `recordId(itemId, mediaSourceId)`. */
  id: string;
  itemId: string;
  mediaSourceId: string;
  state: DownloadRecordState;
  waitReason?: DownloadWaitReason;
  files: DownloadRecordFile[];
  /** What the engine needs to resume the transfer. Only the engine reads it. */
  resume?: Record<string, unknown>;
  attempts: number;
  lastError?: { code: string; at: number };
  /** Ids of the requests that want this title. It stays as long as there is one. */
  wantedBy: string[];
  /**
   * What offline playback reads. Where the video is comes from {@link files}. The locations in
   * here, of the subtitles and the trickplay sheets, are absolute: rebase them on every read.
   */
  media?: Omit<
    DownloadedItem,
    "videoFilePath" | "videoFileSize" | "videoFileName"
  >;
  seriesId?: string;
  /** Absent when the server gives the episode no season number. */
  seasonNumber?: number;
  episodeNumber?: number;
  createdAt: number;
  updatedAt: number;
}
