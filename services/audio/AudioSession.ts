import type { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import i18next from "i18next";
import { Alert, AppState } from "react-native";
import {
  AUDIO_ENGINE_BUSY,
  AUDIO_REPORT_INTERVAL_SECONDS,
  AUDIO_RESTART_NEAR_END_SECONDS,
  AUDIO_SESSION_STORAGE_KEY,
  AUDIO_UPCOMING_LIMIT,
} from "@/constants/Audio";
import {
  DEFAULT_MUSIC_NORMALIZATION_MODE,
  PREVIOUS_RESTARTS_TRACK_AFTER_SECONDS,
} from "@/constants/Music";
import type {
  AudioPlaybackState,
  AudioRemoteControls,
} from "@/modules/mpv-player/src/audio/Audio.types";
import { remoteTarget } from "@/modules/mpv-player/src/cast";
import { playOn } from "@/services/playOn";
import { effectiveSettingsAtom } from "@/utils/atoms/settings";
import {
  type AudioQueue,
  advanceTo,
  append as appendToQueue,
  clearUpcoming as clearQueueUpcoming,
  createQueue,
  currentEntry,
  insertNext as insertNextInQueue,
  jumpToIndex as jumpQueueToIndex,
  move as moveInQueue,
  previousIndex,
  type RepeatMode,
  removeAt as removeFromQueue,
  replaceHeld,
  setRepeat as setQueueRepeat,
  setShuffled as setQueueShuffled,
  upcomingEntries,
} from "@/utils/audio/queue";
import {
  createReportQueue,
  type PlaybackReport,
  type ReportQueue,
} from "@/utils/audio/reportQueue";
import { resolveTrackSource } from "@/utils/audio/trackSource";
import {
  secondsToTicksExact,
  ticksToSecondsExact,
} from "@/utils/audiobooks/books";
import { playOnNotStartedMessage } from "@/utils/cast/playOnNotStartedMessage";
import {
  castBookKeptMessage,
  castNotStartedMessage,
} from "@/utils/cast/receiverLoadErrorMessage";
import { retainInBackground as retainSocketInBackground } from "@/utils/jellyfin/socketLifecycle";
import { storage } from "@/utils/mmkv";
import {
  getNormalizationVolume,
  toTrackNormalizationGains,
} from "@/utils/music/normalization";
import { onAppForeground } from "@/utils/onAppForeground";
import { generateAudioProfile } from "@/utils/profiles/audio";
import { store } from "@/utils/store";
import { onVideoSessionOpened } from "@/utils/videoSession";
import { createCastOutput } from "./castOutput";
import type {
  AudioOutput,
  NowPlayingInfo,
  OutputEvent,
  OutputFeatures,
  OutputStart,
  SessionEntry,
  SleepMode,
  SleepTimerState,
} from "./output";
import { createPhoneOutput } from "./phoneOutput";
import { createPlayOnOutput } from "./playOnOutput";
import { sendPlaybackReport } from "./reports";

/**
 * The audio session: one object for the app, outside React, alive as long as
 * the app is. It owns the queue (music) or the parts (a book), what plays and
 * what comes next, the reports to the server and the session restored at
 * launch. An output plays: the phone's engine, or the TV.
 *
 * Every report's position comes from the output event that caused it, never
 * from state kept here. No JS timer anywhere: Android freezes them while the
 * screen is locked, so the heartbeat counts the engine's progress events.
 */

type AudioKind = "music" | "book";

export interface AudioAccount {
  api: Api;
  userId: string;
  /** The server's id: one server has several addresses, at home and away. */
  serverId?: string | null;
}

export interface SessionMedia {
  playSessionId: string | null;
  mediaSource: MediaSourceInfo | null;
  isTranscoding: boolean;
  url: string;
}

export interface AudioSessionSnapshot {
  kind: AudioKind | null;
  entries: SessionEntry[];
  originalEntries: SessionEntry[];
  index: number;
  repeat: RepeatMode;
  shuffled: boolean;
  state: AudioPlaybackState;
  playWhenReady: boolean;
  loadingKey: string | null;
  durationSeconds: number;
  rate: number;
  sleepTimer: SleepTimerState;
  output: AudioOutput["id"];
  /** The output has the queue since a start: false for a session restored at launch and left alone. */
  live: boolean;
  features: OutputFeatures;
  media: Record<string, SessionMedia>;
}

/** Play is asked and the output has not ended, failed or stopped: loading and buffering count (D-M5). */
export const isPlayingOf = (snapshot: AudioSessionSnapshot): boolean =>
  snapshot.playWhenReady &&
  snapshot.state !== "idle" &&
  snapshot.state !== "ended" &&
  snapshot.state !== "error";

export interface AudioSession {
  getSnapshot(): AudioSessionSnapshot;
  subscribe(listener: () => void): () => void;
  getPosition(): number;
  subscribePosition(listener: (seconds: number) => void): () => void;
  /** Events the content kinds need (advanced, sleepTimer, remoteRequest, error). */
  subscribeEvents(listener: (event: OutputEvent) => void): () => void;
  /** Reports the server took, with the time each was sent: what it heard from this device. */
  subscribeReports(
    listener: (report: PlaybackReport, sentAt: number) => void,
  ): () => void;
  configure(account: AudioAccount | null): void;
  playEntries(
    kind: AudioKind,
    items: BaseItemDto[],
    options: {
      index: number;
      startSeconds?: number;
      play?: boolean;
      rate?: number;
      /** Music: the modes to start with; repeat defaults to the one in effect. */
      repeat?: RepeatMode;
      shuffled?: boolean;
      /** A press sent it: see `OutputStart.reveal`. */
      reveal?: boolean;
      /** The next book of the queue, started by itself: a press still waiting stays the latest. */
      unasked?: boolean;
    },
  ): Promise<void>;
  /**
   * For a play that first has to ask the server what to play: returns whether
   * that press is still the latest one. A later claim, a stop, a book and
   * another account supersede it; music claims at its own press.
   */
  claimPlay(): () => boolean;
  /** The same for a play that gives way to a claim made since, and makes none itself. */
  watchClaims(): () => boolean;
  play(): Promise<void>;
  pause(): Promise<void>;
  toggle(): Promise<void>;
  seekTo(seconds: number): Promise<void>;
  next(): Promise<void>;
  previous(): Promise<void>;
  jumpToIndex(
    index: number,
    /** `play` starts it whatever the queue did; by default a paused queue stays paused. */
    options?: { startSeconds?: number; play?: boolean },
  ): Promise<void>;
  insertNext(items: BaseItemDto[]): void;
  append(items: BaseItemDto[]): void;
  /** Arms the next track again, as where it plays from changed: whichever it is, or only if it is `itemId`. */
  rearmNext(itemId?: string): void;
  removeAt(index: number): void;
  move(from: number, to: number): void;
  clearUpcoming(): void;
  setRepeat(mode: RepeatMode): void;
  setShuffled(shuffled: boolean): void;
  setRate(rate: number): Promise<void>;
  /** The volume of what plays now (normalization changed mid-track). */
  setVolume(volume: number): Promise<void>;
  setStopAt(seconds: number | null): Promise<void>;
  setSleepTimer(
    timer: { durationMs: number; fadeMs: number } | "endOfTrack" | null,
  ): Promise<void>;
  setRemoteControls(controls: AudioRemoteControls): Promise<void>;
  setNowPlaying(info: NowPlayingInfo): Promise<void>;
  /**
   * Moves the queue to another output: one that plays goes on there at the
   * position, a paused one waits there for a play. `play` starts it whatever
   * it did before (a queue carried to the next TV). `reveal`: a press moved
   * it, see `OutputStart.reveal`.
   */
  setOutput(
    output: AudioOutput,
    options?: { play?: boolean; reveal?: boolean },
  ): Promise<void>;
  stop(): Promise<void>;
}

export interface AudioSessionDeps {
  output: AudioOutput;
  /** `send` gets the api of the account the report belongs to: a stop still goes out with the old one. */
  send: (api: Api, report: PlaybackReport) => Promise<void>;
  /** Keeps the server's socket open in the background; returns its release. */
  retainInBackground?: () => () => void;
  /** Queue entry keys; unique and time based by default. */
  nextKey?: () => string;
  /** The clock a report's send time is read from. */
  now?: () => number;
}

/** What `AUDIO_SESSION_STORAGE_KEY` holds, inside `{ positionSeconds, queue }`. */
interface StoredQueue {
  version: 1;
  userId: string;
  server: string;
  kind: AudioKind;
  entries: SessionEntry[];
  /** The order to come back to, by key, while shuffled. */
  originalKeys: string[] | null;
  index: number;
  repeat: RepeatMode;
  shuffled: boolean;
  rate: number;
}

const FORWARDED_EVENTS = new Set<OutputEvent["type"]>([
  "advanced",
  "sleepTimer",
  "remoteRequest",
  "error",
  "lost",
]);

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const ignore = () => {};

/** The server by its id, by its address only when it is not known. */
const serverOf = (account: AudioAccount) =>
  account.serverId || account.api.basePath;

const sameAccount = (a: AudioAccount, b: AudioAccount) =>
  a.userId === b.userId && serverOf(a) === serverOf(b);

export const createAudioSession = (deps: AudioSessionDeps): AudioSession => {
  const retain = deps.retainInBackground ?? (() => ignore);
  const nextKey = deps.nextKey;

  let output = deps.output;
  let account: AudioAccount | null = null;
  // The account's api, read by its report queue when it sends: a token
  // refreshed for the same account is the one used.
  let reportBinding: { api: Api } | null = null;
  let reportQueue: ReportQueue | null = null;

  let kind: AudioKind | null = null;
  let queue: AudioQueue<BaseItemDto> = createQueue<BaseItemDto>([], {
    nextKey,
  });
  let playbackState: AudioPlaybackState = "idle";
  let playWhenReady = false;
  let loadingKey: string | null = null;
  let durationSeconds = 0;
  /** The speed asked for: the one each new output starts at. */
  let ownRate = 1;
  /**
   * The speed shown, and sent with each start: the one asked, or what a TV
   * plays instead (`rate` event), which goes on on that TV.
   */
  let rate = 1;
  let position = 0;
  let sleep: SleepTimerState = {
    mode: "off",
    remainingMs: null,
  };
  let media: Record<string, SessionMedia> = {};
  // Resolved for the armed next entry, kept apart: with repeat one it is the
  // same key as the current one, and its play session is a new one.
  let armedMedia: Record<string, SessionMedia> = {};

  // The output holds the current entry: a start was asked and nothing since
  // (an end, a stop, a video) took it away.
  let started = false;
  let startGeneration = 0;
  // Its own count: a start also moves the one above on a track change and on a
  // move to the TV, which supersede no press.
  let playClaims = 0;
  let awaitingCurrentKey: string | null = null;
  let pendingStartSeconds = 0;
  // The entry the server was told started, until its stop is sent.
  let liveEntry: SessionEntry | null = null;
  let lastReportedPaused = false;
  let progressTicks = 0;
  let armedNextKey: string | null = null;
  /** Every upcoming key the output was handed, for an output that holds the queue itself. */
  let armedUpcoming = "";
  const failedKeys = new Set<string>();
  // The next track that failed last, until one opens: a second in a row is the
  // network, not the tracks. None is skipped then, and the next one is armed
  // again at the next report, or tried at the end of this one.
  let failedNextKey: string | null = null;
  let retryNext = false;
  // The entry that failed from the phone's own copy and was started again,
  // once, from the server: the copy can be damaged, or go between its arming
  // and its opening (cleared, evicted past the cache's limit, purged by the
  // system).
  let localRetryKey: string | null = null;
  // The entry heard since its start: failing after that, it was cut, not unplayable.
  let heardKey: string | null = null;
  // The entry skipped because it did not open, and its place, until one plays:
  // a second in a row is the network, and the queue goes back to wait there.
  let skipped: { key: string; position: number } | null = null;
  // A book whose next part failed to open stops at the end of this one.
  let stopAfterCurrent = false;
  // The armed next slot held the current entry again (repeat one) and failed
  // to open: at its end the entry starts again, resolved anew.
  let replayAtEnd = false;
  let releaseLease: (() => void) | null = null;
  // What the lock screen was told, and the entry it is about: told before that
  // entry is on the output, or while another output played it.
  let nowPlaying: { key: string | null; info: NowPlayingInfo } | null = null;

  // Restored at launch for this account, before any configure.
  let restoredOwner: { userId: string; server: string } | null = null;
  let storedQueueJson: string | null = null;

  const listeners = new Set<() => void>();
  const positionListeners = new Set<(seconds: number) => void>();
  const eventListeners = new Set<(event: OutputEvent) => void>();
  const reportListeners = new Set<
    (report: PlaybackReport, sentAt: number) => void
  >();
  const reportClock = deps.now ?? Date.now;

  // ------------------------------------------------------------ snapshot

  const buildSnapshot = (): AudioSessionSnapshot => ({
    kind,
    entries: queue.entries,
    originalEntries: queue.original,
    index: queue.index,
    repeat: queue.repeat,
    shuffled: queue.shuffled,
    state: playbackState,
    playWhenReady,
    loadingKey,
    durationSeconds,
    rate,
    sleepTimer: sleep,
    output: output.id,
    live: started,
    features: output.features(),
    media,
  });
  let snapshot = buildSnapshot();

  const notify = () => {
    snapshot = buildSnapshot();
    for (const listener of [...listeners]) listener();
  };
  const notifyPosition = () => {
    for (const listener of [...positionListeners]) listener(position);
  };
  const forward = (event: OutputEvent) => {
    for (const listener of [...eventListeners]) listener(event);
  };

  // ------------------------------------------------------------ storage

  const writeStored = () => {
    if (!storedQueueJson) return;
    const at = Number.isFinite(position) ? position : 0;
    // The queue is serialized when it changes; a position write only wraps it.
    storage.set(
      AUDIO_SESSION_STORAGE_KEY,
      `{"positionSeconds":${at},"queue":${storedQueueJson}}`,
    );
  };

  const clearStored = () => {
    storedQueueJson = null;
    restoredOwner = null;
    storage.remove(AUDIO_SESSION_STORAGE_KEY);
  };

  const persistQueue = () => {
    // Before the sign-in, an edit keeps the owner of the restored session.
    const owner = account
      ? { userId: account.userId, server: serverOf(account) }
      : restoredOwner;
    if (!owner || !kind || queue.entries.length === 0) {
      clearStored();
      return;
    }
    const stored: StoredQueue = {
      version: 1,
      userId: owner.userId,
      server: owner.server,
      kind,
      entries: queue.entries,
      originalKeys: queue.shuffled
        ? queue.original.map((entry) => entry.key)
        : null,
      index: queue.index,
      repeat: queue.repeat,
      shuffled: queue.shuffled,
      rate: ownRate,
    };
    storedQueueJson = JSON.stringify(stored);
    writeStored();
  };

  const restore = () => {
    const raw = storage.getString(AUDIO_SESSION_STORAGE_KEY);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as {
        positionSeconds: number;
        queue: StoredQueue;
      };
      const stored = parsed.queue;
      if (stored?.version !== 1 || !Array.isArray(stored.entries)) {
        throw new Error("Unknown stored audio session");
      }
      if (stored.entries.length === 0) throw new Error("Empty audio session");
      const byKey = new Map(stored.entries.map((entry) => [entry.key, entry]));
      const original =
        stored.shuffled && stored.originalKeys
          ? stored.originalKeys
              .map((key) => byKey.get(key))
              .filter((entry): entry is SessionEntry => !!entry)
          : stored.entries;
      queue = {
        entries: stored.entries,
        original,
        index: Math.min(Math.max(0, stored.index), stored.entries.length - 1),
        repeat: stored.repeat,
        shuffled: stored.shuffled,
      };
      kind = stored.kind;
      ownRate = stored.rate || 1;
      rate = ownRate;
      position = parsed.positionSeconds || 0;
      durationSeconds = ticksToSecondsExact(
        currentEntry(queue)?.item.RunTimeTicks,
      );
      playbackState = "paused";
      restoredOwner = { userId: stored.userId, server: stored.server };
      storedQueueJson = JSON.stringify(stored);
    } catch {
      storage.remove(AUDIO_SESSION_STORAGE_KEY);
    }
  };

  // ------------------------------------------------------------ reports

  const reportsEnabled = () => !!reportQueue && !output.reportsItself;

  const pushReport = (
    reportKind: PlaybackReport["kind"],
    entry: SessionEntry,
    positionSeconds: number,
  ) => {
    if (!reportQueue || !entry.item.Id) return;
    const info = media[entry.key];
    reportQueue.push({
      kind: reportKind,
      key: entry.key,
      itemId: entry.item.Id,
      playSessionId: info?.playSessionId ?? null,
      mediaSourceId: info?.mediaSource?.Id ?? null,
      positionTicks: secondsToTicksExact(positionSeconds),
      isPaused: !playWhenReady,
      playMethod: info?.isTranscoding ? "Transcode" : "DirectPlay",
      ...(kind === "music"
        ? { repeat: queue.repeat, shuffled: queue.shuffled }
        : {}),
    });
  };

  const reportStart = (entry: SessionEntry, positionSeconds: number) => {
    progressTicks = 0;
    lastReportedPaused = !playWhenReady;
    if (!reportsEnabled()) return;
    liveEntry = entry;
    pushReport("start", entry, positionSeconds);
  };

  const reportStop = (positionSeconds: number) => {
    const entry = liveEntry;
    liveEntry = null;
    if (!entry || !reportsEnabled()) return;
    pushReport("stop", entry, positionSeconds);
  };

  const reportProgress = (positionSeconds: number) => {
    lastReportedPaused = !playWhenReady;
    if (!liveEntry || !reportsEnabled()) return;
    pushReport("progress", liveEntry, positionSeconds);
  };

  // ------------------------------------------------------------ playback

  const updateLease = () => {
    if (playWhenReady && !releaseLease) {
      releaseLease = retain();
    } else if (!playWhenReady && releaseLease) {
      releaseLease();
      releaseLease = null;
    }
  };

  const currentKey = () => currentEntry(queue)?.key ?? null;

  /** The output keeps the sleep timer itself (the TV), its end of the entry included. */
  const keepsSleepTimer = () => output.setSleepAtEnd !== undefined;

  /** What the output gets after the current entry: nothing when it must stop at its end. */
  const upcomingList = (): SessionEntry[] => {
    // An output that keeps the timer stops at the end of the entry itself.
    if (
      (sleep.mode === "endOfTrack" && !keepsSleepTimer()) ||
      stopAfterCurrent
    ) {
      return [];
    }
    const limit = output.upcomingLimit ?? AUDIO_UPCOMING_LIMIT;
    return upcomingEntries(queue, limit + failedKeys.size)
      .filter((entry) => !failedKeys.has(entry.key))
      .slice(0, limit);
  };

  /** The next playable index after the current one, round the queue with repeat all. */
  const nextIndex = (): number | null => {
    const { length } = queue.entries;
    for (let step = 1; step < length + 1; step++) {
      const at = queue.index + step;
      if (at >= length && queue.repeat !== "all") return null;
      const index = at % length;
      if (index === queue.index) return null;
      if (!failedKeys.has(queue.entries[index].key)) return index;
    }
    return null;
  };

  const keysOf = (entries: SessionEntry[]) =>
    entries.map((entry) => entry.key).join("\n");

  /**
   * Hands the output what comes next when the first upcoming entry changed;
   * an output that holds the queue itself hears of any change among them.
   */
  const rearm = () => {
    if (!started) return;
    const upcoming = upcomingList();
    const first = upcoming[0]?.key ?? null;
    const all = keysOf(upcoming);
    if (
      first === armedNextKey &&
      (output.upcomingLimit === undefined || all === armedUpcoming)
    ) {
      return;
    }
    armedNextKey = first;
    armedUpcoming = all;
    retryNext = false;
    output
      .setUpcoming(upcoming, queue.entries.slice(0, queue.index))
      .catch(ignore);
  };

  /**
   * The server answers at another address: the next entry was opened at the old
   * one, so it is armed again, and what failed there gets another try.
   */
  const rearmAtNewAddress = () => {
    failedKeys.clear();
    stopAfterCurrent = false;
    replayAtEnd = false;
    armedNextKey = null;
    rearm();
  };

  /** The engine drops its stop point with the entry it was set on; a TV says when its own goes. */
  const dropStopPoint = () => {
    if (sleep.mode === "stopAt" && !keepsSleepTimer()) {
      sleep = { mode: "off", remainingMs: null };
    }
  };

  /** A stop takes the engine's stop point and timer; the end of the track is the session's own. */
  const dropEngineSleep = () => {
    // A TV let go clears the timer it runs, whichever it is.
    if (keepsSleepTimer()) {
      sleep = { mode: "off", remainingMs: null };
      return;
    }
    dropStopPoint();
    if (sleep.mode !== "duration") return;
    sleep = { mode: "off", remainingMs: null };
    // Said apart: with no track, the engine ignores a stop and keeps its timer.
    output.setSleepTimer(null).catch(ignore);
  };

  const startCurrent = async (
    startSeconds: number,
    play: boolean,
    {
      reveal,
      skipLocalCopy,
      skippedBefore = null,
    }: Pick<OutputStart, "reveal" | "skipLocalCopy"> & {
      skippedBefore?: typeof skipped;
    } = {},
  ) => {
    const entry = currentEntry(queue);
    if (!entry) return;
    startGeneration += 1;
    const generation = startGeneration;
    started = true;
    replayAtEnd = false;
    // The same track again, from the server: heard from its copy, it is still one that was cut.
    if (!skipLocalCopy) heardKey = null;
    skipped = skippedBefore;
    failedNextKey = null;
    retryNext = false;
    dropStopPoint();
    awaitingCurrentKey = entry.key;
    pendingStartSeconds = startSeconds;
    playbackState = "loading";
    loadingKey = entry.key;
    playWhenReady = play;
    position = startSeconds;
    // The queue was stored with the position of the entry before.
    writeStored();
    durationSeconds = ticksToSecondsExact(entry.item.RunTimeTicks);
    armedMedia = {};
    updateLease();
    const upcoming = upcomingList();
    armedNextKey = upcoming[0]?.key ?? null;
    armedUpcoming = keysOf(upcoming);
    notify();
    notifyPosition();
    try {
      await output.start({
        kind: kind ?? undefined,
        previous: queue.entries.slice(0, queue.index),
        current: entry,
        upcoming,
        startSeconds,
        nowPlaying: () =>
          nowPlaying?.key === entry.key ? nowPlaying.info : undefined,
        play,
        rate,
        ...(reveal ? { reveal } : {}),
        ...(skipLocalCopy ? { skipLocalCopy } : {}),
      });
    } catch (error) {
      if (generation === startGeneration) {
        onOutputEvent({
          type: "error",
          key: entry.key,
          slot: "current",
          message: messageOf(error),
        });
      }
    }
  };

  /**
   * Takes what plays off the output, with its stop report, and keeps the
   * queue: a play starts it again where it was. Synchronous up to the output's
   * own stop, so an account change can swap the report queue right after.
   */
  const halt = (): Promise<void> => {
    const hadOutput = started;
    reportStop(position);
    started = false;
    startGeneration += 1;
    awaitingCurrentKey = null;
    armedNextKey = null;
    playWhenReady = false;
    updateLease();
    if (playbackState !== "ended") playbackState = "idle";
    loadingKey = null;
    dropEngineSleep();
    writeStored();
    notify();
    if (hadOutput) return output.stop().catch(ignore);
    // A TV another sender took keeps the timer asked for our next queue: it goes too.
    return keepsSleepTimer()
      ? output.setSleepTimer(null).catch(ignore)
      : Promise.resolve();
  };

  const clearQueue = () => {
    queue = createQueue<BaseItemDto>([], { nextKey, repeat: queue.repeat });
    kind = null;
    media = {};
    armedMedia = {};
    failedKeys.clear();
    localRetryKey = null;
    stopAfterCurrent = false;
    position = 0;
    durationSeconds = 0;
    playbackState = "idle";
    // The engine drops its timer on stop; a timer kept here would show, or
    // stop the next queue after its first track.
    sleep = { mode: "off", remainingMs: null };
    clearStored();
  };

  /** The output stopped by itself at the end of what it had. */
  const onEnded = (key: string, positionSeconds: number) => {
    if (!started || key !== currentKey()) return;
    reportStop(positionSeconds);
    // Only while the entry still comes after itself: repeat may be off since,
    // or a sleep asked at its end.
    if (replayAtEnd && upcomingList()[0]?.key === key) {
      void startCurrent(0, true);
      return;
    }
    replayAtEnd = false;
    // The next entry was still opening, so the output had nothing to advance
    // to: it starts now. A TV ends with its queue in hand when its own timer
    // stops it there.
    const nextKey = retryNext ? (upcomingList()[0]?.key ?? null) : armedNextKey;
    if (nextKey !== null && !output.reportsItself) {
      queue = advanceTo(queue, nextKey);
      persistQueue();
      // Two tracks failed already while this one played: no other is tried.
      const skippedBefore = retryNext ? { key: nextKey, position: 0 } : null;
      void startCurrent(0, playWhenReady, { skippedBefore });
      return;
    }
    started = false;
    armedNextKey = null;
    playWhenReady = false;
    updateLease();
    position = positionSeconds;
    const sleptAtEnd = sleep.mode === "endOfTrack";
    if (sleptAtEnd || stopAfterCurrent) {
      // Stopped on purpose after this entry: the next play takes up the
      // entry after it, not this one again.
      if (sleptAtEnd) sleep = { mode: "off", remainingMs: null };
      stopAfterCurrent = false;
      const next = nextIndex();
      if (next !== null) {
        queue = jumpQueueToIndex(queue, next);
        position = 0;
        durationSeconds = ticksToSecondsExact(
          currentEntry(queue)?.item.RunTimeTicks,
        );
        playbackState = "paused";
      } else {
        playbackState = "ended";
      }
      if (sleptAtEnd) {
        forward({ type: "sleepTimer", reason: "elapsed", positionSeconds });
      }
    } else {
      playbackState = "ended";
    }
    persistQueue();
    notify();
    notifyPosition();
  };

  /**
   * After the end the engine starts the track again by itself when the lock
   * screen, the notification or a headset asks for play (the core's rule 2):
   * the session takes that start up with its report. When the queue moved on
   * meanwhile (sleep at the end of the track), its own entry starts instead.
   */
  const takeUpEngineRestart = (
    event: Extract<OutputEvent, { type: "state" }>,
  ) => {
    const entry = currentEntry(queue);
    if (!entry) return;
    // The track that failed, played again from a headset: the engine opened it.
    const isRetry =
      playbackState === "error" &&
      event.key === entry.key &&
      event.cause === "remote";
    if (playbackState !== "ended" && playbackState !== "paused" && !isRetry)
      return;
    // A place picked since the end is where it goes on, not the engine's 0.
    const from = playbackState === "paused" ? position : 0;
    if (event.key !== entry.key || from > 0) {
      // Silenced first: the engine's track would be heard until the load.
      output.pause().catch(ignore);
      void startCurrent(from, true);
      return;
    }
    started = true;
    playbackState = event.state;
    playWhenReady = true;
    position = event.positionSeconds;
    if (event.durationSeconds > 0) durationSeconds = event.durationSeconds;
    loadingKey = event.state === "loading" ? event.key : null;
    updateLease();
    reportStart(entry, position);
    // Entries added while it sat ended were not armed.
    rearm();
    notify();
    notifyPosition();
  };

  const onAdvanced = (event: Extract<OutputEvent, { type: "advanced" }>) => {
    const followed =
      event.jumped && queue.entries.some(({ key }) => key === event.toKey);
    // The queue ended, and the device goes on in it by itself: the session with it.
    if (!started && !followed) return;
    if (started) reportStop(event.fromPositionSeconds);
    started = true;
    dropStopPoint();
    const expected = armedNextKey;
    armedNextKey = null;
    replayAtEnd = false;
    heardKey = null;
    position = 0;
    if (event.toKey === expected || followed) {
      queue = advanceTo(queue, event.toKey);
      const entry = currentEntry(queue);
      const armed = armedMedia[event.toKey];
      if (armed) media = { ...media, [event.toKey]: armed };
      armedMedia = {};
      if (entry) {
        durationSeconds = ticksToSecondsExact(entry.item.RunTimeTicks);
        reportStart(entry, 0);
      }
      rearm();
    } else {
      // The output moved to an entry that is no longer next (removed or moved
      // just before): the right one goes on at once.
      const [next] = upcomingList();
      if (next) {
        queue = advanceTo(queue, next.key);
        void startCurrent(0, playWhenReady);
      } else {
        void halt();
      }
    }
    persistQueue();
    notify();
    notifyPosition();
  };

  const handleError = ({
    key,
    slot,
    message,
  }: Extract<OutputEvent, { type: "error" }>) => {
    if (!started) return;
    const current = currentKey();
    if (slot === "current") {
      // A late error of an entry no longer current is not this one's.
      if (key !== null && key !== current) return;
      reportStop(position);
      // A video holds the engine: every track would be refused, from any source.
      const refused = message === AUDIO_ENGINE_BUSY;
      if (
        current &&
        !refused &&
        current !== localRetryKey &&
        media[current]?.url.startsWith("file://")
      ) {
        localRetryKey = current;
        void startCurrent(position, playWhenReady, {
          skipLocalCopy: true,
          skippedBefore: skipped,
        });
        return;
      }
      // Cut while it played, the engine could not open it again: the server is
      // gone, and the tracks after it would fail too. The queue waits there.
      const wasCut = current === heardKey && !output.reportsItself;
      const back = output.reportsItself
        ? -1
        : queue.entries.findIndex((entry) => entry.key === skipped?.key);
      if (kind === "music" && current && !wasCut && !refused) {
        if (skipped && back >= 0) {
          queue = jumpQueueToIndex(queue, back);
          position = skipped.position;
          durationSeconds = ticksToSecondsExact(
            currentEntry(queue)?.item.RunTimeTicks,
          );
          persistQueue();
          notifyPosition();
        } else {
          failedKeys.add(current);
          const next = nextIndex();
          if (next !== null) {
            const skippedBefore = { key: current, position };
            queue = jumpQueueToIndex(queue, next);
            persistQueue();
            void startCurrent(0, playWhenReady, { skippedBefore });
            return;
          }
        }
      }
      started = false;
      playWhenReady = false;
      updateLease();
      playbackState = "error";
      loadingKey = null;
      if (
        (awaitingCurrentKey !== null || currentKey() !== current) &&
        !output.reportsItself
      ) {
        // It never opened: the engine still plays the entry before it, which
        // no pause or stop of the session would reach any more. Nor is what it
        // holds the entry the queue went back to.
        awaitingCurrentKey = null;
        dropEngineSleep();
        output.stop().catch(ignore);
      }
      notify();
      return;
    }
    if (key === null || key !== armedNextKey) return;
    if (key === current) {
      // Repeat one: the entry playing goes on; it starts again at its end.
      replayAtEnd = true;
      armedNextKey = null;
    } else if (kind === "music") {
      // The track after it plays instead: the one that failed is skipped.
      failedKeys.add(key);
      const isCut = failedNextKey !== null || upcomingList().length === 0;
      if (isCut && !output.reportsItself) {
        failedKeys.delete(key);
        if (failedNextKey) failedKeys.delete(failedNextKey);
        failedNextKey = null;
        armedNextKey = null;
        retryNext = true;
      } else {
        failedNextKey = key;
        rearm();
      }
    } else {
      stopAfterCurrent = true;
      armedNextKey = null;
      output.setUpcoming([]).catch(ignore);
    }
    notify();
  };

  const onOutputEvent = (event: OutputEvent) => {
    switch (event.type) {
      case "resolved": {
        const info: SessionMedia = {
          playSessionId: event.playSessionId,
          mediaSource: event.mediaSource,
          isTranscoding: event.isTranscoding,
          url: event.url,
        };
        if (event.key === awaitingCurrentKey) {
          awaitingCurrentKey = null;
          media = { ...media, [event.key]: info };
          const entry = currentEntry(queue);
          if (entry?.key === event.key) {
            reportStart(entry, pendingStartSeconds);
          }
          notify();
        } else {
          armedMedia = { ...armedMedia, [event.key]: info };
          failedNextKey = null;
        }
        break;
      }
      case "state": {
        if (!started) {
          if (event.playWhenReady) takeUpEngineRestart(event);
          break;
        }
        if (event.key !== null && event.key !== currentKey()) break;
        // The end is its own event, said once.
        if (event.state === "ended") break;
        playbackState = event.state;
        // The engine stopped, nobody paused: its error state drops the play
        // asked, and the error right behind it decides. A music skip keeps it.
        if (event.state !== "error") playWhenReady = event.playWhenReady;
        if (event.state === "playing") {
          heardKey = event.key;
          skipped = null;
          if (event.key === localRetryKey) localRetryKey = null;
        }
        position = event.positionSeconds;
        if (event.durationSeconds > 0) durationSeconds = event.durationSeconds;
        loadingKey = event.state === "loading" ? event.key : null;
        updateLease();
        // A pause or a play is reported once, at the position of the event;
        // loading and buffering with play asked are no pause.
        const paused = !event.playWhenReady;
        if (
          event.state !== "idle" &&
          event.state !== "error" &&
          awaitingCurrentKey === null &&
          paused !== lastReportedPaused
        ) {
          reportProgress(position);
        }
        if (paused) writeStored();
        notify();
        notifyPosition();
        break;
      }
      case "progress": {
        if (!started || event.key !== currentKey()) break;
        position = event.positionSeconds;
        if (event.durationSeconds > 0) durationSeconds = event.durationSeconds;
        progressTicks += 1;
        if (progressTicks >= AUDIO_REPORT_INTERVAL_SECONDS) {
          progressTicks = 0;
          reportProgress(position);
          writeStored();
          if (retryNext) rearm();
        }
        notifyPosition();
        break;
      }
      case "seeked": {
        if (!started || event.key !== currentKey()) break;
        position = event.positionSeconds;
        reportProgress(position);
        writeStored();
        notifyPosition();
        break;
      }
      case "advanced":
        onAdvanced(event);
        break;
      case "ended":
        onEnded(event.key, event.positionSeconds);
        break;
      case "sleepTimer":
        sleep = { mode: "off", remainingMs: null };
        notify();
        break;
      case "sleepTimerState":
        sleep = event.timer;
        notify();
        break;
      case "error":
        handleError(event);
        break;
      case "lost":
        if (!started) break;
        // The TV may have moved on (between two tracks): the queue goes on from where it was.
        if (event.key !== null && event.key !== currentKey()) {
          queue = advanceTo(queue, event.key);
          durationSeconds = ticksToSecondsExact(
            currentEntry(queue)?.item.RunTimeTicks,
          );
          persistQueue();
        }
        started = false;
        // What that TV played at stays with it: the next start goes at the speed asked.
        rate = ownRate;
        armedNextKey = null;
        awaitingCurrentKey = null;
        loadingKey = null;
        liveEntry = null;
        playWhenReady = false;
        updateLease();
        position = event.positionSeconds;
        playbackState = "idle";
        writeStored();
        notify();
        notifyPosition();
        break;
      case "queue":
        // The TV owns the queue it plays: the session shows it as it is, as
        // long as it plays the entry the session plays.
        if (started && event.entries[event.index]?.key === currentKey()) {
          // The TV holds a window of a long queue: the rest stays the session's.
          edit(replaceHeld(queue, event.replaced, event.entries, event.index));
        }
        break;
      case "features":
        notify();
        break;
      case "rate":
        // The speed asked stays, for the next output.
        if (!started || event.rate === rate) break;
        rate = event.rate;
        notify();
        break;
      case "remoteRequest":
        break;
    }
    if (FORWARDED_EVENTS.has(event.type)) forward(event);
  };

  let unsubscribeOutput = output.subscribe(onOutputEvent);

  /** Undoes on the output what a sleep mode left there; `sleep` already holds the new mode. */
  const leaveSleepMode = async (was: SleepMode) => {
    // An output that keeps the timer replaces it with the next one: only off clears it.
    if (keepsSleepTimer()) {
      if (sleep.mode === "off") await output.setSleepTimer(null);
      return;
    }
    if (was === "duration") await output.setSleepTimer(null);
    else if (was === "stopAt") await output.setStopAt(null);
    else if (was === "endOfTrack") rearm();
  };

  /** Applies a queue edit; the output hears of it only if what plays or what comes next changed. */
  const edit = (next: AudioQueue<BaseItemDto>) => {
    if (next === queue) return;
    const before = currentKey();
    queue = next;
    const now = currentKey();
    if (started && before !== now) {
      if (now === null) {
        void halt();
      } else {
        // The entry that played was removed: the one now current starts.
        reportStop(position);
        void startCurrent(0, playWhenReady);
      }
    } else {
      if (before !== now) {
        // Nothing on the output: the entry now current waits at its start.
        const entry = currentEntry(queue);
        position = 0;
        durationSeconds = ticksToSecondsExact(entry?.item.RunTimeTicks);
        notifyPosition();
      }
      rearm();
    }
    persistQueue();
    notify();
  };

  // ------------------------------------------------------------ launch

  restore();
  snapshot = buildSnapshot();

  // One mpv at a time, and no music under a video (#1727).
  onVideoSessionOpened(() => {
    // A TV plays on its own: the phone's video does not stop it.
    if (started && !output.reportsItself) void halt();
  });

  // ------------------------------------------------------------ the session

  const watchClaims = () => {
    const claim = playClaims;
    return () => claim === playClaims;
  };
  const claimPlay = () => {
    playClaims += 1;
    return watchClaims();
  };

  const session: AudioSession = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getPosition: () => position,
    subscribePosition(listener) {
      positionListeners.add(listener);
      return () => {
        positionListeners.delete(listener);
      };
    },
    subscribeEvents(listener) {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    },

    subscribeReports(listener) {
      reportListeners.add(listener);
      return () => {
        reportListeners.delete(listener);
      };
    },

    configure(next) {
      // Still signed out (credentials not loaded yet): nothing plays, and a
      // session restored for an account waits for its sign-in.
      if (!next && !account) return;
      if (next && account && sameAccount(account, next)) {
        const moved = account.api.basePath !== next.api.basePath;
        account = next;
        if (reportBinding) reportBinding.api = next.api;
        if (moved) rearmAtNewAddress();
        return;
      }
      claimPlay();
      const restoredForNext =
        !account &&
        next &&
        restoredOwner?.userId === next.userId &&
        restoredOwner.server === serverOf(next);
      if (!restoredForNext && (account || restoredOwner)) {
        // Another account or server, or none: what plays ends with its own
        // account's report, and nothing of it is kept for the next one.
        void halt();
        clearQueue();
      }
      restoredOwner = null;
      account = next;
      reportBinding = next ? { api: next.api } : null;
      const binding = reportBinding;
      reportQueue = binding
        ? createReportQueue(async (report) => {
            const sentAt = reportClock();
            await deps.send(binding.api, report);
            for (const listener of [...reportListeners]) {
              listener(report, sentAt);
            }
          })
        : null;
      notify();
    },

    async playEntries(nextKind, items, options) {
      // Music claimed at its press: here, it would drop a press made since.
      if (nextKind === "book" && !options.unasked) claimPlay();
      if (started) reportStop(position);
      const keepRepeat = nextKind === "music" && kind === "music";
      // A timer set for a book is not for the music after it, nor the reverse.
      if (kind !== nextKind && sleep.mode !== "off") {
        const isOutputs = keepsSleepTimer() || sleep.mode === "duration";
        sleep = { mode: "off", remainingMs: null };
        if (isOutputs) output.setSleepTimer(null).catch(ignore);
      }
      kind = nextKind;
      failedKeys.clear();
      localRetryKey = null;
      stopAfterCurrent = false;
      media = {};
      armedMedia = {};
      queue = createQueue(items, {
        index: options.index,
        repeat: options.repeat ?? (keepRepeat ? queue.repeat : "off"),
        nextKey,
      });
      // Shuffled before the start, so the output gets the shuffled order and no mode report follows the start.
      if (options.shuffled) queue = setQueueShuffled(queue, true);
      ownRate = options.rate ?? 1;
      rate = ownRate;
      persistQueue();
      await startCurrent(options.startSeconds ?? 0, options.play ?? true, {
        reveal: options.reveal,
      });
    },

    claimPlay,
    watchClaims,

    async play() {
      if (!currentEntry(queue)) return;
      if (!started || playbackState === "ended" || playbackState === "error") {
        // After the end, play starts the track again from 0 (D-M9), and so
        // does a queue restored at its end.
        const entry = currentEntry(queue);
        const length =
          durationSeconds > 0
            ? durationSeconds
            : ticksToSecondsExact(entry?.item.RunTimeTicks);
        const atEnd =
          length > 0 && position >= length - AUDIO_RESTART_NEAR_END_SECONDS;
        const from = playbackState === "ended" || atEnd ? 0 : position;
        // Asked again after a failure: every entry skipped gets another try.
        if (playbackState === "error") failedKeys.clear();
        // Its copy failed and nothing was heard since: only the server is left to ask.
        const skipLocalCopy = currentKey() === localRetryKey;
        await startCurrent(from, true, { skipLocalCopy });
        return;
      }
      playWhenReady = true;
      updateLease();
      // Reported at once: the server showed a resumed book paused until the
      // next heartbeat. The state that follows does not report it again.
      if (lastReportedPaused) reportProgress(position);
      notify();
      const generation = startGeneration;
      try {
        await output.play();
      } catch (error) {
        // Refused (the engine is gone): the session stays paused, and the
        // server hears it, as Play is there to tap again. A track started
        // meanwhile is not this play's: it plays on.
        if (generation === startGeneration && playWhenReady) {
          playWhenReady = false;
          updateLease();
          if (!lastReportedPaused) reportProgress(position);
          notify();
        }
        throw error;
      }
    },

    async pause() {
      playWhenReady = false;
      updateLease();
      notify();
      if (!started) return;
      await output.pause();
    },

    async toggle() {
      if (isPlayingOf(snapshot)) await session.pause();
      else await session.play();
    },

    async seekTo(seconds) {
      position = seconds;
      notifyPosition();
      if (!started) {
        // Picked after the end: the next play starts there, not over.
        if (playbackState === "ended") {
          playbackState = "paused";
          notify();
        }
        writeStored();
        return;
      }
      // Still resolving: it starts there, and its start report says so.
      if (awaitingCurrentKey !== null) pendingStartSeconds = seconds;
      // The report follows the output's seeked event, at the position reached.
      await output.seekTo(seconds);
    },

    async next() {
      const index = nextIndex();
      if (index !== null) await session.jumpToIndex(index);
    },

    async previous() {
      const index = previousIndex(queue);
      if (index !== null && position <= PREVIOUS_RESTARTS_TRACK_AFTER_SECONDS)
        await session.jumpToIndex(index);
      // The queue is finished: a seek alone would play nothing.
      else if (playbackState === "ended") await startCurrent(0, true);
      else await session.seekTo(0);
    },

    async jumpToIndex(index, options = {}) {
      if (index < 0 || index >= queue.entries.length) return;
      reportStop(position);
      queue = jumpQueueToIndex(queue, index);
      failedKeys.delete(queue.entries[index].key);
      persistQueue();
      await startCurrent(
        options.startSeconds ?? 0,
        options.play ?? (playWhenReady || !started),
      );
    },

    insertNext(items) {
      // Only music has a queue to add to: songs added to an emptied one are music.
      kind ??= "music";
      edit(insertNextInQueue(queue, items, nextKey));
    },
    append(items) {
      kind ??= "music";
      edit(appendToQueue(queue, items, nextKey));
    },
    rearmNext(itemId) {
      const next = queue.entries.find((entry) => entry.key === armedNextKey);
      // A TV plays its own stream: emptied, its queue would lose what follows.
      if (!started || output.reportsItself || !next) return;
      if (itemId !== undefined && next.item.Id !== itemId) return;
      // Off the output first, or the engine goes on fetching the stream.
      output.setUpcoming([]).catch(ignore);
      armedNextKey = null;
      rearm();
    },
    removeAt(index) {
      edit(removeFromQueue(queue, index));
    },
    move(from, to) {
      edit(moveInQueue(queue, from, to));
    },
    clearUpcoming() {
      edit(clearQueueUpcoming(queue));
    },
    setRepeat(mode) {
      edit(setQueueRepeat(queue, mode));
      // A remote control shows the modes the reports told the server.
      if (started) reportProgress(position);
    },
    setShuffled(shuffled) {
      // An output that holds the queue in its own order and cannot edit it (a
      // TV whose receiver does not announce the edits) keeps it.
      if (!output.features().queueEdit) return;
      edit(setQueueShuffled(queue, shuffled));
      if (started) reportProgress(position);
    },

    async setRate(next) {
      ownRate = next;
      rate = next;
      persistQueue();
      notify();
      if (started) await output.setRate(next);
    },

    async setVolume(volume) {
      if (!started) return;
      // The next track was armed with the old volume: armed again, it resolves with the new one.
      // Off the phone first, or the engine could advance to it meanwhile; emptied, a TV's queue would lose what follows.
      if (!output.reportsItself) output.setUpcoming([]).catch(ignore);
      const changing = output.setVolume(volume);
      armedNextKey = null;
      rearm();
      await changing;
    },

    async setStopAt(seconds) {
      const was = sleep.mode;
      if (seconds === null) {
        if (was === "stopAt") sleep = { mode: "off", remainingMs: null };
        notify();
        await output.setStopAt(null);
        return;
      }
      sleep = { mode: "stopAt", remainingMs: null };
      notify();
      if (was !== "stopAt") await leaveSleepMode(was);
      await output.setStopAt(seconds);
    },

    async setSleepTimer(timer) {
      const was = sleep.mode;
      if (timer === "endOfTrack") {
        sleep = { mode: "endOfTrack", remainingMs: null };
      } else if (timer === null) {
        sleep = { mode: "off", remainingMs: null };
      } else {
        sleep = { mode: "duration", remainingMs: timer.durationMs };
      }
      notify();
      if (was !== sleep.mode) await leaveSleepMode(was);
      if (timer === "endOfTrack") {
        if (output.setSleepAtEnd) {
          await output.setSleepAtEnd();
        } else if (started) {
          // The next slot is emptied, so the output ends instead of advancing.
          armedNextKey = null;
          await output.setUpcoming([]);
        }
      } else if (timer !== null) {
        await output.setSleepTimer(timer);
      }
    },

    setRemoteControls: (controls) => output.setRemoteControls(controls),
    setNowPlaying(info) {
      nowPlaying = { key: currentKey(), info };
      return output.setNowPlaying(info);
    },

    async setOutput(next, options) {
      if (next === output) return;
      const wasStarted = started || options?.play === true;
      const from = position;
      const play = options?.play ?? playWhenReady;
      // A TV that reports itself takes the server session over.
      if (next.reportsItself) reportStop(position);
      unsubscribeOutput();
      const previous = output;
      output = next;
      unsubscribeOutput = next.subscribe(onOutputEvent);
      // Each output keeps its own timer, which stays behind with it: shown
      // on the new one, it would never fire, or start over at its full time.
      if (sleep.mode !== "off") {
        sleep = { mode: "off", remainingMs: null };
      }
      // What the last output played at is its own: the next one plays the speed asked.
      rate = ownRate;
      started = false;
      startGeneration += 1;
      armedNextKey = null;
      awaitingCurrentKey = null;
      notify();
      await previous.stop().catch(ignore);
      // A paused queue waits on the new output for a play: a TV would start what it loads.
      if (wasStarted && play)
        await startCurrent(from, true, { reveal: options?.reveal });
      else if (wasStarted) {
        playWhenReady = false;
        updateLease();
        loadingKey = null;
        if (playbackState !== "ended") playbackState = "paused";
        position = from;
        writeStored();
        notify();
      }
    },

    async stop() {
      claimPlay();
      const stopping = halt();
      clearQueue();
      notify();
      await stopping;
    },
  };
  return session;
};

// ------------------------------------------------------------ the app's one instance

// Required on first use: AudioStorage loads the native downloader, which a
// spec of the session has no reason to stand up.
const audioStorage = () =>
  require("@/providers/AudioStorage") as typeof import("@/providers/AudioStorage");

/** The setting is about songs: a book always plays from its copy. */
export const prefersLocalCopies = (kind: AudioKind | null) =>
  kind === "book" ||
  store.get(effectiveSettingsAtom).preferLocalAudio !== false;

/** The phone's own copy of a track, unless the user prefers the stream (`preferLocalAudio` off). */
export const localCopyOf = (
  itemId: string | undefined,
  kind: AudioKind | null,
): string | null =>
  prefersLocalCopies(kind) ? audioStorage().getLocalPath(itemId) : null;

let appAccount: AudioAccount | null = null;
let appSession: AudioSession | null = null;

const musicVolume = (item: BaseItemDto) =>
  getNormalizationVolume(
    toTrackNormalizationGains(item),
    store.get(effectiveSettingsAtom).musicNormalizationMode ??
      DEFAULT_MUSIC_NORMALIZATION_MODE,
  );

const appOutput = createPhoneOutput({
  resolve: async (entry, { skipLocalCopy, slot }) => {
    // The next track streamed beside its look-ahead copy is fetched twice. The
    // one to play now does not wait.
    const kind = appSession?.getSnapshot().kind ?? null;
    if (slot === "next" && entry.item.Id && prefersLocalCopies(kind))
      await audioStorage().whenDownloaded(entry.item.Id);
    const account = appAccount;
    if (!account) throw new Error("No account to play from");
    return resolveTrackSource(entry, {
      api: account.api,
      userId: account.userId,
      profile: generateAudioProfile(),
      localPath: (itemId) => (skipLocalCopy ? null : localCopyOf(itemId, kind)),
      // Normalization is for music; a book plays at its own level.
      volumeFor: (item) => (kind === "music" ? musicVolume(item) : 1),
    });
  },
});

const castRevealed = new Set<() => void>();

/** The TV took a queue a press sent it: the music player opens on it (#2531). */
export const onCastRevealed = (listener: () => void): (() => void) => {
  castRevealed.add(listener);
  return () => {
    castRevealed.delete(listener);
  };
};

/**
 * What the TV answered, for the user: said with the app in front, as Android
 * drops an alert asked for behind it, and only if it still `applies` by then.
 */
const alertInFront = (
  title: string,
  message: string,
  applies: () => boolean,
) => {
  if (AppState.currentState === "active") {
    Alert.alert(title, message);
    return;
  }
  const stopWaiting = onAppForeground(() => {
    stopWaiting();
    if (applies()) Alert.alert(title, message);
  });
};

const entryNow = () => {
  const snapshot = appSession?.getSnapshot();
  return snapshot?.entries[snapshot.index]?.key;
};

const connectedTv = () => {
  const { state, target } = remoteTarget();
  return state === "connected" ? target?.id : undefined;
};

const alertNotStarted = (message: string) => {
  const entry = entryNow();
  alertInFront(i18next.t("player.client_error"), message, () => {
    const snapshot = appSession?.getSnapshot();
    return !snapshot?.live && entryNow() === entry;
  });
};

const reveal = () => {
  for (const listener of castRevealed) listener();
};

const appCastOutput = createCastOutput({
  session: () =>
    appAccount
      ? {
          api: appAccount.api,
          userId: appAccount.userId,
          serverId: appAccount.serverId,
        }
      : null,
  onNotStarted: (outcome) => {
    const message = castNotStartedMessage(i18next.t, outcome);
    if (message) alertNotStarted(message);
  },
  onRevealed: reveal,
  onBookKept: () => {
    const { title, message } = castBookKeptMessage(i18next.t);
    const entry = entryNow();
    const tv = connectedTv();
    alertInFront(
      title,
      message,
      () => entryNow() === entry && connectedTv() === tv,
    );
  },
});

const appPlayOnOutput = createPlayOnOutput({
  controller: playOn,
  onNotStarted: (result) => {
    const message = playOnNotStartedMessage(
      i18next.t,
      result,
      remoteTarget().target?.name ?? "",
    );
    if (message) alertNotStarted(message);
  },
  onRevealed: reveal,
});

/** The app's outputs: the phone, the TV a Cast session holds, and the Jellyfin client controlled through the server. */
export const audioOutputs = {
  phone: appOutput,
  cast: appCastOutput,
  playon: appPlayOnOutput,
};

appSession = createAudioSession({
  output: appOutput,
  send: sendPlaybackReport,
  retainInBackground: retainSocketInBackground,
});

/** The app's one audio session, on the phone output. Not wired to any screen yet. */
export const audioSession: AudioSession = {
  ...appSession,
  configure(account) {
    appAccount = account;
    appSession?.configure(account);
  },
};
