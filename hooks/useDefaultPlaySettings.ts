import { type BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { useMemo } from "react";
import type { Settings } from "@/utils/atoms/settings";
import {
  getDefaultPlaySettings,
  type LanguagePicks,
} from "@/utils/jellyfin/getDefaultPlaySettings";

/**
 * React hook wrapper for getDefaultPlaySettings.
 * Used in UI components for initial playback (no previous track state).
 *
 * @param item - The media item to play
 * @param settings - User settings (language preferences, bitrate, etc.)
 * @param languages - Languages picked for it, used where it has them. One object from render to render.
 */
const useDefaultPlaySettings = (
  item: BaseItemDto | null | undefined,
  settings: Settings | null,
  languages?: LanguagePicks,
) =>
  useMemo(() => {
    const { mediaSource, audioIndex, subtitleIndex, bitrate, pickedTracks } =
      getDefaultPlaySettings(item, settings, { languages });

    return {
      defaultMediaSource: mediaSource,
      defaultAudioIndex: audioIndex,
      defaultSubtitleIndex: subtitleIndex,
      defaultBitrate: bitrate,
      isAudioPicked: !!pickedTracks?.audio,
      isSubtitlePicked: !!pickedTracks?.subtitle,
    };
  }, [item, settings, languages]);

export default useDefaultPlaySettings;
