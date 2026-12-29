import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";

export interface MusicShortcut {
  kind: "playlist" | "album";
  id: string;
  name: string;
  /** What its picture is read from: the playlist, or a song of the album. */
  item: BaseItemDto;
}

const albumsOf = (songs: BaseItemDto[]): MusicShortcut[] => {
  const albums = new Map<string, MusicShortcut>();
  for (const song of songs) {
    if (!song.AlbumId || !song.Album || albums.has(song.AlbumId)) continue;
    albums.set(song.AlbumId, {
      kind: "album",
      id: song.AlbumId,
      name: song.Album,
      item: song,
    });
  }
  return [...albums.values()];
};

/** A playlist the app has dated, see `useStampPlaylistPlayed`. */
export const wasPlayed = (playlist: BaseItemDto) =>
  Boolean(playlist.UserData?.LastPlayedDate);

/**
 * What was last played, to go back to: playlists and albums by turns, each the
 * latest first, and more of the one when the other runs out. Not merged by
 * date: the songs of one playlist come from many albums, all played after it
 * was started, and would leave no room for the playlist.
 */
export const startShortcuts = (
  /** The last played first. Those never played are left out. */
  playlists: BaseItemDto[],
  /** The last played first. */
  songs: BaseItemDto[],
  limit: number,
): MusicShortcut[] => {
  const played = playlists.filter(wasPlayed).map(
    (playlist): MusicShortcut => ({
      kind: "playlist",
      id: playlist.Id ?? "",
      name: playlist.Name ?? "",
      item: playlist,
    }),
  );
  const albums = albumsOf(songs);
  const shortcuts: MusicShortcut[] = [];
  for (let at = 0; at < Math.max(played.length, albums.length); at++) {
    if (played[at]) shortcuts.push(played[at]);
    if (albums[at]) shortcuts.push(albums[at]);
  }
  return shortcuts.slice(0, limit);
};
