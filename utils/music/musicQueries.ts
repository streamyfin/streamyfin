import type { LibraryApiGetItemsRequest } from "@jellyfin/sdk/lib/generated-client/api/library-api";
import { MUSIC_PLAY_QUEUE_MAX_ITEMS } from "@/constants/Music";

type SongOrder = Pick<LibraryApiGetItemsRequest, "sortBy" | "sortOrder">;

/** Where Play all and Shuffle take their songs from. */
export type MusicQueueSource = {
  userId: string;
  /** The order of the list Play all belongs to, a folder's when left out. */
  order?: SongOrder;
} & (
  | {
      /** A music library, or a folder inside one. */
      parentId: string;
      /** Every song below `parentId`, or only the ones directly in it. */
      recursive: boolean;
      artistId?: never;
    }
  | {
      /** Every song an artist is on, in any library. */
      artistId: string;
      parentId?: never;
      recursive?: never;
    }
);

/** Which part of a song list to ask for. */
export interface SongListPage {
  startIndex: number;
  limit: number;
}

/**
 * The order of the songs in a folder. Play all queues in the same order as its
 * list, so the queue starts with the song at the top of the list the user is
 * looking at. The server puts the disc and track number in front of a song's
 * `SortName`, which keeps an album folder in album order.
 */
const FOLDER_SONG_ORDER: SongOrder = {
  sortBy: ["SortName"],
  sortOrder: ["Ascending"],
};

/**
 * The order of the Songs tab: by title, whatever the track number. `SortName`
 * only orders the songs of a same title, or Jellyfin 10.11 can order them
 * differently in the list and in Play all.
 */
export const SONGS_TAB_ORDER: SongOrder = {
  sortBy: ["Name", "SortName"],
  sortOrder: ["Ascending"],
};

/** One page of the Songs tab: every song in the library. */
export const buildSongsPageQuery = (
  userId: string,
  libraryId: string,
  page: SongListPage,
): LibraryApiGetItemsRequest => ({
  userId,
  parentId: libraryId,
  recursive: true,
  includeItemTypes: ["Audio"],
  ...SONGS_TAB_ORDER,
  ...page,
});

/** Only the titles of a part of the Songs tab, to find a letter in its order. */
export const buildSongTitlesQuery = (
  userId: string,
  libraryId: string,
  page: SongListPage,
): LibraryApiGetItemsRequest => ({
  ...buildSongsPageQuery(userId, libraryId, page),
  enableImages: false,
  enableUserData: false,
  // Counting the library again for each title would cost more than the title.
  enableTotalRecordCount: false,
});

/**
 * Every subfolder of a folder, with its path. A folder that holds songs is an
 * album to the server, which renames it after the album tag of its first song,
 * so only the path still has the name the folder has on disk.
 */
export const buildSubfoldersQuery = (
  userId: string,
  folderId: string,
): LibraryApiGetItemsRequest => ({
  userId,
  parentId: folderId,
  recursive: false,
  filters: ["IsFolder"],
  fields: ["Path"],
  enableTotalRecordCount: false,
});

/** One page of the songs directly in a folder. */
export const buildFolderSongsPageQuery = (
  userId: string,
  folderId: string,
  page: SongListPage,
): LibraryApiGetItemsRequest => ({
  userId,
  parentId: folderId,
  recursive: false,
  includeItemTypes: ["Audio"],
  ...FOLDER_SONG_ORDER,
  ...page,
});

/**
 * The request behind Play all and Shuffle. Shuffle lets the server pick the
 * order, so the cap draws a random sample of every song of the source.
 */
export const buildMusicQueueQuery = (
  {
    userId,
    parentId,
    recursive,
    artistId,
    order = FOLDER_SONG_ORDER,
  }: MusicQueueSource,
  { shuffle }: { shuffle: boolean },
): LibraryApiGetItemsRequest => ({
  userId,
  ...(artistId
    ? { artistIds: [artistId], recursive: true }
    : { parentId, recursive }),
  includeItemTypes: ["Audio"],
  ...(shuffle ? { sortBy: ["Random"] } : order),
  limit: MUSIC_PLAY_QUEUE_MAX_ITEMS,
  enableTotalRecordCount: false,
});
