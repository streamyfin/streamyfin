import { EventEmitter } from "eventemitter3";
import { Platform } from "react-native";
import {
  DEFAULT_AUDIOBOOK_SKIP_BACK_SECONDS,
  DEFAULT_AUDIOBOOK_SKIP_FORWARD_SECONDS,
} from "@/constants/Audiobooks";
import {
  getAudioOwner,
  onAudioOwnerChange,
  releaseAudioOwner,
} from "@/services/audioOwner";
import {
  buildChapters,
  chapterIndexAt,
  chapterSkipTarget,
  locateBookPosition,
  partOffsets,
  toBookPosition,
} from "@/utils/audiobooks/books";
import {
  SLEEP_TIMER_OFF,
  type SleepTimer,
  tickChapterTimer,
  tickDurationTimer,
} from "@/utils/audiobooks/sleepTimer";
import {
  getLocalProgress,
  loadSession,
  saveSession,
  setLocalProgress,
} from "@/utils/audiobooks/storage";

// The native module does not exist on TV, same guard as MusicPlayerProvider.
const TrackPlayer = Platform.isTV
  ? null
  : require("react-native-track-player").default;

/**
 * The parts of the audiobook player that have to keep working without the
 * app on screen: the sleep timer and the lock screen's buttons. The playback
 * service feeds them native events, which keep arriving in the background
 * where Android stops JS timers. Module state and not React state for the
 * same reason (see services/MusicNormalization.ts).
 */

let timer: SleepTimer = SLEEP_TIMER_OFF;
let playing = false;
// When the timer last counted, null while paused: a pause stops the clock.
let lastTickAt: number | null = null;
// When the player last stopped playing, null while it plays or not heard:
// the app that joins a book Android played on without it dates the pause.
let pausedAt: number | null = null;
// Set while the player waits for data after playing: a stall is not a pause.
let stalled = false;
let rate = 1;
// Set while a load replaces the native queue: the book before may play on
// until then, and its time is not counted against the next one.
let held = false;
// The fade is plain setVolume steps: the track player's fadeOutPause and
// setAnimatedVolume have empty bodies on iOS (TrackPlayer.mm) and never pause.
// Set while the volume is below full for a fade, so it is put back once.
let volumeLowered = false;

/**
 * Where the chapter playing ends, for an end of chapter timer: the index of
 * the part in the native queue and the position in that part. The provider
 * moves it as chapters change.
 */
let chapterEnd: { nativeIndex: number; partPosition: number } | null = null;

const emitter = new EventEmitter<{
  change: (timer: SleepTimer) => void;
  expired: () => void;
}>();

const setVolume = (volume: number) => {
  if (!TrackPlayer) return;
  TrackPlayer.setVolume(volume).catch(() => {
    // The player was torn down: a new one starts at full volume.
  });
};

const restoreVolume = () => {
  if (!volumeLowered) return;
  volumeLowered = false;
  setVolume(1);
};

const applyVolume = (volume: number) => {
  if (volume >= 1) {
    restoreVolume();
    return;
  }
  volumeLowered = true;
  setVolume(volume);
};

const setTimer = (next: SleepTimer) => {
  timer = next;
  lastTickAt = playing ? Date.now() : null;
  emitter.emit("change", timer);
};

const expire = () => {
  setTimer(SLEEP_TIMER_OFF);
  TrackPlayer?.pause()
    .catch(() => {})
    .finally(restoreVolume);
  emitter.emit("expired");
};

export const getSleepTimer = (): SleepTimer => timer;

export const setSleepTimer = (next: SleepTimer) => {
  restoreVolume();
  setTimer(next);
};

export const cancelSleepTimer = () => setSleepTimer(SLEEP_TIMER_OFF);

export const onSleepTimerChange = (listener: (timer: SleepTimer) => void) => {
  emitter.on("change", listener);
  return () => {
    emitter.off("change", listener);
  };
};

/** Fires when a timer ran out and paused the book. */
export const onSleepTimerExpired = (listener: () => void) => {
  emitter.on("expired", listener);
  return () => {
    emitter.off("expired", listener);
  };
};

export const setSleepChapterEnd = (
  next: { nativeIndex: number; partPosition: number } | null,
) => {
  chapterEnd = next;
};

/**
 * Holds a duration timer while a load replaces the native queue, and lets it
 * count again from now once the new queue is in.
 */
export const holdSleepTimer = (hold: boolean) => {
  held = hold;
  lastTickAt = !hold && playing ? Date.now() : null;
};

/** The playback speed, which stretches how long the end of a chapter takes. */
export const setSleepTimerRate = (next: number) => {
  rate = next;
};

// ------------------------------------------------- playback service events

const ownsPlayer = () => getAudioOwner() === "audiobook";

/** Whether a fade has the volume below full: music's normalization waits. */
export const sleepFadeHoldsVolume = () => volumeLowered;

// Music taking the player mid-fade gets it at full volume; normalization,
// when on, sets music's own level after.
onAudioOwnerChange((next) => {
  if (next !== "audiobook") restoreVolume();
});

export const handleAudiobookPlaybackState = (
  isPlaying: boolean,
  stalling = false,
) => {
  // A pause made during a stall is dated when it comes, not from the stall.
  if (stalled && !isPlaying && !stalling) pausedAt = Date.now();
  stalled = stalling && (playing || stalled);
  if (playing === isPlaying) return;
  playing = isPlaying;
  lastTickAt = isPlaying ? Date.now() : null;
  pausedAt = isPlaying || stalling ? null : Date.now();
};

/** When the player stopped playing, as the playback service heard it. */
export const getPlayerPausedAt = (): number | null => pausedAt;

/** A native progress report: `track` is the index in the native queue. */
export const handleAudiobookProgress = (event: {
  position: number;
  track?: number;
}) => {
  if (!ownsPlayer() || timer.mode === "off") return;

  if (timer.mode === "duration") {
    if (held) return;
    const now = Date.now();
    const elapsed = playing && lastTickAt !== null ? now - lastTickAt : 0;
    lastTickAt = playing ? now : null;
    const tick = tickDurationTimer(timer, elapsed);
    if (tick.expired) {
      expire();
      return;
    }
    timer = tick.timer;
    applyVolume(tick.volume);
    emitter.emit("change", timer);
    return;
  }

  if (!chapterEnd || event.track === undefined) return;
  // A part ended under the timer: the chapter it waited for is over.
  if (event.track > chapterEnd.nativeIndex) {
    expire();
    return;
  }
  if (event.track < chapterEnd.nativeIndex) return;
  const tick = tickChapterTimer(event.position, chapterEnd.partPosition, rate);
  if (tick.expired) {
    expire();
    return;
  }
  applyVolume(tick.volume);
};

/** The native queue moved on to another part. */
export const handleAudiobookTrackChanged = (index?: number) => {
  if (!ownsPlayer() || timer.mode !== "chapter" || !chapterEnd) return;
  if (index !== undefined && index > chapterEnd.nativeIndex) expire();
};

/**
 * The player provider saw playback carry the book into the next chapter. It
 * hears the native events too, and when it hears them first it has already
 * moved the chapter end on to the next chapter, which the events above then
 * never reach: a book of one file per chapter played on past the timer.
 */
export const handleAudiobookChapterPlayedOut = () => {
  if (!ownsPlayer() || timer.mode !== "chapter") return;
  expire();
};

// ---------------------------------------------------- lock screen buttons

export interface AudiobookRemoteHandlers {
  /** Seconds to move, negative to go back. */
  jump: (seconds: number) => void;
  nextChapter: () => void;
  previousChapter: () => void;
  /** A place in the part playing, in seconds: the lock screen's bar. */
  seek: (partPosition: number) => void;
  /** Play, with the book's rewind after a pause and its check for a newer place. */
  play: () => void;
  /** Pause, which also calls off a Play still waiting for the server. */
  pause: () => void;
  /** Stop: the book is saved and lets go of the player. */
  stop: () => void;
}

let remote: AudiobookRemoteHandlers | null = null;

// The book's own jumps, set with its buttons: Android sends a headset or car
// key's jump without an interval.
let jumpSeconds = {
  backward: DEFAULT_AUDIOBOOK_SKIP_BACK_SECONDS,
  forward: DEFAULT_AUDIOBOOK_SKIP_FORWARD_SECONDS,
};

export const setAudiobookJumpSeconds = (backward: number, forward: number) => {
  jumpSeconds = { backward, forward };
};

export const getAudiobookJumpSeconds = (direction: "backward" | "forward") =>
  jumpSeconds[direction];

/** Set by the provider while it is mounted, so remote buttons move by book. */
export const setAudiobookRemoteHandlers = (
  handlers: AudiobookRemoteHandlers | null,
) => {
  remote = handlers;
};

/**
 * A jump from the lock screen, the notification or headphones. Without the
 * provider (Android keeps playing after the app is swiped away) it moves in
 * the part the player is on.
 */
export const handleAudiobookRemoteJump = (seconds: number) => {
  if (remote) remote.jump(seconds);
  else TrackPlayer?.seekBy(seconds).catch(() => {});
};

/**
 * The lock screen's bar dragged while a book plays: through the provider, so
 * the chapter and an end of chapter timer move with it. Without the provider
 * it moves in the part the player is on.
 */
export const handleAudiobookRemoteSeek = (partPosition: number) => {
  if (remote) remote.seek(partPosition);
  else TrackPlayer?.seekTo(partPosition).catch(() => {});
};

/** Play from the lock screen or headphones while a book has the player. */
export const handleAudiobookRemotePlay = () => {
  if (remote) remote.play();
  else TrackPlayer?.play().catch(() => {});
};

/** Pause from the lock screen or headphones while a book has the player. */
export const handleAudiobookRemotePause = () => {
  if (remote) remote.pause();
  else TrackPlayer?.pause().catch(() => {});
};

/**
 * Where the player stopped, for a stop without the provider: written where
 * the app reads it back, the session it restores and the book's place, which
 * the server hears once the app is open again, as a place saved offline.
 */
const keepStoppedPlace = async () => {
  const session = loadSession();
  if (!TrackPlayer || !session) return;
  const [track, progress] = await Promise.all([
    TrackPlayer.getActiveTrack(),
    TrackPlayer.getProgress(),
  ]);
  const { account, book } = session;
  const partIndex = book.parts.findIndex((part) => part.Id === track?.id);
  if (!track || track.audiobookId !== book.id || partIndex < 0) return;
  const partPosition = progress.position;
  saveSession({ ...session, partIndex, partPosition });
  setLocalProgress(account, {
    ...getLocalProgress(account, book.id),
    bookId: book.id,
    partIndex,
    partPosition,
    updatedAt: Date.now(),
    pendingSyncItemId: track.id,
  });
};

/**
 * Stop from the lock screen or the notification while a book has the player:
 * through the provider, or the book would stay loaded with an empty queue.
 */
export const handleAudiobookRemoteStop = async () => {
  if (remote) {
    remote.stop();
    return;
  }
  // As the provider's stop: the timer would pause the next book, and the
  // player would stay the book's for buttons pressed under music.
  cancelSleepTimer();
  await keepStoppedPlace().catch(() => {});
  releaseAudioOwner("audiobook");
  TrackPlayer?.reset().catch(() => {});
};

/**
 * Next and previous move by chapter while a book plays. Without the provider
 * (Android plays on after the app is swiped away) they move within the parts
 * the player holds: loading another one takes the app.
 */
export const handleAudiobookRemoteSkip = async (
  direction: "next" | "previous",
) => {
  if (remote) {
    if (direction === "next") remote.nextChapter();
    else remote.previousChapter();
    return;
  }
  const session = loadSession();
  if (!TrackPlayer || !session) return;
  const { book } = session;
  const read = await Promise.all([
    TrackPlayer.getQueue(),
    TrackPlayer.getActiveTrackIndex(),
    TrackPlayer.getProgress(),
  ]).catch(() => null);
  if (!read) return;
  const [queue, index, progress] = read;
  const held = (partIndex: number) =>
    (queue as { id: string; audiobookId?: string }[]).findIndex(
      (track) =>
        track.audiobookId === book.id && track.id === book.parts[partIndex]?.Id,
    );
  const partIndex = book.parts.findIndex(
    (_part, i) => index !== undefined && held(i) === index,
  );
  if (partIndex < 0) return;
  const chapters = buildChapters(book);
  const target = chapterSkipTarget(
    chapters,
    toBookPosition(book, partIndex, progress.position),
    direction,
  );
  if (target === null) return;
  const place = locateBookPosition(book, target);
  const nativeIndex = held(place.partIndex);
  if (nativeIndex < 0) return;
  const moved = await (place.partIndex === partIndex
    ? TrackPlayer.seekTo(place.partPosition)
    : TrackPlayer.skip(nativeIndex, place.partPosition)
  ).then(
    () => true,
    () => false,
  );
  if (!moved) return;
  // As the provider does: an end of chapter timer waits for this chapter.
  const chapter = chapters[chapterIndexAt(chapters, target)];
  if (chapter) {
    chapterEnd = {
      nativeIndex: held(chapter.partIndex),
      partPosition: chapter.end - (partOffsets(book)[chapter.partIndex] ?? 0),
    };
  }
};

/** For tests: back to a fresh module. */
export const resetAudiobookPlaybackForTests = () => {
  held = false;
  timer = SLEEP_TIMER_OFF;
  playing = false;
  lastTickAt = null;
  pausedAt = null;
  rate = 1;
  volumeLowered = false;
  chapterEnd = null;
  remote = null;
  jumpSeconds = {
    backward: DEFAULT_AUDIOBOOK_SKIP_BACK_SECONDS,
    forward: DEFAULT_AUDIOBOOK_SKIP_FORWARD_SECONDS,
  };
  emitter.removeAllListeners();
};
