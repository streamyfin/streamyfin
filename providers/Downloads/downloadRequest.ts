import type { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import type { Bitrate } from "@/constants/Playback";
import type { Settings } from "@/utils/atoms/settings";
import type { PickedTracks } from "@/utils/downloads/recordedTracks";
import {
  getDefaultPlaySettings,
  type LanguagePicks,
} from "@/utils/jellyfin/getDefaultPlaySettings";
import type { DownloadRequestParams } from "@/utils/jellyfin/media/getStreamUrl";

/** What the download sheet has selected. */
export type SelectedOptions = {
  bitrate: Bitrate;
  mediaSource: MediaSourceInfo | undefined;
  audioIndex: number | undefined;
  subtitleIndex: number;
};

/**
 * Whether a download the user confirmed has to be turned down for want of a
 * media source.
 *
 * A single item downloads the source picked in the sheet, and the server only
 * lists sources for what it can play: a video (a missing episode included, as
 * a placeholder), a song, a live channel. A folder, a photo or a book has none
 * and gets a download button on the item page all the same. The user gets
 * there by pressing download, so it is theirs to be told about and not an
 * error of the app's to report. Several items each resolve their own default
 * source once the download starts, so nothing is asked of them up front.
 */
export const lacksMediaSource = (
  pendingCount: number,
  mediaSource: MediaSourceInfo | null | undefined,
): boolean => pendingCount === 1 && !mediaSource?.Id;

/**
 * Which tracks of a single item are still those of the languages picked while
 * the sheet had several. One changed since by hand is a choice for that item.
 */
function pickedByLanguage(
  item: BaseItemDto,
  selected: SelectedOptions | undefined,
  languages: LanguagePicks | undefined,
  settings: Settings | null,
): PickedTracks | undefined {
  if (!selected?.mediaSource || !languages) return undefined;
  const inLanguages = getDefaultPlaySettings(
    { ...item, MediaSources: [selected.mediaSource] },
    settings,
    { languages },
  );
  const audio =
    !!inLanguages.pickedTracks?.audio &&
    inLanguages.audioIndex === selected.audioIndex;
  const subtitle =
    !!inLanguages.pickedTracks?.subtitle &&
    inLanguages.subtitleIndex === selected.subtitleIndex;
  return audio || subtitle ? { audio, subtitle } : undefined;
}

/**
 * The version and tracks one item downloads with, as chosen: an index nobody
 * picked stays unset. The download records these as they are.
 */
export function downloadTracksFor({
  item,
  batch,
  selected,
  languages,
  settings,
}: {
  item: BaseItemDto;
  batch: boolean;
  selected: SelectedOptions | undefined;
  /** What the sheet picked for several, which one left of them keeps. */
  languages?: LanguagePicks;
  settings: Settings | null;
}): {
  mediaSource: MediaSourceInfo | undefined;
  audioIndex: number | undefined;
  subtitleIndex: number | undefined;
  pickedTracks?: PickedTracks;
} {
  if (batch) {
    const defaults = getDefaultPlaySettings(item, settings, { languages });
    return {
      mediaSource: defaults.mediaSource ?? undefined,
      audioIndex: defaults.audioIndex,
      subtitleIndex: defaults.subtitleIndex,
      pickedTracks: defaults.pickedTracks,
    };
  }
  return {
    mediaSource: selected?.mediaSource,
    audioIndex: selected?.audioIndex,
    subtitleIndex: selected?.subtitleIndex,
    pickedTracks: pickedByLanguage(item, selected, languages, settings),
  };
}

/**
 * The request one item of a download is made with. A single item takes the
 * sheet's choices; a batch (a season, a series) takes the languages picked in
 * the sheet, and each episode's own defaults where it lacks them.
 * The download and the sheet's direct-or-transcode check both build it here,
 * so the check asks about the download that will be made.
 */
export function buildDownloadRequest({
  api,
  userId,
  item,
  batch,
  selected,
  languages,
  defaultBitrate,
  settings,
}: {
  api: Api;
  userId: string;
  item: BaseItemDto;
  batch: boolean;
  selected: SelectedOptions | undefined;
  languages?: LanguagePicks;
  defaultBitrate: Bitrate;
  settings: Settings | null;
}): DownloadRequestParams {
  const { mediaSource, audioIndex, subtitleIndex } = downloadTracksFor({
    item,
    batch,
    selected,
    languages,
    settings,
  });

  return {
    api,
    item,
    userId,
    mediaSourceId: mediaSource?.Id,
    audioStreamIndex: audioIndex ?? -1,
    subtitleStreamIndex: subtitleIndex ?? -1,
    maxStreamingBitrate: (selected?.bitrate || defaultBitrate).value,
    audioMode: settings?.audioTranscodeMode,
  };
}
