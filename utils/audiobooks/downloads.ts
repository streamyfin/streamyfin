import type { Api } from "@jellyfin/sdk";
import {
  audioStorageEvents,
  cancelDownload,
  deleteTrack,
  downloadTrack,
  isPermanentDownloading,
  isPermanentlyDownloaded,
} from "@/providers/AudioStorage";
import { type Audiobook, partDurations } from "@/utils/audiobooks/books";
import { withBookDetail } from "@/utils/audiobooks/detail";
import { audiobookFileExtension } from "@/utils/audiobooks/fileExtension";
import {
  getDownloadedBooks,
  registerDownloadedBook,
  unregisterDownloadedBook,
} from "@/utils/audiobooks/storage";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";

/**
 * Book downloads, kept in the audio storage music downloads use: one file per
 * part, stored by the part's item id, so the player finds a downloaded part
 * the way it finds a downloaded song. The book itself is written to the
 * downloads list, which is what the app lists and plays without a server.
 */

export type BookDownloadStatus = "none" | "downloading" | "partial" | "done";

export const bookDownloadStatus = (book: Audiobook): BookDownloadStatus => {
  const ids = book.parts.map((part) => part.Id);
  const downloaded = ids.filter((id) => isPermanentlyDownloaded(id)).length;
  if (ids.length > 0 && downloaded === ids.length) return "done";
  if (ids.some((id) => isPermanentDownloading(id))) return "downloading";
  return downloaded > 0 ? "partial" : "none";
};

/**
 * How much of the book is on the device, 0 to 1, each part weighed by its
 * length. `partProgress` holds the share of the parts still downloading.
 */
export const bookDownloadProgress = (
  book: Audiobook,
  partProgress: Record<string, number>,
): number => {
  if (book.parts.length === 0) return 0;
  // A part without a run time weighs as the known ones do on average, and
  // every part alike when none is known.
  const known = partDurations(book).filter((duration) => duration > 0);
  const average =
    known.length > 0
      ? known.reduce((sum, duration) => sum + duration, 0) / known.length
      : 1;
  const durations = partDurations(book).map((duration) =>
    duration > 0 ? duration : average,
  );
  const total = durations.reduce((sum, duration) => sum + duration, 0);
  let done = 0;
  book.parts.forEach((part, index) => {
    const weight = durations[index] / total;
    const share = isPermanentlyDownloaded(part.Id)
      ? 1
      : Math.min(Math.max(partProgress[part.Id ?? ""] ?? 0, 0), 1);
    done += weight * share;
  });
  return Math.min(done, 1);
};

/**
 * Whether no part of the book is on the device or on its way, but for
 * `leaving`, a part whose download is ending. The book is then no download.
 */
const nothingOfBookLeft = (book: Audiobook, leaving?: string) =>
  book.parts.every(
    (part) =>
      part.Id === leaving ||
      (!isPermanentlyDownloaded(part.Id) && !isPermanentDownloading(part.Id)),
  );

// Books downloadBook is still starting: a part failing then leaves the parts
// after it to come, the end of downloadBook judges what is left.
const startingBooks = new Set<string>();

// The last part of a book failing leaves nothing of it: the storage tells of
// the failure before it lets go of the part, hence `leaving`.
audioStorageEvents.on("error", ({ itemId }) => {
  for (const { book } of getDownloadedBooks(null)) {
    if (startingBooks.has(book.id)) continue;
    const holdsPart = book.parts.some((part) => part.Id === itemId);
    if (holdsPart && nothingOfBookLeft(book, itemId)) {
      unregisterDownloadedBook(book.id);
    }
  }
});

export interface BookDownloadResult {
  /** Parts handed to the downloader. */
  started: number;
  /** Parts the server would only transcode: a live transcode is no file. */
  unavailable: number;
}

export const downloadBook = async (
  api: Api,
  userId: string,
  book: Audiobook,
): Promise<BookDownloadResult> => {
  // The copy kept for offline needs the chapters a list leaves out. Without
  // an answer the files still come down, the book with what it has.
  const detailed = await withBookDetail(api, userId, book).catch(() => book);
  registerDownloadedBook(detailed);
  let started = 0;
  let unavailable = 0;
  startingBooks.add(book.id);
  try {
    for (const part of book.parts) {
      if (!part.Id) continue;
      if (isPermanentlyDownloaded(part.Id) || isPermanentDownloading(part.Id)) {
        continue;
      }
      const stream = await getAudioStreamUrl(api, userId, part.Id);
      if (!stream?.url || stream.isTranscoding) {
        unavailable += 1;
        continue;
      }
      await downloadTrack(part.Id, stream.url, {
        permanent: true,
        kind: "audiobook",
        container: audiobookFileExtension(stream.mediaSource?.Container),
        headers: getJellyfinHeadersForUrl(stream.url, api.basePath),
      });
      started += 1;
    }
  } finally {
    startingBooks.delete(book.id);
  }
  // Every part refused (an Ogg book on iOS only transcodes), failed to start,
  // or failed while the others were starting.
  if (nothingOfBookLeft(book)) unregisterDownloadedBook(book.id);
  return { started, unavailable };
};

export const cancelBookDownload = (book: Audiobook) => {
  for (const part of book.parts) {
    if (part.Id && isPermanentDownloading(part.Id)) cancelDownload(part.Id);
  }
  // Parts already down keep the book listed, so they can be deleted.
  if (nothingOfBookLeft(book)) unregisterDownloadedBook(book.id);
};

export const deleteBookDownload = async (book: Audiobook) => {
  cancelBookDownload(book);
  for (const part of book.parts) {
    if (part.Id && isPermanentlyDownloaded(part.Id)) await deleteTrack(part.Id);
  }
  unregisterDownloadedBook(book.id);
};
