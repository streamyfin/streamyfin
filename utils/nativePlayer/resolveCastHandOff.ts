import type {
  BaseItemDto,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client";
import {
  type AutoSubtitleState,
  showsAutoSubtitle,
} from "@/utils/autoSubtitleOnMute";
import type { ReceiverPlay, SendResult } from "@/utils/cast/sendToReceiver";
import {
  findSubtitleTrackIdentity,
  serverAudioIndex,
} from "@/utils/jellyfin/subtitleUtils";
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

/**
 * What the player does once the receiver answered the hand-off; nothing when a newer hand-off owns the player. A
 * notice resumes the player only if it was playing; `stopReceiver` stops an item the player has moved on from.
 */
export type HandOffStep =
  | { kind: "dismiss" }
  | { kind: "notice"; message: string; resume: boolean }
  | { kind: "resume" }
  | { kind: "stopReceiver" }
  | { kind: "none" };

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

/**
 * Loaded, the player closes and the receiver's controls open; refused, the player stays, says why and plays on if it
 * was playing; replaced by another send, it plays on without a word if it was playing. A hand-off a newer one
 * replaced (`latest` false) leaves the player to the newer one. A player that moved on meanwhile (`movedOn`: another
 * episode, or played here again), or that now plays for a SyncPlay group joined meanwhile (`inSyncPlay`), keeps
 * going, and the receiver stops the item it loaded.
 */
export const nextStepAfterSend = (
  result: SendResult,
  {
    latest = true,
    inSyncPlay = false,
    wasPlaying = true,
    movedOn = false,
  }: {
    latest?: boolean;
    inSyncPlay?: boolean;
    wasPlaying?: boolean;
    movedOn?: boolean;
  } = {},
): HandOffStep => {
  if (!latest) return { kind: "none" };
  if (movedOn || inSyncPlay) {
    return result.status === "loaded"
      ? { kind: "stopReceiver" }
      : { kind: "none" };
  }
  switch (result.status) {
    case "loaded":
      return { kind: "dismiss" };
    case "notStarted":
    case "failed":
      return { kind: "notice", message: result.message, resume: wasPlaying };
    case "superseded":
      return wasPlaying ? { kind: "resume" } : { kind: "none" };
  }
};
