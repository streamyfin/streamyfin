import { useAtomValue } from "jotai";
import { useCallback, useMemo, useSyncExternalStore } from "react";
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
  isPlaying: boolean;
  isLoading: boolean;
  skipBackSeconds: number;
  togglePlayPause: () => void;
  pressSecond: () => void;
  stop: () => void;
  open: () => void;
}

const subscribeSession = (listener: () => void) =>
  audioSession.subscribe(listener);
const getSession = () => audioSession.getSnapshot();

/**
 * What the mini player shows and does, null when nothing is loaded. Each tab
 * mounts a bar of its own, so what they share lives here, not in one of them.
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
  const source = miniPlayerSource({
    hasBook: book !== null,
    hasTrack: track !== null,
    audio: { output, live },
  });

  const imageUrl = useMemo(
    () =>
      book
        ? audiobookCoverUrl(api, book, 120)
        : getItemImageUrl(api, track, "album", {
            width: MINI_PLAYER_ARTWORK_SIZE,
            height: MINI_PLAYER_ARTWORK_SIZE,
          }),
    [api, book, track],
  );

  const isBook = book !== null;
  const open = useCallback(() => {
    router.push(isBook ? "/(auth)/audiobook-player" : "/(auth)/now-playing");
  }, [router, isBook]);

  if (!source) return null;

  const shared = {
    ...source,
    tvName: source.onTv ? tvName : null,
    imageUrl: imageUrl ?? null,
    skipBackSeconds:
      settings?.audiobookSkipBackSeconds ?? DEFAULT_AUDIOBOOK_SKIP_BACK_SECONDS,
    open,
  };

  if (book) {
    const chapter = chapters[chapterIndex];
    return {
      ...shared,
      title: book.title,
      line:
        chapter && chapters.length > 1
          ? chapterDisplayTitle(chapter, chapterIndex, (number) =>
              t("chapters.chapter_number", { number }),
            )
          : authorLine(book),
      isPlaying: audiobook.isPlaying,
      isLoading: audiobook.isLoading,
      togglePlayPause: audiobook.togglePlayPause,
      pressSecond: audiobook.skipBackward,
      stop: audiobook.stop,
    };
  }
  return {
    ...shared,
    title: track?.Name ?? "",
    line: track?.Artists?.join(", ") || track?.AlbumArtist || null,
    isPlaying: music.isPlaying,
    isLoading: music.isLoading,
    togglePlayPause: music.togglePlayPause,
    pressSecond: music.next,
    stop: music.stop,
  };
};
