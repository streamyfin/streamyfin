import type { TFunction } from "i18next";
import { useAtomValue, useStore } from "jotai";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { AUDIO_PLAYER_BOOKMARK_SHOWN_MS } from "@/constants/AudioPlayer";
import useRouter from "@/hooks/useAppRouter";
import { useAudioPlayerPlaylists } from "@/hooks/useAudioPlayerPlaylists";
import { useFavorite } from "@/hooks/useFavorite";
import { useMiniPlayerTint } from "@/hooks/useMiniPlayerTint";
import { useSleepCountdown } from "@/hooks/useSleepCountdown";
import {
  addAudioPlayerListener,
  updateAudioPlayerPosition,
} from "@/modules/mpv-player/src/AudioPlayerPresentation";
import type {
  AudioPlayerAction,
  AudioPlayerPress,
} from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import {
  useRemotePlayback,
  useRemoteTarget,
} from "@/modules/mpv-player/src/cast";
import { audioStorageEvents, deleteTrack } from "@/providers/AudioStorage";
import {
  type AudiobookProgressState,
  initialProgress,
  useAudiobookPlayer,
} from "@/providers/audiobooks/AudiobookPlayerContext";
import { audioSession, isPlayingOf } from "@/services/audio/AudioSession";
import { bookContent } from "@/services/audio/bookContent";
import { musicContent } from "@/services/audio/musicContent";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import {
  audioPanelUpAtom,
  playerPanelExpandedAtom,
  playerPanelFitsAtom,
  playerScreenClosedAtom,
} from "@/utils/atoms/playerPanel";
import { useSettings } from "@/utils/atoms/settings";
import type { AudiobookBookmark } from "@/utils/audiobooks/storage";
import { PLAYLISTS_LIST_ID } from "@/utils/audioPlayer/audioPlayerList";
import {
  audioMenuCommand,
  type TrackOption,
  type TrackOptionState,
} from "@/utils/audioPlayer/audioPlayerMenu";
import { createAudioPlayerScreen } from "@/utils/audioPlayer/audioPlayerScreen";
import {
  type AudioPlayerScreenState,
  audioPlayerArtwork,
  audioPlayerCover,
  buildAudioPlayerConfig,
  LIST_CLOSED,
  NOTHING_OPEN,
  nextRepeat,
} from "@/utils/audioPlayer/buildAudioPlayerConfig";
import { bookNote, chapterBar } from "@/utils/audioPlayer/chapterBar";
import { runOnBook } from "@/utils/audioPlayer/runOnBook";
import { logAndCaptureError } from "@/utils/log";
import {
  downloadTrackPermanently,
  trackAlbumId,
  trackArtistId,
  trackOptionState,
} from "@/utils/music/trackDownloads";
import { playerScreenPlace } from "@/utils/player/playerPanel";

const subscribeSession = (listener: () => void) =>
  audioSession.subscribe(listener);
const getSession = () => audioSession.getSnapshot();

const NO_BOOKMARKS: AudiobookBookmark[] = [];
/** A book has no track to offer anything about. */
const NO_TRACK_OPTIONS: TrackOptionState = {
  download: "none",
  cached: false,
  hasAlbum: false,
  hasArtist: false,
};

/** The entry of a queue row, by its key; undefined for another list, or a row that left the queue. */
const queueIndexOf = (list: string, id: string): number | undefined => {
  if (list !== "queue") return undefined;
  const index = audioSession
    .getSnapshot()
    .entries.findIndex(({ key }) => key === id);
  return index < 0 ? undefined : index;
};

type Books = ReturnType<typeof useAudiobookPlayer>;

const barOf = (
  { chapters }: Books,
  { chapterIndex, position, duration }: AudiobookProgressState,
) => chapterBar(chapters, chapterIndex, position, duration);

const noteOf = (
  { rate, isFinished }: Books,
  { position, duration }: AudiobookProgressState,
  t: TFunction,
) =>
  bookNote({
    bookPositionSec: position,
    bookDurationSec: duration,
    rate,
    finished: isFinished,
    t,
  });

/** What a press on music asks of the session; what the screen or the app answers itself is the controller's. */
const runOnSession = (action: AudioPlayerAction): void | Promise<void> => {
  const { features, shuffled, repeat } = audioSession.getSnapshot();
  switch (action.type) {
    case "play":
      return musicContent.play();
    case "pause":
      return audioSession.pause();
    case "next":
      return musicContent.next();
    case "previous":
      return musicContent.previous();
    case "seek":
      return audioSession.seekTo(action.positionSec);
    case "shuffle":
      if (features.queueEdit) musicContent.setShuffled(!shuffled);
      return;
    case "repeat":
      return musicContent.setRepeat(nextRepeat(repeat));
    case "menu": {
      const command = audioMenuCommand(action.id);
      // A speed is a book's, a track's option the controller's.
      if (command?.kind === "sleepTimer")
        return musicContent.setSleepTimer(command.timer);
      return;
    }
    case "listPlay": {
      const index = queueIndexOf(action.list, action.id);
      if (index !== undefined) return musicContent.jumpToIndex(index);
      return;
    }
    case "listMove":
      if (action.list === "queue" && features.queueEdit)
        audioSession.move(action.from, action.to);
      return;
    case "listRemove": {
      const index = queueIndexOf(action.list, action.id);
      if (index !== undefined && features.queueEdit)
        audioSession.removeAt(index);
      return;
    }
    // The controller's own.
    case "favorite":
    case "listOpen":
    case "listClose":
    case "listSubmit":
      return;
    // A book's, which `runOnBook` answers.
    case "skip":
    case "rate":
    case "bookmark":
      return;
    default:
      action satisfies never;
  }
};

/**
 * Drives the native audio screen: presents it when `audioPlayerOpenAtom` asks
 * for it, keeps it on the book or on what the audio session holds, and turns
 * each press into a command of the books' player or of the session. The screen
 * plays nothing and decides nothing. Closing it stops nothing. Mounted once, at
 * the root under the books' player, off TV; renders nothing.
 */
export function AudioPlayerController() {
  const store = useStore();
  const api = useAtomValue(apiAtom);
  const open = useAtomValue(audioPlayerOpenAtom);
  const { settings } = useSettings();
  const { t } = useTranslation();
  const { target, reconnecting: sessionReconnecting } = useRemoteTarget();
  // A Play On device has no session to lose: it is out of reach, or hangs, in what it is known to play.
  const reconnecting = useRemotePlayback().reconnecting || sessionReconnecting;
  // Not `useMusicPlayer`: it changes with the position, each second.
  const snapshot = useSyncExternalStore(subscribeSession, getSession);
  // Its place is not in it: that one changes each second too, and is read from `bookContent`.
  const books = useAudiobookPlayer();
  const { book } = books;
  // A book goes before what the session keeps, as in the mini player.
  const item =
    !book && snapshot.kind === "music"
      ? snapshot.entries[snapshot.index]?.item
      : undefined;
  const { isFavorite = false, toggleFavorite } = useFavorite(
    item ?? { Id: "" },
    { shares: false },
  );
  const sleepTimer = useSleepCountdown(
    musicContent.sleepTimerOf(snapshot),
    isPlayingOf(snapshot),
    musicContent.sleepGeneration(),
    musicContent.elapsedSleepMs,
  );
  // Read while the screen is up only: the artwork is larger than the bar's.
  const artwork = useMemo(() => {
    if (!open || !api) return null;
    if (book) return audioPlayerCover(api, book);
    return item ? audioPlayerArtwork(api, item) : null;
  }, [open, api, book, item]);
  const tint = useMiniPlayerTint(
    artwork?.artworkUri ?? null,
    artwork?.artworkHeaders,
    null,
  );
  const [screenState, setScreenState] = useState(NOTHING_OPEN);
  // Two presses can come before a render: the second reads what the first left.
  const latestState = useRef(NOTHING_OPEN);
  const [state] = useState(() => ({
    get: () => latestState.current,
    // Sent again even when nothing changed: native waits for the answer.
    change: (patch: Partial<AudioPlayerScreenState>) => {
      latestState.current = { ...latestState.current, ...patch };
      setScreenState(latestState.current);
    },
  }));
  // A book's panes are not a track's: the one left open goes, or it would come back with its kind.
  const kind = book ? "book" : item ? "music" : null;
  const shownKind = useRef(kind);
  useEffect(() => {
    if (!kind || kind === shownKind.current) return;
    shownKind.current = kind;
    if (state.get().list) state.change(LIST_CLOSED);
  }, [kind, state]);
  const { playlists, playlistsStatus, ...playlistActions } =
    useAudioPlayerPlaylists(state, screenState.list?.id === PLAYLISTS_LIST_ID);
  const [screen] = useState(() =>
    createAudioPlayerScreen(() => store.set(audioPlayerOpenAtom, false)),
  );
  const tvName = target?.name ?? null;
  // Decided as it opens, and kept: a rotation moves nothing.
  const openedIn = useMemo(
    () =>
      playerScreenPlace({
        fits: open && store.get(playerPanelFitsAtom),
        expanded: false,
      }),
    [open, store],
  );
  const expanded = useAtomValue(playerPanelExpandedAtom);
  const screenPlace = expanded ? "fullScreen" : openedIn;

  // Counts what changed in the phone's storage of the track shown.
  const [storageVersion, setStorageVersion] = useState(0);
  const itemId = item?.Id;
  useEffect(() => {
    if (!open) return;
    const reread = (event: { itemId: string }) => {
      if (event.itemId === itemId) setStorageVersion((version) => version + 1);
    };
    audioStorageEvents.on("complete", reread);
    audioStorageEvents.on("error", reread);
    return () => {
      audioStorageEvents.off("complete", reread);
      audioStorageEvents.off("error", reread);
    };
  }, [open, itemId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies(storageVersion): a new storageVersion reads the phone's storage again
  const trackOptions = useMemo(
    () => (open && item ? trackOptionState(item) : null),
    [open, item, storageVersion],
  );

  // Counts the places of the book that change more than the bar.
  const [placeVersion, setPlaceVersion] = useState(0);
  const bookmarksOpen = screenState.list?.id === "bookmarks";
  const { bookmarksRevision, getBookmarks } = books;
  // biome-ignore lint/correctness/useExhaustiveDependencies(bookmarksRevision): a new bookmarksRevision reads the saved bookmarks again
  const bookmarks = useMemo(
    () => (book && bookmarksOpen ? getBookmarks(book.id) : NO_BOOKMARKS),
    [book, bookmarksOpen, bookmarksRevision, getBookmarks],
  );
  /** The book a bookmark was just added to. */
  const [bookmarkedIn, setBookmarkedIn] = useState<string | null>(null);
  const bookmarkTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const bookId = book?.id;
  const bookmarked = bookmarkedIn !== null && bookmarkedIn === bookId;
  // biome-ignore lint/correctness/useExhaustiveDependencies(bookId): clears when the screen opens or closes, or the book changes
  // biome-ignore lint/correctness/useExhaustiveDependencies(open): clears when the screen opens or closes, or the book changes
  useEffect(
    () => () => {
      clearTimeout(bookmarkTimer.current);
      setBookmarkedIn(null);
    },
    [open, bookId],
  );

  // A timer's countdown is a new object at each render. A book's is in its player.
  const timerKey = book ? null : JSON.stringify(sleepTimer);
  // The books' player changes for their lists too: with none on screen, it is not read.
  const bookPlayer = book ? books : null;
  /** The book's place in the config below, which the next ones are compared to. */
  const sentPlace = useRef(initialProgress);
  // biome-ignore lint/correctness/useExhaustiveDependencies(sleepTimer): a new object at each render, timerKey stands for it
  // biome-ignore lint/correctness/useExhaustiveDependencies(timerKey): stands for sleepTimer
  // biome-ignore lint/correctness/useExhaustiveDependencies(placeVersion): a new placeVersion reads the book's place again
  const { config, place } = useMemo(() => {
    const place = bookPlayer ? bookContent.bookPosition() : initialProgress;
    const config =
      open && api && (bookPlayer || trackOptions)
        ? buildAudioPlayerConfig({
            snapshot,
            positionSec: audioSession.getPosition(),
            favorite: isFavorite,
            sleepTimer,
            tint,
            tvName,
            reconnecting,
            place: screenPlace,
            closesToPanel: expanded,
            screen: screenState,
            trackOptions: trackOptions ?? NO_TRACK_OPTIONS,
            playlists,
            playlistsStatus,
            book: bookPlayer?.book
              ? {
                  book: bookPlayer.book,
                  player: bookPlayer,
                  place,
                  bookmarks,
                  bookmarked,
                }
              : null,
            api,
            settings,
            t,
          })
        : null;
    return { config, place };
  }, [
    open,
    api,
    snapshot,
    isFavorite,
    timerKey,
    tint,
    tvName,
    reconnecting,
    screenPlace,
    expanded,
    screenState,
    trackOptions,
    playlists,
    playlistsStatus,
    bookPlayer,
    placeVersion,
    bookmarks,
    bookmarked,
    settings,
    t,
  ]);

  useEffect(() => {
    // Nothing to show: left wanted, the screen would come up by itself at the
    // next play. A session that changed since this render gets another one.
    if (open && !config && snapshot === audioSession.getSnapshot())
      store.set(audioPlayerOpenAtom, false);
    sentPlace.current = place;
    store.set(audioPanelUpAtom, config !== null && screenPlace === "panel");
    screen.show(config);
  }, [open, config, place, screenPlace, snapshot, screen, store]);

  const router = useRouter();
  // Read at the press: set at the commit, so an event before the passive effects reads it.
  const latest = useRef({ toggleFavorite, router, playlistActions, books, t });
  useLayoutEffect(() => {
    latest.current = { toggleFavorite, router, playlistActions, books, t };
  });

  // Straight to native: a state would render this each second.
  useEffect(() => {
    if (!open) return;
    return audioSession.subscribePosition((seconds) => {
      const { books } = latest.current;
      if (books.book) {
        const place = bookContent.bookPosition();
        const bar = barOf(books, place);
        void updateAudioPlayerPosition(bar.positionSec, bar.durationSec);
        // Its chapter and its note are not the bar's: they need the whole screen sent again.
        const sent = sentPlace.current;
        if (
          place.chapterIndex !== sent.chapterIndex ||
          noteOf(books, place, latest.current.t) !==
            noteOf(books, sent, latest.current.t)
        )
          setPlaceVersion((version) => version + 1);
        return;
      }
      void updateAudioPlayerPosition(
        seconds,
        audioSession.getSnapshot().durationSeconds,
      );
    });
  }, [open]);

  useEffect(() => {
    const runTrackOption = async (option: TrackOption) => {
      const { entries, index, features } = audioSession.getSnapshot();
      const item = entries[index]?.item;
      if (!item?.Id) return;
      // Out of the player: it closes, unless the page stands beside it, and the app goes there.
      const leaveFor = (
        href: Parameters<typeof latest.current.router.push>[0],
      ) => {
        if (!store.get(audioPanelUpAtom)) store.set(audioPlayerOpenAtom, false);
        latest.current.router.push(href);
      };
      switch (option) {
        case "playNext":
          // The TV adds at the end whatever it is sent: so does the queue shown.
          if (features.queueEdit) audioSession.insertNext([item]);
          else audioSession.append([item]);
          return;
        case "addToQueue":
          audioSession.append([item]);
          return;
        case "addToPlaylist":
          latest.current.playlistActions.openFor(item);
          return;
        case "download": {
          const api = store.get(apiAtom);
          const userId = store.get(userAtom)?.Id;
          if (!api || !userId) return;
          await downloadTrackPermanently(api, userId, item.Id);
          setStorageVersion((version) => version + 1);
          return;
        }
        case "delete":
          await deleteTrack(item.Id);
          setStorageVersion((version) => version + 1);
          return;
        case "album": {
          const albumId = trackAlbumId(item);
          if (albumId)
            leaveFor({
              pathname: "/music/album/[albumId]",
              params: { albumId },
            });
          return;
        }
        case "artist": {
          const artistId = trackArtistId(item);
          if (artistId)
            leaveFor({
              pathname: "/music/artist/[artistId]",
              params: { artistId },
            });
          return;
        }
        default:
          option satisfies never;
      }
    };
    const showBookmarked = (bookId: string) => {
      clearTimeout(bookmarkTimer.current);
      setBookmarkedIn(bookId);
      bookmarkTimer.current = setTimeout(
        () => setBookmarkedIn(null),
        AUDIO_PLAYER_BOOKMARK_SHOWN_MS,
      );
    };
    const run = (action: AudioPlayerPress): void | Promise<void> => {
      switch (action.type) {
        case "listOpen":
          // Out of the name field, back to the playlists.
          if (action.list === PLAYLISTS_LIST_ID && state.get().playlistTrack)
            return state.change({ playlistName: null });
          return state.change({
            ...LIST_CLOSED,
            list: { id: action.list, around: action.around ?? null },
          });
        case "listClose":
          return state.change(LIST_CLOSED);
      }
      const { books } = latest.current;
      const { book } = books;
      if (!book) return runOnTrack(action);
      return runOnBook(action, {
        book,
        player: books,
        bar: barOf(books, sentPlace.current),
        onBookmarkAdded: () => showBookmarked(book.id),
      });
    };
    const runOnTrack = (action: AudioPlayerAction): void | Promise<void> => {
      switch (action.type) {
        case "favorite":
          return latest.current.toggleFavorite();
        case "listSubmit":
          if (action.list === PLAYLISTS_LIST_ID)
            return latest.current.playlistActions.create(action.text);
          return;
        case "listPlay":
          if (action.list === PLAYLISTS_LIST_ID)
            return latest.current.playlistActions.pick(action.id);
          return runOnSession(action);
        case "menu": {
          const command = audioMenuCommand(action.id);
          if (command?.kind === "track") return runTrackOption(command.option);
          return runOnSession(action);
        }
        default:
          return runOnSession(action);
      }
    };
    const subscriptions = [
      addAudioPlayerListener("onAudioPlayerAction", (action) => {
        Promise.resolve(run(action)).catch((error) =>
          logAndCaptureError("A press on the audio player failed", error),
        );
      }),
      addAudioPlayerListener("onTechnicalInfoRequested", () =>
        state.change({ technicalOpen: true }),
      ),
      addAudioPlayerListener("onTechnicalInfoClosed", () =>
        state.change({ technicalOpen: false }),
      ),
      addAudioPlayerListener("onPlaceRequested", ({ place }) => {
        // The window no longer fits the panel asked back: the screen closes.
        if (place === "panel" && !store.get(playerPanelFitsAtom))
          store.set(audioPlayerOpenAtom, false);
        else store.set(playerPanelExpandedAtom, place === "fullScreen");
      }),
      addAudioPlayerListener("onDismiss", ({ reason }) => {
        store.set(playerScreenClosedAtom, reason);
        state.change(NOTHING_OPEN);
        screen.dismissed();
      }),
    ];
    return () => {
      for (const subscription of subscriptions) subscription?.remove();
      // Android ends the app's screens with their activity while the audio plays on.
      screen.show(null);
      store.set(audioPlayerOpenAtom, false);
      store.set(audioPanelUpAtom, false);
    };
  }, [screen, state, store]);

  return null;
}
