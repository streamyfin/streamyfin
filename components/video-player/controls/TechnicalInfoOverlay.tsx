import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client";
import type { TFunction } from "i18next";
import {
  type FC,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, Text, View } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { useControlsSafeAreaInsets } from "@/hooks/useControlsSafeAreaInsets";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useTranscodingProgress } from "@/hooks/useTranscodingProgress";
import type { TechnicalInfo } from "@/modules/mpv-player";
import { getStreamFrameRate } from "@/utils/jellyfin/media/getStreamFrameRate";
import {
  formatBitrate,
  formatCodec,
  getPlayMethodLabel,
  type PlayMethod,
} from "@/utils/jellyfin/media/technicalInfoFormat";
import { transcodeReasonLabel } from "@/utils/jellyfin/transcodeReasonLabel";
import { HEADER_LAYOUT } from "./constants";

interface TechnicalInfoOverlayProps {
  showControls: boolean;
  visible: boolean;
  getTechnicalInfo: () => Promise<TechnicalInfo>;
  playMethod?: PlayMethod;
  transcodeReasons?: string[];
  /** What Auto asked the server for, when it chose the quality. */
  autoQuality?: string;
  mediaSource?: MediaSourceInfo | null;
  item?: BaseItemDto | null;
  currentSubtitleIndex?: number;
  currentAudioIndex?: number;
}

/**
 * Resolve the nominal bitrate of the source file (bits/sec).
 *
 * The streamed PlaybackInfo mediaSource doesn't always carry per-stream
 * BitRate, so fall back to the original library item, which is probed and
 * reliably populated. Preference order: video-stream bitrate first (matches the
 * live measured value the overlay shows), then the whole-container bitrate.
 */
const getSourceBitrate = (
  mediaSource?: MediaSourceInfo | null,
  item?: BaseItemDto | null,
): number | undefined => {
  const videoBitrateOf = (source?: MediaSourceInfo | null) =>
    source?.MediaStreams?.find((s) => s.Type === "Video")?.BitRate ?? undefined;

  const itemSource =
    item?.MediaSources?.find((s) => s.Id === mediaSource?.Id) ??
    item?.MediaSources?.[0];

  return (
    videoBitrateOf(mediaSource) ??
    videoBitrateOf(itemSource) ??
    (mediaSource?.Bitrate || undefined) ??
    (itemSource?.Bitrate || undefined)
  );
};

const formatAudioChannels = (channels: number, t: TFunction): string => {
  switch (channels) {
    case 1:
      return t("player.technical_info.mono");
    case 2:
      return t("player.technical_info.stereo");
    case 6:
      return "5.1";
    case 8:
      return "7.1";
    default:
      return `${channels}ch`;
  }
};

const formatVideoRange = (range?: string | null): string | null => {
  if (!range || range === "SDR") return null;
  const rangeMap: Record<string, string> = {
    HDR10: "HDR10",
    HDR10Plus: "HDR10+",
    HLG: "HLG",
    "Dolby Vision": "Dolby Vision",
    DolbyVision: "Dolby Vision",
  };
  return rangeMap[range] || range;
};

const formatFps = (fps: number): string => {
  // Common frame rates
  if (Math.abs(fps - 23.976) < 0.01) return "23.976";
  if (Math.abs(fps - 29.97) < 0.01) return "29.97";
  if (Math.abs(fps - 59.94) < 0.01) return "59.94";
  if (Number.isInteger(fps)) return fps.toString();
  return fps.toFixed(2);
};

const getPlayMethodColor = (method: PlayMethod): string => {
  switch (method) {
    case "DirectPlay":
      return "#4ade80"; // green
    case "DirectStream":
      return "#60a5fa"; // blue
    case "Transcode":
      return "#fbbf24"; // yellow/amber
    default:
      return "white";
  }
};

export const TechnicalInfoOverlay: FC<TechnicalInfoOverlayProps> = memo(
  ({
    showControls: _showControls,
    visible,
    getTechnicalInfo,
    playMethod,
    transcodeReasons,
    autoQuality,
    mediaSource,
    item,
    currentSubtitleIndex,
    currentAudioIndex,
  }) => {
    const typography = useScaledTVTypography();
    const { t } = useTranslation();
    const insets = useSafeAreaInsets();
    const safeInsets = useControlsSafeAreaInsets();
    const [info, setInfo] = useState<TechnicalInfo | null>(null);
    // Only the server knows how its transcode is going, and only a transcode
    // has anything to report, so nothing is asked in any other case.
    const transcoding = useTranscodingProgress(
      visible && playMethod === "Transcode",
      item?.Id,
    );

    const opacity = useSharedValue(0);

    // Extract stream info from media source
    const streamInfo = useMemo(() => {
      if (!mediaSource?.MediaStreams) return null;

      const videoStream = mediaSource.MediaStreams.find(
        (s) => s.Type === "Video",
      );
      const audioStream = mediaSource.MediaStreams.find(
        (s) =>
          s.Type === "Audio" &&
          (currentAudioIndex !== undefined
            ? s.Index === currentAudioIndex
            : s.IsDefault),
      );
      const subtitleStream = mediaSource.MediaStreams.find(
        (s) =>
          s.Type === "Subtitle" &&
          currentSubtitleIndex !== undefined &&
          currentSubtitleIndex >= 0 &&
          s.Index === currentSubtitleIndex,
      );

      return {
        videoRange: videoStream?.VideoRangeType,
        bitDepth: videoStream?.BitDepth,
        frameRate: getStreamFrameRate(videoStream),
        audioChannels: audioStream?.Channels,
        subtitleCodec: subtitleStream?.Codec,
        // Nominal bitrate of the source file. Unlike info.videoBitrate this does
        // not fluctuate and reflects the original file even while transcoding.
        sourceBitrate: getSourceBitrate(mediaSource, item),
      };
    }, [mediaSource, item, currentAudioIndex, currentSubtitleIndex]);

    // Animate visibility based on visible prop only (stays visible regardless of controls)
    useEffect(() => {
      opacity.value = withTiming(visible ? 1 : 0, {
        duration: 300,
        easing: Easing.out(Easing.quad),
      });
    }, [visible, opacity]);

    // Fetch technical info periodically when visible
    const fetchInfo = useCallback(async () => {
      try {
        const data = await getTechnicalInfo();
        setInfo(data);
      } catch (_error) {
        // Silently fail - the info is optional
      }
    }, [getTechnicalInfo]);

    useEffect(() => {
      if (!visible) {
        return;
      }

      // Fetch immediately
      fetchInfo();

      // Then fetch every 2 seconds
      const interval = setInterval(fetchInfo, 2000);
      return () => clearInterval(interval);
    }, [visible, fetchInfo]);

    const animatedStyle = useAnimatedStyle(() => ({
      opacity: opacity.value,
    }));

    // Don't render if not visible
    if (!visible) return null;

    // TV-specific styles
    const containerStyle = Platform.isTV
      ? {
          top: Math.max(insets.top, 48) + 20,
          left: Math.max(insets.left, 48) + 20,
        }
      : {
          top: safeInsets.top + HEADER_LAYOUT.CONTAINER_PADDING + 4,
          left: safeInsets.left + HEADER_LAYOUT.CONTAINER_PADDING + 20,
        };

    const textStyle = Platform.isTV
      ? [
          styles.infoTextTV,
          { fontSize: typography.body, lineHeight: typography.body * 1.5 },
        ]
      : styles.infoText;
    const reasonStyle = Platform.isTV
      ? [styles.reasonTextTV, { fontSize: typography.callout }]
      : styles.reasonText;
    const boxStyle = Platform.isTV ? styles.infoBoxTV : styles.infoBox;

    // The player's own frame rate describes the stream being decoded, so it
    // wins. Not every engine reports one (ExoPlayer leaves it out when the
    // container does not carry it): the Jellyfin metadata fills that gap,
    // except for a transcode. That metadata describes the source file, and
    // the server may have capped or doubled (deinterlacing) the frame rate.
    const videoFps =
      info?.fps ||
      (playMethod === "Transcode" ? undefined : streamInfo?.frameRate);

    return (
      <Animated.View
        style={[styles.container, animatedStyle, containerStyle]}
        pointerEvents='none'
      >
        <View style={boxStyle}>
          {playMethod && (
            <Text
              style={[textStyle, { color: getPlayMethodColor(playMethod) }]}
            >
              {getPlayMethodLabel(playMethod, t)}
            </Text>
          )}
          {transcodeReasons && transcodeReasons.length > 0 && (
            <Text style={[textStyle, reasonStyle]}>
              {transcodeReasons
                .map((reason) => transcodeReasonLabel(t, reason))
                .join(", ")}
            </Text>
          )}
          {autoQuality && <Text style={textStyle}>{autoQuality}</Text>}
          {transcoding?.percent !== undefined && (
            <Text style={textStyle}>
              {t("player.technical_info.transcode_progress", {
                percent: transcoding.percent,
              })}
            </Text>
          )}
          {transcoding?.fps !== undefined && (
            <Text style={textStyle}>
              {t("player.technical_info.transcode_speed", {
                fps: transcoding.fps,
              })}
            </Text>
          )}
          {transcoding?.hardware !== undefined && (
            <Text style={textStyle}>
              {t("player.technical_info.transcode_hardware", {
                type: transcoding.hardware,
              })}
            </Text>
          )}
          {info?.videoWidth && info?.videoHeight && (
            <Text style={textStyle}>
              {info.videoWidth}x{info.videoHeight}
              {streamInfo?.bitDepth ? ` ${streamInfo.bitDepth}bit` : ""}
              {/* Prefer the player-reported HDR format (authoritative —
                  what's actually being decoded) over Jellyfin metadata. */}
              {info?.hdrFormat
                ? ` ${info.hdrFormat}`
                : (() => {
                    const videoRange = formatVideoRange(streamInfo?.videoRange);
                    return videoRange ? ` ${videoRange}` : "";
                  })()}
            </Text>
          )}
          {info?.videoCodec && (
            <Text style={textStyle}>
              {t("player.technical_info.video")} {formatCodec(info.videoCodec)}
              {videoFps ? ` @ ${formatFps(videoFps)} fps` : ""}
            </Text>
          )}
          {info?.audioCodec && (
            <Text style={textStyle}>
              {t("player.technical_info.audio")} {formatCodec(info.audioCodec)}
              {/* Prefer player-reported channel count; fall back to
                  Jellyfin metadata for MPV which doesn't populate it. */}
              {(() => {
                const audioChannels =
                  info.audioChannels ?? streamInfo?.audioChannels;
                return audioChannels
                  ? ` ${formatAudioChannels(audioChannels, t)}`
                  : "";
              })()}
              {info.audioSampleRate
                ? ` @ ${(info.audioSampleRate / 1000).toFixed(1)}kHz`
                : ""}
            </Text>
          )}
          {streamInfo?.subtitleCodec && (
            <Text style={textStyle}>
              {t("player.technical_info.subtitle")}{" "}
              {formatCodec(streamInfo.subtitleCodec)}
            </Text>
          )}
          {(info?.videoBitrate || info?.audioBitrate) && (
            <Text style={textStyle}>
              {t("player.technical_info.bitrate")}{" "}
              {info.videoBitrate
                ? formatBitrate(info.videoBitrate)
                : info.audioBitrate
                  ? formatBitrate(info.audioBitrate)
                  : "N/A"}
            </Text>
          )}
          {streamInfo?.sourceBitrate ? (
            <Text style={textStyle}>
              {t("player.technical_info.source_bitrate")}{" "}
              {formatBitrate(streamInfo.sourceBitrate)}
            </Text>
          ) : null}
          {(info?.colorSpace || info?.colorRange || info?.colorTransfer) && (
            <Text style={textStyle}>
              {t("player.technical_info.color", {
                value: [info.colorSpace, info.colorRange, info.colorTransfer]
                  .filter(Boolean)
                  .join(" / "),
              })}
            </Text>
          )}
          {info?.videoCodecs && (
            <Text style={textStyle}>
              {t("player.technical_info.codec_tag", {
                value: info.videoCodecs,
              })}
            </Text>
          )}
          {info?.cacheSeconds !== undefined && (
            <Text style={textStyle}>
              {t("player.technical_info.buffer_seconds", {
                seconds: info.cacheSeconds.toFixed(1),
              })}
              {info?.demuxerMaxBytes !== undefined
                ? ` (cap ${info.demuxerMaxBytes}MB` +
                  `${info.demuxerMaxBackBytes !== undefined ? ` / ${info.demuxerMaxBackBytes}MB back` : ""}` +
                  `${info?.cacheSecsLimit !== undefined && info.cacheSecsLimit < 3600 ? ` · ${info.cacheSecsLimit.toFixed(0)}s` : ""}` +
                  ")"
                : ""}
            </Text>
          )}
          {info?.voDriver && (
            <Text style={textStyle}>
              {t("player.technical_info.vo")} {info.voDriver}
              {info.hwdec ? ` / ${info.hwdec}` : ""}
            </Text>
          )}
          {info?.decoderName && (
            <Text style={textStyle}>
              {t("player.technical_info.decoder", {
                value: info.decoderType
                  ? `${info.decoderName} (${info.decoderType})`
                  : info.decoderName,
              })}
            </Text>
          )}
          {info?.estimatedVfFps !== undefined && (
            <Text style={textStyle}>
              {info.fps
                ? t("player.technical_info.output_fps_container", {
                    fps: info.estimatedVfFps.toFixed(2),
                    containerFps: formatFps(info.fps),
                  })
                : t("player.technical_info.output_fps", {
                    fps: info.estimatedVfFps.toFixed(2),
                  })}
            </Text>
          )}
          {info?.droppedFrames !== undefined && info.droppedFrames > 0 && (
            <Text style={[textStyle, styles.warningText]}>
              {t("player.technical_info.dropped_frames", {
                count: info.droppedFrames,
              })}
            </Text>
          )}
          {!info && !playMethod && (
            <Text style={textStyle}>{t("player.technical_info.loading")}</Text>
          )}
        </View>
      </Animated.View>
    );
  },
);

TechnicalInfoOverlay.displayName = "TechnicalInfoOverlay";

const styles = StyleSheet.create({
  container: {
    position: "absolute",
    zIndex: 15,
  },
  infoBox: {
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minWidth: 150,
  },
  infoBoxTV: {
    backgroundColor: "rgba(0, 0, 0, 0.6)",
    borderRadius: 12,
    paddingHorizontal: 20,
    paddingVertical: 16,
    minWidth: 250,
  },
  infoText: {
    color: "white",
    fontSize: 12,
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    lineHeight: 18,
  },
  infoTextTV: {
    color: "white",
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
  },
  warningText: {
    color: "#ff9800",
  },
  reasonText: {
    color: "#fbbf24",
    fontSize: 10,
  },
  reasonTextTV: {
    color: "#fbbf24",
  },
});
