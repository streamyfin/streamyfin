import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import type { TFunction } from "i18next";
import { AUDIO_PLAYER_LIST_IMAGE_SIZE } from "@/constants/AudioPlayer";
import type {
  AudioPlayerPresentConfig,
  AudioPlayerStrings,
} from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import type { RemotePlayerTint } from "@/modules/mpv-player/src/RemotePlayerPresentation.types";
import {
  type AudioSessionSnapshot,
  isPlayingOf,
} from "@/services/audio/AudioSession";
import type { Settings } from "@/utils/atoms/settings";
import type { RepeatMode } from "@/utils/audio/queue";
import type { SleepTimer } from "@/utils/audiobooks/sleepTimer";
import { buildOutputPickerStrings } from "@/utils/cast/outputPickerStrings";
import {
  getJellyfinHeaders,
  getJellyfinHeadersForUrl,
  hasHeaders,
} from "@/utils/customHeaders";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { buildNativePlayerStrings } from "@/utils/nativePlayer/buildNativePlayerConfig";
import { remoteArtworkMax } from "@/utils/remotePlayer/buildRemotePlayerConfig";
import { audioPlayerCapabilities } from "./audioPlayerCapabilities";
import { queueList } from "./audioPlayerList";
import { sleepTimerLabel, sleepTimerLines } from "./audioPlayerMenu";
import { audioTechnicalLines } from "./audioTechnicalInfo";

/** What JS holds open on the audio screen. */
export interface AudioPlayerScreenState {
  /** The panel's list; `around` is an index in the whole list, null for the entry playing. */
  list: { id: string; around: number | null } | null;
  technicalOpen: boolean;
}

export interface AudioPlayerConfigInput {
  snapshot: AudioSessionSnapshot;
  positionSec: number;
  favorite: boolean;
  /** Counted down. */
  sleepTimer: SleepTimer;
  tint: RemotePlayerTint | null;
  tvName: string | null;
  reconnecting: boolean;
  screen: AudioPlayerScreenState;
  api: Api;
  settings: Settings;
  t: TFunction;
}

const REPEAT_ORDER: readonly RepeatMode[] = ["off", "all", "one"];

/** The mode a press on repeat goes to. */
export const nextRepeat = (mode: RepeatMode): RepeatMode =>
  REPEAT_ORDER[(REPEAT_ORDER.indexOf(mode) + 1) % REPEAT_ORDER.length];

/** The artwork the screen shows, which its tint is read from too. */
export const audioPlayerArtwork = (api: Api, item: BaseItemDto) => {
  const side = remoteArtworkMax();
  const url = getItemImageUrl(api, item, "album", {
    width: side,
    height: side,
  });
  return {
    artworkUri: url ?? undefined,
    artworkHeaders: getJellyfinHeadersForUrl(url, api.basePath),
  };
};

const audioPlayerStrings = (t: TFunction): Required<AudioPlayerStrings> => ({
  shuffle: t("music.shuffle"),
  repeatOff: t("home.sessions.repeat_off"),
  repeatAll: t("home.sessions.repeat_all"),
  repeatOne: t("home.sessions.repeat_one"),
  favorite: t("music.track_options.add_to_favorites"),
  unfavorite: t("music.track_options.remove_from_favorites"),
  queue: t("music.queue"),
  more: t("audiobooks.more"),
  previousTrack: t("music.previous_track"),
  nextTrack: t("music.next_track"),
  listRemove: t("music.remove_from_queue"),
  listMove: t("music.reorder"),
  listPlaying: t("music.now_playing"),
});

/** All the audio screen shows of the session; null when it holds nothing this screen shows, a book included. */
export const buildAudioPlayerConfig = ({
  snapshot,
  positionSec,
  favorite,
  sleepTimer,
  tint,
  tvName,
  reconnecting,
  screen,
  api,
  settings,
  t,
}: AudioPlayerConfigInput): AudioPlayerPresentConfig | null => {
  const { entries, index, features, repeat } = snapshot;
  const entry = entries[index];
  if (snapshot.kind !== "music" || !entry) return null;
  const { item } = entry;
  const onTv = snapshot.output === "cast";
  const imageHeaders = getJellyfinHeaders(api.basePath);
  return {
    kind: "music",
    metadata: {
      itemId: item.Id,
      title: item.Name ?? undefined,
      subtitle: item.Artists?.join(", ") || item.AlbumArtist || undefined,
      ...audioPlayerArtwork(api, item),
    },
    playing: isPlayingOf(snapshot),
    loading: snapshot.loadingKey !== null,
    positionSec,
    durationSec: snapshot.durationSeconds,
    capabilities: audioPlayerCapabilities("music", features, {
      canGoNext: index < entries.length - 1 || repeat === "all",
      hasChapters: false,
    }),
    shuffled: snapshot.shuffled,
    repeat,
    favorite,
    sleepTimerLabel: features.sleepTimer
      ? sleepTimerLabel(sleepTimer, "track", t)
      : null,
    rate: snapshot.rate,
    outputName: onTv ? tvName : null,
    reconnecting: onTv && reconnecting,
    tint,
    ui: {
      seekForwardSec: settings.forwardSkipTime,
      seekBackwardSec: settings.rewindSkipTime,
      hapticsEnabled: !settings.disableHapticFeedback,
      strings: { ...buildNativePlayerStrings(t), ...audioPlayerStrings(t) },
      outputPickerStrings: buildOutputPickerStrings(t),
    },
    // None at all when the user has none: native would send an empty set with every image.
    ...(hasHeaders(imageHeaders) ? { imageHeaders } : {}),
    ...(screen.technicalOpen
      ? { technicalLines: audioTechnicalLines(snapshot.media[entry.key], t) }
      : {}),
    menu: features.sleepTimer ? sleepTimerLines(sleepTimer, "track", t) : [],
    list:
      screen.list?.id === "queue"
        ? queueList({
            entries,
            index,
            editable: features.queueEdit,
            around: screen.list.around,
            imageUri: (row) =>
              getItemImageUrl(api, row, "album", {
                width: AUDIO_PLAYER_LIST_IMAGE_SIZE,
                height: AUDIO_PLAYER_LIST_IMAGE_SIZE,
              }),
            t,
          })
        : null,
  };
};
