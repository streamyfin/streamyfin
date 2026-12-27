import {
  PLAY_ON_MAX_QUEUE_ITEMS,
  PLAY_ON_QUEUE_EDIT_WAIT_MS,
} from "@/constants/PlayOn";
import type {
  PlayOnAction,
  PlayOnCommand,
  RemoteLoadResult,
} from "@/modules/mpv-player/src/cast/Cast.types";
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
    "handle" | "load" | "playLast" | "state" | "subscribe" | "target"
  >;
  /** A load the device did not start, for the user to hear why. */
  onNotStarted?: (result: RemoteLoadResult) => void;
  /** A queue sent by a press (`OutputStart.reveal`) that the device started. */
  onRevealed?: () => void;
}

const REPEAT_COMMANDS: Record<ReceiverRepeat, PlayOnCommand> = {
  RepeatNone: "RepeatOff",
  RepeatOne: "RepeatOne",
  RepeatAll: "RepeatAll",
};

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
  let shownState = "";
  let upcoming: SessionEntry[] = [];
  let previous: SessionEntry[] = [];
  let repeat: ReceiverRepeat = "RepeatNone";
  let editTimer: ReturnType<typeof setTimeout> | undefined;
  /** An edit made while the device is paused: sent again, the queue would start playing. */
  let editOnPlay = false;
  let canRepeat = true;

  const send = async (action: Exclude<PlayOnAction, { type: "discover" }>) => {
    if (!device) return;
    try {
      await controller.handle({ deviceId: device, action });
    } catch (error) {
      writeErrorLog(`Play On music ${action.type} failed`, error);
    }
  };

  const detach = () => {
    generation += 1;
    clearTimeout(editTimer);
    unfollow();
    unfollow = () => {};
    device = null;
    requested = null;
    stopped = false;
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
    await send({ type: "command", name: REPEAT_COMMANDS[wanted] });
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
      const holding = held;
      held = [...held, ...missing];
      try {
        await controller.playLast(missing.map(({ item }) => item.Id ?? ""));
      } catch (error) {
        writeErrorLog("Play On music queue failed", error);
        if (held.length === holding.length + missing.length) held = holding;
      }
      return;
    }
    if (!playing) {
      editOnPlay = true;
      return;
    }
    clearTimeout(editTimer);
    editTimer = setTimeout(() => void sendAgain(), PLAY_ON_QUEUE_EDIT_WAIT_MS);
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
    const asked = requested;
    requested = null;
    if (asked && asked.startSeconds !== startSeconds)
      await output.seekTo(asked.startSeconds);
    if (asked?.play === false) await send({ type: "pause" });
    if (mine !== generation) return;
    const state = controller.state();
    // Its own from before this queue, until the plan below sets the session's.
    repeat = state?.session.PlayState?.RepeatMode ?? "RepeatNone";
    follow(state);
    // The queue or its repeat may have changed since the start.
    await applyPlan();
  };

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
    const index = placeInQueue(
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
    if (index !== at) {
      const from = held[at];
      const fromPositionSeconds = position;
      const mine = generation;
      const isNext = index === (at + 1) % held.length;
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
    playing = phase === "playing" || phase === "between";
    const durationSeconds =
      state.record.durationSec || ticksToSecondsExact(entry.item.RunTimeTicks);
    const shown = `${entry.key} ${phase}`;
    const changed = shown !== shownState;
    shownState = shown;
    if (phase === "ended") {
      if (stopped) return;
      stopped = true;
      position = 0;
      emit({ type: "ended", key: entry.key, positionSeconds: durationSeconds });
      return;
    }
    stopped = phase === "stopped";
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
        unfollow = controller.subscribe(follow);
      }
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
      await send({ type: "play" });
    },

    async pause() {
      if (requested) {
        requested = { ...requested, play: false };
        return;
      }
      if (!stopped) await send({ type: "pause" });
    },

    async seekTo(seconds) {
      const entry = held[at];
      if (requested) {
        requested = { ...requested, startSeconds: seconds };
        return;
      }
      if (!device || !entry) return;
      if (!stopped && !editOnPlay)
        await send({ type: "seek", positionSec: seconds });
      position = seconds;
      emit({ type: "seeked", key: entry.key, positionSeconds: seconds });
    },

    async stop() {
      const from = device;
      const plays = !stopped;
      // Let go of at once: a start right after this one takes the device afresh.
      detach();
      if (!from || !plays) return;
      await controller
        .handle({ deviceId: from, action: { type: "stop" } })
        .catch((error) => writeErrorLog("Play On music stop failed", error));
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
