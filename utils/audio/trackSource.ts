import type { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  DeviceProfile,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import type { AudioEngineTrack } from "@/modules/mpv-player/src/audio/Audio.types";
import type { SessionEntry } from "@/services/audio/output";
import { ticksToSecondsExact } from "@/utils/audiobooks/books";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";

/** Physical pixels, fixed: the lock screen and notification pick their own size. */
const ARTWORK_SIZE_PX = 512;

export interface TrackSourceDeps {
  api: Api;
  userId: string;
  profile: DeviceProfile;
  /** The stored file of a track (download or look-ahead cache), or null. */
  localPath: (itemId: string) => string | null;
  /** 0 to 1, the track's own gain (volume normalization for music). */
  volumeFor: (item: BaseItemDto) => number;
}

export interface ResolvedTrackSource {
  track: AudioEngineTrack;
  playSessionId: string | null;
  mediaSource: MediaSourceInfo | null;
  isTranscoding: boolean;
}

/** The one place a local path becomes a URL: adds file:// when it is missing. */
export const toFileUrl = (path: string): string =>
  path.startsWith("file://") ? path : `file://${path}`;

const describeTrack = (
  item: BaseItemDto,
  deps: TrackSourceDeps,
): Omit<AudioEngineTrack, "url" | "headers"> => {
  const artworkUrl =
    getItemImageUrl(deps.api, item, "album", {
      width: ARTWORK_SIZE_PX,
      height: ARTWORK_SIZE_PX,
      pixels: true,
    }) ?? undefined;
  return {
    id: item.Id ?? "",
    title: item.Name ?? "",
    artist: item.Artists?.join(", ") || item.AlbumArtist || undefined,
    album: item.Album ?? undefined,
    artworkUrl,
    artworkHeaders: getJellyfinHeadersForUrl(artworkUrl, deps.api.basePath),
    durationSeconds: item.RunTimeTicks
      ? ticksToSecondsExact(item.RunTimeTicks)
      : undefined,
    volume: deps.volumeFor(item),
  };
};

/** A downloaded or cached file first (as a file:// URL), the server stream otherwise. */
export const resolveTrackSource = async (
  entry: SessionEntry,
  deps: TrackSourceDeps,
): Promise<ResolvedTrackSource> => {
  const itemId = entry.item.Id;
  if (!itemId) throw new Error("The track has no id");
  const described = describeTrack(entry.item, deps);

  const localPath = deps.localPath(itemId);
  if (localPath) {
    return {
      track: { ...described, url: toFileUrl(localPath) },
      playSessionId: null,
      mediaSource: null,
      isTranscoding: false,
    };
  }

  const stream = await getAudioStreamUrl(
    deps.api,
    deps.userId,
    itemId,
    deps.profile,
  );
  if (!stream) throw new Error("The server gave no stream for the track");
  return {
    track: {
      ...described,
      url: stream.url,
      headers: getJellyfinHeadersForUrl(stream.url, deps.api.basePath),
    },
    playSessionId: stream.sessionId,
    mediaSource: stream.mediaSource,
    isTranscoding: stream.isTranscoding,
  };
};
