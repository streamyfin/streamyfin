import {
  onRemoteTargetChanged,
  type RemoteTargetState,
  remoteTarget,
} from "@/modules/mpv-player/src/cast";
import { playOn } from "@/services/playOn";
import {
  currentPlayChoice,
  isPressForTargetHeld,
} from "@/utils/cast/playTarget";
import {
  isSwitchUndecided,
  markSwitchCarried,
  switchBackInFlight,
} from "@/utils/cast/switchBack";
import { logAndCaptureError } from "@/utils/log";
import { type AudioSession, audioOutputs } from "./AudioSession";
import type { AudioOutput, OutputEvent } from "./output";

export type AudioOutputs = Record<AudioOutput["id"], AudioOutput>;

/** The target held now, with the output that plays on it; null while none is, or while one connects. */
const heldTargetOf = ({
  state,
  target,
}: RemoteTargetState): { id: string; output: "cast" | "playon" } | null =>
  state === "connected" &&
  (target?.kind === "cast" || target?.kind === "playon")
    ? { id: target.id, output: target.kind }
    : null;

/**
 * Follows the remote target: moves the session to the TV and back, as the
 * music cast hooks did. While a Cast receiver or a Play On device is connected,
 * music goes to that TV: a queue that plays goes on there at its position, a paused one waits
 * there for a play. A book goes as music does, unless the TV handed it back.
 */
export const watchAudioOutput = (
  session: AudioSession,
  outputs: AudioOutputs = audioOutputs,
  isOnlyControlled: (targetId: string) => boolean = playOn.isOnlyControlled,
): (() => void) => {
  let watching = true;
  /** The entry a TV lost to a Change played: the queue goes on, playing, on the next one. */
  let carry: string | null = null;
  /** Drops the way back to the TV left, for a queue the phone plays since. */
  let unmark = () => {};
  /** The TV the queue went to last: a loss that leaves it connected is not a move to another one. */
  let heldId: string | null = null;
  /** The first part's item of a book the TV handed back: started again, it stays on the phone while that TV is connected. */
  let heldBack: string | null = null;
  /** The entries of the queue the phone held as a device was connected only to be controlled: it stays here. */
  let staying: Set<string> | null = null;
  // One move at a time: each reads the state the one before left.
  let chain: Promise<void> = Promise.resolve();
  const run = (step: () => Promise<void>) => {
    chain = chain
      .then(() => (watching ? step() : undefined))
      .catch((error) => logAndCaptureError("Moving the audio failed", error));
  };

  const reconcile = async () => {
    const target = remoteTarget();
    if (target.reconnecting) return;
    const snapshot = session.getSnapshot();
    const held = heldTargetOf(target);
    if (held === null) {
      heldBack = null;
      staying = null;
      if (target.state === "none") {
        heldId = null;
        const carried = carry;
        const wayBack = switchBackInFlight();
        // A Change that never connected: the next TV waits for a play, unless
        // the app goes back to the TV left, which plays on.
        if (!wayBack) carry = null;
        else
          void wayBack.then((cameBack) => {
            if (!cameBack && carry === carried) carry = null;
          });
      }
      // A TV that holds the queue says where it was itself, with its loss.
      if (snapshot.output !== "phone" && !snapshot.live) {
        await session.setOutput(outputs.phone);
      }
      return;
    }
    if (snapshot.output === held.output) return;
    if (snapshot.output !== "phone") {
      // Straight from a TV of the other kind: a queue it played goes on with its loss.
      if (!snapshot.live) await session.setOutput(outputs[held.output]);
      return;
    }
    if (snapshot.kind === "book" && snapshot.entries[0]?.item.Id === heldBack) {
      return;
    }
    if (isOnlyControlled(held.id)) {
      const keys = snapshot.entries.map(({ key }) => key);
      // Edited since, it is the same queue as long as it keeps an entry. Another one is chosen to play there.
      const before = staying;
      if (!before || keys.some((key) => before.has(key))) {
        staying = new Set(keys);
        return;
      }
    }
    // Not a queue the phone played since, paused there or not, nor another account's.
    const play =
      carry !== null &&
      !snapshot.live &&
      snapshot.entries[snapshot.index]?.key === carry;
    carry = null;
    // A film pressed while the TV connected is on its way there: the music
    // gives way to it, and stays on the phone.
    if (isPressForTargetHeld()) {
      if (snapshot.live && snapshot.playWhenReady) await session.pause();
      return;
    }
    heldId = held.id;
    // Lost before it plays this, the next TV gives it back to the TV left.
    if (play) {
      const { item } = snapshot.entries[snapshot.index];
      unmark = markSwitchCarried(item.Id, currentPlayChoice());
    }
    // Music that plays moves as the press on the output sheet asked: the TV shows it in the music player once it plays.
    await session.setOutput(
      outputs[held.output],
      play
        ? { play: true }
        : snapshot.kind === "music"
          ? { reveal: true }
          : undefined,
    );
  };

  const onLost = async (event: Extract<OutputEvent, { type: "lost" }>) => {
    // A book the TV would not take: the session holds it where it was asked, and it plays here.
    if (event.handedBack) {
      heldBack = session.getSnapshot().entries[0]?.item.Id ?? null;
      await session.setOutput(outputs.phone);
      if (event.playing) await session.play();
      return;
    }
    const target = remoteTarget();
    const held = heldTargetOf(target);
    // Still connected: another sender's media or a load it refused. The queue waits on it for a play.
    if (held !== null) {
      // Moved straight on to another TV: the queue goes on there, once.
      if (event.playing && held.id !== heldId) {
        heldId = held.id;
        await session.setOutput(outputs[held.output]);
        await session.play();
      }
      return;
    }
    await session.setOutput(outputs.phone);
    // A Change: the next TV takes the queue as it was. The TV left may still
    // be ending; with none after it, the end drops what is carried.
    const { entries, index } = session.getSnapshot();
    // A TV the SDK still tries to reach is a Change's only until it plays.
    const isChange = target.reconnecting
      ? isSwitchUndecided()
      : target.state !== "none" || switchBackInFlight() !== null;
    carry = event.playing && isChange ? (entries[index]?.key ?? null) : null;
  };

  const targetEvents = onRemoteTargetChanged(() => run(reconcile));
  const sessionEvents = session.subscribeEvents((event) => {
    if (event.type === "lost") run(() => onLost(event));
  });
  // Music started on the phone while a TV is connected goes to the TV.
  const snapshots = session.subscribe(() => {
    const snapshot = session.getSnapshot();
    // Played on the phone once the next TV gave the queue up: it stays there.
    if (carry !== null && snapshot.output === "phone" && snapshot.live) {
      carry = null;
      unmark();
    }
    if (snapshot.output === "phone" && heldTargetOf(remoteTarget()) !== null) {
      run(reconcile);
    }
  });
  run(reconcile);

  return () => {
    watching = false;
    targetEvents.remove();
    sessionEvents();
    snapshots();
  };
};
