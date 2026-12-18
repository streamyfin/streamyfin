import { useEffect, useSyncExternalStore } from "react";
import { AppState, type NativeEventSubscription, Platform } from "react-native";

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
const startHolds = new Set<Promise<void>>();

const changed = () => {
  for (const listener of listeners) listener();
};

/**
 * Marks a video player as on screen until the returned function is called.
 * Calling it more than once is harmless.
 */
export const enterVideoSession = (): (() => void) => {
  openSessions += 1;
  changed();
  let left = false;
  const isOpen = () => !left;
  for (const listener of enterListeners) listener(isOpen);
  return () => {
    if (left) return;
    left = true;
    openSessions -= 1;
    // No video left to start: what held one holds no later video.
    if (openSessions === 0) startHolds.clear();
    changed();
  };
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
export const holdVideoStart = (work: Promise<unknown>) => {
  const hold = work.then(
    () => {},
    () => {},
  );
  startHolds.add(hold);
  void hold.then(() => startHolds.delete(hold));
};

/**
 * Settles once what played as the video entered has reported its pause, or
 * after `capMs`, whichever comes first. At once when nothing played. The
 * holds are this start's: one that never settles holds no later video.
 */
export const videoStartHeld = (capMs: number): Promise<void> => {
  if (startHolds.size === 0) return Promise.resolve();
  const holds = [...startHolds];
  startHolds.clear();
  // Android pauses delayed JS timers with the Activity, including in PiP.
  // End the wait for the audio pause when that timer can no longer run.
  const android = Platform.OS === "android";
  if (android && AppState.currentState === "background")
    return Promise.resolve();
  let subscription: NativeEventSubscription | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    Promise.all(holds).then(() => {}),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, capMs);
      if (android) {
        subscription = AppState.addEventListener("change", (state) => {
          if (state === "background") resolve();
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
  let pending: { promise: Promise<void>; release: () => void } | null = null;
  return {
    hold: () => {
      if (!pending) {
        let release = () => {};
        const promise = new Promise<void>((resolve) => {
          release = resolve;
        });
        pending = { promise, release };
      }
      // A second video entering before the pause was reported waits for it
      // too: the first one's start took the hold.
      holdVideoStart(pending.promise);
    },
    reportSent: () => {
      // Only a report sent after the video entered: one sent before may be
      // of a pause the song played on from since.
      const covers = pending;
      pending = null;
      return () => covers?.release();
    },
  };
};

/** isVideoSessionOpen for a component, rendered again as it changes. */
export const useIsVideoSessionOpen = (): boolean =>
  useSyncExternalStore(subscribe, isVideoSessionOpen);

/** Holds a video session open for as long as `active` and the caller live. */
export const useVideoSession = (active = true) => {
  useEffect(() => (active ? enterVideoSession() : undefined), [active]);
};
