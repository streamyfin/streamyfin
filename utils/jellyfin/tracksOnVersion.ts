import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import type { Settings } from "@/utils/atoms/settings";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";
import { getDefaultPlaySettings } from "./getDefaultPlaySettings";

/** A track that was picked, with the version it was picked on. */
interface TrackPick {
  source: MediaSourceInfo;
  index: number;
}

export interface TrackPicks {
  audio?: TrackPick;
  subtitle?: TrackPick;
}

interface Tracks {
  audioIndex?: number;
  subtitleIndex: number;
}

/**
 * The tracks to take from `version`. Stream indexes are per version, so each
 * pick is matched again from the version it was made on: a version that lacks
 * the track falls back to its own default and the pick stays as it was.
 */
export const tracksOnVersion = (
  item: BaseItemDto,
  version: MediaSourceInfo,
  settings: Settings | null,
  { audio, subtitle }: TrackPicks,
): Tracks => {
  const { audioIndex, subtitleIndex } = getDefaultPlaySettings(
    { ...item, MediaSources: [version] },
    settings,
    {
      indexes: { audioIndex: audio?.index, subtitleIndex: subtitle?.index },
      pickedOn: { audio: audio?.source, subtitle: subtitle?.source },
    },
  );
  return { audioIndex, subtitleIndex: subtitleIndex ?? SUBTITLES_OFF };
};

/**
 * The tracks to play from `version` after another one was selected. What
 * differs from that one's defaults was picked, and is looked for again here; a
 * default is not a choice, so `version` takes its own.
 */
export const carryTracksToVersion = (
  item: BaseItemDto,
  version: MediaSourceInfo,
  settings: Settings | null,
  from: Tracks & { mediaSource?: MediaSourceInfo },
): Tracks => {
  const { mediaSource: source, audioIndex, subtitleIndex } = from;
  if (!source) return tracksOnVersion(item, version, settings, {});
  const defaults = tracksOnVersion(item, source, settings, {});
  return tracksOnVersion(item, version, settings, {
    audio:
      audioIndex !== undefined && audioIndex !== defaults.audioIndex
        ? { source, index: audioIndex }
        : undefined,
    subtitle:
      subtitleIndex !== defaults.subtitleIndex
        ? { source, index: subtitleIndex }
        : undefined,
  });
};
