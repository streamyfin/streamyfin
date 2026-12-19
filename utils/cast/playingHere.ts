/**
 * The title the audio session plays on this device, null when it plays nothing here: what the output sheet's
 * row for this device names. Read when the sheet opens, from the session itself, so that a Cast button on
 * screen does not follow the music's progress. Loaded there and then too: nothing that renders the button
 * needs the session.
 */
export const musicPlayingHere = async (): Promise<string | null> => {
  const { audioSession, isPlayingOf } =
    require("@/services/audio/AudioSession") as typeof import("@/services/audio/AudioSession");
  const snapshot = audioSession.getSnapshot();
  // What a TV plays is not playing on this device.
  if (snapshot.output !== "phone" || !isPlayingOf(snapshot)) return null;
  return snapshot.entries[snapshot.index]?.item.Name ?? null;
};
