import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  audioStorageEvents,
  getDownloadProgress,
  isPermanentDownloading,
  isPermanentlyDownloaded,
} from "@/providers/AudioStorage";
import type { SongDownload } from "@/providers/AudioStorage/types";

/**
 * What a list, the player and a cover need of a song: the rest of what the
 * server says would only grow the storage. The play state stays out, the files
 * are shared by the server's accounts.
 */
const KEPT_FIELDS = [
  "Id",
  "Name",
  "Type",
  "MediaType",
  "ServerId",
  "Album",
  "AlbumId",
  "AlbumArtist",
  "AlbumArtists",
  "AlbumPrimaryImageTag",
  "Artists",
  "ArtistItems",
  "ImageTags",
  "IndexNumber",
  "ParentIndexNumber",
  "ParentId",
  "ProductionYear",
  "RunTimeTicks",
  "NormalizationGain",
] as const satisfies readonly (keyof BaseItemDto)[];

/** The song as it is kept with its download. */
export const slimSong = (song: BaseItemDto): BaseItemDto =>
  Object.fromEntries(
    KEPT_FIELDS.flatMap((field) =>
      song[field] == null ? [] : [[field, song[field]]],
    ),
  );

/** The album a song's download is listed under; a song without one stands alone. */
export const songGroupId = (song: BaseItemDto): string =>
  song.AlbumId || song.Id || "";

/** The songs of one album that are on the phone, or on their way. */
export interface AlbumDownload {
  id: string;
  /** As far as its songs tell: name, artist, cover. */
  album: BaseItemDto;
  /** On the phone, in the album's order. */
  songs: BaseItemDto[];
  downloading: BaseItemDto[];
  /** Bytes on the phone. */
  size: number;
}

/** Whether a song is one of the album's: a song of another server is not. */
export const isOfAlbum = (song: BaseItemDto, { id, album }: AlbumDownload) =>
  songGroupId(song) === id &&
  (!song.ServerId || !album.ServerId || song.ServerId === album.ServerId);

const albumOf = (id: string, song: BaseItemDto): BaseItemDto => ({
  Id: id,
  Type: "MusicAlbum",
  ServerId: song.ServerId,
  Name: (song.AlbumId && song.Album) || song.Name,
  AlbumArtist: song.AlbumArtist,
  AlbumArtists: song.AlbumArtists,
  Artists: song.Artists,
  ProductionYear: song.ProductionYear,
  ImageTags:
    song.AlbumId && song.AlbumPrimaryImageTag
      ? { Primary: song.AlbumPrimaryImageTag }
      : song.AlbumId
        ? undefined
        : song.ImageTags,
});

const byPlaceInAlbum = (a: BaseItemDto, b: BaseItemDto) =>
  (a.ParentIndexNumber ?? 0) - (b.ParentIndexNumber ?? 0) ||
  (a.IndexNumber ?? 0) - (b.IndexNumber ?? 0);

/** The downloads of one server by album, the one added to last first. */
export const albumDownloads = (
  downloads: SongDownload[],
  serverId: string | null | undefined,
): AlbumDownload[] => {
  const albums = new Map<string, AlbumDownload & { addedAt: number }>();
  for (const { song, isDownloading, size, storedAt } of downloads) {
    if (serverId && song.ServerId && song.ServerId !== serverId) continue;
    const id = songGroupId(song);
    let entry = albums.get(id);
    if (!entry) {
      entry = {
        id,
        album: albumOf(id, song),
        songs: [],
        downloading: [],
        size: 0,
        addedAt: 0,
      };
      albums.set(id, entry);
    }
    (isDownloading ? entry.downloading : entry.songs).push(song);
    entry.size += size;
    entry.addedAt = Math.max(entry.addedAt, storedAt);
  }
  return [...albums.values()]
    .sort((a, b) => b.addedAt - a.addedAt)
    .map(({ addedAt: _, ...entry }) => ({
      ...entry,
      songs: entry.songs.sort(byPlaceInAlbum),
    }));
};

/** How far the download of some songs got, one or a whole playlist. */
export interface SongsDownloadState {
  /** Every one of them is on the phone. */
  isDownloaded: boolean;
  isDownloading: boolean;
  /** Some are neither on the phone nor on their way. */
  hasMissing: boolean;
  downloadedCount: number;
  /** Of all the songs together, 0 to 100, in whole steps. */
  percent: number;
}

const NOTHING = null;
const DONE = 100;

const readSong = (itemId: string): number | typeof NOTHING => {
  if (isPermanentDownloading(itemId)) {
    // Not done before the file is there and listed, whatever arrived.
    return Math.min(Math.floor(getDownloadProgress(itemId) * 100), DONE - 1);
  }
  return isPermanentlyDownloaded(itemId) ? DONE : NOTHING;
};

const summarize = (
  songs: Map<string, number | typeof NOTHING>,
): SongsDownloadState => {
  let sum = 0;
  let downloadedCount = 0;
  let isDownloading = false;
  let hasMissing = false;
  for (const percent of songs.values()) {
    sum += percent ?? 0;
    if (percent === DONE) downloadedCount += 1;
    else if (percent === NOTHING) hasMissing = true;
    else isDownloading = true;
  }
  return {
    isDownloaded: songs.size > 0 && downloadedCount === songs.size,
    isDownloading,
    hasMissing,
    downloadedCount,
    percent: songs.size > 0 ? Math.floor(sum / songs.size) : 0,
  };
};

const isSame = (a: SongsDownloadState, b: SongsDownloadState) =>
  a.percent === b.percent &&
  a.downloadedCount === b.downloadedCount &&
  a.isDownloading === b.isDownloading &&
  a.hasMissing === b.hasMissing &&
  a.isDownloaded === b.isDownloaded;

/**
 * Follows the download of some songs, in the shape `useSyncExternalStore`
 * takes. Each event reads its own song only, since looking for a file is not
 * free, and the listener hears of a change that shows, not of every chunk.
 */
export const watchSongsDownload = (itemIds: string[]) => {
  const songs = new Map(itemIds.map((itemId) => [itemId, readSong(itemId)]));
  let state = summarize(songs);

  const reread = (itemId: string) => {
    const now = readSong(itemId);
    if (songs.get(itemId) === now) return false;
    songs.set(itemId, now);
    const next = summarize(songs);
    if (isSame(next, state)) return false;
    state = next;
    return true;
  };

  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      const onEvent = ({ itemId }: { itemId: string }) => {
        if (songs.has(itemId) && reread(itemId)) listener();
      };
      audioStorageEvents.on("changed", onEvent);
      audioStorageEvents.on("progress", onEvent);
      // What ended between the first reading and now had nobody listening.
      let hasChanged = false;
      for (const itemId of songs.keys()) if (reread(itemId)) hasChanged = true;
      if (hasChanged) listener();
      return () => {
        audioStorageEvents.off("changed", onEvent);
        audioStorageEvents.off("progress", onEvent);
      };
    },
  };
};
