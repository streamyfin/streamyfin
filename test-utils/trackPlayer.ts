import { useEffect, useState } from "react";

/**
 * `react-native-track-player`, which is installed from GitHub without its built
 * `lib/`. There is no file for Jest to resolve, so the spec mocks it with
 * `{ virtual: true }`.
 */
export const trackPlayerModule = {
  __esModule: true,
  Capability: {},
  RepeatMode: { Off: 0, Track: 1, Queue: 2 },
  default: {
    setupPlayer: async () => undefined,
    updateOptions: async () => undefined,
    setRepeatMode: async () => undefined,
    setVolume: async () => undefined,
    play: async () => undefined,
    pause: async () => undefined,
    seekTo: async () => undefined,
    getProgress: async () => ({ position: 0, duration: 0, buffered: 0 }),
    getQueue: async () => [],
    getActiveTrackIndex: async () => 0,
    getActiveTrack: async () => undefined,
    reset: async () => {},
    add: async () => 0,
    skip: async () => {},
    skipToNext: async () => {},
    skipToPrevious: async () => {},
  },
};

let polledPosition = 0;

/** Resets the simulated playback position for `pollingTrackPlayerModule` between runs. */
export const resetTrackPlayerPosition = () => {
  polledPosition = 0;
};

/**
 * Extended `react-native-track-player` double with hooks and events.
 * `useProgress` polls on an interval like the real native hook and advances
 * `polledPosition` on every tick; call `resetTrackPlayerPosition()` in each
 * Reassure run's `beforeEach` so position starts at 0 on every iteration.
 */
export const pollingTrackPlayerModule = {
  ...trackPlayerModule,
  Event: {
    PlaybackActiveTrackChanged: "playback-active-track-changed",
    PlaybackError: "playback-error",
  },
  State: { Playing: "playing" },
  useProgress: (interval: number) => {
    const [progress, setProgress] = useState({ position: 0, duration: 0 });
    useEffect(() => {
      const id = setInterval(
        () => setProgress({ position: ++polledPosition, duration: 300 }),
        interval,
      );
      return () => clearInterval(id);
    }, [interval]);
    return progress;
  },
  usePlaybackState: () => ({ state: "none" }),
  useActiveTrack: () => undefined,
  default: {
    ...trackPlayerModule.default,
    addEventListener: () => ({ remove: () => {} }),
  },
};
