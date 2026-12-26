import { type NativeModule, requireNativeModule } from "expo";
import type {
  AudioEngineTrack,
  AudioLoadOptions,
  AudioNativeEvents,
  AudioNowPlaying,
  AudioRemoteControls,
  AudioSnapshot,
} from "./Audio.types";

export declare class AudioNativeModule extends NativeModule<AudioNativeEvents> {
  /** False on a TV: the module is built there, the engine is not offered. */
  isAvailable(): boolean;
  load(track: AudioEngineTrack, options: AudioLoadOptions): Promise<void>;
  setNext(track: AudioEngineTrack | null): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seekTo(seconds: number): Promise<void>;
  setRate(rate: number): Promise<void>;
  setVolume(volume: number): Promise<void>;
  setStopAt(seconds: number | null): Promise<void>;
  setSleepTimer(durationMs: number | null, fadeMs: number): Promise<void>;
  setRemoteControls(controls: AudioRemoteControls): Promise<void>;
  setNowPlaying(info: AudioNowPlaying): Promise<void>;
  stop(): Promise<void>;
  /** What the engine last published, read from the JS thread; null before the first load. */
  getSnapshot(): AudioSnapshot | null;
}

// Resolved optionally, as the Cast module: a bundle can load where the module is absent (web).
let native: AudioNativeModule | null = null;
try {
  native = requireNativeModule<AudioNativeModule>("StreamyfinAudio");
} catch {
  native = null;
}

export const AudioNative: AudioNativeModule | null = native;
