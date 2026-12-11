import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import {
  DOWNLOAD_BITS_PER_BYTE,
  DOWNLOAD_MIN_COMPLETION_FRACTION,
  DOWNLOAD_SIZE_OVERHEAD,
  DOWNLOAD_TICKS_PER_SECOND,
} from "@/constants/Downloads";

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
  if (!runTimeTicks || runTimeTicks <= 0) return undefined;

  // Convert ticks to seconds (1 tick = 100 nanoseconds)
  const durationSeconds = runTimeTicks / DOWNLOAD_TICKS_PER_SECOND;

  // Calculate size in bytes: (bitrate * duration) / 8
  // Add 10% overhead for container and metadata
  const estimatedBytes =
    ((bitrateValue * durationSeconds) / DOWNLOAD_BITS_PER_BYTE) *
    DOWNLOAD_SIZE_OVERHEAD;

  return Math.floor(estimatedBytes);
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

/**
 * What a finished download of this source should weigh, for telling a
 * complete file from one whose transfer ended early. Two figures are
 * available: the source's real size, and a bitrate-and-runtime estimate.
 * The smaller is the expectation — a download transcoded below the source
 * bitrate legitimately weighs far less than the source, while a direct
 * download weighs its Size, so a complete file clears the smaller figure
 * either way and a header-only one clears neither.
 *
 * The exception is a transcoded download with no estimate — no runtime (or
 * no bitrate) to build one from. Its output size is set by the encode
 * bitrate, so the source's Size is not a bound on it at all: a complete
 * transcode can legitimately weigh a small fraction of the source. With
 * nothing sound to judge by, there is no expectation and the download
 * stands; direct downloads keep the Size check, which is exact for them.
 */
export function expectedDownloadSize(
  mediaSource: Pick<MediaSourceInfo, "Size" | "Bitrate" | "TranscodingUrl">,
  maxBitrate: number | undefined,
  runTimeTicks?: number | null,
): number | undefined {
  const transcodeEstimate = estimateTranscodeSize(
    maxBitrate,
    mediaSource.Bitrate,
    runTimeTicks,
  );
  if (mediaSource.TranscodingUrl && transcodeEstimate === undefined) {
    return undefined;
  }
  const candidates = [
    mediaSource.Size && mediaSource.Size > 0 ? mediaSource.Size : undefined,
    transcodeEstimate,
  ].filter((b): b is number => b !== undefined);
  if (candidates.length === 0) return undefined;
  return Math.min(...candidates);
}

/**
 * Whether a transfer that native reports complete ended far short of the
 * expected size. Length-less responses (transcoded/progressive streams)
 * carry no Content-Length to check against, so an early end — server
 * stalled, stream cut after its header — otherwise finalizes as a
 * successful download of an unplayable file. Without an expected size
 * there is nothing to judge by, and the download stands.
 */
export function isTruncatedDownload(
  actualBytes: number,
  expectedBytes: number | undefined,
): boolean {
  if (!expectedBytes || expectedBytes <= 0) return false;
  return actualBytes < expectedBytes * DOWNLOAD_MIN_COMPLETION_FRACTION;
}
