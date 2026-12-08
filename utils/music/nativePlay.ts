import { Platform } from "react-native";
import { MUSIC_RESUME_END_MARGIN_SECONDS } from "@/constants/Music";

// The native module does not exist on TV, same guard as MusicPlayerProvider.
const TrackPlayerModule: typeof import("react-native-track-player") | null =
  Platform.isTV ? null : require("react-native-track-player");

/** Whether the phone's player played its queue out: it stands still on the last track. */
export const nativeQueueEnded = async (): Promise<boolean> => {
  if (!TrackPlayerModule) return false;
  const { state } = await TrackPlayerModule.default.getPlaybackState();
  return state === TrackPlayerModule.State.Ended;
};

/**
 * Plays the phone's player. Once its queue ran out it stands at the end of the
 * last track, where play() alone plays nothing: iOS sets its rate on a finished
 * item, ExoPlayer waits for a seek. That track plays again from its start. A
 * seek after the end took it away from there, and it plays on from that point.
 * Says whether it went back to the start.
 */
export const playNative = async (): Promise<boolean> => {
  if (!TrackPlayerModule) return false;
  const { default: TrackPlayer, State } = TrackPlayerModule;
  const [{ state }, { position, duration }] = await Promise.all([
    TrackPlayer.getPlaybackState(),
    TrackPlayer.getProgress(),
  ]);
  const restart =
    state === State.Ended &&
    duration - position <= MUSIC_RESUME_END_MARGIN_SECONDS;
  if (restart) await TrackPlayer.seekTo(0);
  await TrackPlayer.play();
  return restart;
};
