import { Platform } from "react-native";
import type {
  AudioEngineTrack,
  AudioLoadOptions,
  AudioNativeEvents,
  AudioNowPlaying,
  AudioRemoteControls,
  AudioSnapshot,
  AudioSubscription,
} from "./Audio.types";
import { AudioNative, type AudioNativeModule } from "./AudioModule";

/** The module when the engine is offered, else null: every call through it turns into a no-op. */
const native = (): AudioNativeModule | null =>
  !Platform.isTV && AudioNative?.isAvailable() ? AudioNative : null;

const done = Promise.resolve();

/** False on a TV and where the module is absent: the TV plays through its own players. */
export const isAudioEngineAvailable = (): boolean => native() !== null;

export const audioLoad = (
  track: AudioEngineTrack,
  options: AudioLoadOptions,
): Promise<void> => native()?.load(track, options) ?? done;

/** The track that follows, opened ahead so it plays without a gap; null removes it. */
export const audioSetNext = (track: AudioEngineTrack | null): Promise<void> =>
  native()?.setNext(track) ?? done;

export const audioPlay = (): Promise<void> => native()?.play() ?? done;

export const audioPause = (): Promise<void> => native()?.pause() ?? done;

export const audioSeekTo = (seconds: number): Promise<void> =>
  native()?.seekTo(seconds) ?? done;

export const audioSetRate = (rate: number): Promise<void> =>
  native()?.setRate(rate) ?? done;

/** 0 to 1, this track's gain; the sleep timer's fade applies on top of it. */
export const audioSetVolume = (volume: number): Promise<void> =>
  native()?.setVolume(volume) ?? done;

/** Pauses when playback crosses this position (the end of a chapter); null clears it. */
export const audioSetStopAt = (seconds: number | null): Promise<void> =>
  native()?.setStopAt(seconds) ?? done;

/** Counts played time only, fades the volume over the last `fadeMs`; null cancels it. */
export const audioSetSleepTimer = (
  timer: { durationMs: number; fadeMs: number } | null,
): Promise<void> =>
  native()?.setSleepTimer(timer?.durationMs ?? null, timer?.fadeMs ?? 0) ??
  done;

export const audioSetRemoteControls = (
  controls: AudioRemoteControls,
): Promise<void> => native()?.setRemoteControls(controls) ?? done;

/** What the lock screen shows for the playing track; the next track clears it. */
export const audioSetNowPlaying = (info: AudioNowPlaying): Promise<void> =>
  native()?.setNowPlaying(info) ?? done;

export const audioStop = (): Promise<void> => native()?.stop() ?? done;

export const audioSnapshot = (): AudioSnapshot | null =>
  native()?.getSnapshot() ?? null;

export const addAudioListener = <K extends keyof AudioNativeEvents>(
  event: K,
  listener: AudioNativeEvents[K],
): AudioSubscription =>
  native()?.addListener(event, listener) ?? { remove() {} };
