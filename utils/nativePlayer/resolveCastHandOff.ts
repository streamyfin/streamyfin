import type {
  BaseItemDto,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client";
import type { RemoteTarget } from "@/modules/mpv-player/src/cast";
import {
  type AutoSubtitleState,
  showsAutoSubtitle,
} from "@/utils/autoSubtitleOnMute";
import {
  findSubtitleTrackIdentity,
  serverAudioIndex,
} from "@/utils/jellyfin/subtitleUtils";
import type {
  ReceiverPlay,
  SendResult,
} from "@/utils/remotePlayer/playOnRemote";
import {
  castSessionFor,
  playOnRemote,
  type RemotePlayDeps,
} from "@/utils/remotePlayer/playOnRemote";
import {
  SUBTITLES_OFF,
  toServerSubtitleIndex,
} from "@/utils/subtitles/subtitleIndex";
import { secondsToTicks } from "@/utils/time";

/** What the hand-off reads from the native player's session. */
export interface HandOffSession {
  item: BaseItemDto;
  mediaSourceId?: string;
  currentAudioIndex: number | undefined;
  currentSubtitleIndex: number;
  /** An in-place swap whose stream has not loaded yet: the native position is still the outgoing stream's. */
  awaitingLoad: boolean;
  /** The position JS tracks, the incoming item's start until its stream loads. */
  positionMs: number;
  /** The mute automation's state: a subtitle it switched on is not the user's pick. */
  autoSubtitle: AutoSubtitleState;
  stream: { mediaSource: { MediaStreams?: MediaStream[] | null } };
}

/** What the player does after a hand-off that goes nowhere. */
export type HandOffStep = { kind: "resume" } | { kind: "none" };

/** The player's hand-off, and what the app holds when it arrives. */
export interface HandOffRequest {
  /** The item the native player played when its sheet handed it off. */
  itemId: string | undefined;
  /** The session JS holds: during an in-place swap, already the next item's. */
  session: HandOffSession | null;
  /** The player plays for a SyncPlay group, which may have been joined while the sheet was open. */
  inSyncPlay: boolean;
  receiverConnected: boolean;
  /** The player played before the hand-off paused it: a video paused before stays paused when nothing goes. */
  wasPlaying: boolean;
}

/**
 * Whether the hand-off goes to the receiver: one is connected, the player plays for no SyncPlay group, and the
 * session still holds the item the player handed off.
 */
export const mayHandOff = (request: HandOffRequest): boolean =>
  !!request.session &&
  request.receiverConnected &&
  !request.inSyncPlay &&
  (request.itemId === undefined || request.itemId === request.session.item.Id);

/**
 * The item the player plays, for the receiver: where the player stopped, from the source and the streams chosen in
 * it. A subtitle file on this device has no server stream, so the receiver plays without subtitles; an audio track only
 * the player found has none either, so the receiver plays the server's default audio. A live channel
 * has no position to go on from: the receiver joins it live, as the item page's Play sends it. During an in-place
 * swap the player still reports the outgoing stream, so the incoming item goes from the position JS tracks for it.
 * A subtitle the mute automation switched on stands in for the phone's sound, which the receiver has its own of: it
 * plays with the user's choice, which was none.
 */
export const resolveCastHandOff = (
  session: HandOffSession,
  positionSec: number,
): ReceiverPlay => ({
  item: session.item,
  positionTicks:
    session.item.Type === "TvChannel"
      ? 0
      : secondsToTicks(
          session.awaitingLoad ? session.positionMs / 1000 : positionSec,
        ),
  mediaSourceId: session.mediaSourceId,
  audioIndex: serverAudioIndex(
    session.stream.mediaSource,
    session.currentAudioIndex,
  ),
  subtitleIndex: showsAutoSubtitle(
    session.autoSubtitle,
    session.currentSubtitleIndex,
    findSubtitleTrackIdentity(
      (session.stream.mediaSource.MediaStreams ?? []).filter(
        (stream) => stream.Type === "Subtitle",
      ),
      session.currentSubtitleIndex,
    ),
  )
    ? SUBTITLES_OFF
    : toServerSubtitleIndex(session.currentSubtitleIndex),
});

/**
 * The player paused for a hand-off that goes nowhere: it plays on if it was playing, unless it plays for a SyncPlay
 * group, whose next command plays it.
 */
export const stepAfterRefusal = (request: HandOffRequest): HandOffStep =>
  request.inSyncPlay || !request.wasPlaying
    ? { kind: "none" }
    : { kind: "resume" };

/** How a hand-off went; `localKept` when it stopped while the local player was still up, which is then the caller's. */
export type HandOffResult = SendResult & { localKept?: true };

/**
 * The hand-off once it goes: the local player closes, then the remote player opens on the TV where it was, and the
 * TV loads it. Native refuses the remote screen over the local one. A load the TV does not start is said on the remote
 * screen, with Play here; only a screen that could not open is the caller's to say. A hand-off already stale, or with
 * no Cast session for the TV, stops before the local player closes (`localKept`), as develop's send did.
 */
export const handOffToRemote = async (
  deps: RemotePlayDeps & {
    inGroup: () => boolean;
    closeLocalPlayer: () => Promise<void>;
  },
  session: HandOffSession,
  positionSec: number,
  remote: RemoteTarget,
  isStale: () => boolean,
): Promise<HandOffResult> => {
  // Read before the player closes: the session goes with it.
  const play = resolveCastHandOff(session, positionSec);
  if (isStale()) return { status: "superseded", localKept: true };
  // A TV that just connected can still be starting its session: waited for with the player up.
  const cast = await castSessionFor(remote);
  if (isStale()) return { status: "superseded", localKept: true };
  if (!cast) {
    return {
      status: "failed",
      message: deps.t("cast.output.failed"),
      localKept: true,
    };
  }
  await deps.closeLocalPlayer();
  return playOnRemote(deps, play, remote, isStale);
};
