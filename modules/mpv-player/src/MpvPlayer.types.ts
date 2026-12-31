import type { StyleProp, ViewStyle } from "react-native";

export type OnLoadEventPayload = {
  url: string;
};

export type OnPlaybackStateChangePayload = {
  isPaused?: boolean;
  isPlaying?: boolean;
  isLoading?: boolean;
  isReadyToSeek?: boolean;
  /** False when mpv has not caught up with the last play or pause (mpv only). */
  isRequested?: boolean;
};

export type OnProgressEventPayload = {
  position: number;
  duration: number;
  progress: number;
  /** Seconds of video buffered ahead of current position */
  cacheSeconds: number;
};

export type OnErrorEventPayload = {
  error: string;
};

export type OnTracksReadyEventPayload = Record<string, never>;

export type OnPictureInPictureChangePayload = {
  isActive: boolean;
  /**
   * Android: the app was left while playing, and a window may follow. The
   * controls hide so the window never shows them, and show again when none
   * opened.
   */
  isExpected?: boolean;
};

export type OnPlaybackEndEventPayload = {
  /** The video is in its window, and not on its way back to the player. */
  isInPictureInPicture: boolean;
  /** The window is opening: `onPictureInPictureChange` says how that went. */
  isPictureInPictureStarting: boolean;
};

export type NowPlayingMetadata = {
  title?: string;
  artist?: string;
  albumTitle?: string;
  artworkUri?: string;
  /** Custom proxy auth headers for fetching the artwork. */
  artworkHeaders?: Record<string, string>;
};

export type MpvPlayerModuleEvents = {
  onChange: (params: ChangeEventPayload) => void;
  /** A line from the native player's Logger (iOS/tvOS only). */
  onNativeLog: (params: NativeLogEventPayload) => void;
};

export type ChangeEventPayload = {
  value: string;
};

export type NativeLogEventPayload = {
  message: string;
  /** Native Logger type: "Error" | "Warn" | "Info" | "General" | ... */
  type: string;
};

export type VideoSource = {
  url: string;
  headers?: Record<string, string>;
  externalSubtitles?: string[];
  startPosition?: number;
  /**
   * A Live TV channel: the player opens it where it airs instead of seeking
   * to its first timestamp, which a live stream cannot do. On iOS the lock
   * screen and the picture in picture window show it as live, with no seek.
   */
  isLive?: boolean;
  autoplay?: boolean;
  /** Whether to loop the video indefinitely */
  loop?: boolean;
  /** MPV subtitle track ID to select on start (1-based, -1 to disable) */
  initialSubtitleId?: number;
  /** MPV audio track ID to select on start (1-based) */
  initialAudioId?: number;
  /** MPV cache/buffer configuration */
  cacheConfig?: {
    /** Whether caching is enabled: "auto" (default), "yes", or "no" */
    enabled?: "auto" | "yes" | "no";
    /** Seconds of video to buffer (default: 10, range: 5-120) */
    cacheSeconds?: number;
    /** Maximum cache size in MB (default: 150, range: 50-500) */
    maxBytes?: number;
    /** Maximum backward cache size in MB (default: 50, range: 25-200) */
    maxBackBytes?: number;
  };
  /** MPV video output driver (Android only) */
  voDriver?: "gpu-next" | "gpu";
};

export type MpvPlayerViewProps = {
  testID?: string;
  source?: VideoSource;
  style?: StyleProp<ViewStyle>;
  /** Metadata for iOS Control Center and Lock Screen now playing info */
  nowPlayingMetadata?: NowPlayingMetadata;
  /**
   * What playing on outside the view takes from the system. Android: the media
   * session, the playback notification and the foreground service that keep
   * playback going with the screen off, with the audio focus and wake lock they
   * take. iOS: the playback audio session and the lock screen controls. Both:
   * the automatic picture in picture. For the player screen only, off by
   * default: a view that just shows a clip (the subtitle preview) stopped the
   * user's music, and went into picture in picture when they left the app.
   */
  backgroundPlayback?: boolean;
  /**
   * Android: a view that only shows a clip (the subtitle preview). One mpv
   * renderer runs at a time; a preview gives it up when a player wants it,
   * the native one or the JS player's film, and restarts the clip once the
   * player is done. Off by default:
   * the player screen's film never stops for another player.
   */
  preview?: boolean;
  /**
   * Android: how far fast forward and rewind go from the media session and the
   * notification (a headset, a car, the lock screen). The user's skip settings.
   */
  sessionSkipSeconds?: { forward: number; backward: number };
  /**
   * Android: a live stream. The media session and the notification then offer
   * no seek, fast forward, rewind or restart, which went past the live edge or
   * back to the start of the stream.
   */
  liveStream?: boolean;
  /**
   * Apple TV: the view takes the next Menu press and sends `onMenuPress`, where
   * UIKit would close the player before JavaScript hears of it. One press for
   * each time this turns on, so a second Menu always closes the player.
   */
  takesMenuPress?: boolean;
  onMenuPress?: () => void;
  onLoad?: (event: { nativeEvent: OnLoadEventPayload }) => void;
  onPlaybackStateChange?: (event: {
    nativeEvent: OnPlaybackStateChangePayload;
  }) => void;
  onProgress?: (event: { nativeEvent: OnProgressEventPayload }) => void;
  onError?: (event: { nativeEvent: OnErrorEventPayload }) => void;
  onTracksReady?: (event: { nativeEvent: OnTracksReadyEventPayload }) => void;
  onPictureInPictureChange?: (event: {
    nativeEvent: OnPictureInPictureChangePayload;
  }) => void;
  /** iOS: the file was played to its end, and mpv has closed it. */
  onPlaybackEnd?: (event: { nativeEvent: OnPlaybackEndEventPayload }) => void;
};

export interface SubtitleStyleConfig {
  fontSize?: number;
  color?: string;
  font?: string;
  background?: string; // hex color with alpha
  backgroundPadding?: number;
}

export interface MpvPlayerViewRef {
  play: () => Promise<void>;
  pause: () => Promise<void>;
  /**
   * Synchronously destroy the mpv instance + decoder + surface buffers.
   * Call before navigating away from the player screen so memory is
   * freed before the next screen mounts. Safe to call multiple times.
   */
  destroy: () => Promise<void>;
  // Pre-libmpv-1.0 alias (kept for source-history reference):
  // stop: () => Promise<void>;
  seekTo: (position: number) => Promise<void>;
  seekBy: (offset: number) => Promise<void>;
  setSpeed: (speed: number) => Promise<void>;
  getSpeed: () => Promise<number>;
  /**
   * Mute the player itself, leaving the device volume untouched. The boolean
   * state is owned by the caller: there is deliberately no getter.
   */
  setMute: (muted: boolean) => Promise<void>;
  isPaused: () => Promise<boolean>;
  getCurrentPosition: () => Promise<number>;
  getDuration: () => Promise<number>;
  startPictureInPicture: () => Promise<void>;
  stopPictureInPicture: () => Promise<void>;
  isPictureInPictureSupported: () => Promise<boolean>;
  isPictureInPictureActive: () => Promise<boolean>;
  // Subtitle controls
  getSubtitleTracks: () => Promise<SubtitleTrack[]>;
  setSubtitleTrack: (trackId: number) => Promise<void>;
  disableSubtitles: () => Promise<void>;
  getCurrentSubtitleTrack: () => Promise<number>;
  addSubtitleFile: (url: string, select?: boolean) => Promise<void>;
  // Subtitle positioning
  setSubtitlePosition: (position: number) => Promise<void>;
  setSubtitleScale: (scale: number) => Promise<void>;
  /** MPV-only subtitle timing offset in seconds; positive delays subtitles. */
  setSubtitleDelay?: (seconds: number) => Promise<void>;
  setSubtitleMarginY: (margin: number) => Promise<void>;
  setSubtitleAlignX: (alignment: "left" | "center" | "right") => Promise<void>;
  setSubtitleAlignY: (alignment: "top" | "center" | "bottom") => Promise<void>;
  setSubtitleStyle: (style: SubtitleStyleConfig) => Promise<void>;
  setSubtitleFontSize: (size: number) => Promise<void>;
  setSubtitleBackgroundColor: (color: string) => Promise<void>;
  setSubtitleBorderStyle: (
    style: "outline-and-shadow" | "background-box",
  ) => Promise<void>;
  setSubtitleAssOverride: (mode: "no" | "force" | "strip") => Promise<void>;
  // Audio controls
  getAudioTracks: () => Promise<AudioTrack[]>;
  setAudioTrack: (trackId: number) => Promise<void>;
  getCurrentAudioTrack: () => Promise<number>;
  // Video scaling
  setZoomedToFill: (zoomed: boolean) => Promise<void>;
  isZoomedToFill: () => Promise<boolean>;
  // Technical info
  getTechnicalInfo: () => Promise<TechnicalInfo>;
}

export type SubtitleTrack = {
  id: number;
  title?: string;
  lang?: string;
  /** Subtitle codec (mpv `codec`), e.g. "subrip", "ass", "hdmv_pgs_subtitle". */
  codec?: string;
  /** True if loaded from a separate file via `sub-add` (mpv `external`). */
  external?: boolean;
  /** For external tracks: the exact URL/path it was loaded from (mpv `external-filename`). */
  externalFilename?: string;
  /** FFmpeg stream index (mpv `ff-index`); not guaranteed for non-lavf demuxers. */
  ffIndex?: number;
  selected?: boolean;
};

export type AudioTrack = {
  id: number;
  title?: string;
  lang?: string;
  codec?: string;
  channels?: number;
  selected?: boolean;
};

export type TechnicalInfo = {
  videoWidth?: number;
  videoHeight?: number;
  videoCodec?: string;
  audioCodec?: string;
  fps?: number;
  videoBitrate?: number;
  audioBitrate?: number;
  cacheSeconds?: number;
  /** Configured demuxer forward cache cap (MiB), read back from mpv */
  demuxerMaxBytes?: number;
  /** Configured demuxer backward cache cap (MiB), read back from mpv */
  demuxerMaxBackBytes?: number;
  /** Configured cache-secs floor, read back from mpv */
  cacheSecsLimit?: number;
  droppedFrames?: number;
  /** Active video output driver (read from MPV at runtime) */
  voDriver?: string;
  /** Active hardware decoder (read from MPV at runtime) */
  hwdec?: string;
  /** Estimated video output fps (mpv "estimated-vf-fps") */
  estimatedVfFps?: number;
  // ---- Extended fields (primarily ExoPlayer-backed; MPV may fill some) ----
  /** Derived HDR format: "SDR" | "HDR10" | "HDR10+" | "HLG" | null */
  hdrFormat?: string;
  /** Color space, e.g. "BT.709" / "BT.2020" */
  colorSpace?: string;
  /** Color range: "Limited" / "Full" */
  colorRange?: string;
  /** Color transfer: "SDR" / "ST2084 (PQ)" / "HLG" */
  colorTransfer?: string;
  /** Decoder path: "hardware" (MediaCodec) or "software" (FFmpeg extension) */
  decoderType?: string;
  /** Instantiated decoder name, e.g. "c2.amlogic.hevc.decoder" */
  decoderName?: string;
  /** Active audio channel count (2 = stereo, 6 = 5.1, 8 = 7.1) */
  audioChannels?: number;
  /** Active audio sample rate in Hz */
  audioSampleRate?: number;
  /**
   * Raw codec tag from the container, e.g. "hev1.2.4.L153.B0". Encodes
   * profile / tier / level / constraint bytes per ISO/IEC 14496-15. Power
   * users can decode this manually; it's how Jellyfin's HEVC level cap
   * (153 = Level 5.1) is checked against the file.
   */
  videoCodecs?: string;
};
