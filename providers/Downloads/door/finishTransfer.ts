import type { File } from "expo-file-system";
import BackgroundDownloader from "@/modules/background-downloader";
import { isDownloadIncomplete } from "@/utils/downloadedMedia";
import { logAndCaptureError, writeToLog } from "@/utils/log";
import { addFinishedRecord, ensureCarriedOver } from "../database";
import { nextRecord } from "../engine/transitions";
import { deleteRecordVideo, deleteReplacedDownload } from "../fileOperations";
import type { DownloadRecord } from "../store/types";
import { recordContext } from "./context";
import { isTranscoded } from "./handOver";
import { noteFailure } from "./nativeQueue";
import { deleteTransfer, getTransfer } from "./transferStore";

/** The record of a whole video: what it was, over, with what only the transfer could tell. */
function finished(
  record: DownloadRecord,
  sizeBytes: number,
  hasContentLength: boolean | undefined,
): DownloadRecord {
  const { media, files } = record;
  const done = nextRecord(
    record,
    { type: "completed" },
    recordContext(record, "unmetered"),
  );
  return {
    ...done,
    files: files.map((file) =>
      file.role === "media" ? { ...file, sizeBytes } : file,
    ),
    media:
      media?.userData && hasContentLength !== undefined
        ? {
            ...media,
            userData: { ...media.userData, isTranscoded: !hasContentLength },
          }
        : media,
  };
}

/**
 * Settles a video native has put in place, whether its event says so or it was found on the disk:
 * a download the app lists, or a failure when it is cut short. A conversion cut short goes back in
 * line instead while it has its new try, for the caller to give to native.
 *
 * Undefined when that could not be saved. Nothing is deleted then, and the record still waits for
 * its video, so the next comparison with native finds it on the disk and settles it.
 *
 * Synchronous on purpose, see `isDownloadIncomplete`.
 */
export function finishTransfer(
  record: DownloadRecord,
  file: File,
): DownloadRecord | undefined {
  const { media } = record;
  try {
    if (!file.exists || !media) {
      throw new Error("There is no video to finish the download with");
    }
    const { hasContentLength } = getTransfer(record.id) ?? {};
    if (isDownloadIncomplete(file, { ...media, hasContentLength })) {
      writeToLog("WARN", "Downloaded file is cut short", { bytes: file.size });
      const noted = noteFailure(
        record,
        { kind: "incomplete" },
        "unmetered",
        0,
        !isTranscoded(record),
      );
      deleteRecordVideo(record);
      BackgroundDownloader.rejectLiveActivity(record.itemId);
      return noted;
    }

    const done = finished(record, file.size, hasContentLength);
    const replaced = addFinishedRecord(done);
    deleteTransfer(record.id);
    for (const download of replaced) deleteReplacedDownload(download);
    // Their room can be what an unfinished carry-over was waiting for.
    if (replaced.length > 0) ensureCarriedOver();
    return done;
  } catch (error) {
    logAndCaptureError("Could not finish a download", error, {
      itemType: media?.item.Type,
    });
    return undefined;
  }
}
