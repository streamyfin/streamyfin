import { File } from "expo-file-system";
import { writeErrorLog, writeInfoLog } from "@/utils/log";
import type { DownloadedItem } from "../types";
import { extensionFor, recordId, resolveFileUri, toStoredPath } from "./files";
import { readLegacyDownloads } from "./legacy";
import { getRecord, putRecord, putRequest } from "./store";
import type {
  DownloadRecord,
  DownloadRecordFile,
  DownloadRequest,
} from "./types";
import { requestId } from "./wants";

const FILE_MISSING_ERROR = "file_missing";

export interface CarryOverResult {
  read: number;
  created: number;
  /** Titles that were already in the store. */
  skipped: number;
  /** Titles without an item id, or too damaged to read. */
  invalid: number;
  /** Ids of the records created for a title whose file is gone. */
  missingFiles: string[];
}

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
function convert(
  download: DownloadedItem,
  itemId: string,
  now: number,
): { record: DownloadRecord; request: DownloadRequest } {
  const { videoFilePath, videoFileSize, videoFileName, ...media } = download;
  const { item, userData } = download;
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
      id: recordId(itemId, mediaSourceId),
      itemId,
      mediaSourceId,
      state: file?.exists ? "done" : "failed",
      files,
      attempts: 0,
      lastError: file?.exists
        ? undefined
        : { code: FILE_MISSING_ERROR, at: now },
      wantedBy: [wanted],
      media,
      seriesId: item.SeriesId ?? undefined,
      seasonNumber: item.ParentIndexNumber ?? undefined,
      episodeNumber: item.IndexNumber ?? undefined,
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

/**
 * Gives every finished download of the previous database a record and the request that wants it.
 *
 * The files stay where they are, under the name they have, and the previous database is only
 * read. A title whose file is gone becomes a failed record rather than disappear.
 *
 * A title already in the store is skipped, so a run that was cut in the middle, or that threw
 * because the storage refused a write, is finished by another. Once a run returns, the caller
 * must not start one again: a title deleted since is still in the previous database.
 */
export function carryOverLegacyVideo(): CarryOverResult {
  const counts = { read: 0, created: 0, skipped: 0, invalid: 0 };
  const missing = new Set<string>();
  const now = Date.now();

  for (const download of readLegacyDownloads()) {
    counts.read++;
    const itemId = download.item.Id;
    if (!itemId) {
      counts.invalid++;
      continue;
    }

    let converted: ReturnType<typeof convert>;
    try {
      converted = convert(download, itemId, now);
    } catch (error) {
      writeErrorLog("Could not carry over a downloaded title", error);
      counts.invalid++;
      continue;
    }

    const { record, request } = converted;
    const existing = getRecord(record.id);
    // Episodes were filed by number, so one renumbered on the server can be there twice, and
    // only one of the two entries may have its file.
    const isFound =
      existing?.lastError?.code === FILE_MISSING_ERROR &&
      record.state === "done";
    if (existing) counts.skipped++;
    else counts.created++;
    if (record.state === "failed" && !existing) missing.add(record.id);
    if (isFound) missing.delete(record.id);

    const isLinked = existing?.wantedBy.includes(request.id);
    if (isLinked && !isFound) continue;
    // Two entries of one title can ask for it under two names, so the request is kept whichever
    // of them the record is made from. The record goes last: it is what the next run looks for.
    putRequest(request);
    putRecord({
      ...(existing && !isFound ? existing : record),
      wantedBy: [...new Set([...(existing?.wantedBy ?? []), request.id])],
    });
  }

  writeInfoLog("Carried finished downloads over to the new store", {
    ...counts,
    missing: missing.size,
  });
  return { ...counts, missingFiles: [...missing] };
}
