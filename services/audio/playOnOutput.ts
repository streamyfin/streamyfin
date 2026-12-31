import {
  PLAY_ON_END_MARGIN_SECONDS,
  PLAY_ON_MAX_QUEUE_ITEMS,
  PLAY_ON_QUEUE_EDIT_WAIT_MS,
} from "@/constants/PlayOn";
import type { RemoteLoadResult } from "@/modules/mpv-player/src/cast/Cast.types";
import type {
  PlayOnController,
  PlayOnState,
} from "@/services/playOn/controller";
import { placeInQueue } from "@/utils/audio/placeInQueue";
import {
  secondsToTicksExact,
  ticksToSecondsExact,
} from "@/utils/audiobooks/books";
import { queueWindow } from "@/utils/cast/jellyfinReceiver";
import { writeErrorLog } from "@/utils/log";
import type {
  AudioOutput,
  OutputEvent,
  OutputStart,
  SessionEntry,
} from "./output";
import { type ReceiverRepeat, receiverPlan } from "./receiverPlan";

/**
 * Another Jellyfin client as an output of the audio session: it gets a window of the queue, moves through it on its own
 * and reports to the server itself. No command edits the queue of one: what is missing at its end is added, any other
 * change sends the queue again from where it plays.
 */

export interface PlayOnOutputDeps {
  controller: Pick<
    PlayOnController,
    | "followTarget"
    | "load"
    | "playLast"
    | "press"
    | "setRepeat"
    | "state"
    | "stop"
    | "subscribe"
    | "target"
  >;
  /** A load the device did not start, for the user to hear why. */
  onNotStarted?: (result: RemoteLoadResult) => void;
  /** A queue sent by a press (`OutputStart.reveal`) that the device started. */
  onRevealed?: () => void;
}

const keysOf = (entries: SessionEntry[]) => entries.map(({ key }) => key);

export const createPlayOnOutput = ({
  controller,
  onNotStarted,
  onRevealed,
}: PlayOnOutputDeps): AudioOutput => {
  const listeners = new Set<(event: OutputEvent) => void>();
  const emit = (event: OutputEvent) => {
    for (const listener of [...listeners]) listener(event);
  };

  /** The device that holds the session's queue, from a start to a stop or a loss. */
  let device: string | null = null;
  let unfollow = () => {};
  let generation = 0;
  /** The entries the device holds, and the one it plays. */
  let held: SessionEntry[] = [];
  let at = 0;
  /** What the last start asked for, and a pause or a seek pressed since, until the device plays it. */
  let requested: { startSeconds: number; play: boolean } | null = null;
  let position = 0;
  let playing = false;
  /** It plays nothing any more: a play sends the queue again from here. */
  let stopped = false;
  /** It said so of the queue's end, once. */
  let ended = false;
  let shownState = "";
  let upcoming: SessionEntry[] = [];
  let previous: SessionEntry[] = [];
  /** The device's repeat as this phone set it; null once a change was not taken. */
  let repeat: ReceiverRepeat | null = "RepeatNone";
  let editTimer: ReturnType<typeof setTimeout> | undefined;
  /** An edit made while the device is paused: sent again, the queue would start playing. */
  let editOnPlay = false;
  let canRepeat = true;

  const detach = () => {
    generation += 1;
    clearTimeout(editTimer);
    unfollow();
    unfollow = () => {};
    device = null;
    requested = null;
    stopped = false;
    ended = false;
    editOnPlay = false;
  };

  /** The device went, or plays something else: the session keeps the queue, where the device was. */
  const handBack = (goesOn: boolean) => {
    const key = held[at]?.key ?? null;
    const positionSeconds = requested?.startSeconds ?? position;
    detach();
    emit({ type: "lost", key, positionSeconds, playing: goesOn });
  };

  const planOf = () => {
    const current = held[at];
    return (
      current && receiverPlan(current.key, upcoming, new Set(keysOf(previous)))
    );
  };

  const syncRepeat = async (wanted: ReceiverRepeat) => {
    if (wanted === repeat || !canRepeat) return;
    repeat = wanted;
    // Not taken: the next plan asks for it again.
    if (!(await controller.setRepeat(wanted)) && repeat === wanted)
      repeat = null;
  };

  /** Brings what the device holds after the entry playing in line with the session's upcoming list. */
  const applyPlan = async () => {
    const asked = planOf();
    if (!device || requested || stopped || !asked) return;
    await syncRepeat(asked.repeat);
    // The device or the session can have moved on meanwhile.
    const plan = planOf();
    if (!device || requested || stopped || !plan) return;
    // Repeat one plays the entry again: what follows stays for when it is off.
    if (plan.repeat === "RepeatOne") return;
    const after = keysOf(held.slice(at + 1));
    const wanted = keysOf(plan.linear);
    if (after.every((key, index) => key === wanted[index])) {
      clearTimeout(editTimer);
      const missing = plan.linear.slice(after.length);
      if (missing.length === 0) return;
      const mine = generation;
      held = [...held, ...missing];
      try {
        await controller.playLast(missing.map(({ item }) => item.Id ?? ""));
      } catch (error) {
        writeErrorLog("Play On music queue failed", error);
        // The session keeps them: they go with its next change, or once the device is through without them. Not taken
        // out there, as a long queue is topped up on its own: an outage would empty it track by track.
        if (mine === generation)
          held = held.filter((entry) => !missing.includes(entry));
      }
      return;
    }
    clearTimeout(editTimer);
    if (playing) editTimer = setTimeout(sendEdit, PLAY_ON_QUEUE_EDIT_WAIT_MS);
    else editOnPlay = true;
  };

  const sendEdit = () => {
    // Paused or stopped since the edit: it waits as one made then.
    if (playing) void sendAgain();
    else editOnPlay = true;
  };

  /** The queue as the session has it now, from where the device plays. */
  const sendAgain = async () => {
    const plan = planOf();
    const current = held[at];
    if (!device || !plan || !current) return;
    await loadQueue(
      [...previous, current, ...plan.linear],
      previous.length,
      position,
    );
  };

  const loadQueue = async (
    entries: SessionEntry[],
    index: number,
    startSeconds: number,
    { play = true, reveal = false } = {},
  ) => {
    generation += 1;
    const mine = generation;
    clearTimeout(editTimer);
    const window = queueWindow(entries, index, PLAY_ON_MAX_QUEUE_ITEMS);
    held = window.items;
    at = window.startIndex;
    position = startSeconds;
    requested = { startSeconds, play };
    stopped = false;
    ended = false;
    editOnPlay = false;
    shownState = "";
    const result = await controller.load({
      items: held.map(({ item }) => ({
        id: item.Id ?? "",
        name: item.Name ?? undefined,
        type: item.Type ?? undefined,
        mediaType: item.MediaType ?? undefined,
        isFolder: false,
      })),
      startIndex: at,
      startPositionTicks: secondsToTicksExact(startSeconds),
    });
    if (mine !== generation) return;
    if (result.outcome !== "loaded") {
      if (result.outcome !== "superseded") onNotStarted?.(result);
      handBack(false);
      return;
    }
    if (reveal) onRevealed?.();
    // The speed it plays a book at, which nothing here changes: the session shows it in place of the one asked.
    emit({ type: "rate", rate: 1 });
    const asked = requested;
    requested = null;
    // Both at once: a press made while the device answers comes after them.
    await Promise.all([
      asked && asked.startSeconds !== startSeconds
        ? output.seekTo(asked.startSeconds)
        : undefined,
      asked?.play === false ? controller.press({ type: "pause" }) : undefined,
    ]);
    if (mine !== generation) return;
    const state = controller.state();
    // Its own from before this queue, until the plan below sets the session's.
    repeat = state?.session.PlayState?.RepeatMode ?? "RepeatNone";
    follow(state);
    // The queue or its repeat may have changed since the start.
    await applyPlan();
  };

  /** The same track comes next, and the one that plays went from its end back to its start. */
  const startsNextCopy = ({
    itemId,
    positionSec,
    durationSec,
  }: PlayOnState["record"]) =>
    held[at]?.item.Id === itemId &&
    held[at + 1]?.item.Id === itemId &&
    repeat !== "RepeatOne" &&
    durationSec > 0 &&
    position >= durationSec - PLAY_ON_END_MARGIN_SECONDS &&
    positionSec < position - durationSec / 2;

  const follow = (state: PlayOnState | null) => {
    if (!device) return;
    if (!state) {
      handBack(requested?.play ?? playing);
      return;
    }
    if (canRepeat !== state.record.capabilities.repeat) {
      canRepeat = state.record.capabilities.repeat;
      emit({ type: "features" });
    }
    const { phase, itemId } = state.record;
    // A load on its way says nothing of this queue: its answer does.
    if (requested || phase === "loading" || phase === "none") return;
    const index = startsNextCopy(state.record)
      ? at + 1
      : placeInQueue(
          held.map(({ item }) => item.Id),
          itemId,
          at,
        );
    if (index < 0) {
      // A film sent from its page, or something chosen on the device.
      handBack(false);
      return;
    }
    const entry = held[index];
    // Before an advance is said: what the session answers it with goes by these.
    playing = phase === "playing" || phase === "between";
    stopped = phase === "stopped" || phase === "ended";
    if (index !== at) {
      const from = held[at];
      const fromPositionSeconds = position;
      const mine = generation;
      // Round to the first with more to come is the repeat asked for: the session knows what is next, which a part of a
      // long queue does not start with. With nothing to come, the device repeats by itself.
      const goesRound = index === 0 && at === held.length - 1;
      const isNext =
        !ended && (index === at + 1 || (goesRound && upcoming.length > 0));
      at = index;
      position = state.record.positionSec;
      emit({
        type: "advanced",
        fromKey: from.key,
        fromPositionSeconds,
        toKey: entry.key,
        ...(isNext ? {} : { jumped: true as const }),
      });
      // The session answered with a start or a stop of its own.
      if (mine !== generation) return;
    }
    position = state.record.positionSec;
    const durationSeconds =
      state.record.durationSec || ticksToSecondsExact(entry.item.RunTimeTicks);
    const shown = `${entry.key} ${phase}`;
    const changed = shown !== shownState;
    shownState = shown;
    if (phase === "ended") {
      if (ended) return;
      const next = planOf()?.linear ?? [];
      if (next[0] && !keysOf(held).includes(next[0].key)) {
        // The server had refused to add it. Sent before it is said: the session answers with what comes after.
        void loadQueue([...held, ...next], held.length, 0);
        emit({
          type: "advanced",
          fromKey: entry.key,
          fromPositionSeconds: durationSeconds,
          toKey: next[0].key,
        });
        return;
      }
      ended = true;
      position = 0;
      emit({ type: "ended", key: entry.key, positionSeconds: durationSeconds });
      return;
    }
    ended = false;
    if (!changed) {
      emit({
        type: "progress",
        key: entry.key,
        positionSeconds: position,
        durationSeconds,
      });
      return;
    }
    emit({
      type: "state",
      key: entry.key,
      state:
        phase === "playing"
          ? "playing"
          : phase === "between"
            ? "buffering"
            : "paused",
      playWhenReady: playing,
      positionSeconds: position,
      durationSeconds,
      cause: "remote",
    });
  };

  const output: AudioOutput = {
    id: "playon",
    reportsItself: true,
    // One place of the window is the entry playing.
    upcomingLimit: PLAY_ON_MAX_QUEUE_ITEMS - 1,
    features: () => ({
      // No command sets a speed or a sleep timer.
      rate: null,
      queueEdit: true,
      sleepTimer: false,
      ...(canRepeat ? {} : { repeat: false as const }),
    }),

    async start(request: OutputStart) {
      const { current, startSeconds, play } = request;
      // Native connects while JS still hears that it is connecting, and the switch that starts this saw it: the
      // controller takes the target as it is now. Another one by now is no loss of the queue that starts.
      unfollow();
      controller.followTarget();
      const target = controller.target();
      if (!target) {
        detach();
        emit({
          type: "lost",
          key: current.key,
          positionSeconds: startSeconds,
          playing: play,
        });
        return;
      }
      if (device !== target) {
        detach();
        device = target;
      }
      unfollow = controller.subscribe(follow);
      upcoming = request.upcoming;
      previous = request.previous ?? [];
      const plan = receiverPlan(
        current.key,
        upcoming,
        new Set(keysOf(previous)),
      );
      await loadQueue(
        [...previous, current, ...plan.linear],
        previous.length,
        startSeconds,
        { play, reveal: request.reveal },
      );
    },

    async setUpcoming(next, before) {
      upcoming = next;
      if (before) previous = before;
      await applyPlan();
    },

    async play() {
      if (requested) {
        requested = { ...requested, play: true };
        return;
      }
      if (stopped || editOnPlay) {
        await sendAgain();
        return;
      }
      if (device) await controller.press({ type: "play" });
    },

    async pause() {
      if (requested) {
        requested = { ...requested, play: false };
        return;
      }
      if (device && !stopped) await controller.press({ type: "pause" });
    },

    async seekTo(seconds) {
      const entry = held[at];
      if (requested) {
        requested = { ...requested, startSeconds: seconds };
        return;
      }
      if (!device || !entry) return;
      position = seconds;
      emit({ type: "seeked", key: entry.key, positionSeconds: seconds });
      if (!stopped)
        await controller.press({ type: "seek", positionSec: seconds });
    },

    async stop() {
      const from = device;
      const plays = !stopped;
      // Let go of at once: a start right after this one takes the device afresh.
      detach();
      if (from && plays) await controller.stop(from);
    },

    // The device plays at 1, keeps its own volume and has no timer for this phone to set.
    setRate: async () => {},
    setVolume: async () => {},
    setStopAt: async () => {},
    setSleepTimer: async () => {},
    // The device shows its own controls and artwork.
    setRemoteControls: async () => {},
    setNowPlaying: async () => {},

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return output;
};
