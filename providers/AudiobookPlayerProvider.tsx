import type {
  MediaSourceInfo,
  PlayMethod,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getSessionApi, getUserDataApi } from "@jellyfin/sdk/lib/utils/api";
import { useQueryClient } from "@tanstack/react-query";
import i18next from "i18next";
import { useAtomValue } from "jotai";
import type React from "react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform } from "react-native";
import { toast } from "sonner-native";
import {
  AUDIOBOOK_LOAD_PLAY_SETTLED_SECONDS,
  AUDIOBOOK_LOCAL_SAVE_INTERVAL_MS,
  AUDIOBOOK_LOOKAHEAD_MAX_BYTES,
  AUDIOBOOK_PART_END_MARGIN_SECONDS,
  AUDIOBOOK_PROGRESS_EVENT_INTERVAL_SECONDS,
  AUDIOBOOK_RESUME_CHECK_MIN_PAUSE_MS,
  AUDIOBOOK_RESUME_CHECK_TIMEOUT_MS,
  AUDIOBOOK_SYNC_MAX_SENDS,
  DEFAULT_AUDIOBOOK_PLAYBACK_RATE,
  DEFAULT_AUDIOBOOK_SKIP_BACK_SECONDS,
  DEFAULT_AUDIOBOOK_SKIP_FORWARD_SECONDS,
} from "@/constants/Audiobooks";
import { PROGRESS_REPORT_INTERVAL } from "@/constants/Playback";
import {
  audioStorageEvents,
  downloadTrack,
  getLocalPath,
  initAudioStorage,
  isDownloading,
} from "@/providers/AudioStorage";
import { useNetworkStatus } from "@/providers/NetworkStatusProvider";
import {
  cancelSleepTimer,
  getPlayerPausedAt,
  getSleepTimer,
  handleAudiobookChapterPlayedOut,
  holdSleepTimer,
  onSleepTimerChange,
  onSleepTimerExpired,
  setAudiobookJumpSeconds,
  setAudiobookRemoteHandlers,
  setSleepTimer as setServiceSleepTimer,
  setSleepChapterEnd,
  setSleepTimerRate,
} from "@/services/AudiobookPlayback";
import {
  claimAudioOwner,
  getAudioOwner,
  notePendingAudioPlay,
  onAudioOwnerChange,
  releaseAudioOwner,
  resumeAudioOwner,
} from "@/services/audioOwner";
import { ensureTrackPlayerSetup } from "@/services/trackPlayerSetup";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { useSettings } from "@/utils/atoms/settings";
import {
  type Audiobook,
  type AudiobookChapter,
  authorLine,
  bookDuration,
  buildChapters,
  chapterDisplayTitle,
  chapterIndexAt,
  chapterSkipTarget,
  lacksPartDetail,
  locateBookPosition,
  partDurations,
  partOffsets,
  secondsToTicksExact,
  ticksToSecondsExact,
  toBookPosition,
} from "@/utils/audiobooks/books";
import { readBookParts, withBookDetail } from "@/utils/audiobooks/detail";
import { audiobookFileExtension } from "@/utils/audiobooks/fileExtension";
import { audiobookCoverUrl } from "@/utils/audiobooks/images";
import {
  isServerAhead,
  resolveResumePoint,
  serverResumePoint,
} from "@/utils/audiobooks/progress";
import {
  autoRewindSeconds,
  SLEEP_TIMER_OFF,
  type SleepTimer,
} from "@/utils/audiobooks/sleepTimer";
import {
  type AudiobookBookmark,
  accountKeyFor,
  addBookmark as addStoredBookmark,
  clearSession,
  getAllLocalProgress,
  getLocalProgress,
  getBookmarks as getStoredBookmarks,
  loadSession,
  removeLocalProgress,
  removeBookmark as removeStoredBookmark,
  saveSession,
  setLocalProgress,
} from "@/utils/audiobooks/storage";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { markExpectedError } from "@/utils/errors";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import { editNativeQueue } from "@/utils/music/nativeQueue";
import { audiobookTrackPlayerProfile } from "@/utils/profiles/trackplayer";
import {
  createPauseReportHold,
  onVideoSessionEnter,
} from "@/utils/videoSession";

// The native module does not exist on TV, where audiobooks are not offered.
const TrackPlayer = Platform.isTV
  ? null
  : require("react-native-track-player").default;
const TrackPlayerModule = Platform.isTV
  ? null
  : require("react-native-track-player");
const Capability = TrackPlayerModule?.Capability;
const TrackPlayerEvent = TrackPlayerModule?.Event;
const TrackPlayerState = TrackPlayerModule?.State;
const TPRepeatMode = TrackPlayerModule?.RepeatMode;
const PitchAlgorithm = TrackPlayerModule?.PitchAlgorithm;

type Track = Record<string, unknown> & { id: string; url: string };

/**
 * The audiobook player. It plays on the same native player as music
 * (react-native-track-player), which it takes over through
 * services/audioOwner.ts: starting a book stops music and the other way.
 *
 * A book's parts go into the native queue from the one playing on, so the
 * player moves from part to part by itself, gapless and with the app in the
 * background. `baseIndex` is the part at native index 0: native index i is
 * part baseIndex + i. Going back before the base reloads from there.
 *
 * Jellyfin keeps a position per file, so a book's progress is reported per
 * part. The device keeps its own copy (utils/audiobooks/storage.ts), which
 * plays offline and is sent to the server once it can be.
 */

interface AudiobookPlayerState {
  book: Audiobook | null;
  chapters: AudiobookChapter[];
  /** The part playing. */
  partIndex: number;
  isPlaying: boolean;
  /** A book is being loaded into the native player. */
  isLoading: boolean;
  /** The native player is waiting for data. */
  isBuffering: boolean;
  /**
   * The book is in the native player. A book restored after a restart is
   * only on screen until play loads it.
   */
  isLive: boolean;
  /** The loaded book is finished: played to its end, or marked. */
  isFinished: boolean;
  /** Books to play after this one, in order. */
  queue: Audiobook[];
  rate: number;
  sleepTimer: SleepTimer;
  /** Bumped when a book's saved progress changed, for lists that show it. */
  progressRevision: number;
  /** Bumped when bookmarks changed. */
  bookmarksRevision: number;
  /** How the part playing is played, once it is loaded. */
  partMedia: PartMedia | null;
}

/** How a part plays: the file as the server described it, and the method. */
export interface PartMedia {
  /** Null for a file on the device, which needs no server to describe it. */
  mediaSource: MediaSourceInfo | null;
  method: PlayMethod;
}

interface AudiobookProgressState {
  /** Seconds into the book. */
  position: number;
  /** The book's length in seconds. */
  duration: number;
  chapterIndex: number;
}

export interface PlayBookOptions {
  /** Seconds into the book; the resume point when left out. */
  position?: number;
  /** Start from the beginning even when there is a resume point. */
  fromStart?: boolean;
}

interface AudiobookPlayerContextType extends AudiobookPlayerState {
  playBook: (book: Audiobook, options?: PlayBookOptions) => Promise<void>;
  play: () => Promise<void>;
  pause: () => Promise<void>;
  togglePlayPause: () => Promise<void>;
  /** Seconds into the book. */
  seekTo: (position: number) => Promise<void>;
  skipBy: (seconds: number) => Promise<void>;
  skipBackward: () => Promise<void>;
  skipForward: () => Promise<void>;
  nextChapter: () => Promise<void>;
  previousChapter: () => Promise<void>;
  jumpToChapter: (index: number) => Promise<void>;
  setRate: (rate: number) => Promise<void>;
  setSleepTimer: (timer: SleepTimer) => void;
  stop: () => Promise<void>;

  addToQueue: (book: Audiobook) => void;
  playNext: (book: Audiobook) => void;
  removeFromQueue: (index: number) => void;
  moveInQueue: (from: number, to: number) => void;
  clearQueue: () => void;
  playFromQueue: (index: number) => void;

  markFinished: (book: Audiobook) => Promise<void>;
  markUnfinished: (book: Audiobook) => Promise<void>;

  addBookmark: () => AudiobookBookmark | null;
  removeBookmark: (bookId: string, bookmarkId: string) => void;
  getBookmarks: (bookId: string) => AudiobookBookmark[];
}

const initialState: AudiobookPlayerState = {
  book: null,
  chapters: [],
  partIndex: 0,
  isPlaying: false,
  isLoading: false,
  isBuffering: false,
  isLive: false,
  isFinished: false,
  queue: [],
  rate: DEFAULT_AUDIOBOOK_PLAYBACK_RATE,
  sleepTimer: SLEEP_TIMER_OFF,
  progressRevision: 0,
  bookmarksRevision: 0,
  partMedia: null,
};

const initialProgress: AudiobookProgressState = {
  position: 0,
  duration: 0,
  chapterIndex: -1,
};

const AudiobookPlayerContext = createContext<
  AudiobookPlayerContextType | undefined
>(undefined);
const AudiobookProgressContext =
  createContext<AudiobookProgressState>(initialProgress);

export const useAudiobookPlayer = () => {
  const context = useContext(AudiobookPlayerContext);
  if (!context) {
    throw new Error(
      "useAudiobookPlayer must be used within AudiobookPlayerProvider",
    );
  }
  return context;
};

/**
 * The position, which changes every second while a book plays. Apart from
 * the player state so a list of books does not draw again each second.
 */
export const useAudiobookProgress = () => useContext(AudiobookProgressContext);

interface Props {
  children: ReactNode;
}

const noop = () => {};
const asyncNoop = async () => {};

const TVAudiobookPlayerProvider: React.FC<Props> = ({ children }) => {
  const value = useMemo<AudiobookPlayerContextType>(
    () => ({
      ...initialState,
      playBook: asyncNoop,
      play: asyncNoop,
      pause: asyncNoop,
      togglePlayPause: asyncNoop,
      seekTo: asyncNoop,
      skipBy: asyncNoop,
      skipBackward: asyncNoop,
      skipForward: asyncNoop,
      nextChapter: asyncNoop,
      previousChapter: asyncNoop,
      jumpToChapter: asyncNoop,
      setRate: asyncNoop,
      setSleepTimer: noop,
      stop: asyncNoop,
      addToQueue: noop,
      playNext: noop,
      removeFromQueue: noop,
      moveInQueue: noop,
      clearQueue: noop,
      playFromQueue: noop,
      markFinished: asyncNoop,
      markUnfinished: asyncNoop,
      addBookmark: () => null,
      removeBookmark: noop,
      getBookmarks: () => [],
    }),
    [],
  );
  return (
    <AudiobookPlayerContext.Provider value={value}>
      {children}
    </AudiobookPlayerContext.Provider>
  );
};

interface PreparedPart extends PartMedia {
  track: Track;
  sessionId: string | null;
}

const ownsPlayer = () => getAudioOwner() === "audiobook";

const MobileAudiobookPlayerProvider: React.FC<Props> = ({ children }) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const { settings, updateSettings } = useSettings();
  const queryClient = useQueryClient();
  const { isConnected, serverConnected } = useNetworkStatus();
  const isOffline = !isConnected || serverConnected === false;

  const account = accountKeyFor(user);

  const [state, setState] = useState<AudiobookPlayerState>(() => ({
    ...initialState,
    rate: settings?.audiobookPlaybackRate ?? DEFAULT_AUDIOBOOK_PLAYBACK_RATE,
  }));
  const [progress, setProgressState] =
    useState<AudiobookProgressState>(initialProgress);

  // Native events and the remote buttons call in long after a render, so the
  // values they act on live in refs, kept in step with the state.
  const apiRef = useRef(api);
  apiRef.current = api;
  const userIdRef = useRef(user?.Id);
  userIdRef.current = user?.Id;
  const accountRef = useRef(account);
  accountRef.current = account;
  const offlineRef = useRef(isOffline);
  offlineRef.current = isOffline;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const updateSettingsRef = useRef(updateSettings);
  updateSettingsRef.current = updateSettings;

  const bookRef = useRef<Audiobook | null>(null);
  const chaptersRef = useRef<AudiobookChapter[]>([]);
  const partIndexRef = useRef(0);
  const partPositionRef = useRef(0);
  // The file's own length as the player last told it, for the part it told.
  const nativeDurationRef = useRef<{
    partIndex: number;
    seconds: number;
  } | null>(null);
  const baseIndexRef = useRef(0);
  const loadedCountRef = useRef(0);
  const liveRef = useRef(false);
  const playingRef = useRef(false);
  const queueRef = useRef<Audiobook[]>([]);
  const rateRef = useRef(state.rate);
  const chapterIndexRef = useRef(-1);
  // Each load bumps it; async work for an older load gives up when it moved.
  const loadSeqRef = useRef(0);
  const sessionsRef = useRef<
    Record<string, PartMedia & { sessionId: string | null }>
  >({});
  const lastSaveAtRef = useRef(0);
  const lastReportAtRef = useRef(0);
  const pausedAtRef = useRef<number | null>(null);
  // Moved on by every Pause: a Play still waiting (for the server, a seek)
  // that sees it moved gives up instead of playing after the Pause.
  const playIntentRef = useRef(0);
  // The Play of a load or a jump at a place, until the book plays on from
  // there.
  const loadPlayRef = useRef<{ intent: number; partPosition: number } | null>(
    null,
  );
  // A Play on its way, from its rewind until the player plays.
  const resumingRef = useRef<symbol | null>(null);
  // The loaded book is finished (played to its end, or marked): saves keep it
  // so until it moves again.
  const finishedRef = useRef(false);
  const setFinished = useCallback((finished: boolean) => {
    finishedRef.current = finished;
    setState((prev) =>
      prev.isFinished === finished ? prev : { ...prev, isFinished: finished },
    );
  }, []);
  const restoredForRef = useRef<string | null>(null);
  const previousAccountRef = useRef<string | null>(null);

  const bookPosition = useCallback(() => {
    const book = bookRef.current;
    return book
      ? toBookPosition(book, partIndexRef.current, partPositionRef.current)
      : 0;
  }, []);

  const bumpProgressRevision = useCallback(() => {
    setState((prev) => ({
      ...prev,
      progressRevision: prev.progressRevision + 1,
    }));
  }, []);

  // ------------------------------------------------------------ sleep timer

  // An end of chapter timer waits for the end of the chapter playing, in the
  // coordinates the native progress reports use. None while a load replaces
  // the queue: those coordinates are the next queue's, and the one still
  // playing until then would run the timer out.
  const updateSleepChapterEnd = useCallback(() => {
    const book = bookRef.current;
    const chapter = chaptersRef.current[chapterIndexRef.current];
    if (!book || !chapter || !liveRef.current) {
      setSleepChapterEnd(null);
      return;
    }
    setSleepChapterEnd({
      nativeIndex: chapter.partIndex - baseIndexRef.current,
      partPosition: chapter.end - (partOffsets(book)[chapter.partIndex] ?? 0),
    });
  }, []);

  // ---------------------------------------------------------- lock screen

  const chapterTitleAt = useCallback((index: number) => {
    const chapter = chaptersRef.current[index];
    if (!chapter) return null;
    return chapterDisplayTitle(chapter, index, (number) =>
      i18next.t("chapters.chapter_number", { number }),
    );
  }, []);

  // The lock screen names the chapter, with the book under it, once the book
  // has chapters to tell apart.
  const showChapterOnLockScreen = useCallback(() => {
    const book = bookRef.current;
    if (!TrackPlayer || !book || !liveRef.current || !ownsPlayer()) return;
    if (chaptersRef.current.length < 2) return;
    const title = chapterTitleAt(chapterIndexRef.current);
    if (!title) return;
    const nativeIndex = partIndexRef.current - baseIndexRef.current;
    TrackPlayer.updateMetadataForTrack(nativeIndex, {
      title,
      artist: book.title,
      album: authorLine(book) ?? book.title,
    }).catch(() => {
      // The track went away with a load or a stop.
    });
  }, [chapterTitleAt]);

  // ---------------------------------------------------------------- position

  /** How a loaded part plays, from what was kept when it was queued. */
  const partMediaAt = useCallback((partIndex: number): PartMedia | null => {
    const partId = bookRef.current?.parts[partIndex]?.Id;
    const session = partId ? sessionsRef.current[partId] : undefined;
    return session
      ? { mediaSource: session.mediaSource, method: session.method }
      : null;
  }, []);

  /**
   * Moves the position on screen and in the refs. `played` is for playback
   * moving it, not a seek or a load: only that ends a chapter for the timer.
   */
  const setPosition = useCallback(
    (partIndex: number, partPosition: number, played = false) => {
      const book = bookRef.current;
      if (!book) return;
      const partChanged = partIndex !== partIndexRef.current;
      partIndexRef.current = partIndex;
      partPositionRef.current = partPosition;
      const position = toBookPosition(book, partIndex, partPosition);
      const chapterIndex = chapterIndexAt(chaptersRef.current, position);
      const chapterBefore = chapterIndexRef.current;
      const chapterChanged = chapterIndex !== chapterBefore;
      chapterIndexRef.current = chapterIndex;
      if (played && chapterBefore >= 0 && chapterIndex > chapterBefore) {
        handleAudiobookChapterPlayedOut();
      }
      setProgressState({
        position,
        duration: bookDuration(book),
        chapterIndex,
      });
      if (partChanged) {
        setState((prev) => ({
          ...prev,
          partIndex,
          partMedia: partMediaAt(partIndex),
        }));
      }
      if (chapterChanged) {
        updateSleepChapterEnd();
        showChapterOnLockScreen();
      }
    },
    [updateSleepChapterEnd, showChapterOnLockScreen, partMediaAt],
  );

  // ------------------------------------------------------------- persisting

  /** Writes the book, its place and the queue for the next launch. */
  const saveCurrentSession = useCallback(() => {
    const book = bookRef.current;
    const accountKey = accountRef.current;
    if (!book || !accountKey) return;
    saveSession({
      account: accountKey,
      book,
      partIndex: partIndexRef.current,
      partPosition: partPositionRef.current,
      queue: queueRef.current,
    });
  }, []);

  /** Writes where the book is to the device: its progress and the session. */
  const persist = useCallback(
    (options: { finished?: boolean; pickedAt?: number } = {}) => {
      const book = bookRef.current;
      const accountKey = accountRef.current;
      if (!book || !accountKey) return;
      const part = book.parts[partIndexRef.current];
      const previous = getLocalProgress(accountKey, book.id);
      setLocalProgress(accountKey, {
        bookId: book.id,
        partIndex: partIndexRef.current,
        partPosition: partPositionRef.current,
        updatedAt: Date.now(),
        finished: options.finished ?? finishedRef.current,
        told: previous?.told ?? null,
        pickedAt: options.pickedAt ?? previous?.pickedAt ?? null,
        // What the server has not heard yet: the latest position is all it
        // needs once it can be told. Online, only while still in that part: the
        // position written here is another part's once playback moved on, and
        // the server hears that one live.
        pendingSyncItemId: offlineRef.current
          ? (part?.Id ?? null)
          : previous?.pendingSyncItemId &&
              previous.pendingSyncItemId === part?.Id
            ? previous.pendingSyncItemId
            : null,
      });
      saveCurrentSession();
      lastSaveAtRef.current = Date.now();
    },
    [saveCurrentSession],
  );

  // --------------------------------------------------------------- reporting

  /** Keeps the place the server last heard from this device, for resume. */
  const noteTold = useCallback(
    (
      bookId: string,
      partIndex: number,
      partPosition: number,
      sentAt: number,
    ) => {
      const account = accountRef.current;
      const saved = getLocalProgress(account, bookId);
      if (saved) {
        setLocalProgress(account, {
          ...saved,
          told: { partIndex, partPosition },
          // Heard since the place was picked: the server has it now.
          pickedAt:
            saved.pickedAt != null && sentAt >= saved.pickedAt
              ? null
              : saved.pickedAt,
        });
      }
    },
    [],
  );

  const reportStart = useCallback(
    async (partIndex: number, positionSeconds: number, paused: boolean) => {
      const api = apiRef.current;
      const book = bookRef.current;
      const part = book?.parts[partIndex];
      if (!api || !book || !part?.Id || offlineRef.current) return;
      const session = sessionsRef.current[part.Id];
      const sentAt = Date.now();
      lastReportAtRef.current = sentAt;
      try {
        await getSessionApi(api).reportPlaybackStart({
          playbackStartInfo: {
            ItemId: part.Id,
            PlaySessionId: session?.sessionId ?? undefined,
            PositionTicks: secondsToTicksExact(positionSeconds),
            CanSeek: true,
            IsPaused: paused,
            IsMuted: false,
            PlayMethod: session?.method ?? "DirectStream",
          },
        });
        noteTold(book.id, partIndex, positionSeconds, sentAt);
      } catch {
        // A report the server missed: the next one carries the position.
      }
    },
    [noteTold],
  );

  // A video that came on screen while the book played: its start report
  // waits for the book's pause to be answered (onVideoSessionEnter below).
  const [pauseReportHold] = useState(createPauseReportHold);
  useEffect(() => pauseReportHold.clear, [pauseReportHold]);

  const reportProgress = useCallback(
    async (paused: boolean) => {
      const api = apiRef.current;
      const book = bookRef.current;
      const partIndex = partIndexRef.current;
      const partPosition = partPositionRef.current;
      const part = book?.parts[partIndex];
      if (!api || !book || !part?.Id || offlineRef.current) return;
      const session = sessionsRef.current[part.Id];
      const sentAt = Date.now();
      lastReportAtRef.current = sentAt;
      // A video waiting for this pause goes on once it is answered, or failed.
      const answered = paused ? pauseReportHold.reportSent() : undefined;
      try {
        await getSessionApi(api).reportPlaybackProgress({
          playbackProgressInfo: {
            ItemId: part.Id,
            PlaySessionId: session?.sessionId ?? undefined,
            PositionTicks: secondsToTicksExact(partPosition),
            CanSeek: true,
            IsPaused: paused,
            IsMuted: false,
            PlayMethod: session?.method ?? "DirectStream",
          },
        });
        noteTold(book.id, partIndex, partPosition, sentAt);
      } catch {
        // As above.
      }
      answered?.();
    },
    [noteTold, pauseReportHold],
  );

  // A video coming on screen pauses the book that plays (PlaybackService),
  // and its start report waits for that pause to reach the server: the
  // server knows one session for the app, and a pause heard after the
  // video's start listed the book over it (Native player, 16/12). Only when
  // the pause is reported.
  useEffect(
    () =>
      onVideoSessionEnter(() => {
        // A load or resume still waiting for the server has no playing state to pause.
        playIntentRef.current += 1;
        if (!liveRef.current && ownsPlayer()) {
          // Leave the book ready to load on Play, when it can report its start.
          loadSeqRef.current += 1;
          holdSleepTimer(false);
          playingRef.current = false;
          setState((prev) => ({ ...prev, isLoading: false, isPlaying: false }));
          if (TrackPlayer)
            editNativeQueue(() => TrackPlayer.reset()).catch(() => {});
          return;
        }
        if (
          !playingRef.current ||
          !liveRef.current ||
          !ownsPlayer() ||
          offlineRef.current
        ) {
          return;
        }
        pauseReportHold.hold();
      }),
    [pauseReportHold],
  );

  const reportStop = useCallback(
    async (partIndex: number, positionSeconds: number) => {
      const api = apiRef.current;
      const book = bookRef.current;
      const part = book?.parts[partIndex];
      if (!api || !book || !part?.Id || offlineRef.current) return;
      const session = sessionsRef.current[part.Id];
      const sentAt = Date.now();
      try {
        await getSessionApi(api).reportPlaybackStopped({
          playbackStopInfo: {
            ItemId: part.Id,
            PlaySessionId: session?.sessionId ?? undefined,
            PositionTicks: secondsToTicksExact(positionSeconds),
          },
        });
        noteTold(book.id, partIndex, positionSeconds, sentAt);
      } catch {
        // The device copy keeps the position.
      }
    },
    [noteTold],
  );

  // ------------------------------------------------------------ native player

  const applyAudiobookPlayerOptions = useCallback(async () => {
    if (!TrackPlayer) return;
    const back =
      settingsRef.current?.audiobookSkipBackSeconds ??
      DEFAULT_AUDIOBOOK_SKIP_BACK_SECONDS;
    const forward =
      settingsRef.current?.audiobookSkipForwardSeconds ??
      DEFAULT_AUDIOBOOK_SKIP_FORWARD_SECONDS;
    setAudiobookJumpSeconds(back, forward);
    await TrackPlayer.updateOptions({
      // Jumps rather than skips: a lock screen shows one pair or the other.
      // Android 13 and later show a session's previous and next only, never
      // its jumps: there they are the chapter buttons (PlaybackService).
      capabilities: [
        Capability.Play,
        Capability.Pause,
        Capability.JumpBackward,
        Capability.JumpForward,
        Capability.SeekTo,
        Capability.Stop,
        ...(Platform.OS === "android"
          ? [Capability.SkipToPrevious, Capability.SkipToNext]
          : []),
      ],
      compactCapabilities: [
        Capability.JumpBackward,
        Capability.Play,
        Capability.Pause,
        Capability.JumpForward,
      ],
      backwardJumpInterval: back,
      forwardJumpInterval: forward,
      // The sleep timer counts on these, see services/AudiobookPlayback.ts.
      progressUpdateEventInterval: AUDIOBOOK_PROGRESS_EVENT_INTERVAL_SECONDS,
    });
    // A book's parts never loop, whatever music left the player at.
    await TrackPlayer.setRepeatMode(TPRepeatMode?.Off);
  }, []);

  const buildTrack = useCallback(
    (book: Audiobook, partIndex: number, url: string, isLocal: boolean) => {
      const api = apiRef.current;
      const part = book.parts[partIndex];
      const artwork = audiobookCoverUrl(api, book, 512);
      const artworkHeaders = api
        ? getJellyfinHeadersForUrl(artwork ?? undefined, api.basePath)
        : undefined;
      const track: Track = {
        id: part?.Id ?? "",
        url,
        title:
          book.parts.length > 1 ? part?.Name || book.title : book.title || "",
        artist: authorLine(book) ?? book.title,
        album: book.title,
        artwork:
          artwork && artworkHeaders
            ? { uri: artwork, headers: artworkHeaders }
            : (artwork ?? undefined),
        duration: ticksToSecondsExact(part?.RunTimeTicks) || undefined,
        // Speech stretched to another speed keeps its pitch better this way.
        pitchAlgorithm: PitchAlgorithm?.Voice,
        // Marks the track as a book's for anything reading the native queue.
        audiobookId: book.id,
      };
      if (!isLocal && api) {
        const headers = getJellyfinHeadersForUrl(url, api.basePath);
        if (headers) track.headers = headers;
      }
      return track;
    },
    [],
  );

  /** The track for a part: the downloaded or cached file, else a stream. */
  const preparePart = useCallback(
    async (
      book: Audiobook,
      partIndex: number,
    ): Promise<PreparedPart | null> => {
      const part = book.parts[partIndex];
      const api = apiRef.current;
      const userId = userIdRef.current;
      if (!part?.Id) return null;
      const local = getLocalPath(part.Id);
      if (local) {
        return {
          track: buildTrack(book, partIndex, local, true),
          sessionId: null,
          method: "DirectPlay",
          mediaSource: null,
        };
      }
      if (!api || !userId || offlineRef.current) return null;
      const stream = await getAudioStreamUrl(
        api,
        userId,
        part.Id,
        audiobookTrackPlayerProfile,
      );
      if (!stream) {
        // The server did not answer: a file cached since is still good.
        const fallback = getLocalPath(part.Id);
        return fallback
          ? {
              track: buildTrack(book, partIndex, fallback, true),
              sessionId: null,
              method: "DirectPlay",
              mediaSource: null,
            }
          : null;
      }
      return {
        track: buildTrack(book, partIndex, stream.url, false),
        sessionId: stream.sessionId,
        method: stream.isTranscoding ? "Transcode" : "DirectStream",
        mediaSource: stream.mediaSource ?? null,
      };
    },
    [buildTrack],
  );

  /** Fetches the part after `partIndex` into the audio cache, when small enough. */
  const cacheNextPart = useCallback(
    async (book: Audiobook, partIndex: number) => {
      const api = apiRef.current;
      const userId = userIdRef.current;
      const next = book.parts[partIndex + 1];
      if (settingsRef.current?.audiobookCacheNextPart === false) return;
      if (!api || !userId || !next?.Id || offlineRef.current) return;
      if (getLocalPath(next.Id) || isDownloading(next.Id)) return;
      try {
        const stream = await getAudioStreamUrl(
          api,
          userId,
          next.Id,
          audiobookTrackPlayerProfile,
        );
        // A live transcode is no file to keep.
        if (!stream || stream.isTranscoding) return;
        const size = stream.mediaSource?.Size ?? 0;
        // At most half the cache, so a part never pushes out everything else.
        const cacheBytes =
          ((settingsRef.current?.audioMaxCacheSizeMB ?? 500) * 1024 * 1024) / 2;
        if (!size || size > Math.min(AUDIOBOOK_LOOKAHEAD_MAX_BYTES, cacheBytes))
          return;
        await downloadTrack(next.Id, stream.url, {
          permanent: false,
          kind: "audiobook",
          container: audiobookFileExtension(stream.mediaSource?.Container),
          headers: getJellyfinHeadersForUrl(stream.url, api.basePath),
        });
      } catch {
        // Caching ahead is best effort: the part streams instead.
      }
    },
    [],
  );

  /** A list's book with its chapters and people, null when they cannot be read. */
  const readBookDetail = useCallback(async (book: Audiobook) => {
    const api = apiRef.current;
    const userId = userIdRef.current;
    if (!api || !userId || offlineRef.current) return null;
    try {
      return await withBookDetail(api, userId, book);
    } catch {
      // It plays with what the list had: one chapter per file.
      return null;
    }
  }, []);

  /**
   * The server's point when another device listened since this one saved,
   * with the book read again; null when not, offline, or with no answer in
   * time.
   */
  const serverPointAhead = useCallback(async (book: Audiobook) => {
    const api = apiRef.current;
    const userId = userIdRef.current;
    const account = accountRef.current;
    if (!api || !userId || !account || offlineRef.current) return null;
    const local = getLocalProgress(account, book.id);
    if (!local) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fresh = await Promise.race([
      readBookParts(api, userId, book).catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(
          () => resolve(null),
          AUDIOBOOK_RESUME_CHECK_TIMEOUT_MS,
        );
      }),
    ]);
    clearTimeout(timer);
    if (!fresh) return null;
    const point = serverResumePoint(fresh);
    // A move made here while the server was asked is newer than its answer.
    if (getLocalProgress(account, book.id)?.updatedAt !== local.updatedAt) {
      return null;
    }
    return isServerAhead(fresh, point, local) ? { book: fresh, point } : null;
  }, []);

  /** Queues the parts after `fromIndex` behind it, one network round trip each. */
  const appendFollowingParts = useCallback(
    async (book: Audiobook, fromIndex: number, seq: number) => {
      const stale = () => seq !== loadSeqRef.current || !ownsPlayer();
      for (let i = fromIndex + 1; i < book.parts.length; i++) {
        const prepared = await preparePart(book, i);
        if (stale()) return;
        // A part that cannot load ends the native queue there: the queue end
        // handler loads from it again, and the native indexes stay in order.
        if (!prepared) return;
        const added = await editNativeQueue(async () => {
          // The queue must end just before this part, or it lands elsewhere.
          if (stale() || loadedCountRef.current !== i - baseIndexRef.current)
            return false;
          await TrackPlayer.add(prepared.track);
          return true;
        });
        if (!added) return;
        loadedCountRef.current = i - baseIndexRef.current + 1;
        const partId = book.parts[i].Id;
        if (partId) {
          sessionsRef.current[partId] = {
            sessionId: prepared.sessionId,
            method: prepared.method,
            mediaSource: prepared.mediaSource,
          };
        }
      }
    },
    [preparePart],
  );

  /**
   * Loads a book into the native player at a part and a position in it, and
   * plays it unless `autoplay` is false.
   */
  const loadBook = useCallback(
    async (
      requested: Audiobook,
      partIndex: number,
      partPosition: number,
      autoplay: boolean,
    ) => {
      if (!TrackPlayer || requested.parts.length === 0) return;
      let book = requested;
      // A Pause while the book loads: it loads paused.
      const intent = playIntentRef.current;
      let playing = autoplay;
      const seq = ++loadSeqRef.current;
      const stale = () => seq !== loadSeqRef.current;
      loadPlayRef.current = null;
      // Music, or the book before, let go of its state when this load claimed
      // the player: what it left playing must not play on out of reach.
      const failed = () => {
        holdSleepTimer(false);
        playingRef.current = false;
        setState((prev) => ({ ...prev, isLoading: false, isPlaying: false }));
        if (ownsPlayer()) {
          editNativeQueue(() => TrackPlayer.reset()).catch(() => {});
        }
      };

      // Leaving a book, or a part of this one: the server hears where.
      const previous = bookRef.current;
      if (previous && liveRef.current && ownsPlayer()) {
        reportStop(partIndexRef.current, partPositionRef.current);
        persist();
      }

      // Music lets go at once (MusicPlayerProvider listens for this).
      claimAudioOwner("audiobook");
      holdSleepTimer(true);
      setFinished(false);

      const chapters =
        previous?.id === book.id && chaptersRef.current.length > 0
          ? chaptersRef.current
          : buildChapters(book);
      bookRef.current = book;
      chaptersRef.current = chapters;
      liveRef.current = false;
      chapterIndexRef.current = -1;
      nativeDurationRef.current = null;
      setState((prev) => ({
        ...prev,
        book,
        chapters,
        partIndex,
        isLoading: true,
        isLive: false,
      }));
      setPosition(partIndex, partPosition);

      try {
        await initAudioStorage();
        await ensureTrackPlayerSetup();
        if (stale()) return;
        await applyAudiobookPlayerOptions();
        if (stale()) return;

        // A book from a library list has no chapters or people yet: read them
        // before the lock screen and the sleep timer need them.
        if (lacksPartDetail(book)) {
          const detailed = await readBookDetail(book);
          if (stale()) return;
          if (detailed) {
            const detailChapters = buildChapters(detailed);
            book = detailed;
            bookRef.current = detailed;
            chaptersRef.current = detailChapters;
            chapterIndexRef.current = -1;
            setState((prev) => ({
              ...prev,
              book: detailed,
              chapters: detailChapters,
            }));
            setPosition(partIndex, partPosition);
          }
        }

        const prepared = await preparePart(book, partIndex);
        if (stale()) return;
        if (!prepared) {
          failed();
          toast.error(
            i18next.t(
              offlineRef.current
                ? "audiobooks.not_downloaded"
                : "audiobooks.failed_to_load",
            ),
          );
          return;
        }

        const loaded = await editNativeQueue(async () => {
          if (stale()) return false;
          await TrackPlayer.reset();
          if (stale()) return false;
          await TrackPlayer.add(prepared.track);
          if (partPosition > 0) await TrackPlayer.seekTo(partPosition);
          playing = autoplay && playIntentRef.current === intent;
          if (playing) await TrackPlayer.play();
          // After play: AVPlayer's play() puts the rate back to 1.
          await TrackPlayer.setRate(rateRef.current);
          return !stale();
        });
        if (!loaded || stale()) return;

        const partId = book.parts[partIndex].Id;
        sessionsRef.current = partId
          ? {
              [partId]: {
                sessionId: prepared.sessionId,
                method: prepared.method,
                mediaSource: prepared.mediaSource,
              },
            }
          : {};
        baseIndexRef.current = partIndex;
        loadedCountRef.current = 1;
        liveRef.current = true;
        holdSleepTimer(false);
        playingRef.current = playing;
        // iOS can let go of this Play as a stream that comes in late seeks to
        // the place: AVPlayerWrapper takes AVPlayer stopping there for a pause
        // from outside (headphones), which it does not at the start of a file.
        loadPlayRef.current =
          playing && partPosition > 0 ? { intent, partPosition } : null;
        pausedAtRef.current = playing ? null : Date.now();
        setState((prev) => ({
          ...prev,
          isLoading: false,
          isLive: true,
          isPlaying: playing,
          partMedia: partMediaAt(partIndex),
        }));
        updateSleepChapterEnd();
        showChapterOnLockScreen();
        reportStart(partIndex, partPosition, !playing);
        persist();
        bumpProgressRevision();

        cacheNextPart(book, partIndex);
        appendFollowingParts(book, partIndex, seq);
      } catch (error) {
        // Tapping play just stops spinning when this fails. Android refuses
        // the setup while the app is in the background: an expected outcome.
        logAndCaptureError(
          "Loading an audiobook failed",
          (error as { code?: string } | null)?.code ===
            "android_cannot_setup_player_in_background"
            ? markExpectedError(error)
            : error,
        );
        if (!stale()) failed();
      }
    },
    [
      applyAudiobookPlayerOptions,
      appendFollowingParts,
      bumpProgressRevision,
      cacheNextPart,
      persist,
      preparePart,
      readBookDetail,
      reportStart,
      reportStop,
      setPosition,
      showChapterOnLockScreen,
      updateSleepChapterEnd,
    ],
  );

  // ----------------------------------------------------------------- actions

  const seekTo = useCallback(
    async (position: number, { picked = true }: { picked?: boolean } = {}) => {
      const book = bookRef.current;
      if (!book || !TrackPlayer) return;
      const duration = bookDuration(book);
      const target = Math.min(Math.max(position, 0), Math.max(duration - 1, 0));
      const { partIndex, partPosition } = locateBookPosition(book, target);
      // Kept until the server hears this device: the place picked wins over
      // another device's on resume, however near the last one told.
      const pickedAt = picked ? Date.now() : undefined;
      // A place asked for (a chapter, a bookmark, a skip) is where play
      // starts: the rewind after a pause is for picking up where it stopped.
      pausedAtRef.current = null;
      // The load's place is left: its Play no longer stands over a stop.
      loadPlayRef.current = null;
      setFinished(false);

      // A restored book is only on screen: move it there, play loads it.
      if (!liveRef.current || !ownsPlayer()) {
        setPosition(partIndex, partPosition);
        persist({ pickedAt });
        return;
      }

      // A jump while the book plays: iOS can let go of its Play as a slow
      // stream seeks there, as it does a load's.
      if (playingRef.current && partPosition > 0) {
        loadPlayRef.current = { intent: playIntentRef.current, partPosition };
      }
      const nativeIndex = partIndex - baseIndexRef.current;
      if (partIndex === partIndexRef.current) {
        setPosition(partIndex, partPosition);
        await TrackPlayer.seekTo(partPosition).catch(() => {});
      } else if (nativeIndex >= 0 && nativeIndex < loadedCountRef.current) {
        // On the new part before the skip, so the track change it causes is
        // not taken for the part before playing out (which would also end an
        // end of chapter sleep timer); the part change is reported here.
        const previousIndex = partIndexRef.current;
        const previousPosition = partPositionRef.current;
        setPosition(partIndex, partPosition);
        const skipped = await editNativeQueue(() =>
          TrackPlayer.skip(nativeIndex, partPosition),
        ).then(
          () => true,
          () => false,
        );
        // Refused: the player stays on the part it plays, and so does the book.
        if (!skipped) {
          loadPlayRef.current = null;
          setPosition(previousIndex, previousPosition);
          return;
        }
        reportStop(previousIndex, previousPosition);
        // The new item may come up at the default speed.
        if (rateRef.current !== 1) TrackPlayer.setRate(rateRef.current);
        reportStart(partIndex, partPosition, !playingRef.current);
        cacheNextPart(book, partIndex);
      } else {
        await loadBook(book, partIndex, partPosition, playingRef.current);
        return;
      }
      updateSleepChapterEnd();
      persist({ pickedAt });
    },
    [
      cacheNextPart,
      loadBook,
      persist,
      reportStart,
      reportStop,
      setPosition,
      updateSleepChapterEnd,
    ],
  );

  const skipBy = useCallback(
    async (seconds: number) => seekTo(bookPosition() + seconds),
    [seekTo, bookPosition],
  );

  const skipBackward = useCallback(
    () =>
      skipBy(
        -(
          settingsRef.current?.audiobookSkipBackSeconds ??
          DEFAULT_AUDIOBOOK_SKIP_BACK_SECONDS
        ),
      ),
    [skipBy],
  );

  const skipForward = useCallback(
    () =>
      skipBy(
        settingsRef.current?.audiobookSkipForwardSeconds ??
          DEFAULT_AUDIOBOOK_SKIP_FORWARD_SECONDS,
      ),
    [skipBy],
  );

  const jumpToChapter = useCallback(
    async (index: number) => {
      const chapter = chaptersRef.current[index];
      if (chapter) await seekTo(chapter.start);
    },
    [seekTo],
  );

  const nextChapter = useCallback(async () => {
    const target = chapterSkipTarget(
      chaptersRef.current,
      bookPosition(),
      "next",
    );
    if (target !== null) await seekTo(target);
  }, [bookPosition, seekTo]);

  const previousChapter = useCallback(async () => {
    const target = chapterSkipTarget(
      chaptersRef.current,
      bookPosition(),
      "previous",
    );
    if (target !== null) await seekTo(target);
  }, [bookPosition, seekTo]);

  const play = useCallback(async () => {
    const book = bookRef.current;
    if (!book || !TrackPlayer) return;
    if (ownsPlayer()) notePendingAudioPlay();
    const intent = playIntentRef.current;
    const autoRewind = settingsRef.current?.audiobookAutoRewind !== false;

    // Another device may have listened since this one paused: its point wins,
    // as for a book not loaded here, or this one would send the server back.
    // Not after a pause of a moment, which no other device can have used.
    const pausedFor =
      pausedAtRef.current === null
        ? Number.POSITIVE_INFINITY
        : Date.now() - pausedAtRef.current;
    if (
      !playingRef.current &&
      pausedFor >= AUDIOBOOK_RESUME_CHECK_MIN_PAUSE_MS
    ) {
      const ahead = await serverPointAhead(book);
      if (bookRef.current?.id !== book.id || playIntentRef.current !== intent)
        return;
      if (ahead) {
        // A book finished elsewhere starts over.
        const { partIndex, partPosition } = ahead.point.finished
          ? { partIndex: 0, partPosition: 0 }
          : ahead.point;
        await loadBook(ahead.book, partIndex, partPosition, true);
        return;
      }
    }

    if (!liveRef.current || !ownsPlayer()) {
      let position = bookPosition();
      // A book played to its end starts over.
      if (position >= bookDuration(book) - 1) {
        await loadBook(book, 0, 0, true);
        return;
      }
      if (autoRewind) {
        const saved = getLocalProgress(accountRef.current, book.id);
        if (saved) position -= autoRewindSeconds(Date.now() - saved.updatedAt);
      }
      const { partIndex, partPosition } = locateBookPosition(
        book,
        Math.max(position, 0),
      );
      await loadBook(book, partIndex, partPosition, true);
      return;
    }

    const resume = Symbol();
    resumingRef.current = resume;
    try {
      if (autoRewind && pausedAtRef.current !== null) {
        const seconds = autoRewindSeconds(Date.now() - pausedAtRef.current);
        if (seconds > 0) {
          await seekTo(bookPosition() - seconds, { picked: false });
        }
        if (playIntentRef.current !== intent || resumingRef.current !== resume)
          return;
      }
      const load = loadSeqRef.current;
      const superseded = () =>
        resumingRef.current !== resume ||
        load !== loadSeqRef.current ||
        !ownsPlayer();
      resumeAudioOwner("audiobook");
      // Refused only when the native player is gone: Play stays to tap again.
      const played = await TrackPlayer.play().then(
        () => true,
        () => false,
      );
      if (!played || superseded()) return;
      await TrackPlayer.setRate(rateRef.current).catch(() => {});
      if (superseded()) return;
      if (playIntentRef.current !== intent) {
        await TrackPlayer.pause().catch(() => {});
        return;
      }
      pausedAtRef.current = null;
      playingRef.current = true;
      setState((prev) => ({ ...prev, isPlaying: true }));
    } finally {
      if (resumingRef.current === resume) resumingRef.current = null;
    }
  }, [bookPosition, loadBook, seekTo, serverPointAhead]);

  const pause = useCallback(async () => {
    // Before the early return: a book still loading can have a Play waiting.
    playIntentRef.current += 1;
    if (!TrackPlayer || !liveRef.current || !ownsPlayer()) return;
    await TrackPlayer.pause().catch(() => {});
    playingRef.current = false;
    pausedAtRef.current = Date.now();
    setState((prev) => ({ ...prev, isPlaying: false }));
    persist();
    reportProgress(true);
    bumpProgressRevision();
  }, [persist, reportProgress, bumpProgressRevision]);

  const togglePlayPause = useCallback(async () => {
    if (playingRef.current) await pause();
    else await play();
  }, [pause, play]);

  const playBook = useCallback(
    async (book: Audiobook, options: PlayBookOptions = {}) => {
      if (book.parts.length === 0) return;
      const current = bookRef.current;
      const sameBook = current?.id === book.id;

      if (sameBook && liveRef.current && ownsPlayer()) {
        if (!playingRef.current) notePendingAudioPlay();
        const intent = playIntentRef.current;
        if (options.position !== undefined) await seekTo(options.position);
        else if (options.fromStart) await seekTo(0);
        if (!playingRef.current && playIntentRef.current === intent)
          await play();
        return;
      }

      let partIndex = 0;
      let partPosition = 0;
      if (options.position !== undefined) {
        ({ partIndex, partPosition } = locateBookPosition(
          book,
          options.position,
        ));
      } else if (!options.fromStart) {
        const point = resolveResumePoint(
          book,
          getLocalProgress(accountRef.current, book.id),
        );
        // A finished book starts over.
        if (!point.finished) {
          partIndex = point.partIndex;
          partPosition = point.partPosition;
        }
      }
      // A book queued to come later starts now: it leaves the queue.
      if (queueRef.current.some((queued) => queued.id === book.id)) {
        queueRef.current = queueRef.current.filter(
          (queued) => queued.id !== book.id,
        );
        setState((prev) => ({ ...prev, queue: queueRef.current }));
      }
      await loadBook(book, partIndex, partPosition, true);
    },
    [loadBook, play, seekTo],
  );

  /** Applies a speed to the player, without remembering it. */
  const applyRate = useCallback(async (rate: number) => {
    rateRef.current = rate;
    setSleepTimerRate(rate);
    setState((prev) => (prev.rate === rate ? prev : { ...prev, rate }));
    if (TrackPlayer && liveRef.current && ownsPlayer()) {
      await TrackPlayer.setRate(rate).catch(() => {});
    }
  }, []);

  // The speed is one for every book, remembered in the settings.
  const setRate = useCallback(
    async (rate: number) => {
      updateSettingsRef.current({ audiobookPlaybackRate: rate });
      await applyRate(rate);
    },
    [applyRate],
  );

  const setSleepTimer = useCallback(
    (timer: SleepTimer) => {
      setServiceSleepTimer(timer);
      updateSleepChapterEnd();
    },
    [updateSleepChapterEnd],
  );

  /** Clears the player; `resetNative` when the native player is still ours. */
  const clearPlayer = useCallback((resetNative: boolean) => {
    loadSeqRef.current += 1;
    cancelSleepTimer();
    holdSleepTimer(false);
    setSleepChapterEnd(null);
    if (resetNative && TrackPlayer && ownsPlayer()) {
      editNativeQueue(() => TrackPlayer.reset()).catch(() => {});
      releaseAudioOwner("audiobook");
    }
    clearSession();
    bookRef.current = null;
    chaptersRef.current = [];
    partIndexRef.current = 0;
    partPositionRef.current = 0;
    baseIndexRef.current = 0;
    loadedCountRef.current = 0;
    liveRef.current = false;
    playingRef.current = false;
    queueRef.current = [];
    chapterIndexRef.current = -1;
    sessionsRef.current = {};
    pausedAtRef.current = null;
    finishedRef.current = false;
    setState((prev) => ({
      ...initialState,
      rate: prev.rate,
      progressRevision: prev.progressRevision + 1,
      bookmarksRevision: prev.bookmarksRevision,
    }));
    setProgressState(initialProgress);
  }, []);

  const stop = useCallback(async () => {
    if (bookRef.current && liveRef.current && ownsPlayer()) {
      reportStop(partIndexRef.current, partPositionRef.current);
    }
    persist();
    clearPlayer(true);
  }, [clearPlayer, persist, reportStop]);

  // ------------------------------------------------------------------- queue

  const setQueue = useCallback(
    (queue: Audiobook[]) => {
      queueRef.current = queue;
      setState((prev) => ({ ...prev, queue }));
      // The session only: the book's progress keeps the time it was listened
      // at, or it would look newer than another device's since.
      saveCurrentSession();
    },
    [saveCurrentSession],
  );

  const addToQueue = useCallback(
    (book: Audiobook) => {
      // With nothing loaded there is nothing to wait for.
      if (!bookRef.current) {
        playBook(book);
        return;
      }
      if (book.id === bookRef.current.id) return;
      setQueue([...queueRef.current.filter((b) => b.id !== book.id), book]);
    },
    [playBook, setQueue],
  );

  const playNext = useCallback(
    (book: Audiobook) => {
      if (!bookRef.current) {
        playBook(book);
        return;
      }
      if (book.id === bookRef.current.id) return;
      setQueue([book, ...queueRef.current.filter((b) => b.id !== book.id)]);
    },
    [playBook, setQueue],
  );

  const removeFromQueue = useCallback(
    (index: number) => {
      if (index < 0 || index >= queueRef.current.length) return;
      setQueue(queueRef.current.filter((_, i) => i !== index));
    },
    [setQueue],
  );

  const moveInQueue = useCallback(
    (from: number, to: number) => {
      const queue = [...queueRef.current];
      if (from < 0 || from >= queue.length || to < 0 || to >= queue.length)
        return;
      const [moved] = queue.splice(from, 1);
      queue.splice(to, 0, moved);
      setQueue(queue);
    },
    [setQueue],
  );

  const clearQueue = useCallback(() => setQueue([]), [setQueue]);

  const playFromQueue = useCallback(
    (index: number) => {
      const book = queueRef.current[index];
      if (book) playBook(book);
    },
    [playBook],
  );

  // ---------------------------------------------------------------- finished

  const invalidateBooks = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["audiobooks"] });
  }, [queryClient]);

  const markFinished = useCallback(
    async (book: Audiobook) => {
      const api = apiRef.current;
      const userId = userIdRef.current;
      const lastIndex = book.parts.length - 1;
      const end = ticksToSecondsExact(book.parts[lastIndex]?.RunTimeTicks);
      if (bookRef.current?.id === book.id) {
        // The loaded book ends here, as if played out: nothing of it plays on,
        // the lock screen included, and the saves after keep it finished. A
        // load under way stops too: it would play the book.
        loadSeqRef.current += 1;
        holdSleepTimer(false);
        if (ownsPlayer()) {
          if (liveRef.current) {
            reportStop(partIndexRef.current, partPositionRef.current);
          }
          editNativeQueue(() => TrackPlayer.reset()).catch(() => {});
        }
        liveRef.current = false;
        playingRef.current = false;
        pausedAtRef.current = null;
        setFinished(true);
        setState((prev) => ({
          ...prev,
          isPlaying: false,
          isLive: false,
          isLoading: false,
        }));
        setPosition(lastIndex, end);
        persist();
      } else {
        setLocalProgress(accountRef.current, {
          bookId: book.id,
          partIndex: lastIndex,
          partPosition: end,
          updatedAt: Date.now(),
          finished: true,
        });
      }
      bumpProgressRevision();
      if (!api || !userId) return;
      try {
        // Dated in part order: without a date the server keeps a part's own,
        // and the part dated last is where other devices resume.
        const markedAt = Date.now();
        for (const [index, part] of book.parts.entries()) {
          if (part.Id) {
            await getUserDataApi(api).markPlayedItem({
              itemId: part.Id,
              userId,
              datePlayed: new Date(markedAt + index).toISOString(),
            });
          }
        }
      } catch (error) {
        // The device keeps it finished; the server catches up with a play.
        logAndCaptureError("Marking an audiobook finished failed", error);
      }
      invalidateBooks();
    },
    [bumpProgressRevision, invalidateBooks, persist, reportStop, setPosition],
  );

  const markUnfinished = useCallback(
    async (book: Audiobook) => {
      const api = apiRef.current;
      const userId = userIdRef.current;
      removeLocalProgress(accountRef.current, book.id);
      // The loaded book, finished, starts over, saved there at once: the
      // session would bring it back at its end after a restart.
      if (bookRef.current?.id === book.id && finishedRef.current) {
        setFinished(false);
        setPosition(0, 0);
        persist();
      }
      bumpProgressRevision();
      if (!api || !userId) return;
      try {
        for (const part of book.parts) {
          if (part.Id) {
            await getUserDataApi(api).markUnplayedItem({
              itemId: part.Id,
              userId,
            });
          }
        }
      } catch (error) {
        logAndCaptureError("Marking an audiobook unfinished failed", error);
      }
      invalidateBooks();
    },
    [bumpProgressRevision, invalidateBooks, persist, setPosition],
  );

  // --------------------------------------------------------------- bookmarks

  const addBookmark = useCallback(() => {
    const book = bookRef.current;
    if (!book) return null;
    const bookmark = addStoredBookmark(
      accountRef.current,
      book.id,
      bookPosition(),
      chapterTitleAt(chapterIndexRef.current),
    );
    setState((prev) => ({
      ...prev,
      bookmarksRevision: prev.bookmarksRevision + 1,
    }));
    return bookmark;
  }, [bookPosition, chapterTitleAt]);

  const removeBookmark = useCallback((bookId: string, bookmarkId: string) => {
    removeStoredBookmark(accountRef.current, bookId, bookmarkId);
    setState((prev) => ({
      ...prev,
      bookmarksRevision: prev.bookmarksRevision + 1,
    }));
  }, []);

  const getBookmarks = useCallback(
    (bookId: string) => getStoredBookmarks(accountRef.current, bookId),
    [],
  );

  // ----------------------------------------------------------- native events

  const onActiveTrackChanged = useCallback(
    (event: { index?: number; lastPosition?: number }) => {
      const book = bookRef.current;
      if (!book || !liveRef.current || !ownsPlayer()) return;
      if (event.index === undefined) return;
      const partIndex = baseIndexRef.current + event.index;
      if (partIndex === partIndexRef.current || !book.parts[partIndex]) return;
      // The part before played to its end.
      const previousIndex = partIndexRef.current;
      const previousDuration = ticksToSecondsExact(
        book.parts[previousIndex]?.RunTimeTicks,
      );
      reportStop(previousIndex, event.lastPosition || previousDuration);
      setPosition(partIndex, 0, true);
      reportStart(partIndex, 0, !playingRef.current);
      persist();
      // The new item may come up at the default speed.
      if (rateRef.current !== 1) TrackPlayer?.setRate(rateRef.current);
      cacheNextPart(book, partIndex);
    },
    [cacheNextPart, persist, reportStart, reportStop, setPosition],
  );

  const onPlaybackState = useCallback(
    (nativeState: string) => {
      if (!bookRef.current || !liveRef.current || !ownsPlayer()) return;
      const playing = nativeState === TrackPlayerState?.Playing;
      const buffering =
        nativeState === TrackPlayerState?.Buffering ||
        nativeState === TrackPlayerState?.Loading;
      const wasPlaying = playingRef.current;
      // A load's or a jump's Play let go of before the book played on: it
      // stands, as the second tap it took before. Not after a Pause asked
      // since.
      const loadPlay = loadPlayRef.current;
      if (
        loadPlay &&
        (nativeState === (TrackPlayerState?.Ready ?? "ready") ||
          nativeState === (TrackPlayerState?.Paused ?? "paused"))
      ) {
        loadPlayRef.current = null;
        if (loadPlay.intent === playIntentRef.current) {
          TrackPlayer?.play().catch(() => {});
          return;
        }
      }
      if (wasPlaying && !playing && !buffering) {
        // Paused from anywhere: the lock screen, headphones, the sleep timer.
        pausedAtRef.current = Date.now();
        persist();
        reportProgress(true);
        bumpProgressRevision();
      } else if (!wasPlaying && playing) {
        pausedAtRef.current = null;
        reportProgress(false);
      }
      if (!buffering) playingRef.current = playing;
      setState((prev) =>
        prev.isPlaying === (buffering ? prev.isPlaying : playing) &&
        prev.isBuffering === buffering
          ? prev
          : {
              ...prev,
              isPlaying: buffering ? prev.isPlaying : playing,
              isBuffering: buffering,
            },
      );
    },
    [bumpProgressRevision, persist, reportProgress],
  );

  const onQueueEnded = useCallback(
    (event: { track?: number; position?: number }) => {
      const book = bookRef.current;
      if (!book || !liveRef.current || !ownsPlayer()) return;
      // Only the end of the part playing, not a queue emptied by a reset.
      // The file's length when the player told it: the server's run time can
      // be off by more than the margin (a VBR mp3, a transcoded part).
      const told = nativeDurationRef.current;
      const partDuration =
        told?.partIndex === partIndexRef.current && told.seconds > 0
          ? told.seconds
          : ticksToSecondsExact(book.parts[partIndexRef.current]?.RunTimeTicks);
      const nativeIndex = partIndexRef.current - baseIndexRef.current;
      if (event.track !== undefined && event.track !== nativeIndex) return;
      if (
        partDuration > 0 &&
        (event.position ?? partPositionRef.current) <
          partDuration - AUDIOBOOK_PART_END_MARGIN_SECONDS
      ) {
        return;
      }
      const lastIndex = book.parts.length - 1;
      if (partIndexRef.current < lastIndex) {
        // The native queue ran out before the book did: a part failed to
        // queue. Load on from the next one, which tries it again.
        loadBook(book, partIndexRef.current + 1, 0, true);
        return;
      }
      const duration = ticksToSecondsExact(book.parts[lastIndex]?.RunTimeTicks);
      reportStop(lastIndex, duration);
      partPositionRef.current = duration;
      setPosition(lastIndex, duration);
      setFinished(true);
      persist();
      // Nothing is left in the native queue. Not live, so neither loading the
      // next book nor play() reports or saves this one again as unfinished.
      liveRef.current = false;
      playingRef.current = false;
      setState((prev) => ({ ...prev, isPlaying: false, isLive: false }));
      bumpProgressRevision();
      invalidateBooks();
      // An end of chapter timer ends with the book, whose last report may
      // have come too early for it: the next book waits, paused.
      const timerEnds = getSleepTimer().mode === "chapter";
      if (timerEnds) handleAudiobookChapterPlayedOut();
      // On to the next book in the queue, from where it was left.
      const [next, ...rest] = queueRef.current;
      if (next) {
        queueRef.current = rest;
        setState((prev) => ({ ...prev, queue: rest }));
        const point = resolveResumePoint(
          next,
          getLocalProgress(accountRef.current, next.id),
        );
        if (point.finished) loadBook(next, 0, 0, !timerEnds);
        else loadBook(next, point.partIndex, point.partPosition, !timerEnds);
      }
    },
    [
      bumpProgressRevision,
      invalidateBooks,
      loadBook,
      persist,
      reportStop,
      setPosition,
    ],
  );

  const onProgress = useCallback(
    (event: { position: number; duration?: number; track?: number }) => {
      const book = bookRef.current;
      if (!book || !liveRef.current || !ownsPlayer()) return;
      const partIndex =
        event.track !== undefined
          ? baseIndexRef.current + event.track
          : partIndexRef.current;
      // A part change is the track change handler's to report.
      if (partIndex !== partIndexRef.current) return;
      if (event.duration) {
        nativeDurationRef.current = { partIndex, seconds: event.duration };
      }
      const loadPlay = loadPlayRef.current;
      if (
        loadPlay &&
        event.position >=
          loadPlay.partPosition + AUDIOBOOK_LOAD_PLAY_SETTLED_SECONDS
      ) {
        loadPlayRef.current = null;
      }
      setPosition(partIndex, event.position, true);
      const now = Date.now();
      if (now - lastSaveAtRef.current >= AUDIOBOOK_LOCAL_SAVE_INTERVAL_MS) {
        persist();
      }
      // Not while a Play is on its way: iOS tells the time on its rewind's
      // jump, before it plays, which is no pause. The next time told, once
      // it plays, goes.
      if (
        !resumingRef.current &&
        now - lastReportAtRef.current >= PROGRESS_REPORT_INTERVAL
      ) {
        reportProgress(!playingRef.current);
      }
    },
    [persist, reportProgress, setPosition],
  );

  // Swaps an upcoming part's stream for the file it was just cached to.
  const onPartCached = useCallback(
    async ({ itemId, localPath }: { itemId: string; localPath: string }) => {
      const book = bookRef.current;
      if (!TrackPlayer || !book || !liveRef.current || !ownsPlayer()) return;
      const partIndex = book.parts.findIndex((part) => part.Id === itemId);
      const nativeIndex = partIndex - baseIndexRef.current;
      if (partIndex <= partIndexRef.current) return;
      if (nativeIndex < 0 || nativeIndex >= loadedCountRef.current) return;
      const url = localPath.startsWith("file://")
        ? localPath
        : `file://${localPath}`;
      const seq = loadSeqRef.current;
      await editNativeQueue(async () => {
        if (seq !== loadSeqRef.current || !ownsPlayer()) return;
        const [queue, active]: [Track[], number | undefined] =
          await Promise.all([
            TrackPlayer.getQueue(),
            TrackPlayer.getActiveTrackIndex(),
          ]);
        // The book reached the part while the swap waited its turn: taking
        // it out now would stop it under the player.
        if (
          partIndex <= partIndexRef.current ||
          (active !== undefined && nativeIndex <= active)
        ) {
          return;
        }
        const track = queue[nativeIndex];
        if (!track || track.id !== itemId || track.url.startsWith("file://"))
          return;
        const { headers: _headers, ...rest } = track;
        await TrackPlayer.remove(nativeIndex);
        try {
          await TrackPlayer.add({ ...rest, url }, nativeIndex);
        } catch {
          // The stream it had goes back in its place.
          try {
            await TrackPlayer.add(track, nativeIndex);
          } catch {
            // The parts after it moved up a place: the queue ends before it,
            // and the queue end handler loads on from it.
            const after = queue
              .slice(nativeIndex + 1)
              .map((_, i) => nativeIndex + i);
            if (after.length > 0) await TrackPlayer.remove(after);
            loadedCountRef.current = nativeIndex;
          }
        }
      }).catch(() => {
        // The stream it had plays instead.
      });
    },
    [],
  );

  const handlersRef = useRef({
    onActiveTrackChanged,
    onPlaybackState,
    onQueueEnded,
    onProgress,
    onPartCached,
  });
  handlersRef.current = {
    onActiveTrackChanged,
    onPlaybackState,
    onQueueEnded,
    onProgress,
    onPartCached,
  };

  useEffect(() => {
    if (!TrackPlayer || !TrackPlayerEvent) return;
    const subscriptions = [
      TrackPlayer.addEventListener(
        TrackPlayerEvent.PlaybackActiveTrackChanged,
        (event: { index?: number; lastPosition?: number }) =>
          handlersRef.current.onActiveTrackChanged(event),
      ),
      TrackPlayer.addEventListener(
        TrackPlayerEvent.PlaybackState,
        (event: { state: string }) =>
          handlersRef.current.onPlaybackState(event.state),
      ),
      TrackPlayer.addEventListener(
        TrackPlayerEvent.PlaybackQueueEnded,
        (event: { track?: number; position?: number }) =>
          handlersRef.current.onQueueEnded(event),
      ),
      TrackPlayer.addEventListener(
        TrackPlayerEvent.PlaybackProgressUpdated,
        (event: { position: number; duration?: number; track?: number }) =>
          handlersRef.current.onProgress(event),
      ),
      TrackPlayer.addEventListener(
        TrackPlayerEvent.PlaybackError,
        (error: unknown) => {
          if (!bookRef.current || !liveRef.current || !ownsPlayer()) return;
          // A stream that broke off: the network, not the app. Play retries.
          writeErrorLog("Audiobook playback failed", error);
          setState((prev) => ({
            ...prev,
            isPlaying: false,
            isBuffering: false,
          }));
          playingRef.current = false;
        },
      ),
    ];
    const onComplete = (event: { itemId: string; localPath: string }) => {
      handlersRef.current.onPartCached(event);
    };
    audioStorageEvents.on("complete", onComplete);
    return () => {
      for (const subscription of subscriptions) subscription?.remove?.();
      audioStorageEvents.off("complete", onComplete);
    };
  }, []);

  // ----------------------------------------------------- remote and timer

  const remoteRef = useRef({
    skipBy,
    nextChapter,
    previousChapter,
    seekTo,
    play,
    stop,
  });
  remoteRef.current = {
    skipBy,
    nextChapter,
    previousChapter,
    seekTo,
    play,
    stop,
  };
  useEffect(() => {
    setAudiobookRemoteHandlers({
      jump: (seconds) => {
        // As for the bar below: a book with no queue of its own yet.
        if (!bookRef.current || !liveRef.current || !ownsPlayer()) {
          TrackPlayer?.seekBy(seconds).catch(() => {});
          return;
        }
        remoteRef.current.skipBy(seconds);
      },
      // Through the book's play: its rewind after a pause, and its check for
      // a newer place on another device.
      play: () => {
        if (!bookRef.current) {
          TrackPlayer?.play().catch(() => {});
          return;
        }
        remoteRef.current.play();
      },
      // The native pause as before, the state handler saves and reports it;
      // first, a Play still waiting for the server is called off.
      pause: () => {
        playIntentRef.current += 1;
        TrackPlayer?.pause().catch(() => {});
      },
      stop: () => {
        remoteRef.current.stop();
      },
      nextChapter: () => {
        remoteRef.current.nextChapter();
      },
      previousChapter: () => {
        remoteRef.current.previousChapter();
      },
      seek: (partPosition) => {
        const book = bookRef.current;
        // A book loading, or only restored here while the service plays it,
        // has no queue of its own yet: the player moves where it is.
        if (!book || !liveRef.current || !ownsPlayer()) {
          TrackPlayer?.seekTo(partPosition).catch(() => {});
          return;
        }
        // The bar spans the file, which can run past the server's length for
        // it: the seek stays in the part playing.
        const length = partDurations(book)[partIndexRef.current] ?? 0;
        const inPart =
          length > 0
            ? Math.min(partPosition, Math.max(length - 1, 0))
            : partPosition;
        remoteRef.current.seekTo(
          toBookPosition(book, partIndexRef.current, inPart),
        );
      },
    });
    return () => setAudiobookRemoteHandlers(null);
  }, []);

  useEffect(() => {
    setState((prev) => ({ ...prev, sleepTimer: getSleepTimer() }));
    const offChange = onSleepTimerChange((sleepTimer) =>
      setState((prev) =>
        prev.sleepTimer === sleepTimer ? prev : { ...prev, sleepTimer },
      ),
    );
    // Told here as a pause is: with playingRef already false, the native
    // pause event that follows sees nothing to report.
    const offExpired = onSleepTimerExpired(() => {
      playingRef.current = false;
      pausedAtRef.current = Date.now();
      setState((prev) =>
        prev.isPlaying ? { ...prev, isPlaying: false } : prev,
      );
      persist();
      reportProgress(true);
      bumpProgressRevision();
    });
    return () => {
      offChange();
      offExpired();
    };
  }, [persist, reportProgress, bumpProgressRevision]);

  // The speed set in the settings, and the remembered one, follow the setting.
  const settingsRate =
    settings?.audiobookPlaybackRate ?? DEFAULT_AUDIOBOOK_PLAYBACK_RATE;
  useEffect(() => {
    if (settingsRate !== rateRef.current) applyRate(settingsRate);
  }, [settingsRate, applyRate]);

  // New skip intervals reach the lock screen while a book plays.
  const skipBack = settings?.audiobookSkipBackSeconds;
  const skipAhead = settings?.audiobookSkipForwardSeconds;
  useEffect(() => {
    if (skipBack === undefined && skipAhead === undefined) return;
    if (liveRef.current && ownsPlayer()) {
      applyAudiobookPlayerOptions().catch(() => {});
    }
  }, [skipBack, skipAhead, applyAudiobookPlayerOptions]);

  // ------------------------------------------------- owner, account, restore

  // Music took the native player: this book is no longer in it. Save where
  // it was and let it go, without touching the player music now uses.
  const letGoRef = useRef<() => void>(() => {});
  letGoRef.current = () => {
    if (!bookRef.current) return;
    if (liveRef.current) {
      reportStop(partIndexRef.current, partPositionRef.current);
    }
    persist();
    clearPlayer(false);
  };
  useEffect(
    () =>
      onAudioOwnerChange((next) => {
        if (next === "music") letGoRef.current();
      }),
    [],
  );

  // Another account: the previous one's book must not play on, or come back.
  useEffect(() => {
    const previous = previousAccountRef.current;
    previousAccountRef.current = account;
    if (previous === null || previous === account) return;
    restoredForRef.current = null;
    clearPlayer(true);
  }, [account, clearPlayer]);

  /** Takes over a native queue of `book` that played on without the app. */
  const joinSurvivingQueue = useCallback(
    async (book: Audiobook, account: string) => {
      if (!TrackPlayer) return;
      // A load started meanwhile (Play pressed) owns the book from then on.
      const seq = loadSeqRef.current;
      try {
        await ensureTrackPlayerSetup();
        const active = await TrackPlayer.getActiveTrack();
        if (active?.audiobookId !== book.id) return;
        const [queue, activeIndex, progress, playback] = await Promise.all([
          TrackPlayer.getQueue(),
          TrackPlayer.getActiveTrackIndex(),
          TrackPlayer.getProgress(),
          TrackPlayer.getPlaybackState(),
        ]);
        // Something else took over during the reads: a load, music, a logout.
        if (
          seq !== loadSeqRef.current ||
          bookRef.current?.id !== book.id ||
          liveRef.current ||
          accountRef.current !== account ||
          getAudioOwner() === "music"
        ) {
          return;
        }
        const baseIndex = book.parts.findIndex((p) => p.Id === queue[0]?.id);
        // The parts in order from there, as a load queues them.
        const inOrder =
          baseIndex >= 0 &&
          queue.every(
            (track: Track, i: number) =>
              track.audiobookId === book.id &&
              track.id === book.parts[baseIndex + i]?.Id,
          );
        if (!inOrder || activeIndex === undefined) return;
        const partIndex = baseIndex + activeIndex;
        const playing =
          playback?.state === TrackPlayerState?.Playing ||
          playback?.state === TrackPlayerState?.Buffering ||
          playback?.state === TrackPlayerState?.Loading;
        claimAudioOwner("audiobook");
        baseIndexRef.current = baseIndex;
        loadedCountRef.current = queue.length;
        liveRef.current = true;
        playingRef.current = playing;
        // Paused before the app came back: when the playback service heard
        // it, or else the last save here, which it cannot have come before,
        // so Play still asks the server after a long pause. Unknown: it asks.
        pausedAtRef.current = playing
          ? null
          : (getPlayerPausedAt() ??
            getLocalProgress(account, book.id)?.updatedAt ??
            null);
        setState((prev) => ({
          ...prev,
          isLive: true,
          isPlaying: playing,
          partIndex,
        }));
        setPosition(partIndex, progress?.position ?? 0);
        updateSleepChapterEnd();
        // Music may have put its own buttons on while the player was set up.
        await applyAudiobookPlayerOptions();
      } catch {
        // The book stays restored paused: Play loads it again.
      }
    },
    [applyAudiobookPlayerOptions, setPosition, updateSleepChapterEnd],
  );

  // The book that was loaded when the app closed comes back paused.
  useEffect(() => {
    if (!account || restoredForRef.current === account) return;
    restoredForRef.current = account;
    const session = loadSession();
    if (!session || session.account !== account || bookRef.current) return;
    const chapters = buildChapters(session.book);
    bookRef.current = session.book;
    chaptersRef.current = chapters;
    queueRef.current = session.queue;
    liveRef.current = false;
    chapterIndexRef.current = -1;
    finishedRef.current =
      getLocalProgress(account, session.book.id)?.finished ?? false;
    setState((prev) => ({
      ...prev,
      book: session.book,
      chapters,
      partIndex: session.partIndex,
      queue: session.queue,
      isLive: false,
      isPlaying: false,
      isFinished: finishedRef.current,
    }));
    setPosition(session.partIndex, session.partPosition);
    // Android's service outlives the app and can still play this book: the
    // app joins it where it is, or its Play would restart the queue behind.
    if (Platform.OS === "android") joinSurvivingQueue(session.book, account);
  }, [account, setPosition, joinSurvivingQueue]);

  // Positions saved while offline go to the server once it is reachable.
  useEffect(() => {
    if (isOffline || !api || !account) return;
    const pending = getAllLocalProgress(account).filter(
      (entry) => entry.pendingSyncItemId,
    );
    if (pending.length === 0) return;
    (async () => {
      for (const { bookId } of pending) {
        // Read as it is now: a request out for another book may have let it
        // be saved again. A save made while a request was out is newer: it is
        // sent in turn, still pending only if the book stayed in that part.
        // Left pending online, it would go out at the next reconnection, over
        // what another device played since.
        let entry = getLocalProgress(account, bookId);
        for (
          let sends = 0;
          entry?.pendingSyncItemId && sends < AUDIOBOOK_SYNC_MAX_SENDS;
          sends += 1
        ) {
          try {
            await getSessionApi(api).reportPlaybackStopped({
              playbackStopInfo: {
                ItemId: entry.pendingSyncItemId,
                PositionTicks: secondsToTicksExact(entry.partPosition),
              },
            });
          } catch {
            // Tried again the next time the server comes back.
            break;
          }
          const now = getLocalProgress(account, entry.bookId);
          if (now?.updatedAt === entry.updatedAt) {
            setLocalProgress(account, {
              ...now,
              pendingSyncItemId: null,
              // This very save, a place picked in it included, was sent.
              pickedAt: null,
              told: {
                partIndex: entry.partIndex,
                partPosition: entry.partPosition,
              },
            });
            break;
          }
          entry = now;
        }
      }
      invalidateBooks();
    })();
  }, [isOffline, api, account, invalidateBooks]);

  const value = useMemo<AudiobookPlayerContextType>(
    () => ({
      ...state,
      playBook,
      play,
      pause,
      togglePlayPause,
      seekTo,
      skipBy,
      skipBackward,
      skipForward,
      nextChapter,
      previousChapter,
      jumpToChapter,
      setRate,
      setSleepTimer,
      stop,
      addToQueue,
      playNext,
      removeFromQueue,
      moveInQueue,
      clearQueue,
      playFromQueue,
      markFinished,
      markUnfinished,
      addBookmark,
      removeBookmark,
      getBookmarks,
    }),
    [
      state,
      playBook,
      play,
      pause,
      togglePlayPause,
      seekTo,
      skipBy,
      skipBackward,
      skipForward,
      nextChapter,
      previousChapter,
      jumpToChapter,
      setRate,
      setSleepTimer,
      stop,
      addToQueue,
      playNext,
      removeFromQueue,
      moveInQueue,
      clearQueue,
      playFromQueue,
      markFinished,
      markUnfinished,
      addBookmark,
      removeBookmark,
      getBookmarks,
    ],
  );

  return (
    <AudiobookPlayerContext.Provider value={value}>
      <AudiobookProgressContext.Provider value={progress}>
        {children}
      </AudiobookProgressContext.Provider>
    </AudiobookPlayerContext.Provider>
  );
};

export const AudiobookPlayerProvider: React.FC<Props> = Platform.isTV
  ? TVAudiobookPlayerProvider
  : MobileAudiobookPlayerProvider;
