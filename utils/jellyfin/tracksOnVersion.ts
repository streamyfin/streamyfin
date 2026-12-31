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

/**
 * The tracks to take from `version`. Stream indexes are per version, so each
 * pick is matched again from the version it was made on: a version that lacks
 * the track falls back to its own default and the pick stays as it was. A
 * default is not a pick, so without one `version` takes its own.
 */
export const tracksOnVersion = (
  item: BaseItemDto,
  version: MediaSourceInfo,
  settings: Settings | null,
  { audio, subtitle }: TrackPicks,
): { audioIndex?: number; subtitleIndex: number } => {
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
