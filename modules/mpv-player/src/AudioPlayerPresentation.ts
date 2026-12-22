import type { EventSubscription } from "expo-modules-core";
import { Platform } from "react-native";
import type { AudioPlayerPresentConfig } from "./AudioPlayerPresentation.types";
import { NativePlayerNativeModule } from "./NativePlayerModule";
import { isAudioPlayerEvent } from "./NativePlayerPresentation";
import type { NativePlayerEvents } from "./NativePlayerPresentation.types";

/**
 * The audio player: the native chrome over the app's audio session, music or
 * a book, presented apart from the local player and the remote one. TVs keep
 * their own music screen, so it is never available there.
 */
export const isAudioPlayerAvailable = (): boolean =>
  !Platform.isTV &&
  typeof NativePlayerNativeModule?.presentAudioPlayer === "function";

/** Rejects where it is not available, and with the native refusal when another player is up. */
export const presentAudioPlayer = (
  config: AudioPlayerPresentConfig,
): Promise<void> => {
  if (!isAudioPlayerAvailable() || !NativePlayerNativeModule) {
    return Promise.reject(
      new Error("The audio player is not available on this device"),
    );
  }
  return NativePlayerNativeModule.presentAudioPlayer(config);
};

/**
 * What the session became while the audio screen is up: the whole config
 * replaces the one it shows, in place. False when no audio screen is up, or
 * where none opens.
 */
export const updateAudioPlayer = async (
  config: AudioPlayerPresentConfig,
): Promise<boolean> => {
  if (!isAudioPlayerAvailable() || !NativePlayerNativeModule) return false;
  return NativePlayerNativeModule.updateAudioPlayer(config);
};

/** The session's position alone, sent far more often than the rest; a no-op natively when no audio screen is up. */
export const updateAudioPlayerPosition = async (
  positionSec: number,
  durationSec: number,
): Promise<void> => {
  if (!isAudioPlayerAvailable() || !NativePlayerNativeModule) return;
  await NativePlayerNativeModule.updateAudioPlayerPosition(
    positionSec,
    durationSec,
  );
};

/** Closes the audio screen only: the shared `dismiss` would close a movie. */
export const dismissAudioPlayer = async (): Promise<void> => {
  if (!isAudioPlayerAvailable() || !NativePlayerNativeModule) return;
  await NativePlayerNativeModule.dismissAudioPlayer();
};

/**
 * Attach a listener to the audio player's events only: they share the local
 * player's names, and each body carries `audio: true`. Attach before
 * presenting, as with the local player.
 */
export const addAudioPlayerListener = <K extends keyof NativePlayerEvents>(
  event: K,
  listener: NativePlayerEvents[K],
): EventSubscription | null =>
  NativePlayerNativeModule?.addListener(event, ((payload: unknown) => {
    if (!isAudioPlayerEvent(payload)) return;
    (listener as (value: unknown) => void)(payload);
  }) as NativePlayerEvents[K]) ?? null;
