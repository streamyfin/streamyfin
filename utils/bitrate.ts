import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
import {
  AUTO_BITRATE_KEY,
  AUTO_BITRATE_VALUE,
  EFFICIENT_VIDEO_CODECS,
  EFFICIENT_VIDEO_FACTOR,
  EFFICIENT_VIDEO_MAX_BITRATE,
  MAX_BITRATE_KEY,
  MAX_BITRATE_VALUE,
  MAX_DETECTED_BITRATE,
  NATIVE_AUTO_QUALITY_INDEX,
  NATIVE_MAX_QUALITY_INDEX,
} from "@/constants/Bitrate";
import { BITRATES, type Bitrate, RETIRED_BITRATES } from "@/constants/Playback";
import { isLiveTvItem } from "@/utils/jellyfin/media/isLiveTvItem";

export const formatBitrate = (bitrate?: number | null) => {
  if (!bitrate) return "N/A";

  const sizes = ["bps", "Kbps", "Mbps", "Gbps", "Tbps"];
  if (bitrate === 0) return "0 bps";
  const i = Number.parseInt(
    Math.floor(Math.log(bitrate) / Math.log(1000)).toString(),
    10,
  );
  return `${Math.round((bitrate / 1000 ** i) * 100) / 100} ${sizes[i]}`;
};

export const AUTO_BITRATE: Bitrate = {
  key: AUTO_BITRATE_KEY,
  value: undefined,
};
export const MAX_BITRATE: Bitrate = { key: MAX_BITRATE_KEY, value: undefined };

/** A cap with its name, from its value: a download keeps the value alone. */
export const bitrateOf = (value: number | undefined): Bitrate =>
  [...BITRATES, ...RETIRED_BITRATES].find(
    (bitrate) => bitrate.value === value,
  ) ?? { key: String(value), value };

/**
 * The qualities the pickers of this device offer, the default first: Auto,
 * measured on the connection, then the caps.
 */
export const PLAYBACK_BITRATES: Bitrate[] = [AUTO_BITRATE, ...BITRATES];

/**
 * What a quality stored or sent earlier is on the list offered now, from its
 * key or its bitrate: itself, or the closest cap below, the lowest at least.
 * Nothing for what never was a quality.
 */
export const toOfferedBitrate = (quality: unknown): Bitrate | undefined => {
  const offered = PLAYBACK_BITRATES.find(({ key }) => key === quality);
  if (offered) return offered;
  const value =
    typeof quality === "number"
      ? quality
      : RETIRED_BITRATES.find(({ key }) => key === quality)?.value;
  if (value === undefined || !Number.isFinite(value)) return undefined;
  // The plugin's Max, from a version that sends it as a number.
  if (value >= MAX_DETECTED_BITRATE) return MAX_BITRATE;
  const caps = BITRATES.filter((bitrate) => bitrate.value !== undefined);
  return caps.find((cap) => (cap.value ?? 0) <= value) ?? caps.at(-1);
};

/**
 * A quality as a play request carries it to the player: a bitrate in bit/s,
 * Auto until the player measures it, or Max, no cap. A request that carries
 * none plays at the default quality.
 */
export type BitrateRequest =
  number | typeof AUTO_BITRATE_VALUE | typeof MAX_BITRATE_VALUE;

/**
 * Live TV plays without a cap unless a bitrate was picked by hand, as the
 * guide and the channel grid do: Auto never measures for it, and a request
 * with no quality stands for none, whatever the default. Applied before the
 * default, where the players negotiate the stream.
 */
export const liveTvBitrateRequest = <T extends BitrateRequest | undefined>(
  item: { Type?: string | null } | null | undefined,
  request: T,
): T | typeof MAX_BITRATE_VALUE =>
  isLiveTvItem(item) &&
  (request === undefined || request === AUTO_BITRATE_VALUE)
    ? MAX_BITRATE_VALUE
    : request;

/**
 * Whether a stream is asked for as its original file, with no transcode: Max,
 * once the setting that never transcodes there is on. Live TV is left alone: it
 * goes to Max by itself, and a channel may need a transcode.
 */
export const forcesOriginalFile = (
  request: BitrateRequest,
  settings: { neverTranscodeAtMax?: boolean } | null | undefined,
  item: { Type?: string | null } | null | undefined,
): boolean =>
  settings?.neverTranscodeAtMax === true &&
  request === MAX_BITRATE_VALUE &&
  !isLiveTvItem(item);

/** Told by its key: Auto has no bitrate of its own, and neither has Max. */
export const isAutoBitrate = (bitrate?: Pick<Bitrate, "key"> | null) =>
  bitrate?.key === AUTO_BITRATE_KEY;

/** A quality without a bitrate that is not Auto sets no cap. */
export const toBitrateRequest = (bitrate: Bitrate): BitrateRequest => {
  if (isAutoBitrate(bitrate)) return AUTO_BITRATE_VALUE;
  return bitrate.value ?? MAX_BITRATE_VALUE;
};

/** The quality as the player's route writes it. */
export const toBitrateParam = (bitrate: Bitrate): string =>
  toBitrateRequest(bitrate).toString();

/** Undefined when the route names no quality. */
export const parseBitrateParam = (
  param?: string | null,
): BitrateRequest | undefined => {
  if (param === AUTO_BITRATE_VALUE || param === MAX_BITRATE_VALUE) {
    return param;
  }
  const bitrate = param ? Number.parseInt(param, 10) : Number.NaN;
  return Number.isFinite(bitrate) ? bitrate : undefined;
};

/**
 * The quality a playback plays at: the one it was started with, or the
 * default from the settings when it was started with none, as a Play command
 * from another client, a Top Shelf tile or a SyncPlay group are.
 */
export const withDefaultBitrate = (
  request: BitrateRequest | undefined,
  defaultBitrate: Bitrate | null | undefined,
): BitrateRequest =>
  request ?? toBitrateRequest(defaultBitrate ?? AUTO_BITRATE);

/**
 * The quality the player's route plays at, as its quality menus mark it:
 * live TV that names none plays at Max, whatever the default.
 */
export const routeBitrateParam = (
  param: string | null | undefined,
  defaultBitrate: Bitrate | null | undefined,
  item?: { Type?: string | null } | null,
): string =>
  withDefaultBitrate(
    liveTvBitrateRequest(item, parseBitrateParam(param)),
    defaultBitrate,
  ).toString();

/**
 * The qualities a player or an item page offers for a file: Auto, Max, the caps
 * up to the video's bitrate and the first one over it, as jellyfin-web does. All of
 * them when the bitrate is not known. The one in use always stays.
 */
export const bitratesForFile = (
  mediaSource: Pick<MediaSourceInfo, "MediaStreams"> | null | undefined,
  inUse: BitrateRequest,
): Bitrate[] => {
  const video = mediaSource?.MediaStreams?.find(({ Type }) => Type === "Video");
  const bitrate = video?.BitRate;
  if (!bitrate || bitrate <= 0) return PLAYBACK_BITRATES;
  const isEfficient =
    bitrate <= EFFICIENT_VIDEO_MAX_BITRATE &&
    EFFICIENT_VIDEO_CODECS.includes(video.Codec?.toLowerCase() ?? "");
  const needed = isEfficient ? bitrate * EFFICIENT_VIDEO_FACTOR : bitrate;
  const firstOver = BITRATES.findLast(({ value }) => (value ?? 0) > needed);
  return PLAYBACK_BITRATES.filter(
    (choice) =>
      choice.value === undefined ||
      choice.value <= needed ||
      choice === firstOver ||
      choice.value === inUse,
  );
};

/**
 * The JS player's quality menu, on the phone and on TV: every quality as the
 * route writes it, the one playing marked, and a route that names none at the
 * default quality.
 */
export const playerQualityOptions = (
  t: TFunction,
  routeParam: string | null | undefined,
  defaultBitrate: Bitrate | null | undefined,
  item?: { Type?: string | null } | null,
  mediaSource?: Pick<MediaSourceInfo, "MediaStreams"> | null,
) => {
  const playing = routeBitrateParam(routeParam, defaultBitrate, item);
  return bitratesForFile(
    mediaSource,
    parseBitrateParam(playing) ?? AUTO_BITRATE_VALUE,
  ).map((bitrate) => ({
    label: bitrateLabel(t, bitrate),
    value: toBitrateParam(bitrate),
    selected: playing === toBitrateParam(bitrate),
  }));
};

export const toNativeQualityIndex = (request: BitrateRequest): number => {
  if (request === AUTO_BITRATE_VALUE) return NATIVE_AUTO_QUALITY_INDEX;
  return request === MAX_BITRATE_VALUE ? NATIVE_MAX_QUALITY_INDEX : request;
};

export const fromNativeQualityIndex = (index: number): BitrateRequest => {
  if (index === NATIVE_AUTO_QUALITY_INDEX) return AUTO_BITRATE_VALUE;
  return index === NATIVE_MAX_QUALITY_INDEX ? MAX_BITRATE_VALUE : index;
};

/** A download is a file, with no connection to adapt to: Auto is Max there. */
export const toDownloadBitrate = (bitrate: Bitrate): Bitrate =>
  isAutoBitrate(bitrate) ? MAX_BITRATE : bitrate;

/** The other qualities are named by their key, the same in every language. */
export const bitrateLabel = (t: TFunction, bitrate: Bitrate): string =>
  isAutoBitrate(bitrate) ? t("item_card.quality_auto") : bitrate.key;
