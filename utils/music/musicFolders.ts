import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { NON_LETTER } from "@/utils/jellyfin/alphabetJump";

/**
 * The name a folder has on disk. The server renames a folder that holds songs
 * after the album tag of its first song, so the item's name is often not the
 * folder's. Falls back to that name when the server sent no path.
 */
export const musicFolderName = (folder: BaseItemDto): string =>
  folder.Path?.split(/[\\/]/).filter(Boolean).pop() || folder.Name || "";

const compareNames = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/** Folders by their name on disk, with numbers in order: 2 before 10. */
export const sortMusicFolders = (folders: BaseItemDto[]): BaseItemDto[] =>
  [...folders].sort((a, b) =>
    compareNames(musicFolderName(a), musicFolderName(b)),
  );

/**
 * Where a letter starts in folders sorted by `sortMusicFolders`: the first one
 * not before it, or the last folder when all are.
 */
export const musicFolderLetterIndex = (
  folders: BaseItemDto[],
  letter: string,
): number => {
  if (letter === NON_LETTER) return 0;
  const index = folders.findIndex(
    (folder) => compareNames(musicFolderName(folder), letter) >= 0,
  );
  return index < 0 ? Math.max(0, folders.length - 1) : index;
};
