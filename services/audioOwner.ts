import { EventEmitter } from "eventemitter3";

/**
 * Which player the native audio player (react-native-track-player) is
 * playing for. Music and audiobooks share the one native player and its
 * queue: whoever starts playback claims it, and the other lets go of what it
 * had, so a song's handlers never act on a book's track or the other way.
 *
 * Module state and not React state: the playback service reads it, and it
 * runs without a React tree on Android once the app is swiped away.
 */
export type AudioOwner = "music" | "audiobook";

let owner: AudioOwner | null = null;
let playbackGeneration = 0;
// A book's buttons and options stay on the native player once it lets go,
// until music has put its own back: a music start that gave way to a newer
// one before it did leaves them to that one.
let bookOptionsOnPlayer = false;

const emitter = new EventEmitter<{
  change: (next: AudioOwner, previous: AudioOwner | null) => void;
  claim: (next: AudioOwner) => void;
  generation: () => void;
}>();

export const getAudioOwner = (): AudioOwner | null => owner;

export const getAudioPlaybackGeneration = () => playbackGeneration;

const advancePlaybackGeneration = () => {
  playbackGeneration += 1;
  emitter.emit("generation");
};

export const onAudioPlaybackGenerationChange = (listener: () => void) => {
  emitter.on("generation", listener);
  return () => {
    emitter.off("generation", listener);
  };
};

// A Play can wait for the server or the native player before it claims audio.
// Invalidate earlier state reads without handing PiP over early.
export const notePendingAudioPlay = advancePlaybackGeneration;

/** Whether a book's buttons and options are still on the native player. */
export const hasAudiobookOptions = (): boolean => bookOptionsOnPlayer;

/** Music put its own buttons and options back, the player still being its. */
export const markMusicOptionsRestored = () => {
  if (owner === "music") bookOptionsOnPlayer = false;
};

/**
 * Takes the native player for `next`, returning who had it. Listeners hear of
 * a change of owner before this returns, so the previous owner lets go before
 * the new one touches the native queue.
 */
export const claimAudioOwner = (next: AudioOwner): AudioOwner | null => {
  const previous = owner;
  owner = next;
  advancePlaybackGeneration();
  if (next === "audiobook") bookOptionsOnPlayer = true;
  if (previous !== next) emitter.emit("change", next, previous);
  emitter.emit("claim", next);
  return previous;
};

/**
 * Music or a book resumes on the player it already holds: no claim, yet it
 * plays again, and onAudioClaim hears it as one.
 */
export const resumeAudioOwner = (current: AudioOwner) => {
  if (owner !== current) return;
  advancePlaybackGeneration();
  emitter.emit("claim", current);
};

/**
 * Hears every claim, by a new owner or by the same one again, and every
 * resume: music or a book is about to play. A film playing beside it, out of
 * sight in its picture in picture window, lets go then.
 */
export const onAudioClaim = (listener: (next: AudioOwner) => void) => {
  emitter.on("claim", listener);
  return () => {
    emitter.off("claim", listener);
  };
};

/** Gives the player up, when what owned it stopped. */
export const releaseAudioOwner = (current: AudioOwner) => {
  if (owner !== current) return;
  owner = null;
  advancePlaybackGeneration();
};

export const onAudioOwnerChange = (
  listener: (next: AudioOwner, previous: AudioOwner | null) => void,
) => {
  emitter.on("change", listener);
  return () => {
    emitter.off("change", listener);
  };
};
