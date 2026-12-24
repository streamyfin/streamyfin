import { AppState } from "react-native";
import { REMOTE_SEEK_SETTLE_MS } from "@/constants/Playback";
import type { Settings } from "@/utils/atoms/settings";
import { secondsToMs } from "@/utils/time";

// Play and SyncPlay arrive above both players. Either player may have a
// download open, including while the other one is leaving the screen.
const downloads = new Set<object>();

export const blockRemotePlayForDownload = () => {
  const session = {};
  downloads.add(session);
  return () => {
    downloads.delete(session);
  };
};

export const canPlayRemotely = () =>
  AppState.currentState === "active" && downloads.size === 0;

// Only transport for the current stream is safe in PiP. Jellyfin's
// Playstate commands also include NextTrack and PreviousTrack.
const transport = new Set([
  "PlayPause",
  "Pause",
  "Unpause",
  "Stop",
  "Seek",
  "Rewind",
  "FastForward",
  "ToggleMute",
  "VolumeUp",
  "VolumeDown",
  "SetVolume",
]);

export const canHandleRemoteCommand = (
  command: string,
  receivedInBackground = false,
) =>
  downloads.size === 0 &&
  (transport.has(command) ||
    (!receivedInBackground && AppState.currentState === "active"));

/** A seek asked of a playback, whose reported position follows later. */
export interface AskedSeek {
  playback: object;
  positionMs: number;
  at: number;
}

export const askSeek = (playback: object, positionMs: number): AskedSeek => ({
  playback,
  positionMs,
  at: Date.now(),
});

/**
 * Where a remote skip starts from: the place the last seek asked for while the
 * player is still on its way there. From the reported position, presses in a
 * row would all ask for the same place. A seek past the end stops at the end,
 * when the duration is known.
 */
export const remoteSkipOriginMs = (
  asked: AskedSeek | null,
  playback: object | null | undefined,
  positionMs: number,
  durationMs: number,
) => {
  if (
    !asked ||
    asked.playback !== playback ||
    Date.now() - asked.at >= REMOTE_SEEK_SETTLE_MS
  )
    return positionMs;
  return durationMs > 0
    ? Math.min(asked.positionMs, durationMs)
    : asked.positionMs;
};

/**
 * Where a remote Rewind or FastForward lands, in milliseconds: what the
 * viewer's own skip buttons do. A group's seek is not held to the end by the
 * player, so it is here.
 */
export const remoteSkipTargetMs = (
  command: "Rewind" | "FastForward",
  positionMs: number,
  durationMs: number,
  settings: Pick<Settings, "rewindSkipTime" | "forwardSkipTime">,
) => {
  if (command === "Rewind")
    return Math.max(0, positionMs - secondsToMs(settings.rewindSkipTime));
  const target = positionMs + secondsToMs(settings.forwardSkipTime);
  return durationMs > 0 ? Math.min(target, durationMs) : target;
};
