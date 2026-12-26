import { useEffect, useSyncExternalStore } from "react";

// How many video players are on screen. A count and not a flag: the page
// player and the native one can overlap for a moment while one hands over to
// the other, and the first to leave must not clear it for both.
let openSessions = 0;
let lastClosedAt = Number.NEGATIVE_INFINITY;

const listeners = new Set<() => void>();

const countSessions = (change: 1 | -1) => {
  const wasOpen = isVideoSessionOpen();
  openSessions += change;
  if (isVideoSessionOpen() === wasOpen) return;
  if (wasOpen) lastClosedAt = performance.now();
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const openedListeners = new Set<() => void>();

/**
 * Calls the listener each time a video player enters, so the audio session
 * stops what it plays: one mpv at a time, and no music under a video (#1727).
 */
export const onVideoSessionOpened = (listener: () => void): (() => void) => {
  openedListeners.add(listener);
  return () => {
    openedListeners.delete(listener);
  };
};

/**
 * Marks a video player as on screen until the returned function is called.
 * Calling it more than once is harmless.
 */
export const enterVideoSession = (): (() => void) => {
  countSessions(1);
  for (const listener of [...openedListeners]) {
    try {
      listener();
    } catch {
      // A listener's failure is its own; the video still opens.
    }
  }
  let left = false;
  return () => {
    if (left) return;
    left = true;
    countSessions(-1);
  };
};

/**
 * Whether a video is what the app is playing. The server knows one session
 * for the whole app, so a remote control's command arrives at every player:
 * this is how the music player tells that one is not meant for it.
 *
 * Module state, for code that asks at the moment something happens. A component
 * that has to follow it uses useIsVideoSessionOpen.
 */
export const isVideoSessionOpen = (): boolean => openSessions > 0;

/**
 * Milliseconds since a video was last open, Infinity when none was. The player
 * is still closing for a moment after its session ends, audio included.
 */
export const msSinceVideoSession = (): number =>
  isVideoSessionOpen() ? 0 : performance.now() - lastClosedAt;

/**
 * isVideoSessionOpen, for a component. The native player opens its session
 * before it is on screen, so a page that stays mounted underneath learns of the
 * video before the video makes a sound.
 */
export const useIsVideoSessionOpen = (): boolean =>
  useSyncExternalStore(subscribe, isVideoSessionOpen);

/** Holds a video session open for as long as `active` and the caller live. */
export const useVideoSession = (active = true) => {
  useEffect(() => (active ? enterVideoSession() : undefined), [active]);
};
