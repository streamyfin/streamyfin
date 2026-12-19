import { useAtomValue } from "jotai";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner-native";
import { useActionSheet } from "@/hooks/useActionSheet";
import useRouter from "@/hooks/useAppRouter";
import { useAudiobookPlayer } from "@/providers/AudiobookPlayerProvider";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import type { Audiobook } from "@/utils/audiobooks/books";
import {
  bookDownloadError,
  bookDownloadStatus,
  cancelBookDownload,
  deleteBookDownload,
  downloadBook,
} from "@/utils/audiobooks/downloads";
import { logAndCaptureError } from "@/utils/log";

interface Option {
  label: string;
  run: () => void;
  destructive?: boolean;
}

/**
 * A book's menu: play, queue, finished, download, its author. Long press on a
 * book and the book page's more button open it. The download status is read
 * when the menu opens, so a list of books keeps no listener per book.
 */
export const useAudiobookOptions = (libraryId?: string) => {
  const { t } = useTranslation();
  const router = useRouter();
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const { showActionSheetWithOptions } = useActionSheet();
  const player = useAudiobookPlayer();
  // The server's download permission, as for videos: a book downloads by
  // static stream, which the server does not check against it.
  const canDownload = user?.Policy?.EnableContentDownloading === true;

  return useCallback(
    (book: Audiobook, state: { finished?: boolean } = {}) => {
      const status = bookDownloadStatus(book);
      const author = book.authors[0];
      const options: Option[] = [
        { label: t("audiobooks.play"), run: () => player.playBook(book) },
        {
          label: t("audiobooks.play_from_start"),
          run: () => player.playBook(book, { fromStart: true }),
        },
        {
          label: t("music.track_options.play_next"),
          run: () => player.playNext(book),
        },
        {
          label: t("music.track_options.add_to_queue"),
          run: () => player.addToQueue(book),
        },
        state.finished
          ? {
              label: t("audiobooks.mark_unfinished"),
              run: () => player.markUnfinished(book),
            }
          : {
              label: t("audiobooks.mark_finished"),
              run: () => player.markFinished(book),
            },
      ];

      if (status === "downloading") {
        options.push({
          label: t("audiobooks.cancel_download"),
          run: () => cancelBookDownload(book),
        });
      } else if (status === "done" || status === "partial") {
        options.push({
          label: t("audiobooks.delete_download"),
          destructive: true,
          run: () => {
            deleteBookDownload(book).catch((error) =>
              logAndCaptureError(
                "Deleting an audiobook download failed",
                error,
              ),
            );
          },
        });
      }
      if (
        canDownload &&
        status !== "done" &&
        status !== "downloading" &&
        api &&
        user?.Id
      ) {
        options.push({
          label: t("audiobooks.download"),
          run: () => {
            downloadBook(api, user.Id!, book, libraryId)
              .then((result) => {
                const error = bookDownloadError(result);
                if (error) toast.error(t(error));
              })
              .catch((error) =>
                logAndCaptureError(
                  "Starting an audiobook download failed",
                  error,
                ),
              );
          },
        });
      }
      if (author) {
        options.push({
          label: t("audiobooks.go_to_author"),
          run: () =>
            router.push({
              pathname: "/audiobooks/author/[author]",
              // Without a library, the page finds the book's from the book.
              params: {
                author,
                ...(libraryId ? { libraryId } : { bookId: book.id }),
              },
            }),
        });
      }

      const labels = [
        ...options.map((option) => option.label),
        t("common.cancel"),
      ];
      const destructiveIndex = options.findIndex(
        (option) => option.destructive,
      );
      showActionSheetWithOptions(
        {
          title: book.title,
          options: labels,
          cancelButtonIndex: labels.length - 1,
          destructiveButtonIndex:
            destructiveIndex >= 0 ? destructiveIndex : undefined,
        },
        (index) => {
          if (index === undefined) return;
          options[index]?.run();
        },
      );
    },
    [
      t,
      router,
      api,
      user?.Id,
      canDownload,
      showActionSheetWithOptions,
      player,
      libraryId,
    ],
  );
};
