import { useAtomValue } from "jotai";
import { useMemo, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { DEFAULT_AUDIOBOOK_SKIP_BACK_SECONDS } from "@/constants/Audiobooks";
import { MINI_PLAYER_ARTWORK_SIZE } from "@/constants/MiniPlayer";
import useRouter from "@/hooks/useAppRouter";
import { useRemoteTarget } from "@/modules/mpv-player/src/cast";
import {
  useAudiobookPlayer,
  useAudiobookProgress,
} from "@/providers/AudiobookPlayerProvider";
import { apiAtom } from "@/providers/JellyfinProvider";
import { useMusicPlayer } from "@/providers/MusicPlayerProvider";
import { audioSession } from "@/services/audio/AudioSession";
import { useSettings } from "@/utils/atoms/settings";
import { authorLine, chapterDisplayTitle } from "@/utils/audiobooks/books";
import { audiobookCoverUrl } from "@/utils/audiobooks/images";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import {
  type MiniPlayerSource,
  miniPlayerSource,
} from "@/utils/miniPlayer/miniPlayerSource";

export interface MiniPlayerView extends MiniPlayerSource {
  title: string;
  /** The artist, the chapter or the author. */
  line: string | null;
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

/**
 * What the mini player shows and does, null when nothing is loaded. Each tab
 * mounts a bar of its own, so what they share lives here, not in one of them.
 * The view stays the same object while the position alone moves.
 */
export const useMiniPlayerSource = (): MiniPlayerView | null => {
  const api = useAtomValue(apiAtom);
  const router = useRouter();
  const { t } = useTranslation();
  const { settings } = useSettings();
  const music = useMusicPlayer();
  const audiobook = useAudiobookPlayer();
  const { chapterIndex } = useAudiobookProgress();
  const { output, live } = useSyncExternalStore(subscribeSession, getSession);
  const tvName = useRemoteTarget().target?.name ?? null;

  const { book, chapters } = audiobook;
  const track = book ? null : music.currentTrack;
  const { isPlaying, isLoading } = book ? audiobook : music;
  const skipBackSeconds =
    settings?.audiobookSkipBackSeconds ?? DEFAULT_AUDIOBOOK_SKIP_BACK_SECONDS;

  // The players' functions change with the position, each second: read at the
  // press, they leave the view alone.
  const controls = useRef({ router, music, audiobook });
  controls.current = { router, music, audiobook };

  return useMemo(() => {
    const source = miniPlayerSource({
      hasBook: book !== null,
      hasTrack: track !== null,
      audio: { output, live },
    });
    if (!source) return null;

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
      skipBackSeconds,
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
        togglePlayPause: () =>
          void controls.current.audiobook.togglePlayPause(),
        pressSecond: () => void controls.current.audiobook.skipBackward(),
        stop: () => void controls.current.audiobook.stop(),
        open: () => controls.current.router.push("/(auth)/audiobook-player"),
      };
    }
    return {
      ...shared,
      title: track?.Name ?? "",
      line: track?.Artists?.join(", ") || track?.AlbumArtist || null,
      togglePlayPause: () => controls.current.music.togglePlayPause(),
      pressSecond: () => controls.current.music.next(),
      stop: () => controls.current.music.stop(),
      open: () => controls.current.router.push("/(auth)/now-playing"),
    };
  }, [
    api,
    book,
    chapters,
    chapterIndex,
    track,
    output,
    live,
    tvName,
    isPlaying,
    isLoading,
    skipBackSeconds,
    t,
  ]);
};
