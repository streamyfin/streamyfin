import { useAtomValue } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDownloadedBooksRevision } from "@/hooks/useDownloadedBooksRevision";
import { audioStorageEvents } from "@/providers/AudioStorage";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import type { Audiobook } from "@/utils/audiobooks/books";
import {
  type BookDownloadResult,
  bookDownloadProgress,
  bookDownloadStatus,
  deleteBookDownload,
  downloadBook,
} from "@/utils/audiobooks/downloads";
import { logAndCaptureError } from "@/utils/log";

/**
 * A book's download: whether it is on the device, how far a download got,
 * and the actions. Follows the audio storage's events for the book's parts.
 * `libraryId` is the library the book is in, kept with the download.
 */
export const useAudiobookDownload = (
  book: Audiobook | null | undefined,
  libraryId?: string,
) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  // Bumped by every storage event for one of the parts: the status is read
  // from the storage index, which is not React state.
  const [revision, setRevision] = useState(0);
  // A download started, cancelled or deleted from another screen.
  const booksRevision = useDownloadedBooksRevision();
  const [partProgress, setPartProgress] = useState<Record<string, number>>({});
  // Parts heard downloading: the first progress of one reads the status again.
  const heardParts = useRef(new Set<string>());
  const [isStarting, setIsStarting] = useState(false);
  // The server's download permission, as for videos.
  const canDownload = user?.Policy?.EnableContentDownloading === true;

  const partIds = useMemo(
    () => new Set((book?.parts ?? []).map((part) => part.Id).filter(Boolean)),
    [book],
  );

  useEffect(() => {
    if (partIds.size === 0) return;
    const onProgress = ({
      itemId,
      progress,
    }: {
      itemId: string;
      progress: number;
    }) => {
      if (!partIds.has(itemId)) return;
      setPartProgress((previous) => ({ ...previous, [itemId]: progress }));
      if (!heardParts.current.has(itemId)) {
        heardParts.current.add(itemId);
        setRevision((value) => value + 1);
      }
    };
    const onSettled = ({ itemId }: { itemId: string }) => {
      if (!partIds.has(itemId)) return;
      heardParts.current.delete(itemId);
      setRevision((value) => value + 1);
    };
    audioStorageEvents.on("progress", onProgress);
    audioStorageEvents.on("complete", onSettled);
    audioStorageEvents.on("error", onSettled);
    return () => {
      audioStorageEvents.off("progress", onProgress);
      audioStorageEvents.off("complete", onSettled);
      audioStorageEvents.off("error", onSettled);
    };
  }, [partIds]);

  // A book stopped or started again elsewhere: its parts are heard anew.
  // biome-ignore lint/correctness/useExhaustiveDependencies(booksRevision): booksRevision says a book was stopped or started
  useEffect(() => {
    heardParts.current.clear();
  }, [booksRevision]);

  // biome-ignore lint/correctness/useExhaustiveDependencies(booksRevision): a new revision reads the device's downloads again
  // biome-ignore lint/correctness/useExhaustiveDependencies(revision): a new revision reads the device's downloads again
  const status = useMemo(
    () => (book ? bookDownloadStatus(book) : "none"),
    [book, revision, booksRevision],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies(booksRevision): a new revision reads the device's downloads again
  // biome-ignore lint/correctness/useExhaustiveDependencies(revision): a new revision reads the device's downloads again
  const progress = useMemo(
    () => (book ? bookDownloadProgress(book, partProgress) : 0),
    [book, partProgress, revision, booksRevision],
  );

  const download = useCallback(async (): Promise<BookDownloadResult | null> => {
    if (!book || !api || !user?.Id || !canDownload) return null;
    setIsStarting(true);
    try {
      return await downloadBook(api, user.Id, book, libraryId);
    } catch (error) {
      // The button stops spinning, and the page says the start failed.
      logAndCaptureError("Starting an audiobook download failed", error);
      return { started: 0, unavailable: 0, failed: 1 };
    } finally {
      setIsStarting(false);
      setRevision((value) => value + 1);
    }
  }, [api, user?.Id, book, canDownload, libraryId]);

  const remove = useCallback(async () => {
    if (!book) return;
    await deleteBookDownload(book);
    setPartProgress({});
    setRevision((value) => value + 1);
  }, [book]);

  return {
    // A start under way reads as one, or a second tap would start it again.
    status: isStarting ? "downloading" : status,
    canDownload,
    progress,
    download,
    remove,
  } as const;
};
