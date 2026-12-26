import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import type { DownloadedItem } from "@/providers/Downloads/types";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";
import { buildSubtitleMenu } from "@/utils/subtitles/trackMenu";

/**
 * A download's media source with only the subtitles its menu lists, for a track the app chooses itself. Chosen among
 * all the server's, it can be one that is not on the device: nothing shows, and the menu has no row checked.
 */
export const listedMediaSource = ({
  mediaSource,
  userData,
}: Pick<DownloadedItem, "mediaSource" | "userData">): MediaSourceInfo => {
  const listed = new Set(
    buildSubtitleMenu(mediaSource.MediaStreams, {
      selectedIndex: SUBTITLES_OFF,
      offLabel: "",
      isTranscoding: false,
      offline: true,
      offlineTranscoded: userData?.isTranscoded
        ? { burnedInIndex: userData.subtitleStreamIndex }
        : undefined,
    }).map((row) => row.index),
  );
  const defaultIndex = mediaSource.DefaultSubtitleStreamIndex ?? SUBTITLES_OFF;
  return {
    ...mediaSource,
    DefaultSubtitleStreamIndex: listed.has(defaultIndex)
      ? defaultIndex
      : SUBTITLES_OFF,
    MediaStreams: mediaSource.MediaStreams?.filter(
      ({ Type, Index }) =>
        Type !== "Subtitle" || (Index !== undefined && listed.has(Index)),
    ),
  };
};
