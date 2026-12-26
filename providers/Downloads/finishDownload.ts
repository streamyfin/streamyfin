import { ensureCarriedOver } from "./database";
import { deleteReplacedDownload } from "./fileOperations";
import {
  finalizePendingDownload,
  type PendingDownload,
} from "./pendingDownloads";

/**
 * Records a download whose video is on disk, and removes the files of what it replaces.
 *
 * The database keeps one download per episode number of a season, so a second copy of an episode
 * takes the entry of the first, and nothing would list the first one's files any more.
 */
export function finishDownload(
  record: PendingDownload,
  videoFileSize: number,
  isTranscoded?: boolean,
): void {
  const replaced = finalizePendingDownload(record, videoFileSize, isTranscoded);
  for (const download of replaced) deleteReplacedDownload(download);
  // Their room can be what an unfinished carry-over was waiting for.
  if (replaced.length > 0) ensureCarriedOver();
}
