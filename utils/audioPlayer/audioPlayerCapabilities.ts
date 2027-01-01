import type {
  AudioPlayerCapabilities,
  AudioPlayerKind,
} from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import type { OutputFeatures } from "@/services/audio/output";

/** Where the session is in what it plays, as far as the buttons go. */
export type AudioPlayerQueueState = {
  canGoNext: boolean;
  /** A book with more than one chapter: previous and next go from one to the other. */
  hasChapters: boolean;
};

/**
 * The buttons of the audio screen, from what plays and what the live output
 * can do. An output that cannot edit its queue dims shuffle and leaves the
 * list read-only; one without a repeat, a sleep timer or a speed loses the button.
 */
export const audioPlayerCapabilities = (
  kind: AudioPlayerKind,
  features: OutputFeatures,
  { canGoNext, hasChapters }: AudioPlayerQueueState,
): AudioPlayerCapabilities => {
  const isMusic = kind === "music";
  const editsQueue = isMusic && features.queueEdit;
  return {
    shuffle: isMusic,
    shuffleEnabled: editsQueue,
    repeat: isMusic && features.repeat !== false,
    favorite: isMusic,
    queue: isMusic,
    queueEdit: editsQueue,
    sleepTimer: features.sleepTimer,
    // Speed is for books, even on an output that would change it for music.
    speed: isMusic ? null : features.rate,
    bookmark: !isMusic,
    bookPanel: !isMusic,
    showsPreviousNext: isMusic || hasChapters,
    canGoNext,
  };
};
