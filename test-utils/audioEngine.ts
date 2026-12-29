/**
 * Double for the native `StreamyfinAudio` module as `modules/mpv-player/src/audio` uses it: every call is
 * recorded with its arguments, `addListener` keeps the listeners so a test can fire native events with
 * `emitAudioEvent`, and `getSnapshot` answers what the test sets.
 *
 * `jest.mock` factories run when the module under test is first imported, so the double reads the state
 * through a getter rather than capturing it:
 *
 *   jest.mock("@/modules/mpv-player/src/audio/AudioModule", () => ({
 *     __esModule: true,
 *     AudioNative: require("@/test-utils/audioEngine").audioDoubleModule(() => mockAudio),
 *   }));
 */
import type {
  AudioNativeEvents,
  AudioSnapshot,
} from "@/modules/mpv-player/src/audio/Audio.types";

export interface AudioDoubleState {
  /** What `isAvailable()` answers: false on a TV. */
  available: boolean;
  /** Every call that reached the module, by name, with its arguments. */
  calls: { name: string; args: unknown[] }[];
  /** What `getSnapshot()` answers. */
  snapshot: AudioSnapshot | null;
  /** Listeners registered through `addListener` and not removed, by event. */
  listeners: { [K in keyof AudioNativeEvents]?: AudioNativeEvents[K][] };
}

export const createAudioDoubleState = (): AudioDoubleState => ({
  available: true,
  calls: [],
  snapshot: null,
  listeners: {},
});

const COMMANDS = [
  "load",
  "setNext",
  "play",
  "pause",
  "seekTo",
  "setRate",
  "setVolume",
  "setStopAt",
  "setSleepTimer",
  "setRemoteControls",
  "setNowPlaying",
  "stop",
] as const;

export const audioDoubleModule = (state: () => AudioDoubleState) => {
  const module: Record<string, unknown> = {
    isAvailable: jest.fn(() => state().available),
    getSnapshot: jest.fn(() => state().snapshot),
    addListener: jest.fn(
      <K extends keyof AudioNativeEvents>(
        event: K,
        listener: AudioNativeEvents[K],
      ) => {
        const listeners = state().listeners;
        const list = (listeners[event] ?? []) as AudioNativeEvents[K][];
        listeners[event] = list as (typeof listeners)[K];
        list.push(listener);
        return {
          remove: () => {
            const index = list.indexOf(listener);
            if (index >= 0) list.splice(index, 1);
          },
        };
      },
    ),
  };
  for (const name of COMMANDS) {
    module[name] = jest.fn((...args: unknown[]) => {
      state().calls.push({ name, args });
      return Promise.resolve();
    });
  }
  return module;
};

/** Fires a native event at every listener the module holds for it. */
export const emitAudioEvent = <K extends keyof AudioNativeEvents>(
  state: AudioDoubleState,
  event: K,
  payload: Parameters<AudioNativeEvents[K]>[0],
) => {
  for (const listener of [...(state.listeners[event] ?? [])]) {
    (listener as (value: typeof payload) => void)(payload);
  }
};

/** The id of the track the engine was last told to load, which its events name; null before any load. */
export const loadedTrackId = (state: AudioDoubleState): string | null => {
  const load = state.calls.filter((call) => call.name === "load").at(-1);
  return (load?.args[0] as { id: string } | undefined)?.id ?? null;
};

/** The engine plays its loaded track from `positionSeconds`, as its state event says. */
export const emitPlaying = (
  state: AudioDoubleState,
  positionSeconds = 0,
  durationSeconds = 180,
) => {
  const trackId = loadedTrackId(state);
  if (!trackId) throw new Error("emitPlaying: no track was loaded");
  emitAudioEvent(state, "onAudioState", {
    trackId,
    state: "playing",
    playWhenReady: true,
    positionSeconds,
    durationSeconds,
    cause: "app",
  });
};

/** One progress event of the loaded track. */
export const emitProgress = (
  state: AudioDoubleState,
  positionSeconds: number,
  durationSeconds = 180,
) => {
  const trackId = loadedTrackId(state);
  if (!trackId) throw new Error("emitProgress: no track was loaded");
  emitAudioEvent(state, "onAudioProgress", {
    trackId,
    positionSeconds,
    durationSeconds,
  });
};
