import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import i18next from "i18next";
import { toast } from "sonner-native";
import {
  MUSIC_DOWNLOAD_DETAILS_BATCH,
  MUSIC_DOWNLOAD_FAILED_TOAST_ID,
} from "@/constants/Music";
import {
  audioStorageEvents,
  cancelDownload,
  deleteTrack,
  downloadTrack,
  getSongDownloads,
  getStoredSize,
  getUnknownSongDownloads,
  isCached,
  isPermanentDownloading,
  isPermanentlyDownloaded,
  rememberSongDownloads,
} from "@/providers/AudioStorage";
import type { TrackOptionState } from "@/utils/audioPlayer/audioPlayerMenu";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";
import {
  type AlbumDownload,
  albumDownloads,
  isOfAlbum,
  slimSong,
  songGroupId,
} from "@/utils/music/songDownloads";

/** What became of the start of a download. */
export interface SongsDownloadResult {
  /** Songs handed to the downloader. */
  started: number;
  /** Songs the server would only transcode: a live transcode is no file. */
  unavailable: number;
  /** Songs the server gave no stream for: a later try may get them. */
  failed: number;
}

/** The translation key a download start's result is told with, if any. */
export const songsDownloadError = (
  result: SongsDownloadResult,
): string | null => {
  if (result.failed > 0) return "home.downloads.toasts.download_failed";
  if (result.unavailable > 0) return "music.download_unavailable";
  return null;
};

// A download that breaks off takes its ring with it, and said nothing: the user
// is told, once for an album whose songs fail together. Listened to from the
// first download on, none can fail before.
let tellsFailures = false;
const tellFailures = () => {
  if (tellsFailures) return;
  tellsFailures = true;
  audioStorageEvents.on("error", ({ permanent, kind }) => {
    if (!permanent || kind !== "song") return;
    toast.error(i18next.t("home.downloads.toasts.download_failed"), {
      id: MUSIC_DOWNLOAD_FAILED_TOAST_ID,
    });
  });
};

// Lists still being started, one song after the other, each with the albums
// cancelled meanwhile: none of their songs starts after that. Deleting all the
// music cancels every one of them, an album included that has no song on its
// way yet.
interface StartingList {
  cancelledAlbums: Set<string>;
  isAllCancelled: boolean;
}
const startingLists = new Set<StartingList>();

/** Keeps songs on the phone: those not there yet, and not on their way. */
export const downloadSongs = async (
  api: Api,
  userId: string,
  songs: BaseItemDto[],
): Promise<SongsDownloadResult> => {
  tellFailures();
  const result = { started: 0, unavailable: 0, failed: 0 };
  const list: StartingList = {
    cancelledAlbums: new Set(),
    isAllCancelled: false,
  };
  startingLists.add(list);
  try {
    for (const song of songs) {
      const isCancelled = () =>
        list.isAllCancelled || list.cancelledAlbums.has(songGroupId(song));
      if (!song.Id || isCancelled()) continue;
      if (isPermanentlyDownloaded(song.Id) || isPermanentDownloading(song.Id))
        continue;
      // One song without an answer does not take the rest of the list with it.
      const stream = await getAudioStreamUrl(api, userId, song.Id).catch(
        () => null,
      );
      if (isCancelled()) continue;
      if (!stream?.url) {
        result.failed += 1;
        continue;
      }
      if (stream.isTranscoding) {
        result.unavailable += 1;
        continue;
      }
      const hasStarted = await downloadTrack(song.Id, stream.url, {
        permanent: true,
        song: slimSong(song),
        container: stream.mediaSource?.Container || undefined,
        headers: getJellyfinHeadersForUrl(stream.url, api.basePath),
      });
      // Cancelled while this one was starting: the cancel missed it.
      if (isCancelled()) cancelDownload(song.Id);
      // A start the phone refused sends no event: it is told with the result.
      else if (!hasStarted) result.failed += 1;
      else result.started += 1;
    }
  } finally {
    startingLists.delete(list);
  }
  return result;
};

// The album as the screen showed it can be old by the time its button is
// pressed, or its question answered: a song has arrived since, or another one
// started. What is stopped and deleted is read from the storage then.
const songsOfAlbumNow = (download: AlbumDownload) =>
  getSongDownloads().filter(
    ({ song }) => !!song.Id && isOfAlbum(song, download),
  );

/** Stops what is still on its way of an album; the songs already here stay. */
export const cancelAlbumDownload = (download: AlbumDownload) => {
  for (const list of startingLists) list.cancelledAlbums.add(download.id);
  for (const { song, isDownloading } of songsOfAlbumNow(download))
    if (isDownloading && song.Id) cancelDownload(song.Id);
};

/** Takes an album off the phone, with what is still on its way. */
export const deleteAlbumDownload = async (download: AlbumDownload) => {
  cancelAlbumDownload(download);
  for (const { song } of songsOfAlbumNow(download))
    if (song.Id) await deleteTrack(song.Id);
};

/**
 * Takes the music of a server off the phone, with what is on its way and what
 * was about to start. The songs nothing is known of go too: they are on no
 * album's card, and no other button would reach them.
 */
export const deleteAllMusic = async (serverId: string | null | undefined) => {
  for (const list of startingLists) list.isAllCancelled = true;
  for (const download of albumDownloads(getSongDownloads(), serverId))
    await deleteAlbumDownload(download);
  for (const itemId of getUnknownSongDownloads()) await deleteTrack(itemId);
};

/** The bytes of the songs nothing is known of: on no album's card, on the phone all the same. */
export const unknownSongBytes = () =>
  getUnknownSongDownloads().reduce(
    (bytes, itemId) => bytes + (getStoredSize(itemId) ?? 0),
    0,
  );

/**
 * Reads from the server what the songs are that were downloaded before the app
 * kept it. A song of another server, or gone from this one, stays unknown.
 */
export const fetchUnknownSongDownloads = async (api: Api, userId: string) => {
  const unknown = getUnknownSongDownloads();
  for (let at = 0; at < unknown.length; at += MUSIC_DOWNLOAD_DETAILS_BATCH) {
    const { data } = await getLibraryApi(api).getItems({
      userId,
      ids: unknown.slice(at, at + MUSIC_DOWNLOAD_DETAILS_BATCH),
    });
    rememberSongDownloads((data.Items ?? []).map(slimSong));
  }
};

/** Where the options of a track lead: its album, or the folder it is in, and its first artist. */
export const trackAlbumId = (item: BaseItemDto) =>
  item.AlbumId || item.ParentId || undefined;
export const trackArtistId = (item: BaseItemDto) =>
  item.ArtistItems?.[0]?.Id || undefined;

/** What the options of a track depend on, read from the phone's storage now. */
export const trackOptionState = (item: BaseItemDto): TrackOptionState => ({
  download: isPermanentlyDownloaded(item.Id)
    ? "downloaded"
    : isPermanentDownloading(item.Id)
      ? "downloading"
      : "none",
  cached: isCached(item.Id),
  storedSize: getStoredSize(item.Id),
  hasAlbum: !!trackAlbumId(item),
  hasArtist: !!trackArtistId(item),
});
