import { File, Paths } from "expo-file-system";
import { Platform } from "react-native";
import { writeErrorLog } from "@/utils/log";
import type { DownloadedItem } from "../types";
import { rebaseOntoDocuments } from "../utils";
import { extensionFor, recordId, resolveFileUri, toStoredPath } from "./files";
import type {
  DownloadRecord,
  DownloadRecordFile,
  DownloadRequest,
} from "./types";
import { requestId } from "./wants";

export const FILE_MISSING_ERROR = "file_missing";

/**
 * Whether a record is a download the user has, or had until its file went missing, and not one
 * still on its way: that one has its `media` too, from the moment it is asked for.
 */
export const isFinished = ({ state, lastError }: DownloadRecord): boolean =>
  state === "done" ||
  (state === "failed" && lastError?.code === FILE_MISSING_ERROR);

type DownloadMedia = NonNullable<DownloadRecord["media"]>;

/** Nothing in an older entry is certain but its item, whatever the type says. */
const storedPath = (location: unknown) =>
  typeof location === "string" ? toStoredPath(location) : undefined;

/** A file that cannot be checked counts as there: calling it missing would fail a good download. */
function lookUp(uri: string): { exists: boolean; size: number } {
  try {
    const file = new File(uri);
    return file.exists
      ? { exists: true, size: file.size ?? 0 }
      : { exists: false, size: 0 };
  } catch (error) {
    writeErrorLog("Could not check a downloaded file", error);
    return { exists: true, size: 0 };
  }
}

/** The subtitles and the trickplay sheets that were downloaded along with the video. */
function sidecarsOf(download: DownloadedItem): DownloadRecordFile[] {
  const sidecars: DownloadRecordFile[] = [];
  const streams = download.mediaSource?.MediaStreams;
  for (const stream of Array.isArray(streams) ? streams : []) {
    // A subtitle that failed to download still names the server, and has no file here.
    const path = storedPath(stream?.DeliveryUrl);
    if (!path) continue;
    sidecars.push({
      ...path,
      role: "subtitle",
      extension: path.relativePath.split(".").pop() ?? "",
      // Never counted before, so not known without reading the file.
      sizeBytes: 0,
    });
  }
  const sheets = storedPath(download.trickPlayData?.path);
  if (sheets) {
    sidecars.push({
      ...sheets,
      role: "trickplay",
      extension: "jpg",
      sizeBytes: download.trickPlayData?.size ?? 0,
    });
  }
  return sidecars;
}

/** The record of a finished download and the request that wants it. Writes nothing. */
export function toRecord(
  download: DownloadedItem,
  itemId: string,
  now: number,
): { record: DownloadRecord; request: DownloadRequest } {
  const { item, userData, videoFilePath, videoFileSize } = download;
  const mediaSource = download.mediaSource ?? {};
  const sourceId = mediaSource.Id ?? undefined;
  const kind = item.Type === "Episode" ? "episode" : "movie";
  const wanted = requestId(kind, itemId, sourceId);

  const files = sidecarsOf(download);
  const path = storedPath(videoFilePath);
  const file = path && lookUp(resolveFileUri(path));
  if (path) {
    files.unshift({
      ...path,
      role: "media",
      extension: extensionFor(
        mediaSource,
        userData?.isTranscoded ?? !!mediaSource.TranscodingUrl,
      ),
      // Older downloads were saved without their size.
      sizeBytes: videoFileSize || file?.size || 0,
    });
  }

  // A title's own version has the id of the item, so that is the one a lost id stands for.
  const mediaSourceId = sourceId ?? itemId;
  return {
    record: {
      id: recordIdOf(download, itemId),
      itemId,
      mediaSourceId,
      state: file?.exists ? "done" : "failed",
      files,
      attempts: 0,
      lastError: file?.exists
        ? undefined
        : { code: FILE_MISSING_ERROR, at: now },
      wantedBy: [wanted],
      media: mediaOf(download),
      ...placeOf(download),
      createdAt: now,
      updatedAt: now,
    },
    request: {
      id: wanted,
      kind,
      itemId,
      mediaSourceId: sourceId,
      origin: "manual",
      allowMetered: true,
      createdAt: now,
    },
  };
}

/** The id of the record a download is kept in. */
export function recordIdOf(download: DownloadedItem, itemId: string): string {
  return recordId(itemId, download.mediaSource?.Id ?? itemId);
}

/** Where an episode belongs, as the server numbers it. */
export function placeOf({
  item,
}: DownloadedItem): Pick<
  DownloadRecord,
  "seriesId" | "seasonNumber" | "episodeNumber"
> {
  return {
    seriesId: item.SeriesId ?? undefined,
    seasonNumber: item.ParentIndexNumber ?? undefined,
    episodeNumber: item.IndexNumber ?? undefined,
  };
}

/** What a record keeps of a download: all of it but where the video is, which `files` says. */
export function mediaOf(download: DownloadedItem): DownloadMedia {
  const { videoFilePath, videoFileSize, videoFileName, ...media } = download;
  return media;
}

/**
 * Points the trickplay sheets and the downloaded subtitles at the Documents directory the app
 * has now. Their locations are stored whole, and an iOS app update can move the app's container,
 * which left every download unplayable until it was downloaded again (#2252). Android's files
 * directory never moves, so nothing changes there.
 */
function withCurrentDocumentPaths(media: DownloadMedia): DownloadMedia {
  if (Platform.OS !== "ios") return media;
  const rebase = (location: string) =>
    rebaseOntoDocuments(location, Paths.document.uri);
  const moved = { ...media };
  if (typeof media.trickPlayData?.path === "string") {
    moved.trickPlayData = {
      ...media.trickPlayData,
      path: rebase(media.trickPlayData.path),
    };
  }
  const streams = media.mediaSource?.MediaStreams;
  if (Array.isArray(streams)) {
    moved.mediaSource = {
      ...media.mediaSource,
      MediaStreams: streams.map((stream) =>
        typeof stream?.DeliveryUrl === "string"
          ? { ...stream, DeliveryUrl: rebase(stream.DeliveryUrl) }
          : stream,
      ),
    };
  }
  return moved;
}

/**
 * Labels the subtitles inside an original-file download as embedded, as `asOriginalFile` labels
 * a new one. A download stored before the app described the original file it chose kept the
 * labels of the stream the server planned: image subtitles burned in ("Encode"), never selected
 * offline, and text ones as files ("External"). The player finds a container track by counting
 * the streams labelled Embed, so every subtitle in the file has to be one. A text file fetched
 * then stays on disk, listed in the record, and is deleted with the download: that is why this
 * is done on reading a record and not on making one. A subtitle the server keeps next to the
 * source (IsExternal) is not in the file, and a record that never said whether it was transcoded
 * is left as it is. So is one fetched from a TranscodingUrl: isTranscoded only says the response
 * had no Content-Length, which a proxy can add to a transcode.
 */
function withSubtitlesOfTheOriginal(media: DownloadMedia): DownloadMedia {
  const streams = media.mediaSource?.MediaStreams;
  if (
    media.userData?.isTranscoded !== false ||
    media.mediaSource?.TranscodingUrl ||
    !Array.isArray(streams)
  ) {
    return media;
  }
  return {
    ...media,
    mediaSource: {
      ...media.mediaSource,
      MediaStreams: streams.map((stream) =>
        stream?.Type === "Subtitle" &&
        stream.IsExternal !== true &&
        stream.DeliveryMethod !== "Embed"
          ? { ...stream, DeliveryMethod: "Embed", DeliveryUrl: undefined }
          : stream,
      ),
    },
  };
}

/** The download a record holds, as the screens and the players read it. */
export function toDownloadedItem({
  media,
  files,
}: DownloadRecord): DownloadedItem | undefined {
  if (!media) return undefined;
  const video = files.find(({ role }) => role === "media");
  return {
    ...withSubtitlesOfTheOriginal(withCurrentDocumentPaths(media)),
    videoFilePath: video ? resolveFileUri(video) : "",
    videoFileSize: video?.sizeBytes ?? 0,
    videoFileName: video?.relativePath.split("/").pop(),
  };
}
