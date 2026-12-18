import { useEffect, useSyncExternalStore } from "react";
import { AppState, type NativeEventSubscription, Platform } from "react-native";
import {
  PLAYBACK_REPORT_TIMEOUT_MS,
  VIDEO_START_PAUSE_REPORT_WAIT_MS,
} from "@/constants/Playback";
import {
  getAudioPlaybackGeneration,
  onAudioPlaybackGenerationChange,
} from "@/services/audioOwner";
import type { NativePlaybackReportQueue } from "@/utils/nativePlayer/playbackReportQueue";

// How many video players are on screen. A count and not a flag: the page
// player and the native one can overlap for a moment while one hands over to
// the other, and the first to leave must not clear it for both.
let openSessions = 0;
const listeners = new Set<() => void>();
type EnterListener = (isOpen: () => boolean) => void;
const enterListeners = new Set<EnterListener>();
// What a video's start report waits for: the pause report of the music or the
// book that played as it entered. The server knows one session for the whole
// app, and a pause heard after the film's start put the music back over it.
const startHolds = new Map<Promise<void>, () => void>();

const changed = () => {
  for (const listener of listeners) listener();
};

/** Reserve remote commands during presentation. Only a usable player pauses audio. */
export const reserveVideoSession = () => {
  openSessions += 1;
  changed();
  let left = false;
  let entered = false;
  const isOpen = () => !left;
  const enter = () => {
    if (left || entered) return false;
    entered = true;
    for (const listener of enterListeners) listener(isOpen);
    return true;
  };
  const leave = () => {
    if (left) return;
    left = true;
    openSessions -= 1;
    // No video left to start: what held one holds no later video.
    if (openSessions === 0) {
      for (const retire of startHolds.values()) retire();
      startHolds.clear();
    }
    changed();
  };
  return { enter, leave };
};

/**
 * Marks a video player as on screen until the returned function is called.
 * Calling it more than once is harmless.
 */
export const enterVideoSession = (): (() => void) => {
  const session = reserveVideoSession();
  session.enter();
  return session.leave;
};

/**
 * Whether a video is what the app is playing. The server knows one session
 * for the whole app, so a remote control's command arrives at every player:
 * this is how the music player tells that one is not meant for it.
 *
 * Module state, read when a command arrives; useIsVideoSessionOpen renders
 * from it.
 */
export const isVideoSessionOpen = (): boolean => openSessions > 0;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Hears each video player and can check whether that player is still open. */
export const onVideoSessionEnter = (listener: EnterListener) => {
  enterListeners.add(listener);
  return () => {
    enterListeners.delete(listener);
  };
};

/** Makes the next video start wait for `work` (videoStartHeld). */
export const holdVideoStart = (work: Promise<unknown>, expire = () => {}) => {
  const hold = work.then(
    () => {},
    () => {},
  );
  startHolds.set(hold, expire);
  void hold.then(() => startHolds.delete(hold));
};

/**
 * Settles once what played as the video entered has reported its pause, or
 * after `capMs`, whichever comes first. At once when nothing played. The
 * holds are this start's: one that never settles holds no later video.
 */
export const videoStartHeld = (capMs: number): Promise<void> => {
  if (startHolds.size === 0) return Promise.resolve();
  const holds = new Map(startHolds);
  startHolds.clear();
  // Stop offering expired reports to new players. Another player that
  // already took one still waits for its answer or its own deadline.
  const expire = () => {
    for (const retire of holds.values()) retire();
  };
  // Android pauses delayed JS timers with the Activity, including in PiP.
  // End the wait for the audio pause when that timer can no longer run.
  const android = Platform.OS === "android";
  if (android && AppState.currentState === "background") {
    expire();
    return Promise.resolve();
  }
  let subscription: NativeEventSubscription | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    Promise.all(holds.keys()).then(() => {}),
    new Promise<void>((resolve) => {
      const endWait = () => {
        expire();
        resolve();
      };
      timer = setTimeout(endWait, capMs);
      if (android) {
        subscription = AppState.addEventListener("change", (state) => {
          if (state === "background") endWait();
        });
      }
    }),
  ]).finally(() => {
    clearTimeout(timer);
    subscription?.remove();
  });
};

/**
 * A music or book player's side: `hold()` as a video enters while it plays;
 * `reportSent()` as a pause report goes out, which gives the function to
 * call once the server answered it.
 */
export const createPauseReportHold = () => {
  const registrations = new Set<() => void>();
  let stopGeneration: (() => void) | undefined;
  const createReport = () => {
    stopGeneration ??= onAudioPlaybackGenerationChange(clear);
    const generation = getAudioPlaybackGeneration();
    let release = () => {};
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    let stop: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let deadline: number | undefined;
    const retire = () => {
      if (!registrations.delete(retire)) return;
      clearTimeout(timer);
      stop?.();
      if (!registrations.size) {
        stopGeneration?.();
        stopGeneration = undefined;
      }
    };
    registrations.add(retire);
    const hold = () => {
      if (!registrations.has(retire)) return;
      // Android may resume before its suspended timers catch up.
      if (deadline !== undefined && Date.now() >= deadline) return retire();
      clearTimeout(timer);
      deadline = undefined;
      holdVideoStart(promise, retire);
    };
    const sent = () => {
      // A pause can arrive after the video already gave up waiting.
      if (registrations.has(retire)) {
        // A headset pause may precede entry, even without a video ever
        // opening. Bound that registration until a player takes the wait.
        deadline = Date.now() + PLAYBACK_REPORT_TIMEOUT_MS;
        timer = setTimeout(retire, PLAYBACK_REPORT_TIMEOUT_MS);
        stop = onVideoSessionEnter((isOpen) => {
          if (isOpen()) hold();
        });
      }
      return () => {
        retire();
        release();
      };
    };
    return { generation, hold, sent, release };
  };
  let pending: ReturnType<typeof createReport> | null = null;
  // Remember an expired, unsent pause only for the playback that missed it.
  const nextReport = () =>
    pending?.generation === getAudioPlaybackGeneration()
      ? pending
      : createReport();
  const clear = () => {
    // An unsent pause can no longer arrive. Already sent requests still
    // order the reports of players that took them before the change.
    pending?.release();
    pending = null;
    for (const retire of registrations) retire();
  };
  return {
    clear,
    hold: () => {
      // A second video entering before the pause was reported waits for it
      // too: the first one's start took the hold.
      pending = nextReport();
      pending.hold();
    },
    reportSent: () => {
      const report = nextReport();
      pending = null;
      return report.sent();
    },
  };
};

/** isVideoSessionOpen for a component, rendered again as it changes. */
export const useIsVideoSessionOpen = (): boolean =>
  useSyncExternalStore(subscribe, isVideoSessionOpen);

/** Take the page's holds at entry, before another player can consume them. */
export const useVideoSession = (reportQueue: NativePlaybackReportQueue) => {
  useEffect(() => {
    const leave = enterVideoSession();
    reportQueue.hold(videoStartHeld(VIDEO_START_PAUSE_REPORT_WAIT_MS));
    return leave;
  }, [reportQueue]);
};
