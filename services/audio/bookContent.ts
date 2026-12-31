import { PlaystateCommand } from "@jellyfin/sdk/lib/generated-client/models";
import {
  AUDIOBOOK_AUTO_REWIND_STEPS,
  AUDIOBOOK_CHAPTER_STOP_SETTLE_SECONDS,
  AUDIOBOOK_LOCAL_SAVE_INTERVAL_MS,
  AUDIOBOOK_LOOKAHEAD_MAX_BYTES,
  AUDIOBOOK_RESUME_CHECK_MIN_PAUSE_MS,
  AUDIOBOOK_RESUME_CHECK_TIMEOUT_MS,
  AUDIOBOOK_SLEEP_FADE_MS,
} from "@/constants/Audiobooks";
import type { AudioRemoteControls } from "@/modules/mpv-player/src/audio/Audio.types";
import { accountKeyFor } from "@/utils/accountKey";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { effectiveSettingsAtom } from "@/utils/atoms/settings";
import { followLocalStart } from "@/utils/audio/localStarts";
import {
  type Audiobook,
  type AudiobookChapter,
  bookDuration,
  buildChapters,
  chapterIndexAt,
  chapterSkipTarget,
  lacksPartDetail,
  locateBookPosition,
  partOffsets,
  ticksToSecondsExact,
  toBookPosition,
} from "@/utils/audiobooks/books";
import { readBookParts } from "@/utils/audiobooks/detail";
import { audiobookFileExtension } from "@/utils/audiobooks/fileExtension";
import { audiobookCoverUrl } from "@/utils/audiobooks/images";
import {
  isServerAhead,
  type ResumePoint,
  resolveResumePoint,
  serverResumePoint,
} from "@/utils/audiobooks/progress";
import {
  autoRewindSeconds,
  SLEEP_TIMER_OFF,
  type SleepTimer,
} from "@/utils/audiobooks/sleepTimer";
import {
  addBookmark,
  clearSession,
  getLocalProgress,
  loadSession,
  removeLocalProgress,
  removeBookmark as removeStoredBookmark,
  saveSession,
  setLocalProgress,
} from "@/utils/audiobooks/storage";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";
import { trackArtwork } from "@/utils/jellyfin/image/trackArtwork";
import { generateAudioProfile } from "@/utils/profiles/audio";
import { store } from "@/utils/store";
import { isVideoSessionOpen } from "@/utils/videoSession";
import { type AudioSession, audioSession } from "./AudioSession";

// Read by the TV output too, which this module cannot be imported from: it lives with the book.
export { canCastBook } from "@/utils/audiobooks/books";

export interface BookContentDeps {
  session: AudioSession;
  /** The book read again from the server, the time limit on the request itself; null when it cannot be read. */
  readBook: (book: Audiobook, timeoutMs: number) => Promise<Audiobook | null>;
  /** The account local progress is kept under, null when signed out. */
  account: () => string | null;
  now: () => number;
  /** No network or no server: the resume check is skipped, as the old player did. */
  isOffline?: () => boolean;
  /** The book with its chapters and people, for a book from a list that lacks them; the book itself when the server cannot tell more. */
  withDetail?: (book: Audiobook) => Promise<Audiobook>;
}

export interface BookState {
  book: Audiobook | null;
  chapters: AudiobookChapter[];
  error: string | null;
  sleepTimer: SleepTimer;
  /** Books to play after this one, in order. */
  queue: Audiobook[];
  /** The loaded book is finished: played to its end. */
  isFinished: boolean;
  /** Bumped when bookmarks changed. */
  bookmarksRevision: number;
  /** Bumped when a place is saved for good (a pause, an end, a stop, a mark), not at each periodic save. */
  progressRevision: number;
}

export interface ResumeBookOptions {
  position?: number;
  fromStart?: boolean;
}

/** The smallest pause after which play asks again: the first rewind step or the server check, whichever comes first. */
const ASK_PLAY_AFTER_PAUSED_MS = Math.min(
  ...AUDIOBOOK_AUTO_REWIND_STEPS.map((step) => step.pausedForMs),
  AUDIOBOOK_RESUME_CHECK_MIN_PAUSE_MS,
);

export const createBookContent = ({
  session,
  readBook,
  account,
  now,
  isOffline = () => false,
  withDetail = async (book) => book,
}: BookContentDeps) => {
  let state: BookState = {
    book: null,
    chapters: [],
    error: null,
    sleepTimer: SLEEP_TIMER_OFF,
    queue: [],
    isFinished: false,
    bookmarksRevision: 0,
    progressRevision: 0,
  };
  const listeners = new Set<() => void>();
  const setState = (next: Partial<BookState>) => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };

  /** The library reads the saved places again, whoever paused, ended or marked the book. */
  const tellProgress = () =>
    setState({ progressRevision: state.progressRevision + 1 });

  let pausedAt: number | null = null;
  let lastSaveAt = Number.NEGATIVE_INFINITY;
  let shownChapter = -1;
  // The book's end is handled once per load.
  let ended = false;
  // The end of chapter timer waits for the end of the part's file.
  let stopsAtPartEnd = false;
  // Where that timer stops inside the part's file, in the book, null when it does not.
  let chapterStop: number | null = null;
  // The timer a TV that took the book left behind: back with a book the TV did not play.
  let timerLeft: SleepTimer | null = null;
  // Back on the phone, or its part started again there, it is set once the book plays.
  let timerToArm = false;
  // That end came: settled on the session's next snapshot.
  let timerSpentAtPartEnd = false;
  // The book's last place, kept for the moment music takes the session; null
  // once the place is saved on purpose.
  let lastPlace: {
    owner: string | null;
    partIndex: number;
    partPosition: number;
  } | null = null;
  // The book a new one took the session from: its last reports are its own.
  let outgoing: Audiobook | null = null;
  // The account the book belongs to; another one lets it go.
  let seenAccount: string | null = null;
  // The book whose detail is being read before it loads.
  let loadingBookId: string | null = null;
  // Bumped by every gesture, so a play waiting on the server gives way to a later pause.
  let intent = 0;
  // Bumped by every book asked for or let go: an older one still being read does not load over it.
  let opening = 0;
  // Whether that book is still the latest thing asked for: a Play on music since then, or a stop of it, comes first.
  let isLatestPlay = () => true;
  let pauses = 0;

  // With the admin's locks and the defaults, as the in-app controls read them.
  const settings = () => store.get(effectiveSettingsAtom);
  const isBook = () => session.getSnapshot().kind === "book";
  const isPlaying = () => {
    const snapshot = session.getSnapshot();
    return snapshot.kind === "book" && snapshot.playWhenReady;
  };
  const partIndexNow = () => session.getSnapshot().index;

  const bookPosition = () => {
    const { book, chapters } = state;
    if (!book) return { position: 0, duration: 0, chapterIndex: -1 };
    const position = isBook() ? sessionBookPosition(book) : localPosition(book);
    return {
      position,
      duration: bookDuration(book),
      chapterIndex: chapterInPlay(chapters, position),
    };
  };

  /** The session's place in the book; a file running past the server's length stays in its part. */
  const sessionBookPosition = (book: Audiobook) => {
    const index = partIndexNow();
    const length = ticksToSecondsExact(book.parts[index]?.RunTimeTicks);
    const inPart = session.getPosition();
    return toBookPosition(
      book,
      index,
      length > 0 ? Math.min(inPart, length) : inPart,
    );
  };

  /** The chapter at a place, never one of a part after the one playing. */
  const chapterInPlay = (chapters: AudiobookChapter[], position: number) => {
    const index = chapterIndexAt(chapters, position);
    if (!isBook() || index < 0) return index;
    const part = partIndexNow();
    if (chapters[index].partIndex <= part) return index;
    return chapters.findLastIndex((chapter) => chapter.partIndex <= part);
  };

  /** Where the device last saved the book, in the book. */
  const localPosition = (book: Audiobook) => {
    const point = resolveResumePoint(
      book,
      getLocalProgress(account(), book.id),
    );
    return toBookPosition(book, point.partIndex, point.partPosition);
  };

  /**
   * What the server has not heard yet: offline, this part; online, only while
   * still in the part that was pending, since the server hears the others live.
   */
  const pendingPart = (
    book: Audiobook,
    partIndex: number,
    pending: string | null | undefined,
  ) => {
    const partId = book.parts[partIndex]?.Id ?? null;
    if (isOffline()) return partId;
    return pending && pending === partId ? pending : null;
  };

  /** The session's stop for the book it plays: one still being read keeps its turn. */
  const stopSession = () => {
    const keepsTurn = isLatestPlay();
    const stopping = session.stop();
    if (keepsTurn) isLatestPlay = session.claimPlay();
    return stopping;
  };

  const persist = (
    extra: { pickedAt?: number | null; partPosition?: number } = {},
  ) => {
    const { book } = state;
    const owner = account();
    // Signed in as another account and not followed yet: the book is not its own.
    if (!book || !owner || owner !== seenAccount || !isBook()) return;
    const previous = getLocalProgress(owner, book.id);
    const partIndex = partIndexNow();
    setLocalProgress(owner, {
      ...previous,
      bookId: book.id,
      partIndex,
      partPosition: session.getPosition(),
      updatedAt: now(),
      finished: state.isFinished,
      pendingSyncItemId: pendingPart(
        book,
        partIndex,
        previous?.pendingSyncItemId,
      ),
      ...extra,
    });
    // The book and its queue, for the next launch.
    saveSession({
      account: owner,
      book,
      partIndex,
      partPosition: extra.partPosition ?? session.getPosition(),
      queue: state.queue,
    });
    lastSaveAt = now();
  };

  /** At launch: the book this account left, paused where it was; another account's stays away. */
  const restoreBook = () => {
    if (state.book) return;
    const saved = loadSession();
    if (!saved || saved.account !== account()) return;
    // Paused when it was last saved: Play weighs that pause as one made here.
    pausedAt =
      getLocalProgress(saved.account, saved.book.id)?.updatedAt ?? null;
    setState({
      book: saved.book,
      chapters: buildChapters(saved.book),
      queue: saved.queue,
      isFinished: !!getLocalProgress(saved.account, saved.book.id)?.finished,
    });
  };

  /**
   * The cover of the part playing, at the address its track was loaded with:
   * another one makes the engine drop it and fetch it again. A part without a
   * cover of its own shows the book's.
   */
  const coverPlaying = (book: Audiobook) => {
    const api = store.get(apiAtom);
    const own = trackArtwork(api, book.parts[partIndexNow()]);
    if (own.artworkUrl) return own;
    const artworkUrl = audiobookCoverUrl(api, book) ?? undefined;
    return {
      artworkUrl,
      artworkHeaders: getJellyfinHeadersForUrl(artworkUrl, api?.basePath),
    };
  };

  /** Shows the chapter playing on the lock screen; true when it changed. */
  const showChapter = (force = false): boolean => {
    const { book, chapters } = state;
    if (!book || !isBook()) return false;
    const index = bookPosition().chapterIndex;
    if (index < 0 || (index === shownChapter && !force)) return false;
    shownChapter = index;
    void session.setNowPlaying({
      title: chapters[index].title,
      artist: book.authors.join(", ") || undefined,
      album: book.title,
      // It replaces all the lock screen shows of the track, the cover included.
      ...coverPlaying(book),
    });
    return true;
  };

  /** The end of the chapter playing, where the session stops for the chapter timer. */
  const armChapterStop = (bookPositionSeconds?: number) => {
    const { book, chapters, sleepTimer } = state;
    if (!book || sleepTimer.mode !== "chapter" || !isBook()) return;
    const position = bookPositionSeconds ?? bookPosition().position;
    // Past the server's length, the file playing is still this part's.
    const chapter = chapters[chapterInPlay(chapters, position)];
    if (!chapter) return;
    const partIndex = partIndexNow();
    const offset = partOffsets(book)[partIndex];
    const partEnd =
      offset + ticksToSecondsExact(book.parts[partIndex]?.RunTimeTicks);
    // A chapter that ends with its part stops where the file really ends: the
    // server's length can run past it, and a stop point there is never reached.
    stopsAtPartEnd = chapter.partIndex === partIndex && chapter.end >= partEnd;
    chapterStop =
      !stopsAtPartEnd && chapter.partIndex === partIndex ? chapter.end : null;
    if (stopsAtPartEnd) {
      void session
        .setStopAt(null)
        .then(() => session.setSleepTimer("endOfTrack"));
      return;
    }
    // A chapter that ends in a later part stops there once that part plays.
    void session.setStopAt(chapterStop === null ? null : chapterStop - offset);
  };

  /** Another chapter, whatever moved there (the lock screen's bar too): the end of chapter timer follows it. */
  const followChapter = () => {
    const changed = showChapter();
    // The chapter after the stop shows a hair before it, and until the output
    // says it stopped there: that stop stays, unless the place is well past it.
    const follows =
      chapterStop !== null &&
      state.chapters[shownChapter]?.start === chapterStop
        ? bookPosition().position >=
          chapterStop + AUDIOBOOK_CHAPTER_STOP_SETTLE_SECONDS
        : changed;
    if (follows) armChapterStop();
  };

  // The time a duration timer has left, counted as the engine does: only
  // while the book is heard. The engine loses its own count when it stops.
  let sleepLeftMs = 0;
  let sleepCountedAt: number | null = null;
  const countSleepTime = () => {
    if (sleepCountedAt !== null) sleepLeftMs -= now() - sleepCountedAt;
    sleepCountedAt = session.getSnapshot().state === "playing" ? now() : null;
  };

  /** The time left as the screens show it, told as the book plays on. */
  const showSleepTime = () => {
    const { sleepTimer } = state;
    if (sleepTimer.mode !== "duration") return;
    countSleepTime();
    const remainingMs = Math.max(0, sleepLeftMs);
    if (remainingMs !== sleepTimer.remainingMs)
      setState({ sleepTimer: { ...sleepTimer, remainingMs } });
  };

  /** Stopped (a video opened), the engine forgot the timer still shown: set again for what it had left. */
  const rearmSleepTimer = async () => {
    const { sleepTimer } = state;
    if (sleepTimer.mode !== "duration") return;
    if (session.getSnapshot().sleepTimer.mode !== "off") return;
    await setBookSleepTimer(
      sleepLeftMs > 0
        ? { ...sleepTimer, remainingMs: sleepLeftMs }
        : SLEEP_TIMER_OFF,
    );
  };

  const remoteControls = (): AudioRemoteControls => {
    const current = settings();
    return {
      kind: "book",
      skipBackSeconds: current?.audiobookSkipBackSeconds ?? 0,
      skipForwardSeconds: current?.audiobookSkipForwardSeconds ?? 0,
      askPlayAfterPausedMs: ASK_PLAY_AFTER_PAUSED_MS,
    };
  };

  /** Fetches the part after the one playing into the audio cache, when small enough, as the old player did. */
  const cacheNextPart = async () => {
    const { book } = state;
    const api = store.get(apiAtom);
    const userId = store.get(userAtom)?.Id;
    const next = book?.parts[partIndexNow() + 1];
    if (settings()?.audiobookCacheNextPart === false || isOffline()) return;
    if (!api || !userId || !next?.Id) return;
    // Required on first use: AudioStorage loads the native downloader.
    const audioStorage =
      require("@/providers/AudioStorage") as typeof import("@/providers/AudioStorage");
    if (
      audioStorage.getLocalPath(next.Id) ||
      audioStorage.isDownloading(next.Id)
    )
      return;
    try {
      const stream = await getAudioStreamUrl(
        api,
        userId,
        next.Id,
        generateAudioProfile(),
      );
      // A live transcode is no file to keep.
      if (!stream?.url || stream.isTranscoding) return;
      const size = stream.mediaSource?.Size ?? 0;
      // At most half the cache, so a part never pushes out everything else.
      const cacheBytes =
        ((settings()?.audioMaxCacheSizeMB ?? 500) * 1024 * 1024) / 2;
      if (!size || size > Math.min(AUDIOBOOK_LOOKAHEAD_MAX_BYTES, cacheBytes))
        return;
      await audioStorage.downloadTrack(next.Id, stream.url, {
        permanent: false,
        kind: "audiobook",
        container: audiobookFileExtension(stream.mediaSource?.Container),
        headers: getJellyfinHeadersForUrl(stream.url, api.basePath),
      });
      session.rearmNext(next.Id);
    } catch {
      // Caching ahead is best effort: the part streams instead.
    }
  };

  /** Puts the book on the session from a part and a place in it. */
  const load = async (
    book: Audiobook,
    partIndex: number,
    partPosition: number,
    play: boolean,
    unasked = false,
  ) => {
    // The book playing until now keeps where it was, as when music comes.
    if (state.book && state.book.id !== book.id && isBook()) {
      persist();
      outgoing = state.book;
    }
    setState({
      book,
      chapters: buildChapters(book),
      error: null,
      isFinished: false,
    });
    ended = false;
    pausedAt = null;
    shownChapter = -1;
    await session.playEntries("book", book.parts, {
      index: partIndex,
      startSeconds: partPosition,
      play,
      rate: settings()?.audiobookPlaybackRate,
      unasked,
    });
    // Music, or another book, took the session while this one started: the controls are its own.
    if (!isBook() || state.book?.id !== book.id) return;
    await session.setRemoteControls(remoteControls());
    showChapter(true);
    armChapterStop(toBookPosition(book, partIndex, partPosition));
    persist();
    void cacheNextPart();
    await rearmSleepTimer();
  };

  const loadAt = (book: Audiobook, position: number, play: boolean) => {
    const target = locateBookPosition(book, Math.max(position, 0));
    return load(book, target.partIndex, target.partPosition, play);
  };

  /** The server's point when another device listened since this one, else null. */
  const serverPointAhead = async (
    book: Audiobook,
  ): Promise<{ book: Audiobook; point: ResumePoint } | null> => {
    const owner = account();
    if (!owner || isOffline()) return null;
    const local = getLocalProgress(owner, book.id);
    if (!local) return null;
    const fresh = await readBook(book, AUDIOBOOK_RESUME_CHECK_TIMEOUT_MS).catch(
      () => null,
    );
    if (!fresh) return null;
    const point = serverResumePoint(fresh);
    // A move made here while the server was asked is newer than its answer.
    if (getLocalProgress(owner, book.id)?.updatedAt !== local.updatedAt) {
      return null;
    }
    return isServerAhead(fresh, point, local) ? { book: fresh, point } : null;
  };

  const rewindFor = (pausedForMs: number) =>
    settings()?.audiobookAutoRewind === false
      ? 0
      : autoRewindSeconds(pausedForMs);

  const play = async () => {
    const { book } = state;
    if (!book) return;
    const asked = ++intent;
    const pausedFor =
      pausedAt === null ? Number.POSITIVE_INFINITY : now() - pausedAt;

    // Another device may have listened since this one paused: its point wins,
    // stepped back by its age, or this one would send the server back.
    if (!isPlaying() && pausedFor >= AUDIOBOOK_RESUME_CHECK_MIN_PAUSE_MS) {
      const filmBefore = isVideoSessionOpen();
      const ahead = await serverPointAhead(book);
      if (asked !== intent || state.book?.id !== book.id) return;
      // A film opened here meanwhile: no book under it. On a TV, the book plays on its own.
      const filmCame = !filmBefore && isVideoSessionOpen();
      if (filmCame && session.getSnapshot().output === "phone") return;
      if (ahead) {
        const { point } = ahead;
        // A book finished elsewhere starts over.
        if (point.finished) return load(ahead.book, 0, 0, true);
        const age = point.at === null ? 0 : now() - point.at;
        const position =
          toBookPosition(ahead.book, point.partIndex, point.partPosition) -
          rewindFor(age);
        return loadAt(ahead.book, position, true);
      }
    }

    if (!isBook() || !session.getSnapshot().live) {
      const position = bookPosition().position;
      // A book played to its end starts over.
      if (position >= bookDuration(book) - 1) return load(book, 0, 0, true);
      const saved = getLocalProgress(account(), book.id);
      const rewind = saved ? rewindFor(now() - saved.updatedAt) : 0;
      return loadAt(book, position - rewind, true);
    }

    if (pausedAt !== null) {
      const rewind = rewindFor(now() - pausedAt);
      if (rewind > 0) await seekTo(bookPosition().position - rewind, false);
      if (asked !== intent) return;
    }
    // Refused only when the engine is gone: Play stays there to tap again.
    const played = await session.play().then(
      () => true,
      () => false,
    );
    if (!played) {
      await session.pause().catch(() => {});
      return;
    }
    pausedAt = null;
  };

  const pause = async () => {
    intent++;
    pauses++;
    if (!isBook()) return;
    await session.pause();
    pausedAt = now();
    persist();
  };

  const toggle = () => (isPlaying() ? pause() : play());

  /** Closes the book, as the mini player's swipe asks: its place is saved, the output let go. */
  const stop = async () => {
    persist();
    // A book the session no longer has (finished, failed, its server moved) closes too.
    const stopping = isBook() ? session.stop() : undefined;
    clearBook();
    tellProgress();
    await stopping;
  };

  const seekTo = async (bookPositionSeconds: number, picked: boolean) => {
    const { book } = state;
    if (!book) return;
    const position = Math.min(
      Math.max(bookPositionSeconds, 0),
      bookDuration(book),
    );
    const target = locateBookPosition(book, position);
    if (!isBook() || !session.getSnapshot().live) {
      await load(book, target.partIndex, target.partPosition, false);
      // Not heard by the server yet: its older place is not another device's.
      if (picked && state.book?.id === book.id) persist({ pickedAt: now() });
      return;
    }
    if (target.partIndex === partIndexNow()) {
      await session.seekTo(target.partPosition);
    } else {
      await session.jumpToIndex(target.partIndex, {
        startSeconds: target.partPosition,
      });
    }
    settleSeek(position, picked);
  };

  const settleSeek = (position: number, picked: boolean) => {
    armChapterStop(position);
    showChapter();
    // A place picked by hand is where Play starts: no step back for the pause before it.
    if (picked) pausedAt = null;
    persist(picked ? { pickedAt: now() } : {});
  };

  /** To a place of the file that plays, even past the length the server says. */
  const seekInPart = async (book: Audiobook, partPosition: number) => {
    const place = Math.max(partPosition, 0);
    const position = toBookPosition(book, partIndexNow(), place);
    await session.seekTo(place);
    settleSeek(position, true);
  };

  const resumeBook = async (
    listed: Audiobook,
    options: ResumeBookOptions = {},
  ) => {
    if (listed.parts.length === 0) return;
    const asked = ++intent;
    const request = ++opening;
    const owner = account();
    loadingBookId = listed.id;
    isLatestPlay = session.claimPlay();
    // A song asked for just before may have set its own: the book playing goes on until this one is read.
    if (isBook()) session.setRemoteControls(remoteControls()).catch(() => {});
    const book =
      lacksPartDetail(listed) && state.book?.id !== listed.id
        ? await detailed(listed)
        : listed;
    // Another book, or another account, came meanwhile: this one is not wanted any more.
    if (request !== opening) return;
    loadingBookId = null;
    if (owner !== account()) return;
    if (!isLatestPlay()) {
      // The books queued behind it go with it, as when music takes over a book loaded.
      if (!state.book) setState({ queue: [] });
      return;
    }
    // A Pause while the detail was read: the book loads, and stays paused.
    const playing = asked === intent;
    // Marked finished meanwhile: it does not load, it stays finished.
    if (!playing && getLocalProgress(account(), book.id)?.finished) return;
    if (state.book?.id === book.id && isBook()) {
      if (options.position !== undefined) await seekTo(options.position, true);
      else if (options.fromStart) await seekTo(0, true);
      if (playing && !isPlaying()) await play();
      return;
    }
    // A book queued to come later starts now: it leaves the queue.
    if (state.queue.some((queued) => queued.id === book.id)) {
      setState({
        queue: state.queue.filter((queued) => queued.id !== book.id),
      });
    }
    if (options.position !== undefined) {
      return loadAt(book, options.position, playing);
    }
    if (options.fromStart) return load(book, 0, 0, playing);
    const point = resolveResumePoint(
      book,
      getLocalProgress(account(), book.id),
    );
    // A finished book starts over.
    if (point.finished) return load(book, 0, 0, playing);
    return load(book, point.partIndex, point.partPosition, playing);
  };

  /** A book pressed here: songs another client adds while it is read wait for it. */
  const startBook = (listed: Audiobook, options?: ResumeBookOptions) => {
    const started = resumeBook(listed, options);
    const request = opening;
    // The claim is read again each time: closing another book gives this one a new claim.
    const endStart = followLocalStart(
      () => request === opening && isLatestPlay(),
    );
    return started.finally(endStart);
  };

  const seekBook = (bookPositionSeconds: number) =>
    seekTo(bookPositionSeconds, true);
  const skipBook = (seconds: number) =>
    seekTo(bookPosition().position + seconds, true);
  const jumpToChapter = async (chapterIndex: number) => {
    const chapter = state.chapters[chapterIndex];
    if (chapter) await seekTo(chapter.start, true);
  };
  const skipChapter = async (direction: "next" | "previous") => {
    const target = chapterSkipTarget(
      state.chapters,
      bookPosition().position,
      direction,
    );
    if (target !== null) await seekTo(target, true);
  };
  const nextChapter = () => skipChapter("next");
  const previousChapter = () => skipChapter("previous");

  /** Plays at a speed the output can do: the phone 0.5 to 3, a TV maybe none. */
  const setBookRate = async (rate: number) => {
    const range = session.getSnapshot().features.rate;
    if (!range) return;
    await session.setRate(Math.min(Math.max(rate, range.min), range.max));
  };

  /** The book plays at the speed in the settings, whatever screen or lock changed it. */
  const followRateSetting = () => {
    const wanted = settings()?.audiobookPlaybackRate;
    if (!wanted || !isBook() || wanted === session.getSnapshot().rate) return;
    setBookRate(wanted).catch(() => {});
  };

  /** A book from a list, with its chapters; offline it plays as listed. */
  const detailed = async (listed: Audiobook) =>
    isOffline() ? listed : await withDetail(listed).catch(() => listed);

  /** The last part played out: the book is finished, and the queue goes on, from where each book was left. */
  const finishBook = (book: Audiobook) => {
    const owner = account();
    const lastIndex = book.parts.length - 1;
    if (owner) {
      setLocalProgress(owner, {
        ...getLocalProgress(owner, book.id),
        bookId: book.id,
        partIndex: lastIndex,
        partPosition: ticksToSecondsExact(book.parts[lastIndex]?.RunTimeTicks),
        updatedAt: now(),
        finished: true,
      });
    }
    // An end of chapter timer ends with the book: the next one waits, paused.
    const timerEnds = state.sleepTimer.mode === "chapter";
    setState({
      isFinished: true,
      ...(timerEnds ? { sleepTimer: SLEEP_TIMER_OFF } : {}),
    });
    tellProgress();
    const [next, ...rest] = state.queue;
    if (!next) return;
    setState({ queue: rest });
    const nextFrom = book.id;
    const pausesBefore = pauses;
    void (async () => {
      // Queued from a list, it may lack its chapters: read as a book played from there.
      const book = lacksPartDetail(next) ? await detailed(next) : next;
      if (state.book?.id !== nextFrom) return;
      const point = resolveResumePoint(book, getLocalProgress(owner, book.id));
      const playing = !timerEnds && pauses === pausesBefore;
      const { partIndex, partPosition } = point;
      if (point.finished) await load(book, 0, 0, playing, true);
      else await load(book, partIndex, partPosition, playing, true);
    })();
  };

  // The book queue: the old player's rules, moved.
  // With nothing loaded there is nothing to wait for; a book still being read for its start counts as loaded.
  const bookAhead = () => state.book?.id ?? loadingBookId;
  const addToQueue = (book: Audiobook) => {
    if (!bookAhead()) return void startBook(book);
    if (bookAhead() === book.id) return;
    if (state.queue.some((queued) => queued.id === book.id)) return;
    setState({ queue: [...state.queue, book] });
  };
  const playNext = (book: Audiobook) => {
    if (!bookAhead()) return void startBook(book);
    if (bookAhead() === book.id) return;
    setState({
      queue: [book, ...state.queue.filter((queued) => queued.id !== book.id)],
    });
  };
  const removeFromQueue = (index: number) =>
    setState({ queue: state.queue.filter((_, i) => i !== index) });
  const moveInQueue = (from: number, to: number) => {
    const queue = [...state.queue];
    const [moved] = queue.splice(from, 1);
    if (!moved) return;
    queue.splice(to, 0, moved);
    setState({ queue });
  };
  const clearQueue = () => setState({ queue: [] });
  const playFromQueue = (index: number) => {
    const book = state.queue[index];
    if (!book) return;
    setState({ queue: state.queue.filter((_, i) => i !== index) });
    void startBook(book);
  };

  /**
   * The device's part of marking a book finished: the loaded book ends here,
   * as if played out, nothing of it plays on. The server is told by the provider.
   */
  const markFinishedHere = async (book: Audiobook) => {
    // Read before the stop: another account can sign in while it ends.
    const owner = account();
    const lastIndex = book.parts.length - 1;
    const end = ticksToSecondsExact(book.parts[lastIndex]?.RunTimeTicks);
    if (loadingBookId === book.id) intent++;
    if (state.book?.id === book.id) {
      intent++;
      ended = true;
      setState({ isFinished: true, sleepTimer: SLEEP_TIMER_OFF });
      if (isBook()) await stopSession();
    }
    setLocalProgress(owner, {
      bookId: book.id,
      partIndex: lastIndex,
      partPosition: end,
      updatedAt: now(),
      finished: true,
    });
    tellProgress();
  };
  /** The device's part of marking a book unfinished: a loaded book that was finished starts over. */
  const markUnfinishedHere = async (book: Audiobook) => {
    const owner = account();
    removeLocalProgress(owner, book.id);
    if (state.book?.id === book.id && state.isFinished) {
      intent++;
      setState({ isFinished: false });
      setLocalProgress(owner, {
        bookId: book.id,
        partIndex: 0,
        partPosition: 0,
        updatedAt: now(),
        finished: false,
      });
      // Saved at the start at once: the session would bring it back at its
      // end after a restart, and its ended queue would save the end again.
      if (owner) {
        saveSession({
          account: owner,
          book,
          partIndex: 0,
          partPosition: 0,
          queue: state.queue,
        });
      }
      lastPlace = null;
      if (isBook()) await stopSession();
    }
    tellProgress();
  };

  /** A bookmark at the place a screen shows, the one playing by default, with the chapter's title. */
  const addBookmarkHere = (position = bookPosition().position) => {
    const { book, chapters } = state;
    if (!book) return null;
    const chapterIndex = chapterInPlay(chapters, position);
    const bookmark = addBookmark(
      account(),
      book.id,
      position,
      chapters[chapterIndex]?.title ?? null,
    );
    setState({ bookmarksRevision: state.bookmarksRevision + 1 });
    return bookmark;
  };
  const removeBookmark = (bookId: string, bookmarkId: string) => {
    removeStoredBookmark(account(), bookId, bookmarkId);
    setState({ bookmarksRevision: state.bookmarksRevision + 1 });
  };

  const setBookSleepTimer = async (timer: SleepTimer) => {
    stopsAtPartEnd = false;
    setState({ sleepTimer: timer });
    if (timer.mode === "chapter") {
      await session.setSleepTimer(null);
      armChapterStop();
      return;
    }
    if (timer.mode === "duration") {
      countSleepTime();
      sleepLeftMs = timer.remainingMs;
    }
    await session.setStopAt(null);
    await session.setSleepTimer(
      timer.mode === "duration"
        ? { durationMs: timer.remainingMs, fadeMs: AUDIOBOOK_SLEEP_FADE_MS }
        : null,
    );
  };

  const handleBookRemoteRequest = (request: "next" | "previous" | "play") => {
    if (request === "play") void play();
    else void skipChapter(request);
  };

  /** A Playstate command another device sent through the server's socket. */
  const handleServerCommand = (data: unknown) => {
    // The socket is one for the app: a film on screen, or music, has its own.
    // A book left alone since the launch plays nothing to act on.
    const { book } = state;
    if (!book || !isBook() || !session.getSnapshot().live) return;
    if (isVideoSessionOpen()) return;
    const command = data as {
      Command?: string;
      SeekPositionTicks?: number | null;
    } | null;
    switch (command?.Command) {
      case PlaystateCommand.PlayPause:
        void toggle();
        break;
      case PlaystateCommand.Pause:
        void pause();
        break;
      case PlaystateCommand.Unpause:
        void play();
        break;
      case PlaystateCommand.Stop:
        void stop();
        break;
      case PlaystateCommand.Seek:
        // The server knows the part as the item playing.
        if (typeof command.SeekPositionTicks === "number") {
          void seekInPart(book, ticksToSecondsExact(command.SeekPositionTicks));
        }
        break;
    }
  };

  const attach = () => {
    seenAccount = account();
    restoreBook();
    const unsubscribe = session.subscribeEvents((event) => {
      if (!isBook()) return;
      switch (event.type) {
        case "remoteRequest":
          handleBookRemoteRequest(event.request);
          break;
        case "advanced":
          armChapterStop();
          showChapter();
          void cacheNextPart();
          break;
        case "sleepTimer":
          // At a part's end, the session's snapshot is not at its new place
          // yet: the timer is settled once it is.
          if (stopsAtPartEnd) {
            timerSpentAtPartEnd = true;
            break;
          }
          // The output paused itself: the timer is spent, the place kept.
          pausedAt = now();
          setState({ sleepTimer: SLEEP_TIMER_OFF });
          persist({ partPosition: event.positionSeconds });
          break;
        case "error":
          if (event.slot !== "current") break;
          // The session tries the part again, from the server: its copy on the
          // phone failed, and the engine's stop at the chapter's end with it.
          if (session.getSnapshot().state !== "error") {
            timerToArm = true;
            break;
          }
          setState({ error: event.message });
          void stopSession();
          break;
      }
    });
    // New skips reach the lock screen while the book plays, not at the next load.
    let sentControls = remoteControls();
    let rateSetting = settings()?.audiobookPlaybackRate;
    const unsubscribeSettings = store.sub(effectiveSettingsAtom, () => {
      // Only when it changed: a TV can play at a speed of its own.
      const rate = settings()?.audiobookPlaybackRate;
      if (rate !== rateSetting) {
        rateSetting = rate;
        followRateSetting();
      }
      const controls = remoteControls();
      const same =
        controls.skipBackSeconds === sentControls.skipBackSeconds &&
        controls.skipForwardSeconds === sentControls.skipForwardSeconds;
      sentControls = controls;
      if (!same && isBook()) {
        session.setRemoteControls(controls).catch(() => {});
      }
    });
    // Progress is not an event of the session: its position is.
    const unsubscribePosition = session.subscribePosition(() => {
      if (!isBook()) return;
      lastPlace = {
        owner: account(),
        partIndex: partIndexNow(),
        partPosition: session.getPosition(),
      };
      followChapter();
      showSleepTime();
      if (now() - lastSaveAt >= AUDIOBOOK_LOCAL_SAVE_INTERVAL_MS) persist();
    });
    // What the server heard from this device: another device's point is
    // weighed against it on resume.
    const unsubscribeReports = session.subscribeReports((report, sentAt) => {
      const book = [state.book, outgoing].find((candidate) =>
        candidate?.parts.some((item) => item.Id === report.itemId),
      );
      const owner = account();
      if (!book || !owner) return;
      const partIndex = book.parts.findIndex(
        (part) => part.Id === report.itemId,
      );
      const saved = getLocalProgress(owner, book.id);
      if (partIndex < 0 || !saved) return;
      setLocalProgress(owner, {
        ...saved,
        told: {
          partIndex,
          partPosition: ticksToSecondsExact(report.positionTicks),
        },
        // Heard since the place was picked: the server has it now.
        pickedAt:
          saved.pickedAt != null && sentAt >= saved.pickedAt
            ? null
            : saved.pickedAt,
      });
    });
    let wasBook = isBook();
    let wasPlaying = isPlaying();
    let wasOutput = session.getSnapshot().output;
    const unsubscribeSnapshot = session.subscribe(() => {
      countSleepTime();
      const snapshot = session.getSnapshot();
      // A pause from outside the app (lock screen, headset, a call) is a
      // pause like the app's: saved there, and Play steps back by its length.
      const playingNow = isPlaying();
      if (wasPlaying && !playingNow && isBook() && state.book) {
        pausedAt ??= now();
        persist();
        tellProgress();
      } else if (!wasPlaying && playingNow) {
        pausedAt = null;
      }
      wasPlaying = playingNow;
      const moved = snapshot.output !== wasOutput;
      const backOnPhone = moved && snapshot.output === "phone";
      wasOutput = snapshot.output;
      // The session drops its timer on a change of output (the TV keeps its own): the book's ends with it.
      if (moved && state.sleepTimer.mode !== "off") {
        if (!backOnPhone) timerLeft = state.sleepTimer;
        stopsAtPartEnd = false;
        setState({ sleepTimer: SLEEP_TIMER_OFF });
      }
      const heard = snapshot.live && snapshot.state === "playing";
      if (backOnPhone && timerLeft && isBook()) {
        setState({ sleepTimer: timerLeft });
        timerToArm = true;
      }
      // The TV played: it went on without that timer.
      if (backOnPhone || heard) timerLeft = null;
      if (timerToArm && heard && snapshot.output === "phone") {
        timerToArm = false;
        armChapterStop();
        void rearmSleepTimer();
      }
      // Changed during a cast, the setting was held to the TV's range.
      if (backOnPhone) followRateSetting();
      if (
        !ended &&
        state.book &&
        snapshot.kind === "book" &&
        snapshot.state === "ended" &&
        snapshot.index === state.book.parts.length - 1
      ) {
        ended = true;
        finishBook(state.book);
      }
      if (timerSpentAtPartEnd) {
        timerSpentAtPartEnd = false;
        stopsAtPartEnd = false;
        // At the book's end, finishing it already ended the timer.
        if (state.sleepTimer.mode !== "off") {
          pausedAt = now();
          setState({ sleepTimer: SLEEP_TIMER_OFF });
          // The session stands at the next part's start, where Play goes on.
          persist();
        }
      }
      const book = isBook();
      if (wasBook && !book) {
        // The session let the book go: it keeps its place, under the account
        // it played for, and its timer ends.
        const owner = lastPlace?.owner;
        if (state.book && owner && lastPlace) {
          const previous = getLocalProgress(owner, state.book.id);
          setLocalProgress(owner, {
            ...previous,
            bookId: state.book.id,
            partIndex: lastPlace.partIndex,
            partPosition: lastPlace.partPosition,
            updatedAt: now(),
            pendingSyncItemId: pendingPart(
              state.book,
              lastPlace.partIndex,
              previous?.pendingSyncItemId,
            ),
          });
          tellProgress();
        }
        if (state.sleepTimer.mode !== "off") {
          setState({ sleepTimer: SLEEP_TIMER_OFF });
        }
      }
      // Music took over: the book is no longer loaded, here or at the next
      // launch, even one whose parts had left the session before.
      if (state.book && snapshot.kind === "music" && snapshot.live) clearBook();
      wasBook = book;
    });
    return () => {
      unsubscribe();
      unsubscribeSettings();
      unsubscribePosition();
      unsubscribeReports();
      unsubscribeSnapshot();
    };
  };

  /** No book loaded: the old player's clear, when music or another account takes over. */
  const clearBook = () => {
    intent++;
    opening++;
    loadingBookId = null;
    clearSession();
    pausedAt = null;
    lastPlace = null;
    outgoing = null;
    ended = false;
    shownChapter = -1;
    stopsAtPartEnd = false;
    timerSpentAtPartEnd = false;
    timerLeft = null;
    timerToArm = false;
    setState({
      book: null,
      chapters: [],
      error: null,
      sleepTimer: SLEEP_TIMER_OFF,
      queue: [],
      isFinished: false,
    });
  };

  /** Another account signed in: the previous one's book goes, this one's comes back. */
  const followAccount = () => {
    const next = account();
    if (next === seenAccount) return;
    const previous = seenAccount;
    seenAccount = next;
    opening++;
    loadingBookId = null;
    if (previous !== null && state.book) clearBook();
    // Books queued behind one still being read; the session saved may be the next account's.
    else if (previous !== null) setState({ queue: [] });
    restoreBook();
  };

  let kept = false;
  /**
   * Attached for the life of the app, as the session is: an app swiped away
   * unmounts the screens while the book plays on. Again, it only brings back
   * a book left at launch.
   */
  const keepAttached = () => {
    if (kept) {
      restoreBook();
      return;
    }
    kept = true;
    attach();
  };

  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    resumeBook: startBook,
    play,
    pause,
    toggle,
    stop,
    seekBook,
    skipBook,
    jumpToChapter,
    nextChapter,
    previousChapter,
    setBookSleepTimer,
    setBookRate,
    addToQueue,
    playNext,
    removeFromQueue,
    moveInQueue,
    clearQueue,
    playFromQueue,
    addBookmarkHere,
    removeBookmark,
    markFinishedHere,
    markUnfinishedHere,
    handleBookRemoteRequest,
    handleServerCommand,
    bookPosition,
    attach,
    keepAttached,
    followAccount,
  };
};

export type BookContent = ReturnType<typeof createBookContent>;

let booksOffline = false;
/** Set by the book provider from the network status, which only React sees. */
export const setBooksOffline = (offline: boolean) => {
  booksOffline = offline;
};

/** Books on the app's one audio session. */
export const bookContent = createBookContent({
  session: audioSession,
  readBook: async (book, timeoutMs) => {
    const api = store.get(apiAtom);
    const userId = store.get(userAtom)?.Id;
    if (!api || !userId) return null;
    return readBookParts(api, userId, book, { timeout: timeoutMs });
  },
  account: () => accountKeyFor(store.get(userAtom)),
  now: () => Date.now(),
  isOffline: () => booksOffline,
  withDetail: async (book) => {
    const api = store.get(apiAtom);
    const userId = store.get(userAtom)?.Id;
    if (!api || !userId) return book;
    return lacksPartDetail(book)
      ? readBookParts(api, userId, book, {
          timeout: AUDIOBOOK_RESUME_CHECK_TIMEOUT_MS,
        })
      : book;
  },
});

export const resumeBook = bookContent.resumeBook;
export const seekBook = bookContent.seekBook;
export const skipBook = bookContent.skipBook;
export const jumpToChapter = bookContent.jumpToChapter;
export const nextChapter = bookContent.nextChapter;
export const previousChapter = bookContent.previousChapter;
export const setBookSleepTimer = bookContent.setBookSleepTimer;
export const setBookRate = bookContent.setBookRate;
export const handleBookRemoteRequest = bookContent.handleBookRemoteRequest;
export const bookPosition = bookContent.bookPosition;
