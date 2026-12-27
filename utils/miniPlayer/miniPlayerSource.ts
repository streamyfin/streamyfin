import type { RemotePlaybackState } from "@/modules/mpv-player/src/cast/Cast.types";
import type { AudioOutput } from "@/services/audio/output";

export type MiniPlayerKind = "music" | "book" | "remoteVideo";

export interface MiniPlayerSourceInput {
  /** The audiobook player holds a book, a restored one included. */
  hasBook: boolean;
  /** The music player holds a track. */
  hasTrack: boolean;
  audio: { output: AudioOutput["id"]; live: boolean };
  remote: Pick<RemotePlaybackState, "connected" | "phase">;
}

export interface MiniPlayerSource {
  kind: MiniPlayerKind;
  secondButton: "next" | "skipBack";
  /** The line under the title is the TV's name. */
  onTv: boolean;
  /** The cross that stops playback and puts the bar away. */
  showsClose: boolean;
  swipeDownStops: boolean;
  /** A swipe on the title goes to another track. */
  swipesTracks: boolean;
}

const TV_PLAYS: readonly RemotePlaybackState["phase"][] = [
  "loading",
  "playing",
  "paused",
  "between",
];

/**
 * What the bar shows: what the audio session plays, else the film on the TV,
 * else the queue or the book kept from last time, which waits paused. A book
 * and a queue share the session; the book wins when both were restored.
 */
export const miniPlayerSource = ({
  hasBook,
  hasTrack,
  audio,
  remote,
}: MiniPlayerSourceInput): MiniPlayerSource | null => {
  const hasAudio = hasBook || hasTrack;
  const tvPlays = remote.connected && TV_PLAYS.includes(remote.phase);
  if (tvPlays && !(hasAudio && audio.live)) {
    return {
      kind: "remoteVideo",
      secondButton: "skipBack",
      onTv: true,
      showsClose: false,
      swipeDownStops: false,
      swipesTracks: false,
    };
  }
  if (!hasAudio) return null;
  const onTv = audio.output !== "phone";
  return {
    kind: hasBook ? "book" : "music",
    secondButton: hasBook ? "skipBack" : "next",
    onTv,
    // On a TV the output sheet stops playback: a slip here would stop it for
    // everyone in the room.
    showsClose: !onTv,
    swipeDownStops: !onTv,
    swipesTracks: !hasBook,
  };
};
