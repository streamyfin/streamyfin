import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import type { DownloadedItem } from "@/providers/Downloads/types";
import type { PlaySettings } from "@/utils/jellyfin/getDefaultPlaySettings";
import { getSeriesTrackMemory } from "@/utils/seriesTrackMemory";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";
import { burnedInDownloadSubtitle } from "@/utils/subtitles/trackMenu";
import { recordedTracks } from "./recordedTracks";

/**
 * The tracks to play `download` with, from what getDefaultPlaySettings
 * resolved for it: what carries over from the episode before it does, and what
 * does not is what the download recorded, the language it was made in.
 * Without a download, online, that is what was resolved.
 *
 * A language picked for the download is not lost to an episode that lacks it:
 * `leaving` plays what its own download recorded, so the viewer changed nothing
 * there, and `download` goes back to what was picked. A track the viewer did
 * change to carries over as ever, past such an episode too: the series memory
 * has it, from after the download. Changed in the episode being left, it is what
 * is on now, and that carries over whatever was downloaded since.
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
  leaving?: {
    download: DownloadedItem | null | undefined;
    audioIndex?: number;
    subtitleIndex?: number;
  },
): { audioIndex?: number; subtitleIndex?: number } => {
  const recorded = recordedTracks(download?.userData);
  const left = recordedTracks(leaving?.download?.userData);
  const picked = recorded?.pickedTracks;
  const memory =
    picked && download?.item.SeriesId
      ? getSeriesTrackMemory(download.item.SeriesId)
      : undefined;
  const askedAt = picked?.at ?? 0;
  const carriesAudio =
    carried?.audio &&
    !(
      picked?.audio &&
      !((memory?.audioPickedAt ?? 0) > askedAt) &&
      left?.audioStreamIndex === leaving?.audioIndex
    );
  const carriesSubtitle =
    carried?.subtitle &&
    !(
      picked?.subtitle &&
      !((memory?.subtitlePickedAt ?? 0) > askedAt) &&
      left?.subtitleStreamIndex === leaving?.subtitleIndex
    );
  // A transcoded file holds the one audio track it was made with, so nothing
  // can carry over to it.
  const keepsRecordedAudio =
    recorded && (recorded.isTranscoded || !carriesAudio);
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
      (recorded && !carriesSubtitle && !recordedSubtitleMissing
        ? recorded.subtitleStreamIndex
        : subtitleIndex),
  };
};
