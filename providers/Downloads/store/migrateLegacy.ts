import { File } from "expo-file-system";
import { writeInfoLog } from "@/utils/log";
import type { DownloadedItem } from "../types";
import { extensionFor, recordId, resolveFileUri, toStoredPath } from "./files";
import { readLegacyDownloads } from "./legacy";
import { getRecord, putRecord, putRequest } from "./store";
import type { DownloadRecord, DownloadRecordFile } from "./types";
import { requestId } from "./wants";

export interface CarryOverResult {
  read: number;
  created: number;
  /** Titles that were already in the store. */
  skipped: number;
  /** Titles without an item id, which nothing could look up before either. */
  invalid: number;
  /** Ids of the records created for a title whose file is gone. */
  missingFiles: string[];
}

function fileExists(uri: string): boolean {
  try {
    return new File(uri).exists;
  } catch {
    return false;
  }
}

/** The video first, then what was downloaded along with it. */
function filesOf(download: DownloadedItem): {
  media?: DownloadRecordFile;
  sidecars: DownloadRecordFile[];
} {
  // An older entry can lack anything but its item, whatever the type says.
  const mediaSource = download.mediaSource ?? {};
  const mediaPath = toStoredPath(download.videoFilePath ?? "");
  const media: DownloadRecordFile | undefined = mediaPath && {
    ...mediaPath,
    role: "media",
    extension: extensionFor(
      mediaSource,
      download.userData?.isTranscoded ?? !!mediaSource.TranscodingUrl,
    ),
    sizeBytes: download.videoFileSize ?? 0,
  };

  const sidecars: DownloadRecordFile[] = [];
  const streams = mediaSource.MediaStreams;
  for (const stream of Array.isArray(streams) ? streams : []) {
    // A subtitle that failed to download still names the server, and has no file here.
    const path = toStoredPath(stream?.DeliveryUrl ?? "");
    if (!path) continue;
    sidecars.push({
      ...path,
      role: "subtitle",
      extension: path.relativePath.split(".").pop() ?? "",
      // Never counted before, so not known without reading the file.
      sizeBytes: 0,
    });
  }
  const sheets = toStoredPath(download.trickPlayData?.path ?? "");
  if (sheets) {
    sidecars.push({
      ...sheets,
      role: "trickplay",
      extension: "jpg",
      sizeBytes: download.trickPlayData?.size ?? 0,
    });
  }
  return { media, sidecars };
}

/**
 * Gives every finished download of the previous database a record and the request that wants it.
 *
 * The files stay where they are, under the name they have, and the previous database is only
 * read. A title already in the store is skipped, so this can run again, after being cut in the
 * middle included. A title whose file is gone becomes a failed record rather than disappear.
 */
export function carryOverLegacyVideo(): CarryOverResult {
  const result: CarryOverResult = {
    read: 0,
    created: 0,
    skipped: 0,
    invalid: 0,
    missingFiles: [],
  };
  const now = Date.now();

  for (const download of readLegacyDownloads()) {
    result.read++;
    const { item } = download;
    if (!item.Id) {
      result.invalid++;
      continue;
    }
    const sourceId = download.mediaSource?.Id ?? undefined;
    // A title's own version has the id of the item, so that is the one a lost id stands for.
    const mediaSourceId = sourceId ?? item.Id;
    const id = recordId(item.Id, mediaSourceId);
    if (getRecord(id)) {
      result.skipped++;
      continue;
    }

    const kind = item.Type === "Episode" ? "episode" : "movie";
    const wanted = requestId(kind, item.Id, sourceId);
    const { media: mediaFile, sidecars } = filesOf(download);
    const present = !!mediaFile && fileExists(resolveFileUri(mediaFile));
    if (!present) result.missingFiles.push(id);

    const { videoFilePath, videoFileSize, videoFileName, ...media } = download;
    const record: DownloadRecord = {
      id,
      itemId: item.Id,
      mediaSourceId,
      state: present ? "done" : "failed",
      files: mediaFile ? [mediaFile, ...sidecars] : sidecars,
      attempts: 0,
      lastError: present ? undefined : { code: "file_missing", at: now },
      wantedBy: [wanted],
      media,
      seriesId: item.SeriesId ?? undefined,
      seasonNumber: item.ParentIndexNumber ?? undefined,
      episodeNumber: item.IndexNumber ?? undefined,
      createdAt: now,
      updatedAt: now,
    };
    // The record goes last: it is what a second run looks for, so a run cut between the two
    // writes finishes the title.
    putRequest({
      id: wanted,
      kind,
      itemId: item.Id,
      mediaSourceId: sourceId,
      origin: "manual",
      allowMetered: true,
      createdAt: now,
    });
    putRecord(record);
    result.created++;
  }

  const { missingFiles, ...counts } = result;
  writeInfoLog("Carried finished downloads over to the new store", {
    ...counts,
    missing: missingFiles.length,
  });
  return result;
}
