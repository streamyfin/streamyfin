import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
import {
  DOWNLOAD_BITS_PER_BYTE,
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

/** What a download weighs, wherever the app says so. */
export interface SizeOfDownload {
  bytes: number;
  /** Worked out from bitrate and length, with the 10% on top. */
  isEstimate: boolean;
}

/**
 * Whether the server has to convert a file to keep to a bitrate. It sends one
 * already at or under it as it is, and one whose bitrate it does not know is
 * taken for heavier.
 */
export const exceedsBitrate = (
  source: Pick<MediaSourceInfo, "Bitrate"> | null | undefined,
  maxBitrate: number | undefined,
): boolean =>
  !!maxBitrate && !(source?.Bitrate && source.Bitrate <= maxBitrate);

/**
 * What one download weighs, for the sheet, its card and the running download
 * alike: the file's own size when it comes down as it is, and an estimate when
 * the server converts it or gives no size. Undefined when there is not enough
 * to tell. `isTranscoded` is what the server said, once it did.
 */
export function sizeOfDownload(
  item: Pick<BaseItemDto, "RunTimeTicks">,
  source:
    | Pick<MediaSourceInfo, "Size" | "Bitrate" | "RunTimeTicks">
    | null
    | undefined,
  {
    maxBitrate,
    isTranscoded = exceedsBitrate(source, maxBitrate),
  }: { maxBitrate?: number; isTranscoded?: boolean },
): SizeOfDownload | undefined {
  if (!isTranscoded && source?.Size) {
    return { bytes: source.Size, isEstimate: false };
  }
  const bytes = estimateTranscodeSize(
    // A file that comes down as it is keeps its own bitrate.
    isTranscoded ? maxBitrate : undefined,
    source?.Bitrate,
    // A version can have a length of its own.
    source?.RunTimeTicks ?? item.RunTimeTicks,
  );
  return bytes ? { bytes, isEstimate: true } : undefined;
}

/**
 * What several weigh together. Undefined when one is not known: a sum with a
 * gap in it would promise less than what comes down.
 */
export function sizeOfDownloads(
  sizes: readonly (SizeOfDownload | undefined)[],
): SizeOfDownload | undefined {
  if (sizes.length === 0) return undefined;
  const total: SizeOfDownload = { bytes: 0, isEstimate: false };
  for (const size of sizes) {
    if (!size) return undefined;
    total.bytes += size.bytes;
    total.isEstimate ||= size.isEstimate;
  }
  return total;
}

/** A size in the few digits a choice needs: 1.1 GB, 22.1 GB, 598 GB. */
export function readableDownloadSize(bytes: number): string {
  const unit =
    1000 ** Math.floor(Math.log(Math.max(bytes, 1)) / Math.log(1000));
  return bytes.bytesToReadable(bytes / unit >= 100 ? 0 : 1);
}

/**
 * The same, with the sign of an estimate before one: "≈ 13.2 GB". It never
 * breaks over two lines: a narrow menu left the sign alone at the end of one.
 */
export function downloadSizeLabel(
  t: TFunction,
  { bytes, isEstimate }: SizeOfDownload,
): string {
  const size = readableDownloadSize(bytes);
  const label = isEstimate
    ? t("item_card.download.about_size", { size })
    : size;
  // Done here and not in the catalogue, where a translation could lose it.
  return label.replaceAll(" ", "\u00a0");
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
