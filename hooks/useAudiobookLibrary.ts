import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import {
  AUDIOBOOK_DETAIL_FIELDS,
  AUDIOBOOK_LIBRARY_PAGE_SIZE,
  AUDIOBOOK_LIST_FIELDS,
} from "@/constants/Audiobooks";
import { useDownloadedBooksRevision } from "@/hooks/useDownloadedBooksRevision";
import { useAudiobookPlayer } from "@/providers/AudiobookPlayerProvider";
import { useNetworkStatus } from "@/providers/NetworkStatusProvider";
import { accountKeyFor } from "@/utils/accountKey";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import {
  type Audiobook,
  bookContainingItem,
  discFolderNumber,
  groupAudiobooks,
  libraryRootIds,
  slimBook,
} from "@/utils/audiobooks/books";
import {
  bookProgress,
  type ResumePoint,
  resolveResumePoint,
} from "@/utils/audiobooks/progress";
import {
  downloadedBookFor,
  getAllLocalProgress,
  getDownloadedBook,
  getDownloadedBooks,
} from "@/utils/audiobooks/storage";

/**
 * Every book in a books library. The library is read whole: its files have to
 * be grouped into books (utils/audiobooks/books.ts) before anything can be
 * listed or counted. Offline it answers with the downloaded books.
 */
export const useAudiobookLibrary = (libraryId: string | undefined) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const { isConnected, serverConnected } = useNetworkStatus();
  const isOffline = !isConnected || serverConnected === false;

  const query = useQuery({
    queryKey: ["audiobooks", "library", libraryId, user?.Id],
    queryFn: async (): Promise<Audiobook[]> => {
      const items: BaseItemDto[] = [];
      for (let startIndex = 0; ; startIndex += AUDIOBOOK_LIBRARY_PAGE_SIZE) {
        const response = await getLibraryApi(api!).getItems({
          userId: user!.Id!,
          parentId: libraryId,
          recursive: true,
          includeItemTypes: ["AudioBook", "Folder"],
          fields: [...AUDIOBOOK_LIST_FIELDS],
          enableImageTypes: ["Primary"],
          imageTypeLimit: 1,
          sortBy: ["SortName"],
          startIndex,
          limit: AUDIOBOOK_LIBRARY_PAGE_SIZE,
          enableTotalRecordCount: true,
        });
        const page = response.data.Items ?? [];
        items.push(...page);
        const total = response.data.TotalRecordCount ?? 0;
        if (page.length === 0 || startIndex + page.length >= total) break;
      }
      const folders = items.filter((item) => item.Type === "Folder");
      const files = items.filter((item) => item.Type === "AudioBook");
      return groupAudiobooks(
        files,
        folders,
        libraryRootIds(libraryId, folders),
      ).map(slimBook);
    },
    enabled: !!api && !!user?.Id && !!libraryId && !isOffline,
    staleTime: 5 * 60_000,
  });

  const booksRevision = useDownloadedBooksRevision();
  const account = accountKeyFor(user);
  // biome-ignore lint/correctness/useExhaustiveDependencies(booksRevision): a new booksRevision reads the device's downloads again
  const downloaded = useMemo(
    () =>
      isOffline
        ? getDownloadedBooks(user?.ServerId, libraryId).map((entry) =>
            downloadedBookFor(entry, account),
          )
        : [],
    [isOffline, user?.ServerId, libraryId, account, booksRevision],
  );

  return {
    ...query,
    books: isOffline ? downloaded : (query.data ?? []),
    isOffline,
  };
};

/**
 * One book, from the id of any of its files: the file, the files beside it
 * and the folder they are in, with chapters and people. Offline, or when the
 * server cannot be reached, the downloaded copy answers.
 */
export const useAudiobook = (itemId: string | undefined) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const { isConnected, serverConnected } = useNetworkStatus();
  const isOffline = !isConnected || serverConnected === false;
  const entry = itemId ? getDownloadedBook(itemId) : null;
  const downloaded = entry
    ? downloadedBookFor(entry, accountKeyFor(user))
    : undefined;

  const query = useQuery({
    queryKey: ["audiobooks", "book", itemId, user?.Id],
    queryFn: async (): Promise<{
      book: Audiobook;
      libraryId: string | null;
    }> => {
      const libraryApi = getLibraryApi(api!);
      const userId = user!.Id!;
      const [{ data: item }, { data: ancestors }] = await Promise.all([
        libraryApi.getItem({ itemId: itemId!, userId }),
        libraryApi.getAncestors({ itemId: itemId!, userId }),
      ]);
      // Closest first. A file in a library's root has the library itself as
      // its first ancestor: that root is a shelf, not a book.
      const parent = ancestors[0];
      const parentIsRoot =
        !parent || parent.Type === "CollectionFolder" || !item.ParentId;
      const loneFile = parentIsRoot && !item.Album;
      // A disc folder (CD 1, CD 2) of a book's folder: the book is that whole
      // folder, read with its disc folders, as the library groups it.
      const grandparent = ancestors[1];
      const discsOf =
        !parentIsRoot &&
        discFolderNumber(parent) !== null &&
        grandparent?.Id &&
        grandparent.Type !== "CollectionFolder"
          ? grandparent.Id
          : null;
      const folderId = discsOf ?? item.ParentId!;
      // A book's folder is read with its subfolders, to find its discs; a
      // library's root is a shelf of books, its folders are other books.
      const readFolder = (recursive: boolean) =>
        libraryApi
          .getItems({
            userId,
            parentId: folderId,
            ...(recursive ? { recursive: true } : {}),
            includeItemTypes: parentIsRoot
              ? ["AudioBook"]
              : ["AudioBook", "Folder"],
            fields: [...AUDIOBOOK_DETAIL_FIELDS],
            enableImageTypes: ["Primary"],
            imageTypeLimit: 1,
          })
          .then((response) => response.data.Items ?? []);

      const [listed, folder] = loneFile
        ? [[item], null]
        : await Promise.all([
            readFolder(!!discsOf),
            parentIsRoot
              ? Promise.resolve(null)
              : libraryApi
                  .getItem({ itemId: folderId, userId })
                  .then((response) => response.data),
          ]);
      // Files of the book's own next to its disc folders (an intro, then
      // CD 1 and CD 2): the discs are read too, as the library groups them.
      const contents =
        !discsOf &&
        listed.some(
          (entry) =>
            entry.Type === "Folder" && discFolderNumber(entry) !== null,
        )
          ? await readFolder(true)
          : listed;
      const siblings = contents.filter((entry) => entry.Type === "AudioBook");
      const discFolders = contents.filter((entry) => entry.Type === "Folder");
      // The file itself carries the full fields; the folder listing may not.
      const withDetail = siblings.map((sibling) =>
        sibling.Id === item.Id ? { ...sibling, ...item } : sibling,
      );
      return {
        book: bookContainingItem(
          item,
          withDetail,
          folder ? [folder, ...discFolders] : discFolders,
          parentIsRoot,
        ),
        libraryId:
          ancestors.find((ancestor) => ancestor.Type === "CollectionFolder")
            ?.Id ?? null,
      };
    },
    enabled: !!api && !!user?.Id && !!itemId && !isOffline,
    staleTime: 60_000,
  });

  return {
    ...query,
    book: query.data?.book ?? downloaded ?? null,
    libraryId: query.data?.libraryId ?? null,
    isOffline,
  };
};

/**
 * Where each book stands: the newer of the server's position and this
 * device's. Recomputed when the player saved progress.
 */
export const useAudiobookProgressMap = (books: Audiobook[]) => {
  const user = useAtomValue(userAtom);
  const { progressRevision } = useAudiobookPlayer();
  const account = accountKeyFor(user);

  // biome-ignore lint/correctness/useExhaustiveDependencies(progressRevision): a new progressRevision reads the device's places again
  return useMemo(() => {
    // One read of the device's places for the whole library.
    const local = new Map(
      getAllLocalProgress(account).map((entry) => [entry.bookId, entry]),
    );
    const map = new Map<
      string,
      {
        point: ResumePoint;
        listened: number;
        duration: number;
        fraction: number;
      }
    >();
    for (const book of books) {
      const point = resolveResumePoint(book, local.get(book.id) ?? null);
      map.set(book.id, { point, ...bookProgress(book, point) });
    }
    return map;
  }, [books, account, progressRevision]);
};
