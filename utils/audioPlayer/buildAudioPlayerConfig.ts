import type { Api } from "@jellyfin/sdk";
import {
  type BaseItemDto,
  PlayMethod,
} from "@jellyfin/sdk/lib/generated-client";
import type { QueryStatus } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import {
  DEFAULT_AUDIOBOOK_SKIP_BACK_SECONDS,
  DEFAULT_AUDIOBOOK_SKIP_FORWARD_SECONDS,
} from "@/constants/Audiobooks";
import {
  AUDIO_PLAYER_BOOK_COVER_PIXELS,
  AUDIO_PLAYER_BOOK_ROW_COVER_PIXELS,
  AUDIO_PLAYER_LIST_IMAGE_SIZE,
} from "@/constants/AudioPlayer";
import type {
  AudioPlayerList,
  AudioPlayerPresentConfig,
  AudioPlayerStrings,
} from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import type { RemotePlayerTint } from "@/modules/mpv-player/src/RemotePlayerPresentation.types";
import type {
  AudiobookPlayerContextType,
  AudiobookProgressState,
} from "@/providers/audiobooks/AudiobookPlayerContext";
import {
  type AudioSessionSnapshot,
  isPlayingOf,
} from "@/services/audio/AudioSession";
import type { Settings } from "@/utils/atoms/settings";
import type { RepeatMode } from "@/utils/audio/queue";
import { type Audiobook, authorLine } from "@/utils/audiobooks/books";
import { formatRate } from "@/utils/audiobooks/format";
import { audiobookCoverUrl } from "@/utils/audiobooks/images";
import type { SleepTimer } from "@/utils/audiobooks/sleepTimer";
import type { AudiobookBookmark } from "@/utils/audiobooks/storage";
import { buildOutputPickerStrings } from "@/utils/cast/outputPickerStrings";
import {
  getJellyfinHeaders,
  getJellyfinHeadersForUrl,
  hasHeaders,
} from "@/utils/customHeaders";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import type { ImageKind } from "@/utils/jellyfin/image/resolveItemImage";
import { buildNativePlayerStrings } from "@/utils/nativePlayer/buildNativePlayerConfig";
import {
  type PlayerScreenPlace,
  screenStand,
} from "@/utils/player/playerPanel";
import { remoteArtworkMax } from "@/utils/remotePlayer/buildRemotePlayerConfig";
import { audioPlayerCapabilities } from "./audioPlayerCapabilities";
import {
  bookmarkList,
  chapterList,
  chapterName,
  PLAYLISTS_LIST_ID,
  type PlaylistAdd,
  playlistList,
  queueList,
  upNextList,
} from "./audioPlayerList";
import {
  sleepTimerLabel,
  sleepTimerLines,
  sleepTimerSpoken,
  speedLines,
  type TrackOptionState,
  trackOptionLines,
} from "./audioPlayerMenu";
import { audioTechnicalLines, storedTrackSource } from "./audioTechnicalInfo";
import { bookNote, chapterBar } from "./chapterBar";

/** What JS holds open on the audio screen. */
export interface AudioPlayerScreenState {
  /** The panel's list; `around` is an index in the whole list, null for the entry playing. */
  list: { id: string; around: number | null } | null;
  technicalOpen: boolean;
  /** The track the playlists were opened for: another may play since. */
  playlistTrack: { id: string; title: string } | null;
  /** The field that names a new playlist, null while the playlists show. */
  playlistName: { error: string | null; busy: boolean } | null;
  playlistAdd: PlaylistAdd | null;
  /** Why the last add failed. */
  playlistError: string | null;
}

/** No panel, and nothing left of the one that was. */
export const LIST_CLOSED = {
  list: null,
  playlistTrack: null,
  playlistName: null,
  playlistAdd: null,
  playlistError: null,
} satisfies Partial<AudioPlayerScreenState>;

export const NOTHING_OPEN: AudioPlayerScreenState = {
  ...LIST_CLOSED,
  technicalOpen: false,
};

/** The book on screen, the session's or one kept from the last launch. */
export interface AudioPlayerBookInput {
  book: Audiobook;
  player: Pick<
    AudiobookPlayerContextType,
    | "chapters"
    | "partIndex"
    | "isPlaying"
    | "isLoading"
    | "isBuffering"
    | "isFinished"
    | "queue"
    | "rate"
    | "rateRange"
    | "sleepTimer"
    | "partMedia"
  >;
  /** Read for this config. */
  place: AudiobookProgressState;
  /** Empty while their pane is closed. */
  bookmarks: AudiobookBookmark[];
  /** One was just added. */
  bookmarked: boolean;
}

export interface AudioPlayerConfigInput {
  snapshot: AudioSessionSnapshot;
  positionSec: number;
  favorite: boolean;
  /** Counted down. */
  sleepTimer: SleepTimer;
  tint: RemotePlayerTint | null;
  tvName: string | null;
  place: PlayerScreenPlace;
  /** Full screen opened from the panel. */
  closesToPanel: boolean;
  reconnecting: boolean;
  screen: AudioPlayerScreenState;
  trackOptions: TrackOptionState;
  /** Empty until the server answers, and while their panel is closed. */
  playlists: BaseItemDto[];
  playlistsStatus: QueryStatus;
  /** The screen shows it, whatever the session holds; null for music. */
  book: AudioPlayerBookInput | null;
  api: Api;
  settings: Settings;
  t: TFunction;
}

const REPEAT_ORDER: readonly RepeatMode[] = ["off", "all", "one"];

/** The mode a press on repeat goes to. */
export const nextRepeat = (mode: RepeatMode): RepeatMode =>
  REPEAT_ORDER[(REPEAT_ORDER.indexOf(mode) + 1) % REPEAT_ORDER.length];

const artworkOf = (api: Api, url: string | null | undefined) => ({
  artworkUri: url ?? undefined,
  artworkHeaders: getJellyfinHeadersForUrl(url, api.basePath),
});

/** The artwork the screen shows, which its tint is read from too. */
export const audioPlayerArtwork = (api: Api, item: BaseItemDto) => {
  const side = remoteArtworkMax();
  return artworkOf(
    api,
    getItemImageUrl(api, item, "album", { width: side, height: side }),
  );
};

/** A book's, in the same place. */
export const audioPlayerCover = (api: Api, book: Audiobook) =>
  artworkOf(api, audiobookCoverUrl(api, book, AUDIO_PLAYER_BOOK_COVER_PIXELS));

/** The seconds of the two skips. */
interface Skips {
  back: number;
  forward: number;
}

export const audioPlayerStrings = (
  t: TFunction,
  skips: Skips,
): Required<AudioPlayerStrings> => ({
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
  previousChapter: t("audiobooks.previous_chapter"),
  nextChapter: t("audiobooks.next_chapter"),
  skipBack: t("audiobooks.skip_back_seconds", { seconds: skips.back }),
  skipForward: t("audiobooks.skip_forward_seconds", { seconds: skips.forward }),
  bookmark: t("audiobooks.add_bookmark"),
  bookmarkAdded: t("audiobooks.bookmark_added_short"),
  speed: t("playback_speed.title"),
  bookPanel: t("audiobooks.open_panel"),
  openChapters: t("chapters.open"),
});

/** What a book's lists call these, where music's have their own words. */
const bookListStrings = (t: TFunction): AudioPlayerStrings => ({
  listRemove: t("common.remove"),
  listPlaying: t("audiobooks.now_playing"),
});

/** The list the panel shows; null for one music does not have. */
const trackList = ({
  snapshot: { entries, index, features },
  screen,
  playlists,
  playlistsStatus,
  api,
  t,
}: AudioPlayerConfigInput): AudioPlayerList | null => {
  const imageUri = (kind: ImageKind) => (row: BaseItemDto) =>
    getItemImageUrl(api, row, kind, {
      width: AUDIO_PLAYER_LIST_IMAGE_SIZE,
      height: AUDIO_PLAYER_LIST_IMAGE_SIZE,
    });
  switch (screen.list?.id) {
    case "queue":
      return queueList({
        entries,
        index,
        editable: features.queueEdit,
        around: screen.list.around,
        imageUri: imageUri("album"),
        t,
      });
    case PLAYLISTS_LIST_ID:
      return playlistList({
        playlists,
        status: playlistsStatus,
        naming:
          screen.playlistName && screen.playlistTrack
            ? { value: screen.playlistTrack.title, ...screen.playlistName }
            : null,
        add: screen.playlistAdd,
        error: screen.playlistError,
        imageUri: imageUri("primary"),
        t,
      });
    default:
      return null;
  }
};

/** The pane the panel shows; null for a list a book does not have. */
const bookList = (
  { book, player, place, bookmarks }: AudioPlayerBookInput,
  { screen, api, t }: AudioPlayerConfigInput,
): AudioPlayerList | null => {
  const { chapters } = player;
  switch (screen.list?.id) {
    case "chapters":
      return chapterList({
        chapters,
        chapterIndex: place.chapterIndex,
        bookDurationSec: place.duration,
        around: screen.list.around,
        t,
      });
    case "bookmarks":
      return bookmarkList({ bookmarks, chapters, t });
    case "upNext":
      return upNextList({
        book,
        queue: player.queue,
        imageUri: (listed) =>
          audiobookCoverUrl(api, listed, AUDIO_PLAYER_BOOK_ROW_COVER_PIXELS),
        t,
      });
    default:
      return null;
  }
};

/** What music and a book each fill in their own way; the rest is the screen's. */
type Shown = Omit<
  AudioPlayerPresentConfig,
  "outputName" | "reconnecting" | "tint" | "ui" | "imageHeaders"
> & { skips: Skips; strings?: AudioPlayerStrings };

/** Null when the session has no track. */
const trackShown = (input: AudioPlayerConfigInput): Shown | null => {
  const { snapshot, sleepTimer, screen, api, settings, t } = input;
  const { entries, index, features, repeat } = snapshot;
  const entry = entries[index];
  if (snapshot.kind !== "music" || !entry) return null;
  const { item } = entry;
  const media = snapshot.media[entry.key];
  return {
    kind: "music",
    metadata: {
      itemId: item.Id,
      title: item.Name ?? undefined,
      subtitle: item.Artists?.join(", ") || item.AlbumArtist || undefined,
      ...audioPlayerArtwork(api, item),
    },
    playing: isPlayingOf(snapshot),
    // Short of data too: the native clock runs on while nothing loads, with no sound behind it.
    loading:
      snapshot.loadingKey !== null ||
      (snapshot.state === "buffering" && isPlayingOf(snapshot)),
    positionSec: input.positionSec,
    durationSec: snapshot.durationSeconds,
    capabilities: audioPlayerCapabilities("music", features, {
      canGoNext: index < entries.length - 1 || repeat === "all",
      hasChapters: false,
    }),
    shuffled: snapshot.shuffled,
    repeat,
    favorite: input.favorite,
    sleepTimerLabel: features.sleepTimer
      ? sleepTimerLabel(sleepTimer, "track", t)
      : null,
    sleepTimerSpoken: features.sleepTimer
      ? sleepTimerSpoken(sleepTimer, "track", t)
      : null,
    rate: snapshot.rate,
    skips: { back: settings.rewindSkipTime, forward: settings.forwardSkipTime },
    ...(screen.technicalOpen
      ? {
          technicalLines: audioTechnicalLines(
            media?.url.startsWith("file://")
              ? {
                  mediaSource: storedTrackSource(
                    item,
                    input.trackOptions.storedSize,
                  ),
                  isTranscoding: false,
                }
              : media,
            t,
          ),
        }
      : {}),
    menu: [
      ...trackOptionLines(input.trackOptions, t),
      ...(features.sleepTimer ? sleepTimerLines(sleepTimer, "track", t) : []),
    ],
    list: trackList(input),
  };
};

/** Read off the books' player: the session may not have the book yet, and its file is not the chapter. */
const bookShown = (
  shown: AudioPlayerBookInput,
  input: AudioPlayerConfigInput,
): Shown => {
  const { book, player, place } = shown;
  const { chapters, rate, sleepTimer, partMedia } = player;
  const { snapshot, screen, api, settings, t } = input;
  const { chapterIndex } = place;
  const bar = chapterBar(
    chapters,
    chapterIndex,
    place.position,
    place.duration,
  );
  const hasChapters = chapters.length > 1;
  const chapter = hasChapters ? chapters[chapterIndex] : undefined;
  return {
    kind: "book",
    metadata: {
      // The chapter's own, since the bar is: native then lets go of a bar dragged to the end of the last one. Read by
      // the screen alone, never a server's id.
      itemId: `${book.id}#${chapterIndex}`,
      title: book.title,
      subtitle: authorLine(book) ?? undefined,
      ...audioPlayerCover(api, book),
    },
    playing: player.isPlaying,
    loading: player.isLoading || (player.isBuffering && player.isPlaying),
    positionSec: bar.positionSec,
    durationSec: bar.durationSec,
    capabilities: audioPlayerCapabilities("book", snapshot.features, {
      canGoNext: chapterIndex < chapters.length - 1,
      hasChapters,
    }),
    shuffled: false,
    repeat: "off",
    favorite: false,
    sleepTimerLabel: sleepTimer
      ? sleepTimerLabel(sleepTimer, "chapter", t)
      : null,
    sleepTimerSpoken: sleepTimer
      ? sleepTimerSpoken(sleepTimer, "chapter", t)
      : null,
    rate,
    skips: {
      back:
        settings.audiobookSkipBackSeconds ??
        DEFAULT_AUDIOBOOK_SKIP_BACK_SECONDS,
      forward:
        settings.audiobookSkipForwardSeconds ??
        DEFAULT_AUDIOBOOK_SKIP_FORWARD_SECONDS,
    },
    strings: bookListStrings(t),
    ...(screen.technicalOpen
      ? {
          technicalLines: audioTechnicalLines(
            {
              mediaSource:
                partMedia?.mediaSource ??
                // A file on the device: what the book's page read of it.
                book.parts[player.partIndex]?.MediaSources?.[0] ??
                null,
              isTranscoding: partMedia?.method === PlayMethod.Transcode,
            },
            t,
          ),
        }
      : {}),
    menu: [
      ...(sleepTimer ? sleepTimerLines(sleepTimer, "chapter", t) : []),
      ...speedLines(rate, player.rateRange ?? null, t),
    ],
    list: bookList(shown, input),
    book: {
      chapterTitle: chapter ? chapterName(chapter, chapterIndex, t) : null,
      chapterCount: chapter
        ? t("audiobooks.chapter_of", {
            current: chapterIndex + 1,
            total: chapters.length,
          })
        : null,
      note: bookNote({
        bookPositionSec: place.position,
        bookDurationSec: place.duration,
        rate,
        finished: player.isFinished,
        t,
      }),
      speedLabel: formatRate(rate),
      speedOn: rate !== 1,
      bookmarked: shown.bookmarked,
    },
  };
};

/** All the audio screen shows, the book or the session's track; null when there is neither. */
export const buildAudioPlayerConfig = (
  input: AudioPlayerConfigInput,
): AudioPlayerPresentConfig | null => {
  const { snapshot, tvName, reconnecting, tint, api, settings, t } = input;
  const shown = input.book ? bookShown(input.book, input) : trackShown(input);
  if (!shown) return null;
  const { skips, strings, ...content } = shown;
  const onTv = snapshot.output === "cast";
  const imageHeaders = getJellyfinHeaders(api.basePath);
  return {
    ...content,
    outputName: onTv ? tvName : null,
    reconnecting: onTv && reconnecting,
    tint,
    ui: {
      seekForwardSec: skips.forward,
      seekBackwardSec: skips.back,
      hapticsEnabled: !settings.disableHapticFeedback,
      strings: {
        ...buildNativePlayerStrings(t),
        ...audioPlayerStrings(t, skips),
        ...strings,
      },
      outputPickerStrings: buildOutputPickerStrings(t),
    },
    ...screenStand(input.place, input.closesToPanel),
    // None at all when the user has none: native would send an empty set with every image.
    ...(hasHeaders(imageHeaders) ? { imageHeaders } : {}),
  };
};
