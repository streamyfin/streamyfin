import { AppState } from "react-native";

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
