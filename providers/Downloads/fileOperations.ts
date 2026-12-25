import { Directory, File, Paths } from "expo-file-system";
import {
  DOWNLOAD_PART_FILE_SUFFIX,
  DOWNLOAD_PART_VALIDATOR_SUFFIX,
  DOWNLOAD_PENDING_CARRIED_KEY,
} from "@/constants/Downloads";
import { storage } from "@/utils/mmkv";
import { getAllDownloadedItems, getDownloadedItemById } from "./database";
import { getPendingDownloads, type PendingDownload } from "./pendingDownloads";
import { isFinished } from "./store/downloadedItem";
import { listRecords } from "./store/store";
import type { DownloadRecord } from "./store/types";
import type { DownloadedItem } from "./types";
import {
  filePathToUri,
  isPlainFileName,
  subtitleFileName,
  trickplayDirName,
} from "./utils";

/** What owns files in Documents: a finished download, or the record of one in flight. */
type FileOwner = Pick<DownloadedItem, "mediaSource"> & {
  videoFileName?: string;
  videoFilePath?: string;
};

type OwnedNames = { video?: string; subtitles: string[]; trickplay?: string };

/**
 * Names in Documents of everything `owner` wrote, or was about to write.
 *
 * The subtitle and trickplay names come from the video's, through the builders the writer uses,
 * never from a stored DeliveryUrl: a subtitle whose download failed still carries the server's
 * URL, while on Android its partial file sits at the name the writer picked. The video name is
 * read back as it was stored, so it is checked here: from a plain one the builders only give
 * plain file names.
 * Every subtitle stream's name counts, whatever its label: the database relabels the text
 * subtitles of an original file Embed after a download made before then fetched them as files.
 */
function ownedNames(owner: FileOwner): OwnedNames {
  // A download saved before videoFileName existed only carries the path.
  const video = owner.videoFileName ?? owner.videoFilePath?.split("/").pop();
  if (!isPlainFileName(video)) return { subtitles: [] };
  return {
    video,
    subtitles: (owner.mediaSource?.MediaStreams ?? [])
      .filter((stream) => stream?.Type === "Subtitle")
      .map((stream) => subtitleFileName(video, stream)),
    trickplay: trickplayDirName(video),
  };
}

const ownerOf = ({ media, files }: DownloadRecord): FileOwner => ({
  mediaSource: media?.mediaSource ?? {},
  videoFileName: files.find(({ role }) => role === "media")?.relativePath,
});

/**
 * Names in use by every download other than the one being cleaned up, which is left out by its
 * item id: `pending` when it is a pending record, `finished` when it is a finished download. One
 * still on its way is left out by the id of its `record`.
 * Two downloads made by an older version can share files: it named them after the title, which is
 * the same for movies of one title and year or for episodes without a number.
 */
function namesUsedByOthers(self: {
  pending?: string;
  finished?: string | null;
  record?: string;
}): Set<string> {
  const used = new Set<string>();
  const add = (owner: FileOwner) => {
    const { video, subtitles, trickplay } = ownedNames(owner);
    for (const name of [video, ...subtitles, trickplay]) {
      if (name) used.add(name);
    }
  };
  for (const download of getAllDownloadedItems()) {
    if (self.finished && download.item.Id === self.finished) continue;
    add(download);
  }
  for (const record of listRecords()) {
    if (!isFinished(record) && record.id !== self.record) add(ownerOf(record));
  }
  // Once they are all in the store, what the previous version left is only its backup.
  if (!storage.getBoolean(DOWNLOAD_PENDING_CARRIED_KEY)) {
    for (const pending of getPendingDownloads()) {
      if (pending.itemId !== self.pending) add(pending);
    }
  }
  return used;
}

/** Removes one entry from Documents. A failure is logged and does not stop the rest. */
function removeFromDocuments(
  Entry: typeof File | typeof Directory,
  name: string,
  label: string,
): void {
  try {
    const entry = new Entry(Paths.document, name);
    if (entry.exists) {
      entry.delete();
      console.log(`[DELETE] ${label} deleted: ${name}`);
    }
  } catch (error) {
    console.error(`[DELETE] Failed to delete ${label}:`, error);
  }
}

function deleteSidecars(
  { subtitles, trickplay }: OwnedNames,
  usedElsewhere: Set<string>,
): void {
  for (const name of subtitles) {
    if (!usedElsewhere.has(name)) removeFromDocuments(File, name, "Subtitle");
  }
  if (trickplay && !usedElsewhere.has(trickplay)) {
    removeFromDocuments(Directory, trickplay, "Trickplay directory");
  }
}

/**
 * Delete a video file and all associated files (subtitles, trickplay, etc.)
 */
export function deleteVideoFile(filePath: string): void {
  try {
    const videoFile = new File(filePathToUri(filePath));
    if (videoFile.exists) {
      videoFile.delete();
      console.log(`[DELETE] Video file deleted: ${filePath}`);
    }
  } catch (error) {
    console.error("Failed to delete video file:", error);
    throw error;
  }
}

/**
 * Delete all associated files for a downloaded item
 * Includes: video, subtitles, trickplay images
 *
 * Files another download uses are left alone. The item itself may still be in the database, so
 * it is left out of that check by its id.
 */
export function deleteAllAssociatedFiles(item: DownloadedItem): void {
  try {
    const names = ownedNames(item);
    const usedElsewhere = namesUsedByOthers({ finished: item.item.Id });

    if (
      item.videoFilePath &&
      !(names.video && usedElsewhere.has(names.video))
    ) {
      deleteVideoFile(item.videoFilePath);
    }
    deleteSidecars(names, usedElsewhere);
  } catch (error) {
    console.error("[DELETE] Error deleting associated files:", error);
    throw error;
  }
}

/**
 * Delete the files of a finished download that has lost its place in the database to another.
 *
 * What the database still lists is left alone, the download that took its place included: older
 * ones can be on the same files. Never throws, that download is finished either way.
 */
export function deleteReplacedDownload(replaced: DownloadedItem): void {
  try {
    const names = ownedNames(replaced);
    const usedElsewhere = namesUsedByOthers({});
    if (names.video && !usedElsewhere.has(names.video)) {
      removeFromDocuments(File, names.video, "Replaced video file");
    }
    deleteSidecars(names, usedElsewhere);
  } catch (error) {
    console.error("[DELETE] Failed to remove a replaced download:", error);
  }
}

/** Removes a video under its own name and what Android staged it in. Sidecars go on their own. */
function deleteVideoAndPartials(name: string): void {
  removeFromDocuments(File, name, "Video file");
  for (const suffix of [
    DOWNLOAD_PART_FILE_SUFFIX,
    DOWNLOAD_PART_VALIDATOR_SUFFIX,
  ]) {
    removeFromDocuments(File, `${name}${suffix}`, "Partial video file");
  }
}

/**
 * Deletes everything a record has on disk, finished or not. Never throws: what is left of a
 * removal has to go on. Files another download uses are left alone.
 */
export function deleteRecordFiles(record: DownloadRecord): void {
  try {
    const names = ownedNames(ownerOf(record));
    const usedElsewhere = namesUsedByOthers({
      record: record.id,
      pending: record.itemId,
      finished: isFinished(record) ? record.itemId : undefined,
    });
    if (names.video && !usedElsewhere.has(names.video)) {
      deleteVideoAndPartials(names.video);
    }
    deleteSidecars(names, usedElsewhere);
  } catch (error) {
    console.error("[DELETE] Failed to delete the files of a download:", error);
  }
}

/**
 * Deletes the video of a record that is still on its way, and leaves the files next to it for its
 * next try. Never throws. A video another download uses is left alone.
 */
export function deleteRecordVideo(record: DownloadRecord): void {
  try {
    const { video } = ownedNames(ownerOf(record));
    const usedElsewhere = namesUsedByOthers({
      record: record.id,
      pending: record.itemId,
    });
    if (video && !usedElsewhere.has(video)) deleteVideoAndPartials(video);
  } catch (error) {
    console.error("[DELETE] Failed to delete the video of a download:", error);
  }
}

/** What the cleanup needs of a pending record. A start knows it before it saves one. */
type AbandonedDownload = Pick<
  PendingDownload,
  "itemId" | "mediaSource" | "videoFileName"
>;

/**
 * Delete what an abandoned download left on disk.
 *
 * Subtitles and trickplay sheets are written before the video is handed to native, so a download
 * that is cancelled or fails has already put them in Documents. The video itself is staged
 * elsewhere until it is complete: iOS keeps it in a system temp file, Android in
 * `<name>.part`, which native removes on cancel and on error but cannot remove when the process
 * is killed mid-transfer.
 *
 * Best effort, never throws: this runs on failure paths where a throw would skip the error
 * handling that follows it. Files another download uses are left alone.
 */
export function deletePendingDownloadFiles(download: AbandonedDownload): void {
  try {
    const names = ownedNames(download);
    const usedElsewhere = namesUsedByOthers({ pending: download.itemId });

    if (names.video && !usedElsewhere.has(names.video)) {
      deleteVideoAndPartials(names.video);
    }
    deleteSidecars(names, usedElsewhere);
  } catch (error) {
    console.error("[DELETE] Failed to clean up an abandoned download:", error);
  }
}

/**
 * Delete a video that native reported complete and that no download accounts for.
 *
 * That is a download cancelled while its last bytes came in: the native cancel is asynchronous,
 * so the transfer can still finish and land in Documents after the cancel dropped the record
 * and cleaned up.
 *
 * A name in use is left alone, and that is what tells a cancelled download from a finished one:
 * a download finalized before its completion event arrived owns the file, and so does a new
 * download of the same item. Never throws, it runs in an event handler.
 */
export function deleteUnclaimedVideo(filePath: string): void {
  try {
    const name = filePath.split("/").pop();
    if (!isPlainFileName(name) || namesUsedByOthers({}).has(name)) return;
    removeFromDocuments(File, name, "Unclaimed video file");
  } catch (error) {
    console.error("[DELETE] Failed to remove an unclaimed video:", error);
  }
}

/**
 * Get the size of a downloaded item by ID
 * Includes video file size and trickplay data size
 */
export function getDownloadedItemSize(id: string): number {
  const item = getDownloadedItemById(id);
  if (!item) return 0;

  const videoSize = item.videoFileSize || 0;
  const trickplaySize = item.trickPlayData?.size || 0;

  return videoSize + trickplaySize;
}

/**
 * Calculate total size of all downloaded items
 */
export function calculateTotalDownloadedSize(): number {
  const items = getAllDownloadedItems();
  return items.reduce((sum, item) => {
    // Trickplay bytes count too — getDownloadedItemSize models per-item size
    // as video + trickplay, the total must match.
    const trickplaySize = item.trickPlayData?.size ?? 0;
    // Read the live file size on disk so the total reflects actual usage and
    // self-heals items whose stored videoFileSize is 0 (old schema, or
    // `fileInfo.size` was undefined at download time). Fall back to the stored
    // value if the file can't be stat'd.
    if (item.videoFilePath) {
      try {
        const file = new File(filePathToUri(item.videoFilePath));
        if (file.exists) {
          return sum + (file.size ?? item.videoFileSize ?? 0) + trickplaySize;
        }
      } catch (error) {
        console.warn("Failed to stat downloaded file for size:", error);
      }
    }
    return sum + (item.videoFileSize ?? 0) + trickplaySize;
  }, 0);
}
