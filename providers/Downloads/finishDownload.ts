import { deleteReplacedDownload } from "./fileOperations";
import {
  finalizePendingDownload,
  type PendingDownload,
} from "./pendingDownloads";

/**
 * Records a download whose video is on disk, and removes the files of the one it replaces.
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
  if (replaced) deleteReplacedDownload(replaced);
}
