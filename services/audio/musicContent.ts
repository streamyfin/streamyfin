import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { PlaystateCommand } from "@jellyfin/sdk/lib/generated-client/models";
import {
  MUSIC_REPEAT_STORAGE_KEY,
  MUSIC_SHUFFLE_STORAGE_KEY,
} from "@/constants/Audio";
import { AUDIOBOOK_SLEEP_FADE_MS } from "@/constants/Audiobooks";
import { DEFAULT_MUSIC_NORMALIZATION_MODE } from "@/constants/Music";
import type { AudioRemoteControls } from "@/modules/mpv-player/src/audio/Audio.types";
import { accountKeyFor } from "@/utils/accountKey";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { effectiveSettingsAtom, settingsAtom } from "@/utils/atoms/settings";
import { lookaheadBudgetBytes } from "@/utils/audio/lookahead";
import type { RepeatMode } from "@/utils/audio/queue";
import { ticksToSecondsExact } from "@/utils/audiobooks/books";
import type { SleepTimer } from "@/utils/audiobooks/sleepTimer";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";
import { parsePlaybackModeCommand } from "@/utils/jellyfin/playbackModes";
import { storage } from "@/utils/mmkv";
import {
  getNormalizationVolume,
  toTrackNormalizationGains,
} from "@/utils/music/normalization";
import { generateAudioProfile } from "@/utils/profiles/audio";
import { store } from "@/utils/store";
import { isVideoSessionOpen } from "@/utils/videoSession";
import {
  type AudioSession,
  type AudioSessionSnapshot,
  audioSession,
  isPlayingOf,
  prefersLocalCopies,
} from "./AudioSession";

/**
 * Music on the audio session: what a start, a mode, a lock screen button or a
 * command from the server does for music. The session plays and reports; this
 * holds what is music's own (its saved modes, its buttons, the look-ahead
 * cache, the normalization of what plays).
 */

/** Music's lock screen: previous, play or pause, next and the bar; no jumps, and a play after a pause plays at once. */
const MUSIC_REMOTE_CONTROLS: AudioRemoteControls = {
  kind: "music",
  skipBackSeconds: 0,
  skipForwardSeconds: 0,
  askPlayAfterPausedMs: null,
};

const REPEAT_MODES: readonly RepeatMode[] = ["off", "all", "one"];

const savedRepeat = (): RepeatMode => {
  const saved = storage.getString(MUSIC_REPEAT_STORAGE_KEY);
  return REPEAT_MODES.includes(saved as RepeatMode)
    ? (saved as RepeatMode)
    : "off";
};

const savedShuffle = (): boolean =>
  storage.getBoolean(MUSIC_SHUFFLE_STORAGE_KEY) ?? false;

/** With the admin's locks, as the settings pages show them. */
const settingsNow = () => store.get(effectiveSettingsAtom);

const musicVolume = (item: BaseItemDto) =>
  getNormalizationVolume(
    toTrackNormalizationGains(item),
    settingsNow().musicNormalizationMode ?? DEFAULT_MUSIC_NORMALIZATION_MODE,
  );

export interface MusicContentDeps {
  session: AudioSession;
}

export const createMusicContent = ({ session }: MusicContentDeps) => {
  // What the duration timer was set to: the session keeps what is left only.
  let sleepTotalMs = 0;
  // A start waits on the buttons before it plays: a newer start, or a stop,
  // made meanwhile wins over it.
  let startGeneration = 0;
  // The songs queued while a start waits so: they go behind it, once its queue is there.
  let queuedBehindStart: (() => void)[] | null = null;
  // What the duration timer has counted since it was set, or since the TV last
  // said what is left. Kept here: the screens can go while the music plays on.
  let sleepElapsedMs = 0;
  let sleepCountedAt: number | null = null;
  let sleepCountedFrom: number | null = null;
  // Counts the timers set: the same time picked again is a new timer.
  let sleepGeneration = 0;
  // The size of each song fetched ahead: storage knows it only once the file is there.
  const aheadBytes = new Map<string, number>();
  // One look-ahead at a time: the newest knows what comes next.
  let lookaheadGeneration = 0;

  const isMusic = () => session.getSnapshot().kind === "music";

  /** The queue of the book on the session: a new one at each start of a book. */
  const bookEntries = () => {
    const { kind, entries } = session.getSnapshot();
    return kind === "book" ? entries : null;
  };

  /** Music that a command may act on: played since its start, not a queue restored and left alone. */
  const hasLiveMusic = () => {
    const snapshot = session.getSnapshot();
    return snapshot.kind === "music" && snapshot.live;
  };

  const play = async () => {
    // A queue the TV gave back, or restored at launch: nothing is kept ahead of it yet.
    const starts = !session.getSnapshot().live;
    await session.play();
    if (starts) triggerLookahead();
  };

  const triggerLookahead = () => {
    lookaheadGeneration += 1;
    const generation = lookaheadGeneration;
    const settings = settingsNow();
    if (settings.audioLookaheadEnabled === false) return;
    const api = store.get(apiAtom);
    const userId = store.get(userAtom)?.Id;
    if (!api || !userId || !isMusic()) return;
    const { entries, index, output } = session.getSnapshot();
    // A TV fetches its own tracks: a copy on the phone would be data for nothing.
    if (output !== "phone") return;
    const count = settings.audioLookaheadCount ?? 1;
    // Required on first use: AudioStorage loads the native downloader.
    const audioStorage =
      require("@/providers/AudioStorage") as typeof import("@/providers/AudioStorage");
    const upcoming = entries
      .slice(index + 1, index + 1 + count)
      .flatMap(({ item }) => item.Id ?? []);
    const isHere = (itemId: string) =>
      !!audioStorage.getLocalPath(itemId) || audioStorage.isDownloading(itemId);
    // Kept by the user, or about to be: such a song takes no place in the cache.
    const isUserDownload = (itemId: string) =>
      audioStorage.isPermanentlyDownloaded(itemId) ||
      audioStorage.isPermanentDownloading(itemId);
    let bytesLeft = lookaheadBudgetBytes(settings);
    // The songs a queue before this one still fetches end in the cache as well.
    const fetching = [...aheadBytes.keys()].filter(audioStorage.isDownloading);
    // The cache's own copies have their share already, not what the user downloaded.
    for (const itemId of new Set([...upcoming.filter(isHere), ...fetching])) {
      if (!isUserDownload(itemId))
        bytesLeft -=
          audioStorage.getStoredSize(itemId) ?? aheadBytes.get(itemId) ?? 0;
    }
    void (async () => {
      for (const itemId of upcoming) {
        if (isHere(itemId)) continue;
        const stream = await getAudioStreamUrl(
          api,
          userId,
          itemId,
          generateAudioProfile(),
        );
        // Stopped since, or a book plays now: nothing comes next.
        if (generation !== lookaheadGeneration || !hasLiveMusic()) return;
        // Another account since: caching for the old one is waste. So is a copy of what a TV plays now.
        if (store.get(apiAtom) !== api) return;
        if (session.getSnapshot().output !== "phone") return;
        // Downloaded by the user since.
        if (isUserDownload(itemId)) continue;
        // A transcode is made on the fly: nothing to keep.
        if (!stream?.url || stream.isTranscoding) continue;
        // Too big, or of a size the server does not say: it streams, and the next one may fit.
        const size = stream.mediaSource?.Size ?? 0;
        if (!size || size > bytesLeft) continue;
        bytesLeft -= size;
        aheadBytes.set(itemId, size);
        audioStorage
          .downloadTrack(itemId, stream.url, {
            permanent: false,
            container: stream.mediaSource?.Container || undefined,
            headers: getJellyfinHeadersForUrl(stream.url, api.basePath),
          })
          // Songs streamed by choice: the next track armed stays the right one.
          .then(() => {
            if (prefersLocalCopies("music")) session.rearmNext(itemId);
          })
          .catch(() => {});
      }
    })().catch(() => {});
  };

  const setRepeat = (mode: RepeatMode) => {
    storage.set(MUSIC_REPEAT_STORAGE_KEY, mode);
    if (session.getSnapshot().repeat !== mode) session.setRepeat(mode);
  };

  const setShuffled = (shuffled: boolean) => {
    storage.set(MUSIC_SHUFFLE_STORAGE_KEY, shuffled);
    if (session.getSnapshot().shuffled !== shuffled)
      session.setShuffled(shuffled);
  };

  const start = async (
    items: BaseItemDto[],
    options: {
      index: number;
      startSeconds?: number;
      shuffled?: boolean;
      /** For a play that claimed the session before it came here: true once something since then drops it. */
      isDropped?: () => boolean;
    },
  ) => {
    startGeneration += 1;
    const generation = startGeneration;
    const owner = accountKeyFor(store.get(userAtom));
    const { isDropped } = options;
    // A claim of its own would drop a book asked for since that play.
    const isLatestPlay = isDropped ? () => !isDropped() : session.claimPlay();
    const bookBefore = bookEntries();
    const behind: (() => void)[] = [];
    queuedBehindStart = behind;
    try {
      await session.setRemoteControls(MUSIC_REMOTE_CONTROLS);
    } finally {
      if (queuedBehindStart === behind) queuedBehindStart = null;
    }
    if (generation !== startGeneration) return;
    const book = bookEntries();
    const bookCame = book !== null && book !== bookBefore;
    // A book asked for meanwhile is the later press, still being read or not: music here would let it go.
    // One its queue started by itself is not, nor is the end of the one that played.
    if (book !== null && !isLatestPlay()) return;
    const resetsControls = bookCame || !isLatestPlay();
    // Another account since: these tracks are not its own to play.
    if (owner !== accountKeyFor(store.get(userAtom))) return;
    if (isDropped?.()) return;
    const starting = session.playEntries("music", items, {
      index: options.index,
      startSeconds: options.startSeconds,
      repeat: savedRepeat(),
      shuffled: options.shuffled ?? savedShuffle(),
      rate: 1,
      // A Play on a list: on the TV, the music player opens once it plays.
      reveal: true,
    });
    for (const add of behind) add();
    // That book, or one asked for meanwhile, set its controls over these.
    if (resetsControls) await session.setRemoteControls(MUSIC_REMOTE_CONTROLS);
    await starting;
    triggerLookahead();
  };

  /** A book's queue holds its parts: songs queued there start a queue of their own instead. */
  const queueSongs = (items: BaseItemDto[], add: () => void) => {
    if (queuedBehindStart) queuedBehindStart.push(add);
    else if (session.getSnapshot().kind === "book")
      void start(items, { index: 0 });
    else add();
  };
  const addToQueue = (items: BaseItemDto[]) =>
    queueSongs(items, () => session.append(items));
  // The TV appends what it is sent at the end of its queue, PlayNext included: so does the queue shown.
  const playNext = (items: BaseItemDto[]) =>
    queueSongs(items, () =>
      session.getSnapshot().features.queueEdit
        ? session.insertNext(items)
        : session.append(items),
    );

  /** A list is about to start: what is queued now goes behind it. */
  const isStarting = () => queuedBehindStart !== null;

  /** Stops the music, a start still on its way included. */
  const stop = async () => {
    startGeneration += 1;
    queuedBehindStart = null;
    await session.stop();
  };

  const toggle = async () => {
    if (isPlayingOf(session.getSnapshot())) await session.pause();
    else await play();
  };

  const next = async () => {
    await session.next();
  };

  /** The session goes back to the start of the track past PREVIOUS_RESTARTS_TRACK_AFTER_SECONDS, to the one before otherwise. */
  const previous = async () => {
    await session.previous();
  };

  const jumpToIndex = async (index: number) => {
    const {
      index: current,
      live,
      state,
      playWhenReady,
    } = session.getSnapshot();
    if (index !== current) await session.jumpToIndex(index);
    // The row that plays is left alone; paused or stopped, it plays.
    else if (!live || !playWhenReady || state === "error") await play();
  };

  const handleRemoteRequest = (request: "next" | "previous" | "play") => {
    if (request === "next") void next();
    else if (request === "previous") void previous();
    else void play();
  };

  /** A command another client sent through the server's socket. */
  const handleServerCommand = (
    type: "GeneralCommand" | "Playstate",
    data: unknown,
  ) => {
    // The socket is one for the app: a command sent while a video is on
    // screen is the video's, even with music paused in the mini player.
    if (!hasLiveMusic() || isVideoSessionOpen()) return;
    if (type === "GeneralCommand") {
      const change = parsePlaybackModeCommand(data);
      if (!change) return;
      if ("repeatMode" in change) setRepeat(change.repeatMode);
      else setShuffled(change.shuffleEnabled);
      return;
    }
    const command = data as {
      Command?: string;
      SeekPositionTicks?: number | null;
    } | null;
    switch (command?.Command) {
      case PlaystateCommand.PlayPause:
        void toggle();
        break;
      case PlaystateCommand.Pause:
        void session.pause();
        break;
      case PlaystateCommand.Unpause:
        void play();
        break;
      case PlaystateCommand.NextTrack:
        void next();
        break;
      case PlaystateCommand.PreviousTrack:
        void previous();
        break;
      case PlaystateCommand.Stop:
        void stop();
        break;
      case PlaystateCommand.Seek:
        if (typeof command.SeekPositionTicks === "number")
          void session.seekTo(ticksToSecondsExact(command.SeekPositionTicks));
        break;
    }
  };

  const setSleepTimer = async (timer: SleepTimer) => {
    sleepGeneration += 1;
    if (timer.mode === "chapter") {
      await session.setSleepTimer("endOfTrack");
    } else if (timer.mode === "duration") {
      sleepTotalMs = timer.totalMs;
      // The same time picked again counts from its start.
      sleepCountedFrom = null;
      await session.setSleepTimer({
        durationMs: timer.totalMs,
        fadeMs: AUDIOBOOK_SLEEP_FADE_MS,
      });
    } else {
      await session.setSleepTimer(null);
    }
  };

  /** Counts played time only, by the clock, as the engine's own timer does. */
  const countSleepTime = () => {
    const snapshot = session.getSnapshot();
    const { mode, remainingMs } = snapshot.sleepTimer;
    const now = Date.now();
    if (remainingMs !== sleepCountedFrom) {
      sleepCountedFrom = remainingMs;
      sleepElapsedMs = 0;
    } else if (sleepCountedAt !== null) {
      sleepElapsedMs += now - sleepCountedAt;
    }
    // Loading and buffering are not heard: the engine does not count them.
    const isHeard = snapshot.state === "playing";
    sleepCountedAt = mode === "duration" && isHeard ? now : null;
  };

  const elapsedSleepMs = () => {
    countSleepTime();
    return sleepElapsedMs;
  };

  /** The timer as the shared sleep menu reads it; "chapter" is the end of the track for music. */
  const sleepTimerOf = (snapshot: AudioSessionSnapshot): SleepTimer => {
    const { mode, remainingMs } = snapshot.sleepTimer;
    if (mode === "endOfTrack") return { mode: "chapter" };
    if (mode === "duration")
      return {
        mode: "duration",
        remainingMs: remainingMs ?? sleepTotalMs,
        totalMs: sleepTotalMs,
      };
    return { mode: "off" };
  };

  /** Listens for what music answers to; returns the way to stop listening. */
  const attach = () => {
    const unsubscribeEvents = session.subscribeEvents((event) => {
      if (!isMusic()) return;
      if (event.type === "remoteRequest") handleRemoteRequest(event.request);
      else if (event.type === "advanced") triggerLookahead();
    });
    const unsubscribeSleepTime = session.subscribe(countSleepTime);
    let mode = settingsNow().musicNormalizationMode;
    let localCopies = prefersLocalCopies("music");
    let { audioLookaheadEnabled, audioLookaheadCount } = settingsNow();
    const unsubscribeSettings = store.sub(effectiveSettingsAtom, () => {
      if (prefersLocalCopies("music") !== localCopies) {
        localCopies = !localCopies;
        // The next track was armed from where the setting said before.
        if (isMusic()) session.rearmNext();
      }
      const settings = settingsNow();
      if (
        settings.audioLookaheadEnabled !== audioLookaheadEnabled ||
        settings.audioLookaheadCount !== audioLookaheadCount
      ) {
        ({ audioLookaheadEnabled, audioLookaheadCount } = settings);
        // Off, it still ends the look-ahead under way.
        if (hasLiveMusic()) triggerLookahead();
      }
      const next = settings.musicNormalizationMode;
      if (next === mode) return;
      mode = next;
      const snapshot = session.getSnapshot();
      const current = snapshot.entries[snapshot.index];
      if (snapshot.kind !== "music" || !current) return;
      void session.setVolume(musicVolume(current.item));
    });
    // The cache's size follows the setting, as the old player's did.
    let cacheSizeMB: number | undefined;
    const applyCacheSize = () => {
      // Until the phone's settings load, the size read is the default: applied, it could empty a larger cache.
      if (store.get(settingsAtom) === null) return;
      const size = settingsNow().audioMaxCacheSizeMB;
      if (!size || size === cacheSizeMB) return;
      cacheSizeMB = size;
      (
        require("@/providers/AudioStorage") as typeof import("@/providers/AudioStorage")
      ).setMaxCacheSizeMB(size);
    };
    applyCacheSize();
    const unsubscribeCacheSize = store.sub(
      effectiveSettingsAtom,
      applyCacheSize,
    );
    // The next track may be armed by the path of a copy now gone, one a download
    // replaces included: the engine could not open it, and would skip the song.
    const { audioStorageEvents } =
      require("@/providers/AudioStorage") as typeof import("@/providers/AudioStorage");
    const onCopyRemoved = ({ itemId }: { itemId: string }) => {
      if (isMusic() && prefersLocalCopies("music")) session.rearmNext(itemId);
    };
    audioStorageEvents.on("removed", onCopyRemoved);
    return () => {
      unsubscribeEvents();
      unsubscribeSleepTime();
      unsubscribeSettings();
      unsubscribeCacheSize();
      audioStorageEvents.off("removed", onCopyRemoved);
    };
  };

  let kept = false;
  /**
   * Attached for the life of the app, as the session is: an app swiped away
   * unmounts the screens while the music plays on, and the lock screen's
   * requests still need an answer.
   */
  const keepAttached = () => {
    if (kept) return;
    kept = true;
    attach();
  };

  return {
    start,
    isStarting,
    stop,
    play,
    toggle,
    next,
    previous,
    jumpToIndex,
    addToQueue,
    playNext,
    sleepGeneration: () => sleepGeneration,
    elapsedSleepMs,
    setRepeat,
    setShuffled,
    handleRemoteRequest,
    handleServerCommand,
    triggerLookahead,
    setSleepTimer,
    sleepTimerOf,
    attach,
    keepAttached,
  };
};

export type MusicContent = ReturnType<typeof createMusicContent>;

/** Music on the app's one audio session. */
export const musicContent = createMusicContent({
  session: audioSession,
});

export const startMusic = musicContent.start;
export const handleMusicRemoteRequest = musicContent.handleRemoteRequest;
