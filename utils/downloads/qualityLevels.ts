import type { UserDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  DOWNLOAD_QUALITY_LEVELS,
  type DownloadQualityLevel,
} from "@/constants/Downloads";
import {
  convertedDownloadSize,
  type DownloadSource,
  originalDownloadSize,
} from "@/utils/downloadSize";
import { canConvertVideo } from "./downloadRights";

/**
 * Sizes first, since they are what the sheet shows next to each other, then
 * bitrates. With neither, nothing says the level is heavier, so it stays.
 */
const isLighterThanOriginal = (
  source: DownloadSource,
  level: DownloadQualityLevel,
): boolean => {
  const original = originalDownloadSize(source);
  const converted = convertedDownloadSize(source, level);
  if (original !== undefined && converted !== undefined) {
    return converted < original;
  }
  return !source.Bitrate || level.bitrate < source.Bitrate;
};

/**
 * The conversions worth offering next to the original, heaviest first: those
 * that make at least one of the sources lighter. A film is one source, a
 * season one per episode. None for an account that may not convert.
 */
export const offeredQualityLevels = (
  sources: readonly DownloadSource[],
  user: Pick<UserDto, "Policy"> | null | undefined,
): DownloadQualityLevel[] =>
  canConvertVideo(user)
    ? DOWNLOAD_QUALITY_LEVELS.filter((level) =>
        sources.some((source) => isLighterThanOriginal(source, level)),
      )
    : [];
