import { useEffect, useSyncExternalStore } from "react";

// How many video players are on screen. A count and not a flag: the page
// player and the native one can overlap for a moment while one hands over to
// the other, and the first to leave must not clear it for both.
let openSessions = 0;
const listeners = new Set<() => void>();
const enterListeners = new Set<() => void>();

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
  for (const listener of enterListeners) listener();
  let left = false;
  return () => {
    if (left) return;
    left = true;
    openSessions -= 1;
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

/** Hears each video player that comes on screen. */
export const onVideoSessionEnter = (listener: () => void) => {
  enterListeners.add(listener);
  return () => {
    enterListeners.delete(listener);
  };
};

/** isVideoSessionOpen for a component, rendered again as it changes. */
export const useIsVideoSessionOpen = (): boolean =>
  useSyncExternalStore(subscribe, isVideoSessionOpen);

/** Holds a video session open for as long as `active` and the caller live. */
export const useVideoSession = (active = true) => {
  useEffect(() => (active ? enterVideoSession() : undefined), [active]);
};
