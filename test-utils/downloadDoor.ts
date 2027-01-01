import type { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import type { DoorContext } from "@/providers/Downloads/door/context";
import {
  putTransfer,
  type Transfer,
} from "@/providers/Downloads/door/transferStore";
import {
  getRecord,
  putRecord,
  putRequest,
} from "@/providers/Downloads/store/store";
import type {
  DownloadRecord,
  DownloadRecordState,
  DownloadRequest,
} from "@/providers/Downloads/store/types";
import { nativeDownloads } from "@/test-utils/backgroundDownloader";

export const SERVER = "https://jellyfin.example.com";
export const context: DoorContext = {
  api: {
    basePath: SERVER,
    accessToken: "token",
    clientInfo: { name: "Streamyfin", version: "1" },
    deviceInfo: { id: "device-1", name: "Phone" },
  } as Api,
  userId: "user-1",
  serverUrl: SERVER,
  network: "unmetered",
  t: ((key: string) => key) as DoorContext["t"],
};

export const film: BaseItemDto = { Id: "film", Name: "A film", Type: "Movie" };
export const original: MediaSourceInfo = {
  Id: "src",
  Path: "/media/A film.mkv",
};
export const conversion: MediaSourceInfo = {
  ...original,
  TranscodingUrl: "/videos/film/stream.mp4",
};
export const ID = "film.src";
export const REQUEST = "movie:film:src";
export const FILE = "/documents/film.src.mkv";
export const urlOf = (itemId: string) => `${SERVER}/Items/${itemId}/Download`;

export const transfer = (itemId = "film", taskId?: number): Transfer => ({
  url: urlOf(itemId),
  deviceId: "device-1",
  maxBitrate: { key: "Max", value: undefined },
  taskId,
});

export const request = (
  itemId = "film",
  overrides: Partial<DownloadRequest> = {},
): DownloadRequest => ({
  id: `movie:${itemId}:src`,
  kind: "movie",
  itemId,
  serverId: "server-1",
  userId: "user-1",
  serverUrl: SERVER,
  mediaSourceId: "src",
  origin: "manual",
  allowMetered: true,
  createdAt: 1,
  ...overrides,
});

/** A title in the store in this state, with its request and its transfer. */
export function given(
  state: DownloadRecordState,
  {
    itemId = "film",
    source = original,
    taskId,
    ...overrides
  }: Partial<DownloadRecord> & {
    source?: MediaSourceInfo;
    taskId?: number;
  } = {},
): DownloadRecord {
  const record: DownloadRecord = {
    id: `${itemId}.src`,
    itemId,
    mediaSourceId: "src",
    state,
    files: [
      {
        role: "media",
        location: "internal",
        relativePath: `${itemId}.src.mkv`,
        extension: "mkv",
        sizeBytes: 0,
      },
    ],
    attempts: 0,
    wantedBy: [`movie:${itemId}:src`],
    media: {
      item: { ...film, Id: itemId },
      mediaSource: source,
      userData: {
        audioStreamIndex: 1,
        subtitleStreamIndex: 3,
        isTranscoded: !!source.TranscodingUrl,
      },
    },
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
  putRequest(request(itemId));
  putRecord(record);
  if (state !== "done" && state !== "failed") {
    putTransfer(record.id, transfer(itemId, taskId));
  }
  return record;
}

export const enqueued = () =>
  nativeDownloads
    .callsTo("enqueueDownload")
    .map(([, url, path, , , options]) => ({
      url,
      path,
      keptBytes: (options as { keptBytes: number }).keptBytes,
    }));
export const kept = (id = ID) => getRecord(id)?.resume?.keptBytes;
