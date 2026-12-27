import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useAtomValue, useStore } from "jotai";
import { useMemo, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { DEFAULT_AUDIOBOOK_SKIP_BACK_SECONDS } from "@/constants/Audiobooks";
import { MINI_PLAYER_ARTWORK_SIZE } from "@/constants/MiniPlayer";
import {
  useRemotePlayback,
  useRemoteTarget,
} from "@/modules/mpv-player/src/cast";
import {
  useAudiobookPlayer,
  useAudiobookProgress,
} from "@/providers/AudiobookPlayerProvider";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useMusicPlayer } from "@/providers/MusicPlayerProvider";
import { useNativePlayer } from "@/providers/NativePlayerProvider";
import {
  type AudioSessionSnapshot,
  audioSession,
} from "@/services/audio/AudioSession";
import { useSettings } from "@/utils/atoms/settings";
import { previousIndex } from "@/utils/audio/queue";
import { authorLine, chapterDisplayTitle } from "@/utils/audiobooks/books";
import { audiobookCoverUrl } from "@/utils/audiobooks/images";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { logAndCaptureError } from "@/utils/log";
import {
  type MiniPlayerSource,
  miniPlayerSource,
} from "@/utils/miniPlayer/miniPlayerSource";
import { openPlayerScreen } from "@/utils/player/openPlayerScreen";
import { remoteTransport } from "@/utils/remotePlayer/remoteTransport";

export interface MiniPlayerTitle {
  title: string;
  /** The artist, the chapter or the author. */
  line: string | null;
}

export interface MiniPlayerTracks {
  /** Null on the last track of a queue that does not repeat. */
  nextTitle: MiniPlayerTitle | null;
  /** Null on the first track of a queue that does not repeat. */
  previousTitle: MiniPlayerTitle | null;
  next: () => void;
  previous: () => void;
}

export interface MiniPlayerView extends MiniPlayerSource, MiniPlayerTitle {
  /** What a swipe on the title goes to, null when it goes nowhere. */
  tracks: MiniPlayerTracks | null;
  tvName: string | null;
  imageUrl: string | null;
  /** What the server's access gateway asks for, for a request made outside `ServerImage`. */
  imageHeaders?: Record<string, string>;
  isPlaying: boolean;
  isLoading: boolean;
  skipBackSeconds: number;
  togglePlayPause: () => void;
  pressSecond: () => void;
  stop: () => void;
  open: () => void;
}

/** A book's cover, in physical pixels. */
const BOOK_COVER_PIXELS = MINI_PLAYER_ARTWORK_SIZE * 3;

const subscribeSession = (listener: () => void) =>
  audioSession.subscribe(listener);
const getSession = () => audioSession.getSnapshot();

const trackTitle = (
  track: BaseItemDto | null | undefined,
): MiniPlayerTitle => ({
  title: track?.Name ?? "",
  line: track?.Artists?.join(", ") || track?.AlbumArtist || null,
});

/** The titles on each side of the one playing, as the session would go to them. */
const titlesAround = (
  queue: Pick<AudioSessionSnapshot, "entries" | "index" | "repeat">,
): Pick<MiniPlayerTracks, "nextTitle" | "previousTitle"> => {
  const { entries, index, repeat } = queue;
  // A track alone does not go to itself, even when it repeats.
  const wraps = repeat === "all" && entries.length > 1;
  const next = entries[index + 1] ?? (wraps ? entries[0] : undefined);
  const before = previousIndex(queue);
  return {
    nextTitle: next ? trackTitle(next.item) : null,
    previousTitle: before === null ? null : trackTitle(entries[before].item),
  };
};

/**
 * What the mini player shows and does, null when nothing is loaded. Each tab
 * mounts a bar of its own, so what they share lives here, not in one of them.
 * The view stays the same object while the position alone moves.
 */
export const useMiniPlayerSource = (): MiniPlayerView | null => {
  const api = useAtomValue(apiAtom);
  const { t } = useTranslation();
  const { settings } = useSettings();
  const music = useMusicPlayer();
  const audiobook = useAudiobookPlayer();
  const { chapterIndex } = useAudiobookProgress();
  const { output, live, entries, index, repeat } = useSyncExternalStore(
    subscribeSession,
    getSession,
  );
  const target = useRemoteTarget().target;
  const tvName = target?.name ?? null;
  const remote = useRemotePlayback();
  const canSeek = remote.capabilities?.seek ?? true;
  const userId = useAtomValue(userAtom)?.Id;
  const store = useStore();
  const { closePictureInPicture } = useNativePlayer();

  const { book, chapters } = audiobook;
  const track = book ? null : music.currentTrack;
  const { isPlaying, isLoading } = book ? audiobook : music;
  const bookSkipBackSeconds =
    settings?.audiobookSkipBackSeconds ?? DEFAULT_AUDIOBOOK_SKIP_BACK_SECONDS;
  // The remote player's own.
  const filmSkipBackSeconds = settings.rewindSkipTime;

  // The players' functions change with the position, each second: read at the
  // press, they leave the view alone.
  const controls = useRef({ music, audiobook });
  controls.current = { music, audiobook };
  // One screen at a time: a second press while the first opens would be refused
  // natively and reported.
  const opening = useRef(false);

  return useMemo(() => {
    const source = miniPlayerSource({
      hasBook: book !== null,
      hasTrack: track !== null,
      audio: { output, live },
      remote: {
        connected: remote.connected,
        phase: remote.phase,
        canSeek,
      },
    });
    if (!source) return null;

    const open = () => {
      if (!api || !userId || opening.current) return;
      opening.current = true;
      // A film in its picture in picture window is still the player native
      // presents: any other screen would be refused over it.
      closePictureInPicture()
        .then(() =>
          openPlayerScreen({ api, userId, store, t }, { shown: source.kind }),
        )
        .catch((error) =>
          logAndCaptureError("The player's screen failed to open", error),
        )
        .finally(() => {
          opening.current = false;
        });
    };

    if (source.kind === "remoteVideo") {
      const ask = (command: Promise<void> | undefined) =>
        command?.catch((error) =>
          logAndCaptureError("The TV refused the mini player", error),
        );
      const playing = remote.phase === "playing";
      return {
        ...source,
        title: remote.title ?? "",
        line: null,
        tracks: null,
        tvName,
        imageUrl: remote.imageUrl,
        imageHeaders: getJellyfinHeadersForUrl(remote.imageUrl, api?.basePath),
        isPlaying: playing,
        isLoading: remote.phase === "loading" || remote.phase === "between",
        skipBackSeconds: filmSkipBackSeconds,
        togglePlayPause: () => {
          const tv = remoteTransport();
          ask(playing ? tv?.pause() : tv?.play());
        },
        // Asked now: the state held here is as old as the TV's last event.
        pressSecond: () => {
          const tv = remoteTransport();
          ask(tv?.seek(Math.max(0, tv.positionSec() - filmSkipBackSeconds)));
        },
        stop: () => {},
        open,
      };
    }

    const imageUrl =
      (book
        ? audiobookCoverUrl(api, book, BOOK_COVER_PIXELS)
        : getItemImageUrl(api, track, "album", {
            width: MINI_PLAYER_ARTWORK_SIZE,
            height: MINI_PLAYER_ARTWORK_SIZE,
          })) ?? null;
    const shared = {
      ...source,
      tvName: source.onTv ? tvName : null,
      imageUrl,
      imageHeaders: getJellyfinHeadersForUrl(imageUrl, api?.basePath),
      isPlaying,
      isLoading,
      skipBackSeconds: bookSkipBackSeconds,
    };

    if (book) {
      const chapter = chapters[chapterIndex];
      return {
        ...shared,
        title: book.title,
        line:
          (chapter && chapters.length > 1
            ? chapterDisplayTitle(chapter, chapterIndex, (number) =>
                t("chapters.chapter_number", { number }),
              )
            : authorLine(book)) || null,
        tracks: null,
        togglePlayPause: () =>
          void controls.current.audiobook.togglePlayPause(),
        pressSecond: () => void controls.current.audiobook.skipBackward(),
        stop: () => void controls.current.audiobook.stop(),
        open,
      };
    }
    return {
      ...shared,
      ...trackTitle(track),
      tracks: {
        ...titlesAround({ entries, index, repeat }),
        next: () => controls.current.music.next(),
        previous: () => controls.current.music.previous(),
      },
      togglePlayPause: () => controls.current.music.togglePlayPause(),
      pressSecond: () => controls.current.music.next(),
      stop: () => controls.current.music.stop(),
      open,
    };
  }, [
    api,
    book,
    chapters,
    chapterIndex,
    track,
    output,
    live,
    entries,
    index,
    repeat,
    target,
    tvName,
    remote.connected,
    remote.phase,
    remote.title,
    remote.imageUrl,
    canSeek,
    userId,
    store,
    closePictureInPicture,
    isPlaying,
    isLoading,
    bookSkipBackSeconds,
    filmSkipBackSeconds,
    t,
  ]);
};
