import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { PlaystateCommand } from "@jellyfin/sdk/lib/generated-client/models";
import {
  MUSIC_REPEAT_STORAGE_KEY,
  MUSIC_SHUFFLE_STORAGE_KEY,
} from "@/constants/Audio";
import { AUDIOBOOK_SLEEP_FADE_MS } from "@/constants/Audiobooks";
import { DEFAULT_MUSIC_NORMALIZATION_MODE } from "@/constants/Music";
import type { AudioRemoteControls } from "@/modules/mpv-player/src/audio/Audio.types";
import { claimAudioOwner, onAudioOwnerChange } from "@/services/audioOwner";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { settingsAtom } from "@/utils/atoms/settings";
import type { RepeatMode } from "@/utils/audio/queue";
import { ticksToSecondsExact } from "@/utils/audiobooks/books";
import type { SleepTimer } from "@/utils/audiobooks/sleepTimer";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";
import { parsePlaybackModeCommand } from "@/utils/jellyfin/playbackModes";
import { logAndCaptureError } from "@/utils/log";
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

const musicVolume = (item: BaseItemDto) =>
  getNormalizationVolume(
    toTrackNormalizationGains(item),
    store.get(settingsAtom)?.musicNormalizationMode ??
      DEFAULT_MUSIC_NORMALIZATION_MODE,
  );

export interface MusicContentDeps {
  session: AudioSession;
  /** Stops a book the old player still holds (until books move to the session). */
  stopOldBook: () => Promise<void>;
}

export const createMusicContent = ({
  session,
  stopOldBook,
}: MusicContentDeps) => {
  // What the duration timer was set to: the session keeps what is left only.
  let sleepTotalMs = 0;
  // A start waits on the old book and the buttons before it plays: a newer
  // start, or a stop, made meanwhile wins over it.
  let startGeneration = 0;
  // Counts the timers set: the same time picked again is a new timer.
  let sleepGeneration = 0;

  const isMusic = () => session.getSnapshot().kind === "music";

  /** Music that a command may act on: played since its start, not a queue restored and left alone. */
  const hasLiveMusic = () => {
    const snapshot = session.getSnapshot();
    return snapshot.kind === "music" && snapshot.live;
  };

  /**
   * Takes the audio from a book the old player holds, before music plays.
   * No promise when no book holds it: play then reaches the session in the
   * same tick, and a toggle right after sees the play asked.
   */
  const claim = (): Promise<void> | undefined => {
    if (claimAudioOwner("music") !== "audiobook") return undefined;
    return stopOldBook().catch((error) =>
      logAndCaptureError("Stopping the old player's book failed", error),
    );
  };

  const play = async () => {
    const stoppingBook = claim();
    if (stoppingBook) await stoppingBook;
    await session.play();
  };

  const triggerLookahead = () => {
    const settings = store.get(settingsAtom);
    if (settings?.audioLookaheadEnabled === false) return;
    const api = store.get(apiAtom);
    const userId = store.get(userAtom)?.Id;
    if (!api || !userId || !isMusic()) return;
    const { entries, index } = session.getSnapshot();
    const count = settings?.audioLookaheadCount ?? 1;
    // Required on first use: AudioStorage loads the native downloader.
    const audioStorage =
      require("@/providers/AudioStorage") as typeof import("@/providers/AudioStorage");
    const upcoming = entries.slice(index + 1, index + 1 + count);
    void (async () => {
      for (const { item } of upcoming) {
        const itemId = item.Id;
        if (
          !itemId ||
          audioStorage.getLocalPath(itemId) ||
          audioStorage.isDownloading(itemId)
        )
          continue;
        const stream = await getAudioStreamUrl(
          api,
          userId,
          itemId,
          generateAudioProfile(),
        );
        // Another account since: caching for the old one is waste.
        if (store.get(apiAtom) !== api) return;
        // A transcode is made on the fly: nothing to keep.
        if (!stream?.url || stream.isTranscoding) continue;
        audioStorage
          .downloadTrack(itemId, stream.url, {
            permanent: false,
            container: stream.mediaSource?.Container || undefined,
            headers: getJellyfinHeadersForUrl(stream.url, api.basePath),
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
    options: { index: number; shuffled?: boolean },
  ) => {
    startGeneration += 1;
    const generation = startGeneration;
    // The old player's book stops first, whatever happens to this start.
    await claim();
    await session.setRemoteControls(MUSIC_REMOTE_CONTROLS);
    if (generation !== startGeneration) return;
    await session.playEntries("music", items, {
      index: options.index,
      repeat: savedRepeat(),
      shuffled: options.shuffled ?? savedShuffle(),
      rate: 1,
    });
    triggerLookahead();
  };

  /** Stops the music, a start still on its way included. */
  const stop = async () => {
    startGeneration += 1;
    await session.stop();
  };

  const toggle = async () => {
    if (isPlayingOf(session.getSnapshot())) await session.pause();
    else await play();
  };

  const next = async () => {
    await claim();
    await session.next();
  };

  /** The session goes back to the start of the track past PREVIOUS_RESTARTS_TRACK_AFTER_SECONDS, to the one before otherwise. */
  const previous = async () => {
    await claim();
    await session.previous();
  };

  const jumpToIndex = async (index: number) => {
    await claim();
    await session.jumpToIndex(index);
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
      await session.setSleepTimer({
        durationMs: timer.totalMs,
        fadeMs: AUDIOBOOK_SLEEP_FADE_MS,
      });
    } else {
      await session.setSleepTimer(null);
    }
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
    let mode = store.get(settingsAtom)?.musicNormalizationMode;
    const unsubscribeSettings = store.sub(settingsAtom, () => {
      const next = store.get(settingsAtom)?.musicNormalizationMode;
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
      const size = store.get(settingsAtom)?.audioMaxCacheSizeMB;
      if (!size || size === cacheSizeMB) return;
      cacheSizeMB = size;
      (
        require("@/providers/AudioStorage") as typeof import("@/providers/AudioStorage")
      ).setMaxCacheSizeMB(size);
    };
    applyCacheSize();
    const unsubscribeCacheSize = store.sub(settingsAtom, applyCacheSize);
    // A book started on the old player: the music stops.
    const unsubscribeOwner = onAudioOwnerChange((next) => {
      if (next === "audiobook" && isMusic()) void session.stop();
    });
    return () => {
      unsubscribeEvents();
      unsubscribeSettings();
      unsubscribeCacheSize();
      unsubscribeOwner();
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
    stop,
    play,
    toggle,
    next,
    previous,
    jumpToIndex,
    sleepGeneration: () => sleepGeneration,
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

/** Stops what the old player holds for a book (the native player of react-native-track-player). */
const stopOldPlayerBook = async () => {
  const TrackPlayer = require("react-native-track-player").default;
  await TrackPlayer.reset();
};

/** Music on the app's one audio session. */
export const musicContent = createMusicContent({
  session: audioSession,
  stopOldBook: stopOldPlayerBook,
});

export const startMusic = musicContent.start;
export const handleMusicRemoteRequest = musicContent.handleRemoteRequest;
