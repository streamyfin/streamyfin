import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import {
  DOWNLOAD_BITS_PER_BYTE,
  DOWNLOAD_SIZE_OVERHEAD,
  type DownloadQualityLevel,
} from "@/constants/Downloads";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";

/** Bytes of a stream at this bitrate over this duration, undefined without a duration. */
function streamBytes(
  bitrateValue: number,
  runTimeTicks?: number | null,
): number | undefined {
  if (!runTimeTicks || runTimeTicks <= 0) return undefined;
  const durationSeconds = runTimeTicks / JELLYFIN_TICKS_PER_SECOND;
  return (bitrateValue * durationSeconds) / DOWNLOAD_BITS_PER_BYTE;
}

/**
 * Estimates the download file size based on bitrate and video duration.
 * Used when transcoding at lower bitrates where final size is unknown.
 * Adds 10% overhead to account for container and metadata.
 *
 * @param bitrateValue - The bitrate in bits per second
 * @param runTimeTicks - The video duration in ticks (1 tick = 100 nanoseconds)
 * @returns Estimated file size in bytes (with 10% overhead), or undefined if duration is invalid
 */
export function estimateDownloadSize(
  bitrateValue: number,
  runTimeTicks?: number | null,
): number | undefined {
  const bytes = streamBytes(bitrateValue, runTimeTicks);
  return bytes === undefined
    ? undefined
    : Math.floor(bytes * DOWNLOAD_SIZE_OVERHEAD);
}

/**
 * Estimates a transcoded download, whose response carries no Content-Length.
 * The server encodes at the chosen bitrate but never above the source's, and
 * "Max" leaves no chosen bitrate at all, so the source's is the only figure.
 */
export function estimateTranscodeSize(
  maxBitrate: number | undefined,
  sourceBitrate: number | null | undefined,
  runTimeTicks?: number | null,
): number | undefined {
  const bitrates = [maxBitrate, sourceBitrate].filter(
    (b): b is number => !!b && b > 0,
  );
  if (bitrates.length === 0) return undefined;
  return estimateDownloadSize(Math.min(...bitrates), runTimeTicks);
}

/** Direct downloads report their real length; do not seed an estimated total. */
export function estimateDownloadActivitySize(
  mediaSource: Pick<MediaSourceInfo, "TranscodingUrl" | "Bitrate">,
  maxBitrate: number | undefined,
  runTimeTicks?: number | null,
): number | undefined {
  if (!mediaSource.TranscodingUrl) return undefined;
  return estimateTranscodeSize(maxBitrate, mediaSource.Bitrate, runTimeTicks);
}

/** What the server says of a source; a figure can be missing, or 0 when it has none. */
export type DownloadSource = Pick<
  MediaSourceInfo,
  "Size" | "Bitrate" | "RunTimeTicks"
>;

/** The exact size of the original, undefined when the server has none. Never a guess. */
export function originalDownloadSize(
  source: DownloadSource,
): number | undefined {
  return source.Size && source.Size > 0 ? source.Size : undefined;
}

/**
 * About what a conversion weighs, undefined without a duration. No overhead
 * here: that margin keeps a progress bar from filling too early, and would
 * announce 3.2 GB for a file that weighs 2.8.
 */
export function convertedDownloadSize(
  source: DownloadSource,
  level: DownloadQualityLevel,
): number | undefined {
  const bytes = streamBytes(level.bitrate, source.RunTimeTicks);
  return bytes === undefined ? undefined : Math.floor(bytes);
}

/**
 * What one source weighs at a level, or as the original without one: the
 * lighter of the two, since a level never makes a download heavier. When only
 * one of them is known it stands, as the most the download can weigh.
 */
export function downloadSizeAt(
  source: DownloadSource,
  level: DownloadQualityLevel | undefined,
): number | undefined {
  const original = originalDownloadSize(source);
  if (!level) return original;
  const converted = convertedDownloadSize(source, level);
  if (original === undefined || converted === undefined) {
    return original ?? converted;
  }
  return Math.min(original, converted);
}

/**
 * What a season weighs, episode by episode. Undefined as soon as one episode
 * has no known size: a total that leaves some out would pass for the real one.
 */
export function totalDownloadSize(
  sources: readonly DownloadSource[],
  level: DownloadQualityLevel | undefined,
): number | undefined {
  let total = 0;
  for (const source of sources) {
    const size = downloadSizeAt(source, level);
    if (size === undefined) return undefined;
    total += size;
  }
  return total;
}
