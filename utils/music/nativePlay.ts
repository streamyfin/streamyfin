import { Platform } from "react-native";
import { MUSIC_RESUME_END_MARGIN_SECONDS } from "@/constants/Music";
import { getAudioOwner, onAudioOwnerChange } from "@/services/audioOwner";
import { onVideoSessionEnter } from "@/utils/videoSession";

// The native module does not exist on TV, same guard as MusicPlayerProvider.
const TrackPlayerModule: typeof import("react-native-track-player") | null =
  Platform.isTV ? null : require("react-native-track-player");

/**
 * Whether the phone's player played its queue out: it stands still on the last track. Also when iOS says paused there,
 * once its end of the queue came (see queueRanOut).
 */
export const nativeQueueEnded = async (): Promise<boolean> => {
  if (!TrackPlayerModule) return false;
  const { state } = await TrackPlayerModule.default.getPlaybackState();
  return state === TrackPlayerModule.State.Ended || queueRanOut;
};

// Counts the pauses asked for: a Play still reading where the player stands gives way to a Pause pressed meanwhile.
let pauses = 0;
onVideoSessionEnter(() => {
  pauses += 1;
});

// The lock screen and the app share one player. Only the latest Play can pause
// itself, even when a book took the player and has already stopped again.
let playSequence = 0;
onAudioOwnerChange((next) => {
  if (next === "audiobook") playSequence += 1;
});

/** Marks a phone Play and returns a check for whether another took its place. */
export const beginNativePlay = () => {
  const play = ++playSequence;
  return () => play !== playSequence;
};

// iOS can say paused, not ended, once its queue ran out: an end short of the track's duration passes there for a pause
// from outside (iPhone, 08/12, 89.89 s of 90 s). Its end of the queue still comes, and holds until it plays again.
let queueRanOut = false;

/** Notes that the phone's player played its queue out, or that it plays again since. */
export const noteNativeQueueRanOut = (ranOut: boolean): void => {
  queueRanOut = ranOut;
};

/** Pauses the phone's player, and a Play still on its way with it. */
export const pauseNative = async (): Promise<void> => {
  if (!TrackPlayerModule) return;
  pauses += 1;
  await TrackPlayerModule.default.pause();
};

/**
 * Plays the phone's player. Once its queue ran out it stands at the end of the
 * last track, where play() alone plays nothing: iOS sets its rate on a finished
 * item, ExoPlayer waits for a seek. That track plays again from its start. A
 * seek after the end took it away from there, and it plays on from that point.
 * Says whether it went back to the start, or played nothing because a Pause
 * or a book came meanwhile, and whether it went back to the start before.
 */
export const playNative = async (
  superseded = beginNativePlay(),
): Promise<"restarted" | "resumed" | "rewound" | "cancelled"> => {
  // No player on TV: nothing plays.
  if (!TrackPlayerModule) return "cancelled";
  const { default: TrackPlayer, State } = TrackPlayerModule;
  const pausesBefore = pauses;
  const [{ state }, { position, duration }] = await Promise.all([
    TrackPlayer.getPlaybackState(),
    TrackPlayer.getProgress(),
  ]);
  const restart =
    (state === State.Ended || queueRanOut) &&
    duration - position <= MUSIC_RESUME_END_MARGIN_SECONDS;
  // A book that took the player during a wait has its own queue on it, or
  // emptied it as it stopped: none of music's Play lands there.
  const replaced = () => superseded() || getAudioOwner() === "audiobook";
  const givenWay = () => pauses !== pausesBefore || replaced();
  if (givenWay()) return "cancelled";
  if (restart) await TrackPlayer.seekTo(0);
  if (givenWay()) return restart ? "rewound" : "cancelled";
  await TrackPlayer.play();
  // PlaybackService can still see a paused player while play() settles.
  if (replaced()) return "cancelled";
  if (pauses !== pausesBefore) {
    await TrackPlayer.pause();
    return restart ? "rewound" : "cancelled";
  }
  return restart ? "restarted" : "resumed";
};
