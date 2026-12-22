import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import {
  DOWNLOAD_BITS_PER_BYTE,
  DOWNLOAD_MIN_COMPLETION_FRACTION,
  DOWNLOAD_SIZE_OVERHEAD,
} from "@/constants/Downloads";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";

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
  const durationSeconds = runTimeTicks / JELLYFIN_TICKS_PER_SECOND;

  // Calculate size in bytes: (bitrate * duration) / 8
  // Add 10% overhead for container and metadata
  const estimatedBytes =
    ((bitrateValue * durationSeconds) / DOWNLOAD_BITS_PER_BYTE) *
    DOWNLOAD_SIZE_OVERHEAD;

  return Math.floor(estimatedBytes);
}

/**
 * Estimates a transcoded download, whose response carries no Content-Length.
 * The server never encodes above the chosen bitrate, nor above the source's,
 * and "Max" leaves no chosen bitrate at all, so the source's is the only
 * figure. Note this is a cap, not an expectation of the output size: where
 * the server pairs the cap with a CRF quality target (Jellyfin's libx264/
 * libx265 do), a complete transcode weighs whatever the content costs at
 * that quality — potentially far below the cap.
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
 * The exact size a finished download of this source must have, when one is
 * known: a direct download is the source file itself, so its Size is the
 * finished file's size.
 *
 * A transcoded download has no exact expectation, so this is undefined for
 * it. Its bitrate estimate is a cap the encode never exceeds, not the size it
 * lands at (a CRF encode of simple content can complete far below it), and
 * the source's Size describes the file being encoded, not the output. Such a
 * download is judged by the media it contains instead
 * (utils/downloadedMedia.ts).
 */
export function expectedDownloadSize(
  mediaSource: Pick<MediaSourceInfo, "Size" | "TranscodingUrl">,
): number | undefined {
  if (mediaSource.TranscodingUrl) return undefined;
  return mediaSource.Size && mediaSource.Size > 0
    ? mediaSource.Size
    : undefined;
}

/**
 * Whether a transfer that native reports complete ended far short of an exact
 * expected size (a direct download cut after its header). Without an exact
 * size there is nothing to judge by here, and the download stands; a
 * transcoded one is judged by its media timeline instead
 * (utils/downloadedMedia.ts).
 */
export function isTruncatedDownload(
  actualBytes: number,
  expectedBytes: number | undefined,
): boolean {
  if (!expectedBytes || expectedBytes <= 0) return false;
  return actualBytes < expectedBytes * DOWNLOAD_MIN_COMPLETION_FRACTION;
}
