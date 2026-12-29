import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import type { DownloadedItem } from "@/providers/Downloads/types";
import type { PlaySettings } from "@/utils/jellyfin/getDefaultPlaySettings";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";
import { burnedInDownloadSubtitle } from "@/utils/subtitles/trackMenu";
import { recordedTracks } from "./recordedTracks";

/**
 * The tracks to go on to `download` with, from what getDefaultPlaySettings
 * resolved for it: what carries over from the episode before it does, and what
 * does not is what the download recorded, the language it was made in.
 * Without a download, online, that is what was resolved.
 */
export const adjacentDownloadTracks = (
  download: DownloadedItem | undefined,
  {
    audioIndex,
    subtitleIndex,
    carried,
    mediaSource,
  }: Pick<PlaySettings, "audioIndex" | "subtitleIndex" | "carried"> & {
    mediaSource?: MediaSourceInfo | null;
  },
): { audioIndex?: number; subtitleIndex?: number } => {
  const recorded = recordedTracks(download?.userData);
  // A transcoded file holds the one audio track it was made with, so nothing
  // can carry over to it.
  const keepsRecordedAudio =
    recorded && (recorded.isTranscoded || !carried?.audio);
  // The one it recorded can be missing: its file never reached the device.
  const recordedSubtitleMissing =
    recorded?.subtitleStreamIndex !== undefined &&
    recorded.subtitleStreamIndex !== SUBTITLES_OFF &&
    !mediaSource?.MediaStreams?.some(
      ({ Type, Index }) =>
        Type === "Subtitle" && Index === recorded.subtitleStreamIndex,
    );
  return {
    audioIndex: keepsRecordedAudio ? recorded.audioStreamIndex : audioIndex,
    // A subtitle burned into the next file shows whatever carries over:
    // another one would draw over it, with no row in the menu to turn it off.
    subtitleIndex:
      burnedInDownloadSubtitle(download)?.Index ??
      (recorded && !carried?.subtitle && !recordedSubtitleMissing
        ? recorded.subtitleStreamIndex
        : subtitleIndex),
  };
};
