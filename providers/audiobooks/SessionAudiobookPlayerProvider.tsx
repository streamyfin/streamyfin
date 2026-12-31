import { PlayMethod } from "@jellyfin/sdk/lib/generated-client/models";
import { getUserDataApi } from "@jellyfin/sdk/lib/utils/api";
import { useQueryClient } from "@tanstack/react-query";
import i18next from "i18next";
import { useAtomValue } from "jotai";
import type React from "react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner-native";
import { DEFAULT_AUDIOBOOK_PLAYBACK_RATE } from "@/constants/Audiobooks";
import { useNetworkStatus } from "@/providers/NetworkStatusProvider";
import { useWebSocketContext } from "@/providers/WebSocketProvider";
import { audioSession, isPlayingOf } from "@/services/audio/AudioSession";
import { bookContent, setBooksOffline } from "@/services/audio/bookContent";
import { accountKeyFor } from "@/utils/accountKey";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { useSettings } from "@/utils/atoms/settings";
import type { Audiobook } from "@/utils/audiobooks/books";
import type { SleepTimer } from "@/utils/audiobooks/sleepTimer";
import { getBookmarks } from "@/utils/audiobooks/storage";
import { sendPendingBookSaves } from "@/utils/audiobooks/sync";
import { logAndCaptureError } from "@/utils/log";
import {
  AudiobookPlayerContext,
  type AudiobookPlayerContextType,
  AudiobookProgressContext,
  type PartMedia,
  type PlayBookOptions,
} from "./AudiobookPlayerContext";

/**
 * The book context on the app's one audio session, behind the development
 * gate: the screens read what they read today, `bookContent` does the work
 * outside React, so the lock screen and a swiped app follow the same rules.
 */

const subscribeSnapshot = (listener: () => void) =>
  audioSession.subscribe(listener);
const getSnapshot = () => audioSession.getSnapshot();
const subscribePosition = (listener: () => void) =>
  audioSession.subscribePosition(listener);
const getPosition = () => audioSession.getPosition();
const getBookState = () => bookContent.getState();

export const SessionAudiobookPlayerProvider: React.FC<{
  children: React.ReactNode;
}> = ({ children }) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const { settings, updateSettings } = useSettings();
  // useSettings gives a new update at each render: read at the call, it keeps
  // the context the same while the book plays.
  const updateSettingsRef = useRef(updateSettings);
  updateSettingsRef.current = updateSettings;
  const queryClient = useQueryClient();
  const { isConnected, serverConnected } = useNetworkStatus();
  const { subscribe } = useWebSocketContext();
  const isOffline = !isConnected || serverConnected === false;
  const snapshot = useSyncExternalStore(subscribeSnapshot, getSnapshot);
  // Read for its updates: the place in the book follows the session's.
  useSyncExternalStore(subscribePosition, getPosition);
  const book = useSyncExternalStore(bookContent.subscribe, getBookState);

  useEffect(() => setBooksOffline(isOffline), [isOffline]);
  // Never detached: the book plays on, and keeps its rules, once the screens are gone.
  useEffect(() => bookContent.keepAttached(), []);
  useEffect(
    () => subscribe("Playstate", bookContent.handleServerCommand),
    [subscribe],
  );

  const isBook = snapshot.kind === "book";
  const current = isBook ? snapshot.entries[snapshot.index] : undefined;
  const media = current ? snapshot.media[current.key] : undefined;
  // Kept while the part's media is the same: the position's updates redraw
  // this provider each second, not the screens reading it.
  const partMedia = useMemo<PartMedia | null>(
    () =>
      media
        ? {
            mediaSource: media.mediaSource,
            method: media.isTranscoding
              ? PlayMethod.Transcode
              : PlayMethod.DirectPlay,
          }
        : null,
    [media],
  );
  const ownRate =
    settings?.audiobookPlaybackRate ?? DEFAULT_AUDIOBOOK_PLAYBACK_RATE;
  // On a TV the book plays at the TV's speed (the book's within its range, or
  // one set there): shown as it plays. The book's own stays in the settings,
  // for the phone.
  const rate = isBook && snapshot.output !== "phone" ? snapshot.rate : ownRate;

  const invalidateBooks = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["audiobooks"] });
  }, [queryClient]);

  // Kept for the account: a sleep timer changes the player each second, and the
  // open list would read the storage again each time.
  const readBookmarks = useCallback(
    (bookId: string) => getBookmarks(accountKeyFor(user), bookId),
    [user],
  );

  /** Tells the server, part by part: dated in part order, the part dated last is where other devices resume. */
  const markOnServer = useCallback(
    async (target: Audiobook, played: boolean) => {
      if (!api || !user?.Id) return;
      try {
        const markedAt = Date.now();
        for (const [index, part] of target.parts.entries()) {
          if (!part.Id) continue;
          if (played) {
            await getUserDataApi(api).markPlayedItem({
              itemId: part.Id,
              userId: user.Id,
              datePlayed: new Date(markedAt + index).toISOString(),
            });
          } else {
            await getUserDataApi(api).markUnplayedItem({
              itemId: part.Id,
              userId: user.Id,
            });
          }
        }
      } catch (error) {
        // The device keeps what it marked; the server catches up with a play.
        logAndCaptureError(
          played
            ? "Marking an audiobook finished failed"
            : "Marking an audiobook unfinished failed",
          error,
        );
      }
      invalidateBooks();
    },
    [api, user?.Id, invalidateBooks],
  );

  // Positions saved while offline go to the server once it is reachable.
  const account = accountKeyFor(user);
  // Another account: the previous one's book goes, this one's comes back.
  useEffect(() => {
    if (account) bookContent.followAccount();
  }, [account]);

  // The part that played, until another one loads: cut by the network, it is not a part that is not downloaded.
  // The engine opens it again by itself before it fails, which is no other load.
  const playedKey = useRef<string | null>(null);
  const currentKey = snapshot.entries[snapshot.index]?.key ?? null;
  useEffect(() => {
    if (snapshot.state === "playing") playedKey.current = currentKey;
    // None at all is the session stopped by the failure.
    else if (currentKey && currentKey !== playedKey.current)
      playedKey.current = null;
  }, [currentKey, snapshot.state]);
  // A book that cannot load says so, as the old player did.
  // biome-ignore lint/correctness/useExhaustiveDependencies(isOffline): said once per error, not again when the network changes
  useEffect(() => {
    if (!book.error) return;
    toast.error(
      i18next.t(
        isOffline && playedKey.current === null
          ? "audiobooks.not_downloaded"
          : "audiobooks.failed_to_load",
      ),
    );
  }, [book.error]);
  useEffect(() => {
    if (isOffline || !api || !account) return;
    void sendPendingBookSaves(api, account).then((sent) => {
      if (sent) invalidateBooks();
    });
  }, [isOffline, api, account, invalidateBooks]);

  const value = useMemo<AudiobookPlayerContextType>(
    () => ({
      book: book.book,
      chapters: book.chapters,
      partIndex: isBook ? snapshot.index : 0,
      isPlaying: isBook && isPlayingOf(snapshot),
      isLoading: isBook && snapshot.loadingKey !== null,
      isBuffering: isBook && snapshot.state === "buffering",
      isLive: isBook && snapshot.live,
      isFinished: book.isFinished,
      queue: book.queue,
      rate,
      rateRange: snapshot.features.rate,
      sleepTimer: snapshot.features.sleepTimer ? book.sleepTimer : null,
      progressRevision: book.progressRevision,
      bookmarksRevision: book.bookmarksRevision,
      partMedia,
      playBook: (target: Audiobook, options?: PlayBookOptions) =>
        bookContent.resumeBook(target, options),
      play: bookContent.play,
      pause: bookContent.pause,
      togglePlayPause: bookContent.toggle,
      seekTo: bookContent.seekBook,
      skipBy: bookContent.skipBook,
      skipBackward: () =>
        bookContent.skipBook(-(settings?.audiobookSkipBackSeconds ?? 0)),
      skipForward: () =>
        bookContent.skipBook(settings?.audiobookSkipForwardSeconds ?? 0),
      nextChapter: bookContent.nextChapter,
      previousChapter: bookContent.previousChapter,
      jumpToChapter: bookContent.jumpToChapter,
      setRate: async (next: number) => {
        updateSettingsRef.current({ audiobookPlaybackRate: next });
        await bookContent.setBookRate(next);
      },
      setSleepTimer: (timer: SleepTimer) => {
        void bookContent.setBookSleepTimer(timer);
      },
      stop: bookContent.stop,
      addToQueue: bookContent.addToQueue,
      playNext: bookContent.playNext,
      removeFromQueue: bookContent.removeFromQueue,
      moveInQueue: bookContent.moveInQueue,
      clearQueue: bookContent.clearQueue,
      playFromQueue: bookContent.playFromQueue,
      markFinished: async (target: Audiobook) => {
        await bookContent.markFinishedHere(target);
        await markOnServer(target, true);
      },
      markUnfinished: async (target: Audiobook) => {
        await bookContent.markUnfinishedHere(target);
        await markOnServer(target, false);
      },
      addBookmark: bookContent.addBookmarkHere,
      removeBookmark: bookContent.removeBookmark,
      getBookmarks: readBookmarks,
    }),
    [
      book,
      isBook,
      snapshot,
      rate,
      partMedia,
      settings?.audiobookSkipBackSeconds,
      settings?.audiobookSkipForwardSeconds,
      markOnServer,
      readBookmarks,
    ],
  );

  const { position, duration, chapterIndex } = bookContent.bookPosition();
  const progress = useMemo(
    () => ({ position, duration, chapterIndex }),
    [position, duration, chapterIndex],
  );

  return (
    <AudiobookPlayerContext.Provider value={value}>
      <AudiobookProgressContext.Provider value={progress}>
        {children}
      </AudiobookProgressContext.Provider>
    </AudiobookPlayerContext.Provider>
  );
};
