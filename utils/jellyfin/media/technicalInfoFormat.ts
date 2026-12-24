/** How the technical info panels write what plays: the local JS player's and the remote player's. */

import type { TFunction } from "i18next";

export type PlayMethod = "DirectPlay" | "DirectStream" | "Transcode";

export const formatBitrate = (bitsPerSecond: number): string => {
  const mbps = bitsPerSecond / 1_000_000;
  if (mbps >= 1) {
    return `${mbps.toFixed(1)} Mbps`;
  }
  const kbps = bitsPerSecond / 1_000;
  return `${kbps.toFixed(0)} Kbps`;
};

export const formatCodec = (codec: string): string => {
  // Normalize common codec names
  const codecMap: Record<string, string> = {
    h264: "H.264",
    hevc: "HEVC",
    h265: "HEVC",
    vp9: "VP9",
    vp8: "VP8",
    av1: "AV1",
    aac: "AAC",
    ac3: "AC3",
    eac3: "E-AC3",
    dts: "DTS",
    truehd: "TrueHD",
    flac: "FLAC",
    opus: "Opus",
    mp3: "MP3",
    // Subtitle codecs
    srt: "SRT",
    subrip: "SRT",
    ass: "ASS",
    ssa: "SSA",
    webvtt: "WebVTT",
    vtt: "WebVTT",
    pgs: "PGS",
    hdmv_pgs_subtitle: "PGS",
    dvd_subtitle: "VobSub",
    dvdsub: "VobSub",
    mov_text: "MOV Text",
    cc_dec: "CC",
    eia_608: "CC",
  };
  return codecMap[codec.toLowerCase()] || codec.toUpperCase();
};

export const getPlayMethodLabel = (
  method: PlayMethod,
  t: TFunction,
): string => {
  switch (method) {
    case "DirectPlay":
      return t("player.technical_info.direct_play");
    case "DirectStream":
      return t("player.technical_info.direct_stream");
    case "Transcode":
      return t("home.downloads.transcoding");
    default:
      return method;
  }
};

/** @param reason As the server spells it. One the catalogue does not have shows as it is. */
export const formatTranscodeReason = (reason: string, t: TFunction): string =>
  t(`player.transcode_reasons.${reason}`, { defaultValue: reason });
