import type {
  MediaSourceInfo,
  UserDto,
} from "@jellyfin/sdk/lib/generated-client/models";
import {
  DOWNLOAD_LEVEL_ASPECT_RATIO,
  DOWNLOAD_LEVEL_FIT_RATIO,
  DOWNLOAD_QUALITY_LEVELS,
  type DownloadQualityLevel,
} from "@/constants/Downloads";
import {
  convertedDownloadSize,
  type DownloadSource,
  originalDownloadSize,
} from "@/utils/downloadSize";
import { canConvertVideo } from "./downloadRights";

type VideoSource = DownloadSource & Pick<MediaSourceInfo, "MediaStreams">;

/**
 * Whether the original has the picture the level is named after, by its height
 * or by its width: a taller level would come out no taller than the original,
 * under a false name. Without dimensions, nothing says it is taller.
 */
const isAsTallAs = (
  source: VideoSource,
  { maxHeight }: DownloadQualityLevel,
): boolean => {
  const video = source.MediaStreams?.find((stream) => stream.Type === "Video");
  if (!video?.Width || !video.Height) return true;
  const needed = maxHeight * DOWNLOAD_LEVEL_FIT_RATIO;
  return (
    video.Height >= needed ||
    video.Width >= needed * DOWNLOAD_LEVEL_ASPECT_RATIO
  );
};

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
 * that make at least one of the sources lighter without being taller than it.
 * A film is one source, a season one per episode. None for an account that may
 * not convert.
 */
export const offeredQualityLevels = (
  sources: readonly VideoSource[],
  user: Pick<UserDto, "Policy"> | null | undefined,
): DownloadQualityLevel[] =>
  canConvertVideo(user)
    ? DOWNLOAD_QUALITY_LEVELS.filter((level) =>
        sources.some(
          (source) =>
            isAsTallAs(source, level) && isLighterThanOriginal(source, level),
        ),
      )
    : [];
