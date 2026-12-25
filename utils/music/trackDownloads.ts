import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  downloadTrack,
  getStoredSize,
  isCached,
  isPermanentDownloading,
  isPermanentlyDownloaded,
} from "@/providers/AudioStorage";
import type { TrackOptionState } from "@/utils/audioPlayer/audioPlayerMenu";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";

/** Keeps a track on the phone. Nothing for one the server transcodes: there is no file to keep. */
export const downloadTrackPermanently = async (
  api: Api,
  userId: string,
  trackId: string,
): Promise<void> => {
  const stream = await getAudioStreamUrl(api, userId, trackId);
  if (!stream?.url || stream.isTranscoding) return;
  await downloadTrack(trackId, stream.url, {
    permanent: true,
    container: stream.mediaSource?.Container || undefined,
    headers: getJellyfinHeadersForUrl(stream.url, api.basePath),
  });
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
