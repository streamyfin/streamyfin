import type { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  DeviceProfile,
  MediaSourceInfo,
  PlaybackInfoDto,
  SubtitleDeliveryMethod,
} from "@jellyfin/sdk/lib/generated-client/models";
import { BaseItemKind } from "@jellyfin/sdk/lib/generated-client/models/base-item-kind";
import { getLibraryApi, getMediaInfoApi } from "@jellyfin/sdk/lib/utils/api";
import { isAxiosError, type RawAxiosRequestConfig } from "axios";
import { REMOTE_SOURCE_TRANSCODE_TIMEOUT_MS } from "@/constants/Playback";
import { writeToLog } from "@/utils/log";
import { redactCredentials } from "@/utils/redactCredentials";
import { markExpectedError } from "../../errors";
import { generateDownloadProfile } from "../../profiles/download";
import type { AudioTranscodeModeType, PlayerType } from "../../profiles/native";
import { isLiveTvItem } from "./isLiveTvItem";
import { isPlayableItem } from "./isPlayableItem";

interface StreamResult {
  url: string;
  sessionId: string | null;
  mediaSource: MediaSourceInfo | undefined;
  requiredHttpHeaders?: Record<string, string>;
}

/** Retains the existing playback flag omitted from the SDK DTO. */
type PlaybackInfoRequest = PlaybackInfoDto & {
  /** Compatibility flag sent by the existing playback/download requests. */
  isPlayback: boolean;
};

/**
 * Jellyfin never holds a remote source (a .strm file, an external URL) to the bitrate cap
 * (`StreamBuilder.IsBitrateLimitExceeded`) and offers it for direct play at any quality.
 */
const remoteSourcePastTheCap = (
  mediaSource: MediaSourceInfo,
  maxStreamingBitrate: number | null | undefined,
): boolean =>
  maxStreamingBitrate != null &&
  mediaSource.IsRemote === true &&
  mediaSource.Protocol === "Http" &&
  !mediaSource.TranscodingUrl &&
  (mediaSource.Bitrate == null || mediaSource.Bitrate > maxStreamingBitrate);

// The transcode keeps the cap itself: the server copies the video only when its bitrate fits.
const REMOTE_SOURCE_TRANSCODE = {
  EnableDirectPlay: false,
  EnableDirectStream: false,
} satisfies PlaybackInfoDto;

const isAccountRefusal = (error: unknown): boolean =>
  isAxiosError(error) &&
  (error.response?.status === 401 || error.response?.status === 403);

/**
 * PlaybackInfo, asked again for a transcode when a remote source comes back past the cap. The
 * first answer stands when the second brings no transcode or fails, unless the server refuses
 * the account. A source the first request opened as a live stream is left alone, as a second
 * request would open another.
 */
const negotiatePlaybackInfo = async (
  api: Api,
  item: BaseItemDto,
  itemId: string,
  playbackInfoDto: PlaybackInfoRequest,
  signal?: AbortSignal,
) => {
  const mediaInfoApi = getMediaInfoApi(api);
  const request = async (
    dto: PlaybackInfoRequest,
    options?: RawAxiosRequestConfig,
  ) => {
    const res = await mediaInfoApi.getPostedPlaybackInfo(
      { itemId, playbackInfoDto: dto },
      { ...options, signal },
    );
    if (res.status !== 200) {
      console.error("Error getting playback info:", res.status, res.statusText);
    }
    return res.data;
  };

  const playbackInfo = await request(playbackInfoDto);
  const mediaSource = playbackInfo.MediaSources?.[0];
  if (
    !mediaSource ||
    mediaSource.LiveStreamId ||
    isLiveTvItem(item) ||
    !remoteSourcePastTheCap(mediaSource, playbackInfoDto.MaxStreamingBitrate)
  ) {
    return playbackInfo;
  }

  try {
    const transcode = await request(
      { ...playbackInfoDto, ...REMOTE_SOURCE_TRANSCODE },
      { timeout: REMOTE_SOURCE_TRANSCODE_TIMEOUT_MS },
    );
    return transcode.MediaSources?.[0]?.TranscodingUrl
      ? transcode
      : playbackInfo;
  } catch (error) {
    if (isAccountRefusal(error)) throw error;
    writeToLog("WARN", "Transcode of a remote source not available", {
      error: error instanceof Error ? error.message : String(error),
    });
    return playbackInfo;
  }
};

/**
 * Gets the actual streaming URL - handles both transcoded and direct play logic
 * Returns only the URL string
 */
const getPlaybackUrl = (
  api: Api,
  itemId: string,
  mediaSource: MediaSourceInfo | undefined,
  params: {
    subtitleStreamIndex?: number;
    audioStreamIndex?: number;
    deviceId?: string | null;
    startTimeTicks?: number;
    maxStreamingBitrate?: number;
    userId: string;
    playSessionId?: string | null;
    liveStreamId?: string | null;
  },
): string => {
  let transcodeUrl = mediaSource?.TranscodingUrl;

  // There is no SDK builder for the server-negotiated HLS/progressive URI.
  // Keep its query intact apart from the playback-only subtitle override.
  if (transcodeUrl) {
    // For regular streaming, change subtitle method to HLS for transcoded URL
    if (params.subtitleStreamIndex === -1) {
      transcodeUrl = transcodeUrl.replace(
        "SubtitleMethod=Encode",
        "SubtitleMethod=Hls",
      );
    }

    console.log("Video is being transcoded:", redactCredentials(transcodeUrl));
    return `${api.basePath}${transcodeUrl}`;
  }

  // Handle remote/external streams (like live TV with external URLs)
  // These have Protocol "Http" and IsRemote true, with the actual URL in Path
  if (
    mediaSource?.IsRemote &&
    mediaSource?.Protocol === "Http" &&
    mediaSource?.Path
  ) {
    // Not the URL itself: an external stream's credentials can sit in its
    // userinfo or its path, which redactCredentials does not cover.
    console.log("Video is remote stream, using its direct Path");
    return mediaSource.Path;
  }

  // Fall back to direct play
  // Use the mediaSource's actual container when available (important for live TV
  // where the container may be ts/hls, not mp4)
  const container = mediaSource?.Container || "mp4";
  const streamParams = new URLSearchParams({
    static: "true",
    container,
    mediaSourceId: mediaSource?.Id || "",
    subtitleStreamIndex: params.subtitleStreamIndex?.toString() || "",
    audioStreamIndex: params.audioStreamIndex?.toString() || "",
    deviceId: params.deviceId || api.deviceInfo.id,
    ApiKey: api.accessToken,
    startTimeTicks: params.startTimeTicks?.toString() || "0",
    maxStreamingBitrate: params.maxStreamingBitrate?.toString() || "",
    userId: params.userId,
  });

  // Add additional parameters if provided
  if (params.playSessionId) {
    streamParams.append("playSessionId", params.playSessionId);
  }
  // Without it Jellyfin doesn't use the opened live stream and answers 400.
  if (params.liveStreamId) {
    streamParams.append("liveStreamId", params.liveStreamId);
  }

  // SDK video endpoints fetch the file; native players need a URL carrying
  // the negotiated resume, stream-selection and authentication parameters.
  const directPlayUrl = api.getUri(`/Videos/${itemId}/stream`, streamParams);

  console.log(
    "Video is being direct played:",
    redactCredentials(directPlayUrl),
  );
  return directPlayUrl;
};

/**
 * Jellyfin embeds every text track it could convert to an Embed format, but a
 * direct play converts nothing: the track stays as it is in the file. A profile
 * that limits Embed to a container (ExoPlayer's) lists all the formats its
 * player reads there, so the other ones go back to the sidecar the server
 * serves without that Embed entry. mpv's entries have no container: it reads
 * them all.
 */
const withSidecarsForUnreadTracks = (
  mediaSource: MediaSourceInfo,
  deviceProfile: DeviceProfile,
  itemId: string,
  accessToken: string,
): MediaSourceInfo => {
  const embedded = (deviceProfile.SubtitleProfiles ?? []).filter(
    (profile) => profile.Method === "Embed",
  );
  if (!embedded.length || embedded.some((profile) => !profile.Container)) {
    return mediaSource;
  }
  return {
    ...mediaSource,
    MediaStreams: mediaSource.MediaStreams?.map((stream) =>
      stream.DeliveryMethod !== "Embed" ||
      embedded.some((profile) => profile.Format === stream.Codec?.toLowerCase())
        ? stream
        : {
            ...stream,
            DeliveryMethod: "External" as SubtitleDeliveryMethod,
            DeliveryUrl: `/Videos/${itemId}/${mediaSource.Id}/Subtitles/${stream.Index}/0/Stream.srt?ApiKey=${accessToken}`,
          },
    ),
  };
};

/**
 * The source as its original file holds it, for the answers that play that file under labels that
 * do not fit it. When the server planned a transcode it cannot offer (an account that may not
 * transcode), the answer has neither direct play nor a TranscodingUrl: the app plays or downloads
 * the original file, yet every subtitle is labelled for that planned transcode, files to fetch or
 * burned in. A forced original has no transcode to come either, and even a file the server would
 * direct play has a format the profile does not name (DVB) labelled to be burned in. mpv reads
 * every subtitle format from the container, so it gets every subtitle inside the file as Embed,
 * and the files kept next to the source keep their labels. ExoPlayer keeps the server's labels:
 * which formats it reads from the container is its own profile's to say. Any other answer is
 * returned as the server gave it.
 */
const asOriginalFile = (
  mediaSource: MediaSourceInfo,
  player: PlayerType,
  forceOriginal = false,
): MediaSourceInfo => {
  const needsTheFileLabels =
    !mediaSource.TranscodingUrl &&
    (forceOriginal || mediaSource.SupportsDirectPlay === false);
  if (!needsTheFileLabels || player !== "mpv") {
    return mediaSource;
  }
  return {
    ...mediaSource,
    MediaStreams: mediaSource.MediaStreams?.map((stream) =>
      stream.Type === "Subtitle" && !stream.IsExternal
        ? {
            ...stream,
            DeliveryMethod: "Embed" as SubtitleDeliveryMethod,
            DeliveryUrl: undefined,
          }
        : stream,
    ),
  };
};

const getDownloadUrl = (
  api: Api,
  mediaSource: MediaSourceInfo,
  sessionId: string | null | undefined,
): StreamResult => {
  if (!mediaSource.TranscodingUrl) {
    return {
      url: getLibraryApi(api).getDownloadUrl({ itemId: mediaSource.Id! }),
      sessionId: sessionId || null,
      // Downloads play in mpv: their profile is mpv's, and TVs, where
      // ExoPlayer runs, have no downloads.
      mediaSource: asOriginalFile(mediaSource, "mpv"),
    };
  }

  return {
    // Unlike playback, downloads must use the negotiated subtitle method verbatim.
    url: `${api.basePath}${mediaSource.TranscodingUrl}`,
    sessionId: sessionId || null,
    mediaSource,
  };
};

/**
 * A forced original is asked for with no transcode to come, so a subtitle the server still
 * labels to be burned in (a picture subtitle) would never be drawn: it is left out of the
 * source. With a TranscodingUrl all the same (a server policy), the transcode burns it in.
 */
const withoutUndrawableSubtitles = (
  mediaSource: MediaSourceInfo,
  forceOriginal: boolean,
): MediaSourceInfo => {
  if (!forceOriginal || mediaSource.TranscodingUrl) return mediaSource;
  return {
    ...mediaSource,
    MediaStreams: mediaSource.MediaStreams?.filter(
      (stream) => stream.DeliveryMethod !== "Encode",
    ),
  };
};

export const getStreamUrl = async ({
  api,
  item,
  userId,
  startTimeTicks = 0,
  maxStreamingBitrate,
  playSessionId,
  deviceProfile,
  player,
  audioStreamIndex = 0,
  subtitleStreamIndex = undefined,
  mediaSourceId,
  deviceId,
  autoOpenLiveStream = true,
  forceOriginal = false,
}: {
  api: Api | null | undefined;
  item: BaseItemDto | null | undefined;
  userId: string | null | undefined;
  startTimeTicks: number;
  maxStreamingBitrate?: number;
  playSessionId?: string | null;
  deviceProfile: DeviceProfile;
  /** The engine the profile was made for, as `getActivePlayerType` gives it. */
  player: PlayerType;
  audioStreamIndex?: number;
  subtitleStreamIndex?: number;
  height?: number;
  mediaSourceId?: string | null;
  deviceId?: string | null;
  /**
   * Off for a negotiation that plays nothing (the next-episode subtitle warm):
   * a source that needs opening would be opened and never closed.
   */
  autoOpenLiveStream?: boolean;
  /** Play the original file: the server is asked to plan no transcode. */
  forceOriginal?: boolean;
}): Promise<{
  url: string | null;
  sessionId: string | null;
  mediaSource: MediaSourceInfo | undefined;
  requiredHttpHeaders?: Record<string, string>;
} | null> => {
  if (!api || !userId || !item?.Id) {
    console.warn("Missing required parameters for getStreamUrl");
    return null;
  }

  // Both players negotiate their stream here, so this is the last place an
  // item with no stream (a Book, a Season, a folder) can be stopped whatever
  // route it took: a deep link, a remote Play command, a screen that still
  // shows a Play button. The server would answer with a 400; saying so
  // without the round trip keeps it a user-facing outcome, not a Sentry event.
  if (!isPlayableItem(item)) {
    throw markExpectedError(
      new Error(`Item of type ${item.Type ?? "unknown"} cannot be played`),
    );
  }

  let mediaSource: MediaSourceInfo | undefined;
  let sessionId: string | null | undefined;

  // With no transcoding profile the server has nothing to plan a transcode
  // with, so it hands out no TranscodingUrl. `EnableTranscoding: false` does
  // not stop it.
  const profile = forceOriginal
    ? { ...deviceProfile, TranscodingProfiles: [] }
    : deviceProfile;

  // Please do not remove this we need this for live TV to be working correctly.
  if (item.Type === BaseItemKind.Program) {
    console.log("Item is of type program...");
    const res = await getMediaInfoApi(api).getPostedPlaybackInfo(
      {
        userId,
        itemId: item.ChannelId!,
        startTimeTicks: 0,
        autoOpenLiveStream: true,
        maxStreamingBitrate,
        audioStreamIndex,
        playbackInfoDto: {
          DeviceProfile: profile,
        },
      },
      {
        params: {
          isPlayback: true,
        },
      },
    );

    sessionId = res.data.PlaySessionId || null;
    mediaSource = res.data.MediaSources?.[0];
    if (!mediaSource) {
      // A server-side negotiation outcome (profile can't be satisfied,
      // transcoding disabled), not an app defect: expected keeps it out of
      // Sentry while the player surfaces it to the user.
      throw markExpectedError(
        new Error(
          `PlaybackInfo returned no media source for live channel (${res.data.ErrorCode ?? "no ErrorCode"})`,
        ),
      );
    }
    mediaSource = asOriginalFile(mediaSource, player, forceOriginal);
    const url = getPlaybackUrl(api, item.ChannelId!, mediaSource, {
      subtitleStreamIndex,
      audioStreamIndex,
      deviceId,
      startTimeTicks: 0,
      maxStreamingBitrate,
      userId,
      playSessionId: sessionId,
      liveStreamId: mediaSource.LiveStreamId,
    });

    return {
      url,
      sessionId: sessionId || null,
      mediaSource: withoutUndrawableSubtitles(mediaSource, forceOriginal),
      requiredHttpHeaders: mediaSource?.RequiredHttpHeaders as
        | Record<string, string>
        | undefined,
    };
  }

  const playbackInfoDto: PlaybackInfoRequest = {
    UserId: userId,
    DeviceProfile: profile,
    SubtitleStreamIndex: subtitleStreamIndex,
    StartTimeTicks: startTimeTicks,
    isPlayback: true,
    AutoOpenLiveStream: autoOpenLiveStream,
    MaxStreamingBitrate: maxStreamingBitrate,
    AudioStreamIndex: audioStreamIndex,
    // A channel's sources are its tuner's, none with the id of the static
    // source its page names, the channel's own: the server answers
    // NoCompatibleStream to it. A tuner source it handed out stays named.
    MediaSourceId:
      item.Type === BaseItemKind.TvChannel && mediaSourceId === item.Id
        ? undefined
        : mediaSourceId,
  };
  const playbackInfo = await negotiatePlaybackInfo(
    api,
    item,
    item.Id,
    playbackInfoDto,
  );

  sessionId = playbackInfo.PlaySessionId || null;
  mediaSource = playbackInfo.MediaSources?.[0];

  // Jellyfin reports negotiation failures as HTTP 200 with an ErrorCode
  // (NoCompatibleStream, RateLimitExceeded, …) and no MediaSources.
  // Fabricating a stream URL anyway just moves the failure into an opaque
  // decoder error minutes later, so fail here where the reason is known.
  if (!mediaSource) {
    // Same as the live-channel case: the server said no (NoCompatibleStream,
    // RateLimitExceeded), which is its configuration, not an app bug.
    throw markExpectedError(
      new Error(
        `PlaybackInfo returned no media source (${playbackInfo.ErrorCode ?? "no ErrorCode"})`,
      ),
    );
  }
  mediaSource = asOriginalFile(mediaSource, player, forceOriginal);

  mediaSource = withSidecarsForUnreadTracks(
    mediaSource,
    deviceProfile,
    item.Id,
    api.accessToken,
  );

  const url = getPlaybackUrl(api, item.Id!, mediaSource, {
    subtitleStreamIndex,
    audioStreamIndex,
    deviceId,
    startTimeTicks,
    maxStreamingBitrate,
    userId,
    playSessionId: playSessionId || undefined,
    liveStreamId: mediaSource.LiveStreamId,
  });

  return {
    url,
    sessionId: sessionId || null,
    mediaSource: withoutUndrawableSubtitles(mediaSource, forceOriginal),
    requiredHttpHeaders: mediaSource?.RequiredHttpHeaders as
      | Record<string, string>
      | undefined,
  };
};

export type DownloadRequestParams = {
  api: Api | null | undefined;
  item: BaseItemDto | null | undefined;
  userId: string | null | undefined;
  maxStreamingBitrate?: number;
  audioStreamIndex?: number;
  subtitleStreamIndex?: number;
  mediaSourceId?: string | null;
  audioMode?: AudioTranscodeModeType;
  /** Off for the sheet's check, as for {@link getStreamUrl}. */
  autoOpenLiveStream?: boolean;
};

/**
 * The PlaybackInfo request a download is made from. The download and the
 * sheet's direct-or-transcode check both send it, so the check can never
 * answer for a request the download would not make. The check only leaves the
 * source unopened, which changes nothing in the answer.
 */
export const requestDownloadPlaybackInfo = async (
  {
    api,
    item,
    userId,
    maxStreamingBitrate,
    audioStreamIndex = 0,
    subtitleStreamIndex = undefined,
    mediaSourceId,
    audioMode = "auto",
    autoOpenLiveStream = true,
  }: DownloadRequestParams,
  signal?: AbortSignal,
): Promise<{
  sessionId: string | null;
  mediaSource: MediaSourceInfo;
} | null> => {
  if (!api || !userId || !item?.Id) {
    console.warn("Missing required parameters for getStreamUrl");
    return null;
  }

  const playbackInfoDto: PlaybackInfoRequest = {
    UserId: userId,
    DeviceProfile: generateDownloadProfile(audioMode),
    SubtitleStreamIndex: subtitleStreamIndex,
    StartTimeTicks: 0,
    isPlayback: true,
    AutoOpenLiveStream: autoOpenLiveStream,
    MaxStreamingBitrate: maxStreamingBitrate,
    AudioStreamIndex: audioStreamIndex,
    MediaSourceId: mediaSourceId,
  };
  const playbackInfo = await negotiatePlaybackInfo(
    api,
    item,
    item.Id,
    playbackInfoDto,
    signal,
  );

  const mediaSource = playbackInfo.MediaSources?.[0];
  if (!mediaSource) {
    console.warn("No media source offered for download");
    return null;
  }

  return { sessionId: playbackInfo.PlaySessionId || null, mediaSource };
};

export const getDownloadStreamUrl = async (
  params: DownloadRequestParams,
): Promise<{
  url: string | null;
  sessionId: string | null;
  mediaSource: MediaSourceInfo | undefined;
} | null> => {
  const info = await requestDownloadPlaybackInfo(params);
  if (!info || !params.api) return null;
  return getDownloadUrl(params.api, info.mediaSource, info.sessionId);
};
