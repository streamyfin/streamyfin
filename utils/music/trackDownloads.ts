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
// cancelled meanwhile: none of their songs starts after that.
const startingLists = new Set<Set<string>>();

/** Keeps songs on the phone: those not there yet, and not on their way. */
export const downloadSongs = async (
  api: Api,
  userId: string,
  songs: BaseItemDto[],
): Promise<SongsDownloadResult> => {
  tellFailures();
  const result = { started: 0, unavailable: 0, failed: 0 };
  const cancelledAlbums = new Set<string>();
  startingLists.add(cancelledAlbums);
  try {
    for (const song of songs) {
      const isCancelled = () => cancelledAlbums.has(songGroupId(song));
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
      await downloadTrack(song.Id, stream.url, {
        permanent: true,
        song: slimSong(song),
        container: stream.mediaSource?.Container || undefined,
        headers: getJellyfinHeadersForUrl(stream.url, api.basePath),
      });
      // Cancelled while this one was starting: the cancel missed it.
      if (isCancelled()) cancelDownload(song.Id);
      else result.started += 1;
    }
  } finally {
    startingLists.delete(cancelledAlbums);
  }
  return result;
};

/** Stops what is still on its way of an album; the songs already here stay. */
export const cancelAlbumDownload = ({ id, downloading }: AlbumDownload) => {
  for (const cancelledAlbums of startingLists) cancelledAlbums.add(id);
  for (const song of downloading) if (song.Id) cancelDownload(song.Id);
};

/** Takes an album off the phone, with what is still on its way. */
export const deleteAlbumDownload = async (download: AlbumDownload) => {
  cancelAlbumDownload(download);
  for (const song of download.songs) if (song.Id) await deleteTrack(song.Id);
};

/** Takes the listed albums off the phone: the music the downloads screen shows. */
export const deleteAlbumDownloads = async (downloads: AlbumDownload[]) => {
  for (const download of downloads) await deleteAlbumDownload(download);
};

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
