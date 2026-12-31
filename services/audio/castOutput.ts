import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import {
  MUSIC_CAST_PROGRESS_TICK_MS,
  MUSIC_CAST_RESUME_END_MARGIN_SECONDS,
  RECEIVER_LATE_ADD_WAIT_MS,
  RECEIVER_LOAD_TIMEOUT_MS,
  RECEIVER_MAX_QUEUE_ITEMS,
  RECEIVER_NEXT_ITEM_WAIT_MS,
  RECEIVER_STATUS_TIMEOUT_MS,
} from "@/constants/Cast";
import type { AudioPlaybackState } from "@/modules/mpv-player/src/audio/Audio.types";
import {
  type CastClient,
  CastIdleReason,
  CastMediaPlayerState,
  type CastMediaStatus,
  type CastSubscription,
  castClientFor,
  currentCastSession,
  onCastMediaStatusChanged,
  onRemoteTargetChanged,
  PlayServicesState,
  playServicesState,
  type RemoteTargetState,
  remoteTarget,
  showPlayServicesErrorDialog,
} from "@/modules/mpv-player/src/cast";
import { canCastBook } from "@/utils/audiobooks/books";
import {
  castToJellyfinReceiver,
  type JellyfinCastCommand,
  type JellyfinCastSession,
  parseReceiverCustomData,
  queueOnJellyfinReceiver,
  queueWindow,
  type ReceiverCustomData,
  type ReceiverLoadOutcome,
  type ReceiverMessage,
  receiverNameFor,
  receiverPositionInItem,
  sendJellyfinCastCommand,
  subscribeToJellyfinReceiverMessages,
} from "@/utils/cast/jellyfinReceiver";
import {
  onReceiverCapabilitiesChanged,
  parseReceiverCapabilities,
  receiverCapabilities,
  receiverRateWithin,
  requestReceiverCapabilities,
} from "@/utils/cast/receiverCapabilities";
import {
  parseReceiverQueue,
  parseReceiverQueueRejection,
  planReceiverQueueEdits,
  type ReceiverQueue,
  type ReceiverQueueEdit,
  requestReceiverQueue,
  sendReceiverQueueEdit,
} from "@/utils/cast/receiverQueue";
import {
  parseReceiverSleepTimer,
  RECEIVER_SLEEP_AT_END,
  RECEIVER_SLEEP_OFF,
  type ReceiverSleepTimer,
  type ReceiverSleepTimerMode,
  type ReceiverSleepTimerRequest,
  receiverSleepAtPosition,
  receiverSleepDuration,
  sendReceiverSleepTimer,
} from "@/utils/cast/receiverSleepTimer";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import type {
  AudioOutput,
  OutputEvent,
  OutputFeatures,
  OutputStart,
  SessionEntry,
  SleepMode,
} from "./output";

/**
 * The TV as an output of the audio session: our receiver holds a window of the
 * queue and moves through it on its own, reporting to the server itself. This
 * output sends it the window, follows its media status back to entry keys, and
 * drives it with the receiver's own commands. It keeps the rules of the music
 * cast hooks it replaced.
 */

export interface CastAccount extends JellyfinCastSession {
  serverId?: string | null;
}

export interface CastOutputDeps {
  /** The account the TV plays for; null when signed out. */
  session: () => CastAccount | null;
  load?: typeof castToJellyfinReceiver;
  /** The most entries one load sends; the rest go one by one with PlayLast. */
  maxItems?: number;
  /** A load the TV did not start, for the user to hear why. */
  onNotStarted?: (outcome: ReceiverLoadOutcome) => void;
  /** A queue sent by a press (`OutputStart.reveal`) that the TV started. */
  onRevealed?: () => void;
  /** A book the TV cannot play (m4b before the receiver says it does): it stays on the phone, and the user hears why. */
  onBookKept?: () => void;
  /** Items another sender put in the TV's queue, which this phone does not hold. */
  fetchItems?: (
    account: JellyfinCastSession,
    ids: string[],
  ) => Promise<BaseItemDto[]>;
}

const fetchItemsFromServer = async (
  account: JellyfinCastSession,
  ids: string[],
): Promise<BaseItemDto[]> =>
  (
    await getLibraryApi(account.api).getItems({
      userId: account.userId,
      ids,
    })
  ).data.Items ?? [];

type ReceiverRepeat = "RepeatNone" | "RepeatOne" | "RepeatAll";

/** The session's name for each mode of the receiver's timer. */
const SESSION_SLEEP_MODES: Record<ReceiverSleepTimerMode, SleepMode> = {
  duration: "duration",
  endOfItem: "endOfTrack",
  position: "stopAt",
  off: "off",
};

/** The timer a TV runs, as last sent or said. */
interface TvTimer {
  mode: ReceiverSleepTimerMode;
  /** The account it was set or read under: only it clears it. Null for one over what another sender plays. */
  owner: string | null;
  /** What a duration had left at `at`. */
  remainingMs: number | null;
  at: number;
}
const NO_TIMER: TvTimer = {
  mode: "off",
  owner: null,
  remainingMs: null,
  at: 0,
};

const TICKS_PER_SECOND = 10_000_000;

/**
 * Speeds are read to the thousandth: iOS hands the status's rate over as a
 * float, and 1.2 comes as 1.2000000476837158.
 */
const RATE_DECIMALS = 3;
const roundRate = (rate: number) => Number(rate.toFixed(RATE_DECIMALS));
const sameRate = (a: number, b: number) => roundRate(a) === roundRate(b);

/** Loading or buffering, a status may not carry the rate the TV holds yet. */
const showsRate = ({ playerState }: CastMediaStatus): boolean =>
  playerState === CastMediaPlayerState.PLAYING ||
  playerState === CastMediaPlayerState.PAUSED;

/** By the server's id, as in the session: its address changes between home and away. */
const ownerOf = (session: CastAccount | null): string | null =>
  session
    ? `${session.serverId || session.api.basePath}\n${session.userId}`
    : null;

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Where an item the receiver reports sits in its queue. The status names the
 * item, not its place, so a track queued twice resolves to the copy at `near`,
 * else the next one after it, else the last one before.
 */
const placeOf = (
  queue: SessionEntry[],
  itemId: string | null,
  near: number,
): number => {
  if (!itemId) return -1;
  if (queue[near]?.item.Id === itemId) return near;
  const after = queue.findIndex(
    (entry, index) => index > near && entry.item.Id === itemId,
  );
  if (after >= 0) return after;
  for (let index = Math.min(near, queue.length) - 1; index >= 0; index--) {
    if (queue[index].item.Id === itemId) return index;
  }
  return -1;
};

/**
 * The receiver's repeat and what it plays in a line after the current entry,
 * read from the session's upcoming list: only the current entry is repeat one,
 * a way back to it or before it is repeat all.
 */
const receiverPlan = (
  currentKey: string,
  upcoming: SessionEntry[],
  behind: ReadonlySet<string>,
): { repeat: ReceiverRepeat; linear: SessionEntry[] } => {
  if (upcoming.length > 0 && upcoming.every((e) => e.key === currentKey)) {
    return { repeat: "RepeatOne", linear: [] };
  }
  const wrap = upcoming.findIndex(
    (entry) => entry.key === currentKey || behind.has(entry.key),
  );
  return wrap < 0
    ? { repeat: "RepeatNone", linear: upcoming }
    : { repeat: "RepeatAll", linear: upcoming.slice(0, wrap) };
};

const stateOf = (playerState: string): AudioPlaybackState => {
  switch (playerState) {
    case CastMediaPlayerState.PLAYING:
      return "playing";
    case CastMediaPlayerState.PAUSED:
      return "paused";
    case CastMediaPlayerState.LOADING:
      return "loading";
    default:
      return "buffering";
  }
};

interface LoadState {
  /** The play session the receiver last showed of the media being replaced. */
  replacedPlaySession: string | null;
  /** The load went out. It waits for the receiver to take the one before: no status is its own until then. */
  sentOut: boolean;
  /** What the TV played before plays on, until the load goes out. */
  playsBefore: boolean;
  startIndex: number;
  startSeconds: number;
  /** The receiver has reported on this load: the controls act on it from then on. */
  reported: boolean;
  /** The output let the TV go before that report: the queue stops there if it starts after all. */
  released: boolean;
}

/** A timer sent, its end too, that the TV has not answered: it may never have come. */
interface UnheardSleep {
  request: ReceiverSleepTimerRequest;
  /** The time played since it was asked, as of `at`: a duration counts no other. */
  playedMs: number;
  at: number;
  /** When a status last had the TV asked for its timer, 0 before. */
  askedAt: number;
  /** How many questions had gone before its own: their answers come first. */
  after: number;
  /** It goes no more: sent again already, or the TV may have ended it. */
  settled: boolean;
}

/** Where the receiver last played, as of its report: the position counts on from it while it plays. */
interface Report {
  key: string;
  position: number;
  at: number;
  rate: number;
  playing: boolean;
}

export const createCastOutput = (deps: CastOutputDeps): AudioOutput => {
  const loadOnReceiver = deps.load ?? castToJellyfinReceiver;
  const maxItems = deps.maxItems ?? RECEIVER_MAX_QUEUE_ITEMS;
  const listeners = new Set<(event: OutputEvent) => void>();
  const emit = (event: OutputEvent) => {
    for (const listener of [...listeners]) listener(event);
  };

  /** The output holds the session's queue on the TV, from a start to a stop or a loss. */
  let active = false;
  let subscriptions: CastSubscription[] = [];
  let client: CastClient | null = null;
  let targetId: string | null = null;
  let generation = 0;

  // The queue the receiver holds, and what it last said of it.
  let receiverQueue: SessionEntry[] = [];
  let load: LoadState | null = null;
  /** What the receiver may still name of the queues before the load, in a play session never seen. */
  const replacedItems = new Set<string>();
  let at = -1;
  let atPlaySession: string | null = null;
  let lastMedia: ReceiverCustomData | null = null;
  /** Where a Next or Previous sent the receiver, until it gets there. */
  let skipTarget: number | null = null;
  /**
   * The index the receiver finished, the session's next after it (-1 for
   * none), whether the TV goes first to an entry the session removed, and
   * whether that next one was asked for here since.
   */
  let finished: {
    index: number;
    next: number;
    toRemoved: boolean;
    asked: boolean;
  } | null = null;
  /** The play of an entry removed that the session answered: its reports are not moves. */
  let answeredPlaySession: string | null = null;
  /** The receiver reports idle while it fetches the next item or reloads a stream; past the wait, it stopped. */
  let goingOn: {
    index: number;
    position: number;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  /** The receiver stopped and plays nothing: a play loads the queue again from here. */
  let stopped: { key: string; position: number } | null = null;
  let report: Report | null = null;
  /** The session's current entry. */
  let currentKey: string | null = null;
  /**
   * What the last start or play asked for, and a pause or a seek pressed since:
   * where the queue is until the receiver reports, and goes once it does.
   */
  let requested: { startSeconds: number; play: boolean } | null = null;
  /** The start (its generation) that waits for the TV's word on a book: a seek then is for that book. */
  let askingFor: number | null = null;
  let latestUpcoming: SessionEntry[] = [];
  /** The session's entries before the current one: where its repeat all comes back to. */
  let latestPrevious: SessionEntry[] = [];
  let pendingStart: OutputStart | null = null;
  /** A pause pressed on the way to another track: the TV would play that one all the same. */
  let pausesNext = false;
  // The receiver keeps its repeat for as long as its app runs, which is the Cast session.
  let knownRepeat: ReceiverRepeat = "RepeatNone";
  let repeatSessionId: string | null = null;
  /** Counts the plans applied: a repeat that failed goes again only if one came since. */
  let plansAsked = 0;
  let progressTimer: ReturnType<typeof setInterval> | null = null;

  // The queue as our receiver publishes it, when it announces the edits.
  /** The queue it last published while it held ours. */
  let published: ReceiverQueue | null = null;
  /** The entries of the queue it last confirmed: an edit it refused leaves them there. */
  let confirmed: SessionEntry[] = [];
  /** Publications up to this version are about a queue before the last load. */
  let floorVersion = -1;
  /** The version the receiver publishes once it applied the edit on its way. */
  let editing: number | null = null;
  /** The TV was asked for its queue after that edit: one without it says the edit never came. */
  let editChecked = false;
  /** That edit, and the entries the TV held before it. */
  let edited: { edit: ReceiverQueueEdit; before: SessionEntry[] } | null = null;
  /** An edit lost went again: one lost twice leaves the queue the TV holds. */
  let editResent = false;
  /** Items of a PlayLast sent again: it names no version, so the first one, late after all, adds them once more. */
  let resentItems: string[] | null = null;
  /** When that PlayLast went again. */
  let resentAt = 0;
  /** When the TV was last asked for its queue. */
  let queueCheckedAt = Number.NEGATIVE_INFINITY;
  /** The account that edit, or the question for the queue, went out for: only it asks again. */
  let queueOwner: string | null = null;
  /** A refusal came: the queue published next is the receiver's word. */
  let refused = false;
  let askedQueue = false;
  /** When the TV went to the track it plays: the queue that says so comes with it. */
  let movedAt = 0;
  /** Back from a lost connection: a queue the TV published meanwhile never came. */
  let missesQueue = false;
  /** A queue of the receiver being followed (items fetched): no edit meanwhile. */
  let following = false;
  let followGeneration = 0;
  /** Items another sender put on the TV, read from the server once per load. */
  const fetchedItems = new Map<string, BaseItemDto>();
  let keyCount = 0;
  const keyPrefix = `tv${Date.now().toString(36)}`;
  const canEditQueue = () =>
    receiverCapabilities().features.queueEdit !== undefined;

  // The sleep timer the receiver keeps itself, when it announces it.
  const canSetSleepTimer = () =>
    receiverCapabilities().features.sleepTimer !== undefined;
  /** A clear goes out only for a timer it runs. */
  let tvTimer = NO_TIMER;
  /** The timer last sent, until the TV says the one it runs: with the network cut, the Cast SDK says it went all the same. */
  let unheardSleep: UnheardSleep | null = null;
  /** The questions of `checkTimer`, whichever timer each was for: the TV answers them in order. */
  const questions = { asked: 0, answered: 0, at: 0 };
  /** A timer asked while the TV plays no queue of ours: it goes once it plays one. */
  let wantedSleep: {
    request: ReceiverSleepTimerRequest;
    owner: string | null;
  } | null = null;
  /** The mode the TV runs, or will once the timer asked goes. */
  const comingSleep = () => wantedSleep?.request.mode ?? tvTimer.mode;
  /** The TV's play session that ends with the timer, its idle at the end being no wait for the next. */
  let sleptAtEnd: string | null = null;

  // The speed the TV plays the queue at, when it announces its range.
  const rateRange = () => receiverCapabilities().features.playbackRate ?? null;
  /** The speed the session asks for: the TV gets it within its range. */
  let askedRate = 1;
  /** The speed the TV last showed for the queue: a new one starts at 1. */
  let tvRate = 1;
  /**
   * The speed the Cast SDK last took, until the TV shows it. Taken is not
   * received: with the network cut, the SDK says so all the same (#2751).
   */
  let sentRate: number | null = null;
  /** Counts the speeds sent: what the TV answered before the last one says nothing of it. */
  let ratesSent = 0;
  /** The speed the TV was last sent and has not shown yet: until it does, its status speaks of an earlier one. */
  let awaitedRate: number | null = null;
  /** The load whose queue a speed is on its way to: one goes at a time. */
  let sendingRate: LoadState | null = null;
  /** The load the TV is being asked the speed of, and whether it showed another than the one sent meanwhile. */
  let checkingRate: { queue: LoadState; again: boolean } | null = null;

  const entryOf = (key: string | null) =>
    receiverQueue.find((entry) => entry.key === key);
  const durationOf = (key: string | null): number => {
    const ticks =
      entryOf(key)?.item.RunTimeTicks ?? lastMedia?.runtimeTicks ?? 0;
    return ticks / TICKS_PER_SECOND;
  };
  const positionAt = (time: number): number =>
    report
      ? report.position + ((time - report.at) / 1000) * report.rate
      : (requested?.startSeconds ?? 0);

  const stopProgress = () => {
    if (progressTimer !== null) clearInterval(progressTimer);
    progressTimer = null;
  };
  const followProgress = () => {
    stopProgress();
    if (!report || report.rate === 0 || report.key !== currentKey) return;
    progressTimer = setInterval(() => {
      if (!report || report.key !== currentKey) return;
      emit({
        type: "progress",
        key: report.key,
        positionSeconds: positionAt(Date.now()),
        durationSeconds: durationOf(report.key),
      });
    }, MUSIC_CAST_PROGRESS_TICK_MS);
  };
  const clearGoingOn = () => {
    if (goingOn) clearTimeout(goingOn.timer);
    goingOn = null;
  };

  const forgetPublished = () => {
    floorVersion = published?.version ?? floorVersion;
    published = null;
    editing = null;
    editResent = false;
    refused = false;
    askedQueue = false;
    missesQueue = false;
    following = false;
    followGeneration += 1;
    fetchedItems.clear();
  };

  /**
   * The queue the TV has goes: it can still name the entry a load it has not
   * taken yet starts with, or the one it goes on to by itself.
   */
  const leaveQueue = () => {
    if (!load || stopped || (!load.reported && !load.sentOut)) return;
    const left = load.reported
      ? [skipTarget, at, (at + 1) % receiverQueue.length]
      : [load.startIndex];
    for (const index of left) {
      const id = receiverQueue[index ?? -1]?.item.Id;
      if (id) replacedItems.add(id);
    }
  };

  const detach = () => {
    leaveQueue();
    active = false;
    generation += 1;
    forgetPublished();
    for (const subscription of subscriptions) subscription.remove();
    subscriptions = [];
    clearGoingOn();
    answeredPlaySession = null;
    stopProgress();
    pendingStart = null;
    load = null;
    // What a TV said is not the next one's.
    tvTimer = NO_TIMER;
    report = null;
    stopped = null;
  };

  /** Lets the TV go: the queue it plays stops, media another sender loaded is left alone. */
  const release = async () => {
    const own = client;
    const ours = active && !!load?.reported && !stopped;
    if (load && !load.reported) load.released = true;
    wantedSleep = null;
    // The session drops its timer with the queue: left on the TV, it would
    // stop what plays there next. Sent apart from the output, which lets go
    // at once: a start right after this one takes the TV afresh.
    const clearing = active && tvTimer.mode !== "off" ? clearTvSleep() : null;
    detach();
    if (ours && own) await transport("stop", () => own.stop());
    await clearing;
  };

  const emitState = (
    key: string,
    state: AudioPlaybackState,
    playWhenReady: boolean,
    positionSeconds: number,
  ) =>
    emit({
      type: "state",
      key,
      state,
      playWhenReady,
      positionSeconds,
      durationSeconds: durationOf(key),
      cause: "remote",
    });

  const emitTimer = (timer: Pick<TvTimer, "mode" | "remainingMs">) =>
    emit({
      type: "sleepTimerState",
      timer: {
        mode: SESSION_SLEEP_MODES[timer.mode],
        remainingMs: timer.remainingMs,
      },
    });

  /** A place of the last receiver queue still counts only while the queue sent since holds it. */
  const stillHeld = (key: string) =>
    receiverQueue.some((entry) => entry.key === key);

  /**
   * The entry after `key` in the queue the TV last confirmed, when the
   * session removed it: a removal still on its way, or refused once the TV
   * played the entry. The TV goes on to it all the same.
   */
  const removedAfter = (key: string) => {
    const place = confirmed.findIndex((entry) => entry.key === key);
    const next = place < 0 ? undefined : confirmed[place + 1];
    return next && !stillHeld(next.key) ? next : null;
  };

  /**
   * The output goes away and the session keeps the queue: where the receiver
   * was, or, between two tracks, the one it fetched, at 0. `playing` set forces
   * the state the phone takes it back in.
   */
  const handBack = (playing: boolean | null) => {
    const now = Date.now();
    let key = currentKey;
    let positionSeconds = requested?.startSeconds ?? 0;
    let wasPlaying = requested?.play ?? false;
    const coming = finished?.next ?? skipTarget;
    const fetched =
      goingOn && coming !== null ? receiverQueue[coming] : undefined;
    if (fetched) {
      key = fetched.key;
      positionSeconds = 0;
      wasPlaying = !pausesNext;
    } else if (stopped && stillHeld(stopped.key)) {
      key = stopped.key;
      positionSeconds = stopped.position;
      wasPlaying = false;
    } else if (report && stillHeld(report.key)) {
      key = report.key;
      positionSeconds = goingOn ? goingOn.position : positionAt(now);
      wasPlaying = report.playing;
    }
    // Its timer is out of reach there, and may go unheard; one asked for the next queue stays.
    const dropsTimer = tvTimer.mode !== "off" && !wantedSleep;
    detach();
    if (dropsTimer) emitTimer(NO_TIMER);
    if (key === null) return;
    emit({
      type: "lost",
      key,
      positionSeconds,
      playing: playing ?? wasPlaying,
    });
  };

  /** Returns the position kept: the start, in the last seconds. */
  const stopAt = (key: string, position: number): number => {
    const duration = durationOf(key);
    const resume =
      duration > 0 &&
      position >= duration - MUSIC_CAST_RESUME_END_MARGIN_SECONDS
        ? 0
        : position;
    stopped = { key, position: resume };
    clearGoingOn();
    stopProgress();
    if (report) report = { ...report, playing: false, rate: 0 };
    emitState(key, "paused", false, resume);
    return resume;
  };

  /** The receiver finished `key` with nothing after it: the queue ended there. */
  const endAt = (key: string) => {
    clearGoingOn();
    finished = null;
    stopped = { key, position: 0 };
    stopProgress();
    emit({ type: "ended", key, positionSeconds: durationOf(key) });
  };

  /**
   * The TV confirmed a queue without the entry removed it was to go on to:
   * it goes on to the session's next instead, or, with none, ended there.
   */
  const settleRemovedNext = () => {
    if (!finished?.toRemoved || !goingOn) return;
    finished = { ...finished, toRemoved: false };
    const key = receiverQueue[finished.index]?.key;
    if (finished.next < 0 && key) endAt(key);
  };

  // ------------------------------------------------------------ commands

  const castSession = (account: JellyfinCastSession): JellyfinCastSession => ({
    ...account,
    receiverName:
      account.receiverName ?? receiverNameFor(currentCastSession()?.device),
    castSessionId: client?.sessionId,
  });

  /**
   * A command for the account that asked for it (`owner`, the one signed in
   * when the call began): once another one signs in, nothing is sent, as every
   * message carries credentials and the receiver signs in with the last ones.
   */
  const command = async (
    name: JellyfinCastCommand,
    options: Record<string, unknown>,
    owner: string | null,
    isStale?: () => boolean,
  ): Promise<boolean> => {
    const account = deps.session();
    if (!account || !active || ownerOf(account) !== owner) return false;
    try {
      return await sendJellyfinCastCommand(
        name,
        castSession(account),
        options,
        () => !active || ownerOf(deps.session()) !== owner || !!isStale?.(),
      );
    } catch (error) {
      logAndCaptureError(`Cast music ${name} failed`, error);
      return false;
    }
  };

  /** False when the TV did not get it. */
  const transport = async (
    label: string,
    action: () => Promise<void>,
  ): Promise<boolean> => {
    try {
      await action();
      return true;
    } catch (error) {
      logAndCaptureError(`Cast music ${label} failed`, error);
      return false;
    }
  };

  const sendSleepTimer = async (
    request: ReceiverSleepTimerRequest,
    again = false,
  ) => {
    if (!canSetSleepTimer()) return;
    const owner = ownerOf(deps.session());
    // No queue of ours on the TV yet (another sender's media, a load on its
    // way): the timer would act on what plays there, so it waits for ours.
    if (!active || !load?.reported) {
      // Off for a TV that runs none: nothing to send.
      wantedSleep =
        request.mode === "off" && tvTimer.mode === "off"
          ? null
          : { request, owner };
      return;
    }
    wantedSleep = null;
    const was = tvTimer;
    const asked: TvTimer = {
      mode: request.mode,
      owner,
      remainingMs: request.mode === "duration" ? request.seconds * 1000 : null,
      at: Date.now(),
    };
    tvTimer = asked;
    const wasUnheard = unheardSleep;
    unheardSleep = {
      request,
      playedMs: 0,
      at: asked.at,
      askedAt: 0,
      after: 0,
      settled: again,
    };
    if (await command("SetSleepTimer", request, owner)) return;
    // The TV spoke since, or another timer was asked: that one counts.
    if (tvTimer !== asked) return;
    tvTimer = was;
    unheardSleep = wasUnheard;
    if (!active || ownerOf(deps.session()) !== owner) return;
    // The session shows the timer asked: back to the one the TV runs.
    if (was.remainingMs === null) {
      emitTimer(was);
      return;
    }
    const remainingMs = was.remainingMs - (Date.now() - was.at);
    emitTimer({ ...was, remainingMs: Math.max(0, remainingMs) });
    // That is a guess, a pause stops its clock: the TV answers with the time left.
    await command("GetCapabilities", {}, owner);
  };

  /** Counts the time played since the last count, by the last report: before a new one replaces it. */
  const countPlayed = (unheard: UnheardSleep) => {
    const now = Date.now();
    if (report && (report.rate > 0 || load?.playsBefore)) {
      unheard.playedMs += now - unheard.at;
    }
    unheard.at = now;
  };

  /** What played stops for a next track or a load: its place waits, and its time, once a load went out. */
  const holdReport = (position: number) => {
    if (unheardSleep) countPlayed(unheardSleep);
    if (report) report = { ...report, position, at: Date.now(), rate: 0 };
  };

  /**
   * On a status of the TV: asked what it can do, it also says the timer it
   * runs, right after, if any. Asked twice, its second answer says it runs
   * none. A burst of statuses asks once.
   */
  const checkTimer = async () => {
    const unheard = unheardSleep;
    if (!unheard) return;
    const askedAt = Date.now();
    if (askedAt - unheard.askedAt < RECEIVER_STATUS_TIMEOUT_MS) return;
    unheard.askedAt = askedAt;
    // Answers this late never come: they hold up no other.
    if (askedAt - questions.at >= RECEIVER_STATUS_TIMEOUT_MS) {
      questions.answered = questions.asked;
    }
    questions.at = askedAt;
    unheard.after = questions.asked;
    const { owner } = tvTimer;
    const ask = async () => {
      questions.asked += 1;
      const went = await command("GetCapabilities", {}, owner);
      if (!went) questions.asked -= 1;
      return went;
    };
    const asked =
      (await ask()) && (unheard.request.mode === "off" || (await ask()));
    // Refused, its session on the way out: the next status asks both again.
    if (!asked && unheard.askedAt === askedAt) unheard.askedAt = 0;
  };

  /**
   * The TV runs no timer, the one sent never came: it goes again, once, with
   * the time left. One that is over, or lost again, is no longer shown.
   */
  const onTimerLost = async (unheard: UnheardSleep) => {
    const { request } = unheard;
    if (!load?.reported || ownerOf(deps.session()) !== tvTimer.owner) return;
    const over =
      request.mode === "position" &&
      positionAt(Date.now()) >= request.positionSeconds;
    if (unheard.settled || stopped || over) {
      unheardSleep = null;
      tvTimer = NO_TIMER;
      emitTimer(NO_TIMER);
      return;
    }
    unheard.settled = true;
    countPlayed(unheard);
    await sendSleepTimer(
      request.mode === "duration"
        ? receiverSleepDuration(request.seconds * 1000 - unheard.playedMs)
        : request,
      true,
    );
  };

  /** An answer to the question of `checkTimer`. */
  const onTimerAnswer = () => {
    if (questions.answered < questions.asked) questions.answered += 1;
    if (!unheardSleep?.askedAt) return;
    const answers = questions.answered - unheardSleep.after;
    if (answers < 1) return;
    // A timer that still runs follows the answer, and shows again.
    if (unheardSleep.request.mode === "off") unheardSleep = null;
    else if (answers > 1) void onTimerLost(unheardSleep);
  };

  /** The TV plays our queue: the timer asked meanwhile goes, for the account that asked. */
  const sendWantedSleep = async () => {
    const wanted = wantedSleep;
    wantedSleep = null;
    if (wanted && wanted.owner === ownerOf(deps.session())) {
      await sendSleepTimer(wanted.request);
    }
  };

  /**
   * Turns the TV's timer off with the account that set it, sent apart from
   * the output's state. Once another account signs in nothing goes: the
   * message would sign the receiver in with it.
   */
  const clearTvSleep = async () => {
    const account = deps.session();
    const { owner } = tvTimer;
    tvTimer = NO_TIMER;
    if (!account || ownerOf(account) !== owner) return;
    try {
      await sendReceiverSleepTimer(
        castSession(account),
        RECEIVER_SLEEP_OFF,
        () => ownerOf(deps.session()) !== owner,
      );
    } catch (error) {
      logAndCaptureError("Cast music SetSleepTimer failed", error);
    }
  };

  /**
   * Sends the TV the speed the session asks for, within its range, when it
   * plays another. Only to our queue on the TV, once it reported, or right
   * after its load went through (`loaded`): the receiver starts a new queue
   * at 1, a rate sent before that would be lost. `again`: the user asked, so
   * one the TV has not shown yet goes once more.
   */
  const syncRate = async (
    owner: string | null,
    { loaded = false, again = false } = {},
  ) => {
    const range = rateRange();
    if (!range || !active || !load || stopped) return;
    if (!load.reported && !loaded) return;
    const queue = load;
    let target = receiverRateWithin(askedRate, range);
    if (sendingRate === queue) {
      // It goes once the one on its way settled; the TV's word on that one is not the speed to show.
      awaitedRate = target;
      return;
    }
    let resend = again && sentRate !== null;
    while (resend || !sameRate(target, sentRate ?? tvRate)) {
      resend = false;
      sendingRate = queue;
      awaitedRate = target;
      const sent = await command(
        "SetPlaybackRate",
        { rate: target },
        owner,
        () => load !== queue,
      );
      // Another queue took its place, with a speed of its own.
      if (load !== queue) return;
      sendingRate = null;
      if (sent) {
        // The TV may have shown it already.
        sentRate = awaitedRate === null ? null : target;
        ratesSent += 1;
      }
      const asked = receiverRateWithin(askedRate, range);
      if (!sent && sameRate(asked, target)) {
        // Not sent: the TV plays on at its speed, or at the one before it on its way, which the session shows again.
        awaitedRate = sentRate;
        emit({ type: "rate", rate: sentRate ?? tvRate });
        return;
      }
      target = asked;
    }
    // Asked back to what the TV plays (during a load): that is what its status will show.
    if (awaitedRate !== null) awaitedRate = target;
  };

  /**
   * The TV still shows another speed than the one sent: its status may be from
   * before, or the message was lost. Asked after that send, the TV settles it.
   * Without an answer, its next status asks again.
   */
  const checkRate = async () => {
    const queue = load;
    const own = client;
    if (!queue || !own || sentRate === null || sendingRate === queue) return;
    if (checkingRate?.queue === queue) {
      checkingRate.again = true;
      return;
    }
    const check = { queue, again: false };
    checkingRate = check;
    const sends = ratesSent;
    const status = await own
      .requestMediaStatus(RECEIVER_STATUS_TIMEOUT_MS)
      .catch(() => null);
    if (checkingRate === check) checkingRate = null;
    if (!active || load !== queue || sentRate === null) return;
    const settled =
      sends === ratesSent &&
      sendingRate !== queue &&
      status !== null &&
      "playerState" in status &&
      status.fresh !== false &&
      showsRate(status) &&
      parseReceiverCustomData(status.mediaInfo?.customData).playSessionId ===
        atPlaySession;
    if (settled) followRate(status.playbackRate, true);
    else if (check.again) await checkRate();
  };

  /**
   * The speed in the TV's status: the session shows it once the TV played the
   * one it was last sent. One set there after (another sender, the TV's own
   * remote) is the speed the queue goes on at on this TV, and so is the one
   * the TV answers with when asked after that send (`settled`).
   */
  const followRate = (reported: number | undefined, settled = false) => {
    if (
      typeof reported !== "number" ||
      !Number.isFinite(reported) ||
      reported <= 0
    ) {
      return;
    }
    let rate: number;
    if (awaitedRate !== null && sameRate(reported, awaitedRate)) {
      // The rate sent, not the float the status carries it as.
      rate = awaitedRate;
    } else if (awaitedRate !== null && !settled) {
      void checkRate();
      return;
    } else if (awaitedRate === null && sameRate(reported, tvRate)) {
      return;
    } else {
      rate = roundRate(reported);
      askedRate = rate;
    }
    awaitedRate = null;
    sentRate = null;
    tvRate = rate;
    emit({ type: "rate", rate });
  };

  /**
   * What the TV says of its timer. While it runs, the session shows it. At its
   * end the TV did what Stop does, the phone asleep or not: the session stays
   * on the TV where it stopped, paused. The end of an item stops nothing, the
   * TV loads no next item: its idle at the end is the end.
   */
  const onSleepTimer = (timer: ReceiverSleepTimer) => {
    unheardSleep = null;
    tvTimer =
      timer.expired || timer.mode === "off"
        ? NO_TIMER
        : {
            mode: timer.mode,
            // Before our queue plays there, a timer not ours is another sender's.
            owner: load?.reported ? ownerOf(deps.session()) : tvTimer.owner,
            remainingMs:
              timer.remainingSeconds === null
                ? null
                : timer.remainingSeconds * 1000,
            at: Date.now(),
          };
    if (!timer.expired) {
      // The one asked meanwhile replaces it once our queue plays.
      if (!wantedSleep) emitTimer(tvTimer);
      return;
    }
    if (timer.mode === "endOfItem") {
      // Its end came first: the wait for a next item stops here.
      if (finished && goingOn) {
        const key = receiverQueue[finished.index]?.key ?? currentKey;
        clearGoingOn();
        finished = null;
        if (key === null) return;
        stopped = { key, position: 0 };
        stopProgress();
        emit({ type: "ended", key, positionSeconds: durationOf(key) });
      } else {
        sleptAtEnd = atPlaySession;
      }
      return;
    }
    const key = report?.key ?? currentKey;
    if (key === null) return;
    // Its stop came first: the position is where it left the session.
    let position = stopped?.position ?? 0;
    if (!stopped) {
      const reached = goingOn ? goingOn.position : positionAt(Date.now());
      position = stopAt(key, reached);
    }
    emit({
      type: "sleepTimer",
      reason: timer.mode === "position" ? "stopAt" : "elapsed",
      positionSeconds: position,
    });
  };

  const sameItems = (queue: ReceiverQueue) =>
    queue.ids.length === receiverQueue.length &&
    queue.ids.every((id, at) => receiverQueue[at].item.Id === id);

  const askQueue = async (account: CastAccount) => {
    askedQueue = true;
    queueCheckedAt = Date.now();
    const onLoad = load;
    const owner = ownerOf(account);
    queueOwner = owner;
    const asked = await requestReceiverQueue(
      castSession(account),
      () => !active || load !== onLoad || ownerOf(deps.session()) !== owner,
    ).catch((error) => {
      logAndCaptureError("Cast music GetQueue failed", error);
      return false;
    });
    if (asked || load !== onLoad) return;
    // It never went: the next edit asks again. A queue sent since asks its own.
    askedQueue = false;
    editChecked = false;
    queueCheckedAt = Number.NEGATIVE_INFINITY;
  };

  /**
   * An edit, or the question for the queue, that the TV has not answered: with
   * the network cut, the Cast SDK says it went all the same. Asked now, the TV
   * answers with the queue it holds: an edit it lacks goes again. One question
   * at a time, statuses and edits come in bursts: the answer to an earlier one
   * would say an edit just sent again is lost.
   */
  const checkQueue = async () => {
    if (editing === null && (published || !askedQueue)) return;
    if (Date.now() - queueCheckedAt < RECEIVER_STATUS_TIMEOUT_MS) return;
    const account = deps.session();
    if (!account || ownerOf(account) !== queueOwner) return;
    editChecked = editing !== null;
    await askQueue(account);
  };

  /**
   * The TV answered without the edit: it never came. Its entries go back to
   * what the TV holds, for the edit to be computed and sent again. `index` is
   * the one the TV plays: it may have gone on to its own copy of a track that
   * the edit added or removed, which is then the session's current entry.
   */
  const takeBackEdit = (index: number) => {
    if (!edited) return;
    const { edit, before } = edited;
    const playing = receiverQueue[at];
    receiverQueue = [...before];
    at = before.indexOf(playing);
    if (at !== index && before[index]?.item.Id === playing?.item.Id) {
      if (at >= 0) receiverQueue[at] = before[index];
      receiverQueue[index] = playing;
      at = index;
    }
    editResent = true;
    resentItems =
      edit.command === "PlayLast"
        ? edit.options.items.map((item) => item.Id ?? "")
        : null;
    resentAt = Date.now();
  };

  /**
   * The TV holds the items of a PlayLast sent again twice: the first one came
   * too. The copies are held here too, for the next edits to remove them.
   */
  const holdLateCopies = (queue: ReceiverQueue) => {
    const copies = resentItems;
    if (!copies) return;
    // The first add may still come just after a track change. Later, the same
    // tracks at the end of the queue are another phone's add.
    if (
      movedAt >= resentAt &&
      Date.now() - resentAt >= RECEIVER_LATE_ADD_WAIT_MS
    ) {
      resentItems = null;
      return;
    }
    const from = receiverQueue.length;
    if (
      queue.ids.length !== from + copies.length ||
      !receiverQueue.every((entry, at) => entry.item.Id === queue.ids[at]) ||
      !copies.every((id, at) => queue.ids[from + at] === id)
    ) {
      return;
    }
    resentItems = null;
    receiverQueue = [
      ...receiverQueue,
      ...copies.map((id) => ({
        key: `${keyPrefix}-${keyCount++}`,
        item: { Id: id },
      })),
    ];
  };

  /**
   * Sends the next edit that brings what follows the entry playing on the TV
   * in line with the plan, computed on the queue last published. One at a time:
   * the next is computed on the queue the receiver publishes after it.
   */
  const editQueue = async (
    plan: { repeat: ReceiverRepeat; linear: SessionEntry[] },
    owner: string | null,
  ) => {
    // Repeat one plays the entry again: what follows stays for when it is off.
    if (plan.repeat === "RepeatOne") return;
    if (!active || !load?.reported || stopped || goingOn) return;
    if (skipTarget !== null || following) return;
    if (editing !== null) {
      await checkQueue();
      return;
    }
    const account = deps.session();
    if (!account || ownerOf(account) !== owner) return;
    if (!published) {
      if (!askedQueue) await askQueue(account);
      return;
    }
    // Moved on, or edited by another sender: its next publication says so. One
    // the phone missed, asleep or out of reach, is asked for.
    if (!sameItems(published) || published.index !== at) {
      const now = Date.now();
      const isLate = missesQueue || now - movedAt >= RECEIVER_STATUS_TIMEOUT_MS;
      if (
        published.index !== at &&
        isLate &&
        now - queueCheckedAt >= RECEIVER_STATUS_TIMEOUT_MS
      ) {
        missesQueue = false;
        await askQueue(account);
      }
      return;
    }
    const { edits, steps } = planReceiverQueueEdits(
      receiverQueue,
      at,
      plan.linear,
      plan.repeat === "RepeatAll",
    );
    if (edits.length === 0) return;
    const before = receiverQueue;
    edited = { edit: edits[0], before };
    const beforeAt = at;
    const base = published.version;
    editing = base + 1;
    editChecked = false;
    queueOwner = owner;
    // An entry moved from before the one playing shifts its index.
    at = steps[0].indexOf(receiverQueue[at]);
    receiverQueue = steps[0];
    let sent = false;
    try {
      sent = await sendReceiverQueueEdit(
        castSession(account),
        edits[0],
        base,
        () => !active || ownerOf(deps.session()) !== owner,
      );
    } catch (error) {
      logAndCaptureError("Cast music queue edit failed", error);
    }
    if (!sent && editing === base + 1) {
      editing = null;
      editResent = false;
      receiverQueue = before;
      at = beforeAt;
    }
  };

  /**
   * The session takes the queue the receiver holds: entries it knows keep
   * their keys, the same track twice its copies in order, and items another
   * sender added are fetched. Only while the receiver plays the session's entry.
   */
  const followReceiver = async (queue: ReceiverQueue) => {
    if (!load?.reported || stopped || goingOn || following) return;
    const current = entryOf(currentKey);
    if (!current || queue.ids[queue.index] !== current.item.Id) return;
    const pool = [...receiverQueue, ...confirmed, ...latestUpcoming];
    const used = new Set([current.key]);
    const slots = queue.ids.map((id, at): SessionEntry | string => {
      if (at === queue.index) return current;
      const same = receiverQueue[at];
      const found =
        same && same.item.Id === id && !used.has(same.key)
          ? same
          : pool.find((entry) => entry.item.Id === id && !used.has(entry.key));
      if (!found) return id;
      used.add(found.key);
      return found;
    });
    const unknown = [
      ...new Set(slots.filter((slot) => typeof slot === "string")),
    ].filter((id) => !fetchedItems.has(id));
    const gen = ++followGeneration;
    if (unknown.length > 0) {
      const account = deps.session();
      if (!account) return;
      following = true;
      let found: BaseItemDto[] | null = null;
      try {
        found = await (deps.fetchItems ?? fetchItemsFromServer)(
          account,
          unknown,
        );
      } catch (error) {
        logAndCaptureError("Cast music queue items failed", error);
      }
      // Another load came meanwhile, on another server maybe: not its items.
      if (gen !== followGeneration || !active) return;
      following = false;
      for (const item of found ?? []) {
        if (item.Id) fetchedItems.set(item.Id, item);
      }
      // The TV published again meanwhile: that queue is the one to follow.
      if (published !== queue) {
        void syncQueue();
        return;
      }
      // Asked again with what the TV publishes next, its next track at the
      // latest. A track that ended meanwhile is published too, with its index.
      if (!found || currentKey !== current.key) return;
    }
    // An item the server no longer has stays on the TV until the next edit
    // removes it: the session never shows it.
    const gone = new Set<SessionEntry>();
    const held = slots.map((slot) => {
      if (typeof slot !== "string") return slot;
      const item = fetchedItems.get(slot);
      const entry = {
        key: `${keyPrefix}-${keyCount++}`,
        item: item ?? { Id: slot },
      };
      if (!item) gone.add(entry);
      return entry;
    });
    const shown = held.filter((entry) => !gone.has(entry));
    const replaced = [...receiverQueue, ...confirmed].map((entry) => entry.key);
    receiverQueue = held;
    confirmed = held;
    at = queue.index;
    emit({
      type: "queue",
      entries: shown,
      index: shown.indexOf(current),
      replaced,
    });
  };

  /** What the receiver published since the last load: follow it, or send the next edit. */
  const syncQueue = async () => {
    if (!published || editing !== null || following) return;
    if (!sameItems(published)) {
      await followReceiver(published);
      return;
    }
    confirmed = receiverQueue;
    settleRemovedNext();
    await applyPlanOfLatest();
  };

  const onReceiverMessage = (message: ReceiverMessage) => {
    if (!active) return;
    const timer = parseReceiverSleepTimer(message);
    if (timer) {
      if (canSetSleepTimer()) onSleepTimer(timer);
      return;
    }
    if (parseReceiverCapabilities(message)) onTimerAnswer();
    if (!canEditQueue()) return;
    const rejection = parseReceiverQueueRejection(message);
    if (rejection) {
      // Stale on the very version our edit names: it is about another one, an
      // earlier one of ours that came twice, or another phone's.
      if (rejection.reason === "range" || rejection.version + 1 !== editing) {
        refused = true;
      }
      return;
    }
    const queue = parseReceiverQueue(message);
    if (!queue || queue.version <= floorVersion) return;
    if (published && queue.version < published.version) return;
    published = queue;
    let tookBack = false;
    // Answered: an edit lost right after has the TV asked at once.
    if (editing === null) queueCheckedAt = Number.NEGATIVE_INFINITY;
    else {
      const lacksEdit = queue.version < editing && !refused;
      if (lacksEdit && !editChecked) return;
      if (lacksEdit && !editResent) {
        // On its way to another track, or stopped, nothing goes: its next status asks again.
        if (stopped || goingOn || skipTarget !== null) {
          queueCheckedAt = Number.NEGATIVE_INFINITY;
          return;
        }
        if (ownerOf(deps.session()) !== queueOwner) return;
        takeBackEdit(queue.index);
        tookBack = true;
      } else {
        editResent = false;
      }
      editing = null;
    }
    refused = false;
    holdLateCopies(queue);
    void syncQueue();
    // Nothing went again, the edit taken back is no longer wanted: the next one lost is lost once.
    if (editing === null) {
      editResent = false;
      if (tookBack) resentItems = null;
    }
  };

  /** Brings the receiver's repeat and its queue's end in line with the session's upcoming list. */
  const applyPlan = async (
    plan: { repeat: ReceiverRepeat; linear: SessionEntry[] },
    owner: string | null,
  ) => {
    if (!active) return;
    plansAsked += 1;
    if (canEditQueue()) await editQueue(plan, owner);
    else await appendMissing(plan, owner);
    // Another mode may have been asked while that went.
    const repeat = planFromReceiver(latestUpcoming)?.repeat ?? plan.repeat;
    if (repeat === knownRepeat) return;
    const asked = plansAsked;
    const was = knownRepeat;
    knownRepeat = repeat;
    if (await command("SetRepeatMode", { RepeatMode: repeat }, owner)) return;
    if (knownRepeat !== repeat) return;
    knownRepeat = was;
    // Asked again meanwhile, the mode looked sent and nothing went.
    if (asked !== plansAsked) await applyPlanOfLatest();
  };

  /** Without the edits, the receiver's queue only grows: what it lacks goes at its end. */
  const appendMissing = async (
    plan: { repeat: ReceiverRepeat; linear: SessionEntry[] },
    owner: string | null,
  ) => {
    const held = new Set(receiverQueue.map((entry) => entry.key));
    // The receiver appends at the end of the queue it plays, once it plays ours: only what it lacks goes, once.
    // Its repeat is its own, whatever it plays.
    const missing = load?.reported
      ? plan.linear.filter((entry) => !held.has(entry.key))
      : [];
    if (missing.length > 0) {
      receiverQueue = [...receiverQueue, ...missing];
      const onLoad = load;
      const account = deps.session();
      let queued = false;
      try {
        queued =
          !!account &&
          ownerOf(account) === owner &&
          (await queueOnJellyfinReceiver(
            "PlayLast",
            castSession(account),
            missing.map((entry) => entry.item),
            () => !active || ownerOf(deps.session()) !== owner,
          ));
      } catch (error) {
        logAndCaptureError("Cast music queue failed", error);
      }
      // A queue sent since replaced this one: what it holds is its own.
      if (!queued && load === onLoad) {
        const dropped = new Set(missing.map((entry) => entry.key));
        receiverQueue = receiverQueue.filter(
          (entry) => !dropped.has(entry.key),
        );
      }
    }
  };

  // The session's order, not the receiver's: once shuffled, what the TV holds
  // before the entry playing comes next, it is no way round the queue.
  const planFromReceiver = (upcoming: SessionEntry[]) => {
    if (currentKey === null) return null;
    const behind = new Set(latestPrevious.map((entry) => entry.key));
    return receiverPlan(currentKey, upcoming, behind);
  };

  // ------------------------------------------------------------ the receiver

  /**
   * The TV went on to an entry the session removed, the removal too late to
   * reach it: the session answers that move with its own next, or a stop.
   * False when it did not answer.
   */
  const answerRemovedEntry = (media: ReceiverCustomData): boolean => {
    const removed = confirmed.find(
      (entry) => entry.item.Id === media.itemId && !stillHeld(entry.key),
    );
    if (!removed || currentKey === null) return false;
    const fromPosition = report?.key === currentKey ? report.position : 0;
    // On no entry of the session's queue: only a load brings the TV back to it,
    // a skip would leave it the entry removed. Its wait for a next is over.
    at = -1;
    answeredPlaySession = media.playSessionId;
    lastMedia = media;
    clearGoingOn();
    const gen = generation;
    emit({
      type: "advanced",
      fromKey: currentKey,
      fromPositionSeconds: fromPosition,
      toKey: removed.key,
    });
    return gen !== generation;
  };

  const onStatus = (status: CastMediaStatus | null) => {
    if (!active || !load) return;
    // The iOS SDK drops the media from an idle status: its reason is about the
    // entry last reported, as the idle status that keeps it says on Android.
    const idleWithoutMedia =
      status?.playerState === CastMediaPlayerState.IDLE && !status.mediaInfo;
    const media =
      idleWithoutMedia && load.reported && lastMedia
        ? lastMedia
        : parseReceiverCustomData(status?.mediaInfo?.customData);
    // The entry removed the session answered, reported again before its load reaches the TV.
    if (
      media.playSessionId !== null &&
      media.playSessionId === answeredPlaySession
    ) {
      return;
    }
    // A status of the media the load replaced says nothing about the queue yet.
    const fresh =
      media.playSessionId !== null &&
      media.playSessionId !== load.replacedPlaySession;
    if (!fresh) {
      if (!load.reported) return;
      // Media another sender loaded carries none of the receiver's own data.
      if (status?.mediaInfo && media.playSessionId === null) {
        handBack(false);
        return;
      }
      // No media at all: the queue is gone with the session still up.
      if (!status?.mediaInfo && !stopped && currentKey !== null) {
        const key = report?.key ?? currentKey;
        stopAt(key, goingOn ? goingOn.position : positionAt(Date.now()));
      }
      return;
    }
    // Nor does one of a load replaced before the receiver named it. A load's
    // own first status names the entry it starts with.
    if (
      !load.reported &&
      media.itemId !== null &&
      replacedItems.has(media.itemId) &&
      (!load.sentOut ||
        media.itemId !== receiverQueue[load.startIndex]?.item.Id)
    ) {
      load.replacedPlaySession = media.playSessionId;
      return;
    }

    const newLoad = media.playSessionId !== atPlaySession;
    const near = newLoad
      ? (skipTarget ?? finished?.next ?? (at >= 0 ? at : load.startIndex))
      : at;
    const index = placeOf(receiverQueue, media.itemId, near);
    if (index < 0) {
      // The session answers the TV's move to an entry it removed.
      if (newLoad && answerRemovedEntry(media)) return;
      // A film cast from its page, or another queue, took the TV.
      handBack(false);
      return;
    }
    const key = receiverQueue[index].key;
    const firstReport = !load.reported;
    const fromPosition =
      report?.key === currentKey
        ? report.position
        : firstReport
          ? load.startSeconds
          : 0;
    const replay = newLoad && index === at && finished?.next === index;
    const moved = index !== at || replay;
    // Our queue was stopped there, and the TV plays neither that track nor the
    // next one: another phone's play, of an album that holds this track too.
    // That track is not the one it was on when a Previous outlasted the wait.
    if (
      newLoad &&
      stopped &&
      skipTarget === null &&
      moved &&
      key !== stopped.key &&
      index !== (at + 1) % receiverQueue.length
    ) {
      handBack(false);
      return;
    }
    // Where the TV is, before the session hears of it: a start it answers with reads it.
    at = index;
    lastMedia = media;
    load.reported = true;
    if (firstReport) replacedItems.clear();
    if (newLoad) {
      movedAt = Date.now();
      if (firstReport) resentItems = null;
      // Its chapter, its track, or what it was to stop, is over.
      if (
        unheardSleep &&
        (stopped ||
          (moved &&
            (unheardSleep.request.mode === "position" ||
              // What was asked here (a Next, a track tapped) keeps it, for the track it goes to.
              (unheardSleep.request.mode === "endOfItem" &&
                !firstReport &&
                !pendingStart &&
                !finished?.asked &&
                skipTarget === null))))
      ) {
        unheardSleep.settled = true;
      }
      atPlaySession = media.playSessionId;
      finished = null;
      stopped = null;
      clearGoingOn();
      if (skipTarget !== null) {
        // On its way to where a Next or Previous sent it: not a move of its own.
        if (index === skipTarget) skipTarget = null;
      } else if (
        moved &&
        // Tapped since, another track waits for this report to be sent for.
        !pendingStart &&
        currentKey !== null &&
        (key !== currentKey || replay)
      ) {
        const gen = generation;
        emit({
          type: "advanced",
          fromKey: currentKey,
          fromPositionSeconds: fromPosition,
          toKey: key,
        });
        // The session answered with a start or a stop of its own: this report
        // is no longer about its queue, and its entry is the one it started.
        if (gen !== generation) return;
        currentKey = key;
      }
    }
    if (firstReport) {
      // A timer still on the TV now stops our queue: a stop of it clears it.
      if (tvTimer.mode !== "off") {
        const owner = tvTimer.owner ?? ownerOf(deps.session());
        tvTimer = { ...tvTimer, owner };
      }
      void sendWantedSleep();
      void applyPlanOfLatest();
      void syncRate(ownerOf(deps.session()));
    }

    const now = Date.now();
    if (status && status.playerState !== CastMediaPlayerState.IDLE) {
      const playing = status.playerState === CastMediaPlayerState.PLAYING;
      if (unheardSleep) countPlayed(unheardSleep);
      report = {
        key,
        position: receiverPositionInItem(status.streamPosition, media),
        at: now,
        rate: playing ? status.playbackRate || 1 : 0,
        playing: status.playerState !== CastMediaPlayerState.PAUSED,
      };
      if (showsRate(status)) followRate(status.playbackRate);
      void checkQueue();
      void checkTimer();
      emitState(
        key,
        stateOf(status.playerState),
        report.playing,
        report.position,
      );
      followProgress();
      runPendingStart();
      if (pausesNext && skipTarget === null && load.reported) {
        pausesNext = false;
        if (report.playing) void output.pause();
      }
      return;
    }

    const reason = status?.idleReason;
    // A removal the TV has not applied: it goes on to that entry, the end of the session's queue or not.
    const toRemoved =
      reason === CastIdleReason.FINISHED &&
      knownRepeat !== "RepeatOne" &&
      removedAfter(key) !== null;
    const atEnd = index === receiverQueue.length - 1;
    const last = atEnd && !toRemoved;
    // The sleep timer ended with this item: the TV loads no next one.
    const sleptHere = sleptAtEnd !== null && sleptAtEnd === media.playSessionId;
    // The track a Next or a Previous of ours leaves is stopped first.
    const isLeft = reason === CastIdleReason.CANCELLED && skipTarget !== null;
    const goesOn =
      isLeft ||
      reason === CastIdleReason.INTERRUPTED ||
      (reason === CastIdleReason.FINISHED &&
        !sleptHere &&
        (knownRepeat !== "RepeatNone" || !last));
    if (goesOn) {
      // Counted from the first such report on this track: one sent again (a volume change) does not start it over.
      if (goingOn?.index !== index) {
        clearGoingOn();
        const position =
          reason === CastIdleReason.FINISHED
            ? (report?.position ?? 0)
            : positionAt(now);
        holdReport(position);
        goingOn = {
          index,
          position,
          timer: setTimeout(() => {
            if (!goingOn) return;
            const wasFinished = finished !== null;
            const stopIndex = skipTarget ?? goingOn.index;
            const stopKey = receiverQueue[stopIndex]?.key ?? key;
            const restarts = wasFinished || skipTarget !== null;
            stopAt(stopKey, restarts ? 0 : goingOn.position);
            finished = null;
            skipTarget = null;
            runPendingStart();
          }, RECEIVER_NEXT_ITEM_WAIT_MS),
        };
        if (reason === CastIdleReason.FINISHED) {
          finished = {
            index,
            next:
              knownRepeat === "RepeatOne"
                ? index
                : atEnd && knownRepeat === "RepeatNone"
                  ? -1
                  : (index + 1) % receiverQueue.length,
            toRemoved,
            asked: false,
          };
        }
      }
      stopProgress();
      emitState(key, "buffering", !pausesNext, goingOn.position);
      return;
    }

    clearGoingOn();
    finished = null;
    if (reason === CastIdleReason.FINISHED) {
      endAt(key);
      return;
    }
    if (reason === CastIdleReason.ERROR) {
      stopped = { key, position: 0 };
      stopProgress();
      emit({
        type: "error",
        key,
        slot: "current",
        message: "The TV could not play the track",
      });
      return;
    }
    // Stopped from the TV's remote: its media session is over, and a play
    // there does nothing until it is sent the queue again.
    if (reason === CastIdleReason.CANCELLED) {
      if (!stopped) stopAt(key, positionAt(now));
      return;
    }
    emitState(key, "loading", true, report?.position ?? load.startSeconds);
  };

  const onTarget = (state: RemoteTargetState) => {
    if (!active || state.reconnecting) return;
    if (state.state === "connected" && state.target?.id === targetId) {
      // Back from a lost connection, say: what the TV did not get goes now.
      missesQueue = true;
      void applyPlanOfLatest();
      return;
    }
    handBack(null);
  };

  const runPendingStart = () => {
    if (!pendingStart || goingOn) return;
    const request = pendingStart;
    const pauses = pausesNext;
    void output.start(request);
    pausesNext = pauses;
  };

  const applyPlanOfLatest = async () => {
    const plan = planFromReceiver(latestUpcoming);
    if (plan) await applyPlan(plan, ownerOf(deps.session()));
  };

  /** Takes the TV, as it is now: false when no Cast session or target holds it. */
  const attach = (): boolean => {
    const session = currentCastSession();
    const target = remoteTarget();
    if (
      !session ||
      target.state !== "connected" ||
      target.target?.kind !== "cast"
    ) {
      if (active) detach();
      return false;
    }
    if (repeatSessionId !== session.id) {
      knownRepeat = "RepeatNone";
      tvTimer = NO_TIMER;
      sleptAtEnd = null;
      replacedItems.clear();
      repeatSessionId = session.id;
      // Another receiver, or ours started again: its versions start over.
      floorVersion = -1;
    }
    if (client?.sessionId !== session.id) client = castClientFor(session);
    if (active) return true;
    targetId = target.target.id;
    subscriptions = [
      onCastMediaStatusChanged(onStatus),
      onRemoteTargetChanged(onTarget),
      { remove: subscribeToJellyfinReceiverMessages(onReceiverMessage) },
      {
        // An answer after the load brings the speed range: the speed asked goes then.
        remove: onReceiverCapabilitiesChanged(() => {
          emit({ type: "features" });
          void syncRate(ownerOf(deps.session()));
        }),
      },
    ];
    active = true;
    return true;
  };

  /** Sends the receiver a window of `entries` around `index`, which becomes its whole queue. */
  const loadWindow = async (
    entries: SessionEntry[],
    index: number,
    startSeconds: number,
    withPlan: boolean,
    owner: string | null,
    reveal = false,
  ) => {
    const gen = generation;
    const account = deps.session();
    const own = client;
    if (!account || !own || ownerOf(account) !== owner) {
      handBack(false);
      return;
    }
    const window = queueWindow(entries, index, maxItems);
    const shown = await own.getMediaStatus().catch(() => null);
    if (gen !== generation || !active) return;
    const sent: LoadState = {
      replacedPlaySession: parseReceiverCustomData(shown?.mediaInfo?.customData)
        .playSessionId,
      sentOut: false,
      playsBefore: !!load?.playsBefore || (report?.rate ?? 0) > 0,
      startIndex: window.startIndex,
      startSeconds,
      reported: false,
      released: false,
    };
    leaveQueue();
    receiverQueue = window.items;
    // The receiver publishes the queue it loads: what it said before is not it.
    forgetPublished();
    confirmed = window.items;
    load = sent;
    holdReport(positionAt(Date.now()));
    // The TV may have stopped at its end: it is not to stop this one.
    if (unheardSleep && stopped) unheardSleep.settled = true;
    stopped = null;
    at = -1;
    atPlaySession = null;
    lastMedia = null;
    skipTarget = null;
    // What the load carries itself.
    pausesNext = false;
    finished = null;
    clearGoingOn();
    stopProgress();
    // The receiver starts a new queue at 1, and the speed asked goes once it
    // is loaded: its statuses at 1 meanwhile are not the speed to show.
    const range = rateRange();
    tvRate = 1;
    sentRate = null;
    awaitedRate = range ? receiverRateWithin(askedRate, range) : 1;

    let outcome: ReceiverLoadOutcome;
    try {
      outcome = await loadOnReceiver(
        own,
        castSession(account),
        {
          items: window.items.map((entry) => entry.item),
          startIndex: window.startIndex,
          startPositionTicks: Math.round(startSeconds) * TICKS_PER_SECOND,
        },
        RECEIVER_LOAD_TIMEOUT_MS,
        () =>
          gen !== generation || !active || ownerOf(deps.session()) !== owner,
        () => {
          sent.sentOut = true;
          if (unheardSleep) countPlayed(unheardSleep);
          sent.playsBefore = false;
        },
      );
    } catch (error) {
      logAndCaptureError("Casting music failed", error);
      outcome = {
        status: "failed",
        error: "playback_failed",
        message: messageOf(error),
      };
    }
    if (sent.released && !active && outcome.status === "loaded") {
      // Let go before the TV took the queue: it would play on with nothing on the phone to stop it.
      await transport("stop", () => own.stop());
      return;
    }
    if (gen !== generation || !active || load !== sent) return;
    if (outcome.status === "superseded") {
      // A film took its turn before it went out: the TV never gets this queue.
      // With the Cast session gone, the target's loss gives it back.
      if (!sent.sentOut && currentCastSession()?.id === own.sessionId) {
        handBack(false);
      }
      return;
    }
    if (outcome.status !== "loaded") {
      writeErrorLog("Chromecast did not start the music queue", outcome);
      deps.onNotStarted?.(outcome);
      // Out of reach, the TV may be a Change's that failed: what was asked goes on (outputSwitch).
      handBack(remoteTarget().reconnecting ? null : false);
      return;
    }
    if (reveal) deps.onRevealed?.();
    const seekAsked = requested?.startSeconds ?? startSeconds;
    if (seekAsked !== startSeconds) await output.seekTo(seekAsked);
    await syncRate(owner, { loaded: true });
    // Something else may have taken the TV while those went.
    if (gen !== generation || !active || load !== sent) return;
    if (requested?.play === false) {
      await transport("pause", () => own.pause());
    }
    // The latest one: the queue or its repeat may have changed since the start.
    if (withPlan) await applyPlanOfLatest();
  };

  const output: AudioOutput = {
    id: "cast",
    reportsItself: true,
    // The receiver moves through its queue with the phone asleep: it gets as much of it as one load holds.
    upcomingLimit: maxItems,
    // What the receiver announces of what this output sends: on its word
    // alone, another function would show a control that does nothing on the TV.
    features: (): OutputFeatures => ({
      rate: rateRange(),
      queueEdit: canEditQueue(),
      sleepTimer: canSetSleepTimer(),
    }),

    async start(request) {
      const { current, upcoming } = request;
      let { startSeconds, play } = request;
      const previous = request.previous ?? [];
      generation += 1;
      const thisStart = generation;
      const owner = ownerOf(deps.session());
      currentKey = current.key;
      requested = { startSeconds, play };
      askedRate = request.rate;
      latestUpcoming = upcoming;
      latestPrevious = previous;
      pendingStart = null;
      pausesNext = false;

      const services = playServicesState();
      if (services && services !== PlayServicesState.SUCCESS) {
        void showPlayServicesErrorDialog(services);
        const releasing = release();
        emit({
          type: "lost",
          key: current.key,
          positionSeconds: startSeconds,
          playing: false,
        });
        await releasing;
        return;
      }
      const attaching = !active;
      if (!attach()) {
        emit({
          type: "lost",
          key: current.key,
          positionSeconds: startSeconds,
          playing: play,
        });
        return;
      }
      // Once per Cast session, ahead of the queue: what the TV can do.
      // Attached again to a session asked already (after a loss), it asks
      // again: the answer brings the timer the TV runs, this phone's or not.
      const account = deps.session();
      const left = () => !active || ownerOf(deps.session()) !== owner;
      if (account && ownerOf(account) === owner) {
        if (attaching && canSetSleepTimer()) {
          void command("GetCapabilities", {}, owner);
        } else {
          void requestReceiverCapabilities(castSession(account), left);
        }
      }
      // A book goes as a queue of its parts. One whose file the receiver cannot play (m4b before it says so, its
      // answer waited for) is handed back to the phone, and the music the TV played stops.
      if (request.kind === "book") {
        const book = {
          parts: [...previous, current, ...upcoming].map((entry) => entry.item),
        };
        let known = receiverCapabilities();
        if (account && !canCastBook(book, known)) {
          askingFor = thisStart;
          known = await requestReceiverCapabilities(castSession(account), left);
          if (thisStart !== generation || !active) return;
          askingFor = null;
          // A pause or a seek meanwhile counts, on the TV as back on the phone.
          ({ startSeconds, play } = requested);
        }
        if (!canCastBook(book, known)) {
          deps.onBookKept?.();
          const releasing = release();
          emit({
            type: "lost",
            key: current.key,
            positionSeconds: startSeconds,
            playing: play,
            handedBack: true,
          });
          await releasing;
          return;
        }
      }
      const plan = receiverPlan(
        current.key,
        upcoming,
        new Set(previous.map((entry) => entry.key)),
      );
      const target = receiverQueue.findIndex(
        (entry) => entry.key === current.key,
      );
      if (load?.reported && !stopped && target >= 0 && startSeconds === 0) {
        if (goingOn) {
          // Where the receiver goes already: nothing to send.
          if (finished?.next === target) {
            finished = { ...finished, asked: true };
            await applyPlan(plan, owner);
            await syncRate(owner);
            return;
          }
          // A Next or Previous now would move it once more: it waits for the receiver's next report.
          pendingStart = request;
          return;
        }
        const base = skipTarget ?? at;
        const sameOrder = plan.linear.every(
          (entry, offset) =>
            receiverQueue[target + 1 + offset] === undefined ||
            receiverQueue[target + 1 + offset].key === entry.key,
        );
        // Repeat one makes the receiver's NextTrack play the same item again.
        // On no entry of the queue (an entry removed), only a load brings it back.
        if (
          base >= 0 &&
          Math.abs(target - base) === 1 &&
          sameOrder &&
          knownRepeat !== "RepeatOne"
        ) {
          skipTarget = target;
          const sent = await command(
            target > base ? "NextTrack" : "PreviousTrack",
            {},
            owner,
          );
          if (!sent && skipTarget === target) skipTarget = null;
          // The TV holds its rate over its queue: only another one asked goes.
          await syncRate(owner);
          // The latest one: the queue may have changed while those went.
          await applyPlan(planFromReceiver(latestUpcoming) ?? plan, owner);
          return;
        }
      }
      await loadWindow(
        [...previous, current, ...plan.linear],
        previous.length,
        startSeconds,
        true,
        owner,
        request.reveal,
      );
    },

    async setUpcoming(upcoming, previous) {
      latestUpcoming = upcoming;
      if (previous) latestPrevious = previous;
      await applyPlanOfLatest();
    },

    async play() {
      if (!active) return;
      if (stopped) {
        const index = receiverQueue.findIndex(
          (entry) => entry.key === stopped?.key,
        );
        if (index < 0) return;
        generation += 1;
        requested = { startSeconds: stopped.position, play: true };
        await loadWindow(
          receiverQueue,
          index,
          stopped.position,
          false,
          ownerOf(deps.session()),
        );
        return;
      }
      if (requested) requested = { ...requested, play: true };
      if (pendingStart) pendingStart = { ...pendingStart, play: true };
      pausesNext = false;
      const own = client;
      if (!load?.reported || !own) return;
      await transport("play", () => own.play());
    },

    async pause() {
      if (requested) requested = { ...requested, play: false };
      const own = client;
      if (!active || !load?.reported || stopped || !own) return;
      if (pendingStart) pendingStart = { ...pendingStart, play: false };
      pausesNext = goingOn !== null || skipTarget !== null;
      // Between two tracks the TV has nothing to pause yet.
      if (goingOn) return;
      await transport("pause", () => own.pause());
    },

    async seekTo(seconds) {
      const own = client;
      const waits = askingFor === generation || (load && !load.reported);
      if (active && waits && requested) {
        requested = { ...requested, startSeconds: seconds };
        return;
      }
      if (!active || !load?.reported || goingOn || !own || !currentKey) return;
      if (stopped) {
        stopped = { ...stopped, position: seconds };
      } else if (lastMedia?.canClientSeek === false) {
        // A stream the receiver cannot seek in (transcoded music) is reloaded
        // from the new position, which only its own Seek does.
        if (
          !(await command(
            "Seek",
            { position: seconds },
            ownerOf(deps.session()),
          ))
        ) {
          return;
        }
      } else if (!(await transport("seek", () => own.seek(seconds)))) {
        // The TV is where it was: the place asked is not to show.
        if (report?.key === currentKey) {
          emitState(
            report.key,
            report.playing ? "playing" : "paused",
            report.playing,
            positionAt(Date.now()),
          );
        }
        return;
      }
      if (report?.key === currentKey) {
        report = { ...report, position: seconds, at: Date.now() };
      }
      emit({ type: "seeked", key: currentKey, positionSeconds: seconds });
    },

    // Sent to our queue on the TV, within its range; held for the next one
    // otherwise. Nothing goes to a TV that does not announce it.
    async setRate(rate) {
      askedRate = rate;
      await syncRate(ownerOf(deps.session()), { again: true });
    },
    // The TV keeps its own volume: the Cast session's.
    setVolume: async () => {},
    // The TV keeps the sleep timer itself, once it announces it: with the
    // phone asleep or gone, it still stops (#2492). It plays at full volume
    // to the end, with no fade.
    async setStopAt(seconds) {
      if (seconds !== null) {
        await sendSleepTimer(receiverSleepAtPosition(seconds));
      } else if (comingSleep() === "position") {
        await sendSleepTimer(RECEIVER_SLEEP_OFF);
      }
    },
    async setSleepTimer(timer) {
      if (timer) await sendSleepTimer(receiverSleepDuration(timer.durationMs));
      else if (comingSleep() !== "off")
        await sendSleepTimer(RECEIVER_SLEEP_OFF);
    },
    setSleepAtEnd: () => sendSleepTimer(RECEIVER_SLEEP_AT_END),
    // The Cast session shows its own controls on the phone.
    setRemoteControls: async () => {},
    setNowPlaying: async () => {},

    async stop() {
      await release();
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return output;
};
