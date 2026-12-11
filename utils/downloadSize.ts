import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import {
  DOWNLOAD_BITS_PER_BYTE,
  DOWNLOAD_MIN_COMPLETION_FRACTION,
  DOWNLOAD_MIN_ESTIMATE_COMPLETION_FRACTION,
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
 * What a finished download of this source should weigh, for telling a
 * complete file from one whose transfer ended early, and how firmly it is
 * known. `exact` is a direct download's real Size — the finished file
 * weighs exactly that. Anything else is a bitrate-and-runtime estimate:
 * a cap the encode never exceeds, not the size it will land at (a CRF
 * encode of simple content can complete far below it). The smaller of the
 * two figures is the expectation either way (a download transcoded below
 * the source bitrate legitimately weighs far less than the source Size, so
 * the Size alone would false-reject it), but the kind says which completion
 * fraction `isTruncatedDownload` may judge it at.
 *
 * The exception is a transcoded download with no estimate — no runtime (or
 * no bitrate) to build one from. Its output size is set by the encode
 * bitrate, so the source's Size is not a bound on it at all: a complete
 * transcode can legitimately weigh a small fraction of the source. With
 * nothing sound to judge by, there is no expectation and the download
 * stands; direct downloads keep the Size check, which is exact for them.
 */
export interface DownloadSizeExpectation {
  bytes: number;
  exact: boolean;
}

export function expectedDownloadSize(
  mediaSource: Pick<MediaSourceInfo, "Size" | "Bitrate" | "TranscodingUrl">,
  maxBitrate: number | undefined,
  runTimeTicks?: number | null,
): DownloadSizeExpectation | undefined {
  const transcodeEstimate = estimateTranscodeSize(
    maxBitrate,
    mediaSource.Bitrate,
    runTimeTicks,
  );
  if (mediaSource.TranscodingUrl && transcodeEstimate === undefined) {
    return undefined;
  }
  const candidates: DownloadSizeExpectation[] = [];
  if (mediaSource.Size && mediaSource.Size > 0) {
    candidates.push({
      bytes: mediaSource.Size,
      // A transcoded download's Size describes the source file, not the
      // encode waiting to be judged, so only a direct download's Size is
      // an exact expectation.
      exact: !mediaSource.TranscodingUrl,
    });
  }
  if (transcodeEstimate !== undefined) {
    candidates.push({ bytes: transcodeEstimate, exact: false });
  }
  if (candidates.length === 0) return undefined;
  return candidates.reduce((smallest, candidate) =>
    candidate.bytes < smallest.bytes ? candidate : smallest,
  );
}

/**
 * Whether a transfer that native reports complete ended far short of the
 * expected size. Length-less responses (transcoded/progressive streams)
 * carry no Content-Length to check against, so an early end — server
 * stalled, stream cut after its header — otherwise finalizes as a
 * successful download of an unplayable file. Without an expected size
 * there is nothing to judge by, and the download stands. Exact
 * expectations are judged at half their size; estimates, being caps a
 * complete CRF transcode can legitimately undershoot by more than half,
 * only at a tenth — still far above a header-only file.
 */
export function isTruncatedDownload(
  actualBytes: number,
  expected: DownloadSizeExpectation | undefined,
): boolean {
  if (!expected || expected.bytes <= 0) return false;
  const fraction = expected.exact
    ? DOWNLOAD_MIN_COMPLETION_FRACTION
    : DOWNLOAD_MIN_ESTIMATE_COMPLETION_FRACTION;
  return actualBytes < expected.bytes * fraction;
}
