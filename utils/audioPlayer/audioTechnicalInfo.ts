import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
import type { RemoteTechnicalLine } from "@/modules/mpv-player/src/RemotePlayerPresentation.types";
import type { SessionMedia } from "@/services/audio/AudioSession";
import { formatBitrate } from "@/utils/bitrate";
import { getPlayMethodLabel } from "@/utils/jellyfin/media/technicalInfoFormat";

export const formatFileSize = (bytes?: number | null) => {
  if (!bytes) return null;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${Math.round((bytes / 1024 ** i) * 100) / 100} ${sizes[i]}`;
};

export const formatSampleRate = (sampleRate?: number | null) => {
  if (!sampleRate) return null;
  return `${(sampleRate / 1000).toFixed(1)} kHz`;
};

/**
 * What is known of a track's file on the phone, which no server describes as it plays: its size, and what the track
 * says of a file of that very size. Another one was replaced on the server since, or converted.
 */
export const storedTrackSource = (
  item: BaseItemDto,
  size: number | undefined,
): MediaSourceInfo =>
  (size && item.MediaSources?.find((source) => source.Size === size)) || {
    Size: size,
  };

/** The file playing, as the audio screen's technical info lists it; nothing until the server has described it. */
export const audioTechnicalLines = (
  media: Pick<SessionMedia, "mediaSource" | "isTranscoding"> | undefined,
  t: TFunction,
): RemoteTechnicalLine[] => {
  const source = media?.mediaSource;
  if (!source) return [];
  const stream = source.MediaStreams?.find(({ Type }) => Type === "Audio");
  const lines: [label: string, value: string | null | undefined][] = [
    [t("player.technical_info.audio_codec"), stream?.Codec?.toUpperCase()],
    [
      t("player.technical_info.stream_bitrate"),
      stream?.BitRate ? formatBitrate(stream.BitRate) : null,
    ],
    [
      t("player.technical_info.sample_rate"),
      formatSampleRate(stream?.SampleRate),
    ],
    [t("player.technical_info.size"), formatFileSize(source.Size)],
    [
      t("player.technical_info.play_method"),
      getPlayMethodLabel(media.isTranscoding ? "Transcode" : "DirectPlay", t),
    ],
  ];
  return lines.flatMap(([label, value]) => (value ? [{ label, value }] : []));
};
