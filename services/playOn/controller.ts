import {
  GeneralCommandType,
  PlaystateCommand,
  type RepeatMode,
  type SessionInfoDto,
} from "@jellyfin/sdk/lib/generated-client/models";
import {
  PLAY_ON_BEAT_MAX_MS,
  PLAY_ON_ECHO_WAIT_MS,
  PLAY_ON_GONE_MS,
  PLAY_ON_LIST_INTERVAL_MS,
  PLAY_ON_LOAD_TIMEOUT_MS,
  PLAY_ON_MAX_QUEUE_ITEMS,
  PLAY_ON_SEEK_HOLD_MS,
  PLAY_ON_SOCKET_QUIET_MS,
  PLAY_ON_STATE_INTERVAL_MS,
  PLAY_ON_UNREAD_MS,
} from "@/constants/PlayOn";
import type {
  PlayOnAction,
  PlayOnActionPayload,
  PlayOnDevice,
  PlayOnPlaybackRecord,
  ReceiverPlayRequest,
  RemoteLoadResult,
  RemoteTargetState,
} from "@/modules/mpv-player/src/cast/Cast.types";
import { placeInQueue } from "@/utils/audio/placeInQueue";
import {
  secondsToTicksExact,
  ticksToSecondsExact,
} from "@/utils/audiobooks/books";
import { queueWindow } from "@/utils/cast/jellyfinReceiver";
import { describeErrorForLog } from "@/utils/describeErrorForLog";
import { writeErrorLog } from "@/utils/log";
import type { PlayOnAccount, PlayOnServer } from "./server";
import {
  deviceHangs,
  type FollowedDevice,
  followDevice,
  hasTracksAsked,
  isNearAsked,
  NOT_FOLLOWED,
  type PlayedItem,
  phaseOfDevice,
  playOnDevices,
  playOnIdOf,
  recordOfDevice,
  sessionOfDevice,
} from "./session";

/**
 * Controls another Jellyfin client through the server's sessions API: the one place that talks to `/Sessions` for it.
 * Native shows what is published here and hands each press back. Work runs only while the output sheet looks for devices
 * or while one is the target.
 */

/** The app's socket, while it is open. */
export interface PlayOnSocket {
  send(messageType: string, data: string): void;
  subscribe(messageType: string, handler: (data: unknown) => void): () => void;
}

export interface PlayOnControllerDeps {
  createServer: (account: PlayOnAccount) => PlayOnServer;
  /** The native side, as the Cast module's functions name it. */
  native: {
    setDevices(devices: PlayOnDevice[]): Promise<void>;
    publish(record: PlayOnPlaybackRecord): Promise<void>;
    answerLoad(requestId: string, result: RemoteLoadResult): Promise<void>;
    endSession(deviceId: string, error: string | null): Promise<void>;
    connect(deviceId: string): Promise<boolean>;
    /** The target now, which can be ahead of the event being heard. */
    target(): RemoteTargetState;
  };
  /** The image of what the device plays, for the mini player. */
  imageUrl: (account: PlayOnAccount, item: PlayedItem["item"]) => string | null;
  /** The app's language, which orders the list. */
  language: () => string | undefined;
}

/** What the target plays, with the item and the session as the server describes them. */
export interface PlayOnState {
  record: PlayOnPlaybackRecord;
  played: PlayedItem | null;
  session: SessionInfoDto;
}

/** Why native is told that a session is over. */
export const PLAY_ON_DEVICE_GONE =
  "The device is no longer connected to the server";

/** A value asked of the device and shown until it confirms it, or PLAY_ON_ECHO_WAIT_MS pass. */
interface Asked<T> {
  value: T;
  at: number;
}

interface PendingLoad {
  request: ReceiverPlayRequest;
  startIndex: number;
  since: number;
  /** When the server took it: what the device shows from then on is its answer. */
  sentAt: number | null;
  /** The item the device played as it was asked, until it gave it up. */
  before: string | null;
  settle: (result: RemoteLoadResult) => void;
}

/** By the server's id: its address changes between home and away. */
const sameAccount = (a: PlayOnAccount, b: PlayOnAccount | null) =>
  a.userId === b?.userId &&
  (a.serverId ?? a.api.basePath) === (b.serverId ?? b.api.basePath);

/** What is asked with no answer to wait for. */
export type PlayOnPress = Exclude<PlayOnAction, { type: "discover" | "load" }>;

const percentOf = (level: number) => Math.round(level * 100);

export const createPlayOnController = (deps: PlayOnControllerDeps) => {
  const listeners = new Set<(state: PlayOnState | null) => void>();
  const refusedListeners = new Set<(deviceId: string) => void>();

  /** The time this phone watched, which every wait here is measured on, up to the last beat. */
  let watched = 0;
  let beatAt = Date.now();
  const sinceBeat = () => Math.max(0, Date.now() - beatAt);
  const now = () => watched + Math.min(sinceBeat(), PLAY_ON_BEAT_MAX_MS);

  let account: PlayOnAccount | null = null;
  let server: PlayOnServer | null = null;
  let socket: PlayOnSocket | null = null;
  let stopFrames: (() => void) | null = null;
  let discovering = false;
  /** The device controlled, by its `playon:` id. */
  let target: string | null = null;
  /** The device connected to open its remote only: what plays on this phone stays here. */
  let onlyControlled: string | null = null;

  // What the server said.
  let sessions: SessionInfoDto[] = [];
  /** The session each device had when the server last named it. */
  const sessionIds = new Map<string, string>();
  /** The list native has, null when it may have another one. */
  let listedDevices: string | null = null;
  let followed: FollowedDevice = NOT_FOLLOWED;
  let reading: Promise<boolean> | null = null;
  let lastFrameAt = Number.NEGATIVE_INFINITY;
  let lastReadAt = Number.NEGATIVE_INFINITY;
  /** Since when reads fail with no frame either. */
  let unreadSince: number | null = null;
  let beat: ReturnType<typeof setInterval> | null = null;

  // What this phone asked.
  let load: PendingLoad | null = null;
  /**
   * The items it sent, and which the device plays; not begun while something comes first, an intro say. One object from
   * a load to the next, changed in place: whoever adds to it knows by that whether it is still the same queue.
   */
  let queue: { itemIds: string[]; index: number; begun: boolean } | null = null;
  let paused: Asked<boolean> | null = null;
  let volume: Asked<number> | null = null;
  let muted: Asked<boolean> | null = null;
  let sought: Asked<number> | null = null;
  let stopAskedAt: number | null = null;
  /** Each device's volume command that waits to go: a drag leaves one with its last level, not one per step. */
  const volumesToSend = new Map<string, { level: number }>();
  let commands: Promise<unknown> = Promise.resolve();
  let sentAt = Number.NEGATIVE_INFINITY;
  let current: PlayOnState | null = null;

  // ------------------------------------------------------------ what is shown

  const phaseNow = () =>
    phaseOfDevice(followed, now(), {
      stopAsked: stopAskedAt !== null,
      isLast: queue !== null && queue.index === queue.itemIds.length - 1,
    });

  const buildRecord = (deviceId: string, at: number): PlayOnPlaybackRecord => {
    const device = recordOfDevice(followed);
    const { played } = followed;
    const phase = phaseNow();
    const loading = load?.request.items[load.startIndex];
    const ours = queue?.begun ? queue : null;
    return {
      deviceId,
      ...device,
      phase: load
        ? "loading"
        : phase === "playing" && paused?.value === true
          ? "paused"
          : phase === "paused" && paused?.value === false
            ? "playing"
            : phase,
      reconnecting:
        followed.missingSince !== null ||
        deviceHangs(followed, at) ||
        (unreadSince !== null && at - unreadSince >= PLAY_ON_UNREAD_MS),
      stopRequested: !load && (stopAskedAt !== null || phase === "stopped"),
      imageUrl:
        account && played && !load ? deps.imageUrl(account, played.item) : null,
      queueItemIds: load
        ? load.request.items.map(({ id }) => id)
        : (ours?.itemIds ?? []),
      playingIndex: load ? load.startIndex : (ours?.index ?? -1),
      positionSec: sought?.value ?? device.positionSec,
      volume: volume?.value ?? device.volume,
      muted: muted?.value ?? device.muted,
      ...(loading
        ? {
            itemId: loading.id,
            title: loading.name ?? null,
            playMethod: null,
            positionSec: ticksToSecondsExact(load?.request.startPositionTicks),
            durationSec: 0,
            audioIndex: load?.request.audioStreamIndex ?? -1,
            subtitleIndex: load?.request.subtitleStreamIndex ?? -1,
          }
        : {}),
    };
  };

  const show = (next: PlayOnState | null) => {
    current = next;
    for (const listener of [...listeners]) listener(next);
  };

  /** `answered`: the server just said it, and native gets it even unchanged, as its engine can be a new one. */
  const publish = (answered = false) => {
    // Before its first answer nothing is known of the device, which is not that it plays nothing.
    const { session, played } = followed;
    if (!target || !session) return;
    const record = buildRecord(target, now());
    const changed = JSON.stringify(record) !== JSON.stringify(current?.record);
    const next = { record, played, session };
    if (changed) show(next);
    else current = next;
    if (changed || answered) void deps.native.publish(record);
  };

  // ------------------------------------------------------------ what the server says

  const settleLoad = (result: RemoteLoadResult) => {
    const settled = load;
    load = null;
    settled?.settle(result);
  };

  /** Lets go of what the device confirmed, or did not take in time. */
  const settleAsked = (at: number) => {
    const state = followed.session?.PlayState;
    const late = (asked: Asked<unknown>) =>
      at - asked.at >= PLAY_ON_ECHO_WAIT_MS;
    if (paused && (paused.value === !!state?.IsPaused || late(paused)))
      paused = null;
    if (
      volume &&
      (percentOf(volume.value) === state?.VolumeLevel || late(volume))
    )
      volume = null;
    if (muted && (muted.value === !!state?.IsMuted || late(muted)))
      muted = null;
    if (sought && at - sought.at >= PLAY_ON_SEEK_HOLD_MS) sought = null;
    if (
      stopAskedAt !== null &&
      followed.leftAt === null &&
      at - stopAskedAt >= PLAY_ON_ECHO_WAIT_MS
    )
      stopAskedAt = null;
  };

  /** The device took the play: the list sent is its queue from now on. */
  const loaded = ({ request, startIndex }: PendingLoad) => {
    const itemIds = request.items.map(({ id }) => id);
    queue = { itemIds, index: startIndex, begun: false };
    settleLoad({ outcome: "loaded" });
  };

  const isNearStart = (played: PlayedItem, { request, sentAt }: PendingLoad) =>
    sentAt !== null &&
    isNearAsked(
      played,
      ticksToSecondsExact(request.startPositionTicks),
      now() - sentAt,
    );

  const isAsked = (played: PlayedItem, { request, startIndex }: PendingLoad) =>
    played.item.Id === request.items[startIndex]?.id;

  /**
   * Whether the item the device shows is its answer to the play on its way: the one asked, which has to show that it
   * started anew where it played already, or an intro before a video. Any other is the device going on by itself.
   */
  const answersLoad = (played: PlayedItem, pending: PendingLoad): boolean => {
    if (pending.sentAt === null) return false;
    const isNew = played.item.Id !== pending.before;
    if (!isAsked(played, pending)) {
      const { mediaType } = pending.request.items[pending.startIndex] ?? {};
      return isNew && !played.isAudio && mediaType !== "Audio";
    }
    return (
      isNew ||
      (isNearStart(played, pending) && hasTracksAsked(played, pending.request))
    );
  };

  const takeState = (list: SessionInfoDto[]) => {
    if (!target) return;
    const at = now();
    const was = followed.played?.item.Id;
    const hadLeft = followed.leftAt !== null;
    const session = sessionOfDevice(list, target);
    if (session?.Id) sessionIds.set(target, session.Id);
    followed = followDevice(followed, session, at);
    unreadSince = null;
    const { played } = followed;
    if (followed.missingSince === null && followed.leftAt !== null) {
      sought = null;
      // What it plays next is new, the same item too.
      if (load?.sentAt != null) load.before = null;
    } else if (followed.missingSince === null && played) {
      // Playing again: the stop asked was of what it played before.
      if (hadLeft) stopAskedAt = null;
      if (
        sought &&
        (played.item.Id !== was || isNearAsked(played, sought.value))
      )
        sought = null;
      if (load && answersLoad(played, load)) loaded(load);
      if (queue) {
        const index = placeInQueue(
          queue.itemIds,
          played.item.Id ?? null,
          queue.index,
        );
        if (index >= 0) {
          queue.index = index;
          queue.begun = true;
        } else if (queue.begun) {
          // Someone played something else there: what comes after it is theirs too.
          queue = null;
        }
      }
    }
    step(true);
  };

  /** Reads the sessions; false when the server did not say. One read at a time. */
  const read = (): Promise<boolean> => {
    if (reading) return reading;
    const from = server;
    if (!from) return Promise.resolve(false);
    const askedAt = now();
    lastReadAt = askedAt;
    const own = account?.api.deviceInfo.id ?? "";
    const done: Promise<boolean> = (async () => {
      try {
        const list = await from.sessions();
        if (server !== from) return false;
        sessions = list;
        const devices = playOnDevices(list, own, deps.language());
        for (const { id } of devices) {
          const sessionId = sessionOfDevice(list, id)?.Id;
          if (sessionId) sessionIds.set(id, sessionId);
        }
        const key = JSON.stringify(devices);
        if (key !== listedDevices) {
          listedDevices = key;
          await deps.native.setDevices(devices);
        }
        // A frame that came meanwhile is newer than this answer.
        if (lastFrameAt < askedAt) takeState(list);
        return true;
      } catch (error) {
        if (server === from && unreadSince === null) {
          // One line for a run of failures, not one per second.
          unreadSince = now();
          writeErrorLog(
            "Play On: the sessions could not be read",
            describeErrorForLog(error),
          );
        }
        return false;
      }
    })().finally(() => {
      if (reading === done) reading = null;
    });
    reading = done;
    return done;
  };

  // An ordinary user's frames hold their own sessions only, so one without the device says nothing of it: only the list
  // of those the user may control does.
  const onFrame = (data: unknown) => {
    if (!Array.isArray(data) || !target || !sessionOfDevice(data, target))
      return;
    lastFrameAt = now();
    takeState(data as SessionInfoDto[]);
  };

  /** The part that only time moves on. */
  const step = (answered = false) => {
    if (!target) return;
    const at = now();
    if (load && at - load.since >= PLAY_ON_LOAD_TIMEOUT_MS) {
      const { played, leftAt } = followed;
      // It plays the item from where it was asked, only not with the tracks asked: it started.
      const started =
        played &&
        leftAt === null &&
        isAsked(played, load) &&
        isNearStart(played, load);
      if (started) loaded(load);
      else settleLoad({ outcome: "timedOut" });
    }
    settleAsked(at);
    if (
      followed.missingSince !== null &&
      at - followed.missingSince >= PLAY_ON_GONE_MS
    ) {
      const gone = target;
      setTarget(null);
      void deps.native.endSession(gone, PLAY_ON_DEVICE_GONE);
      return;
    }
    publish(answered);
  };

  /**
   * How long to wait between two reads. A device that plays, or was just asked something, is read each second unless
   * frames say it already. One at rest gives the same silence whether the server sends frames or ignores the
   * subscription, so it is read as the list is.
   */
  const readInterval = (at: number): number => {
    const phase = current?.record.phase;
    const moves =
      phase === "playing" ||
      phase === "loading" ||
      phase === "between" ||
      at - sentAt < PLAY_ON_ECHO_WAIT_MS;
    if (target && at - lastFrameAt >= PLAY_ON_SOCKET_QUIET_MS)
      return moves || followed.missingSince !== null
        ? PLAY_ON_STATE_INTERVAL_MS
        : PLAY_ON_LIST_INTERVAL_MS;
    return discovering ? PLAY_ON_LIST_INTERVAL_MS : Number.POSITIVE_INFINITY;
  };

  const tick = () => {
    const slept = sinceBeat() > PLAY_ON_BEAT_MAX_MS;
    const at = now();
    watched = at;
    beatAt = Date.now();
    // Half a beat of tolerance: a timer that fires a moment early must not skip a whole one.
    if (
      slept ||
      at - lastReadAt > readInterval(at) - PLAY_ON_STATE_INTERVAL_MS / 2
    )
      void read();
    // After a sleep the answer comes first: it judges what the wait was for.
    if (!slept) step();
  };

  // ------------------------------------------------------------ when it works

  const watchFrames = () => {
    stopFrames?.();
    stopFrames = null;
    const open = socket;
    if (!open || !target) return;
    const unsubscribe = open.subscribe("Sessions", onFrame);
    // The first frame at once, then one each interval.
    open.send("SessionsStart", `0,${PLAY_ON_STATE_INTERVAL_MS}`);
    stopFrames = () => {
      unsubscribe();
      open.send("SessionsStop", "");
    };
  };

  const updateWork = () => {
    const needed = !!server && (discovering || target !== null);
    if (needed && !beat) {
      watched = now();
      beatAt = Date.now();
      beat = setInterval(tick, PLAY_ON_STATE_INTERVAL_MS);
    } else if (!needed && beat) {
      clearInterval(beat);
      beat = null;
    }
  };

  const setTarget = (deviceId: string | null) => {
    if (deviceId === target) return;
    // Its device was left: whoever asked for it has moved on with it.
    settleLoad({ outcome: "superseded" });
    if (deviceId !== null && deviceId !== onlyControlled) onlyControlled = null;
    target = deviceId;
    lastFrameAt = Number.NEGATIVE_INFINITY;
    followed = NOT_FOLLOWED;
    queue = null;
    paused = null;
    volume = null;
    muted = null;
    sought = null;
    stopAskedAt = null;
    unreadSince = null;
    watchFrames();
    updateWork();
    show(null);
    if (!deviceId) return;
    // The list that named the device says what it plays, until the read below.
    if (sessionOfDevice(sessions, deviceId)) takeState(sessions);
    void read();
  };

  // ------------------------------------------------------------ commands

  const sessionIdOf = async (deviceId: string): Promise<string | null> => {
    const known = () => sessionIds.get(deviceId) ?? null;
    return known() ?? ((await read()) ? known() : null);
  };

  /**
   * Sends to the session the device has now, after what was asked before: two requests at once can arrive swapped. What
   * waits as another account signs in goes nowhere.
   */
  const send = (
    deviceId: string,
    act: (to: PlayOnServer, sessionId: string) => Promise<void>,
  ): Promise<void> => {
    const by = account;
    const sent = commands.then(async () => {
      const to = by && sameAccount(by, account) ? server : null;
      const sessionId = to && (await sessionIdOf(deviceId));
      if (!to || !sessionId || server !== to)
        throw new Error("The device has no session on the server");
      sentAt = now();
      await act(to, sessionId);
    });
    commands = sent.catch(() => {});
    return sent;
  };

  const startLoad = async (
    request: ReceiverPlayRequest,
  ): Promise<RemoteLoadResult> => {
    const deviceId = target;
    const { items, startIndex } = queueWindow(
      request.items,
      request.startIndex ?? 0,
      PLAY_ON_MAX_QUEUE_ITEMS,
    );
    if (!deviceId || !server || !items[startIndex])
      return { outcome: "notSent", error: "No device to play on" };
    settleLoad({ outcome: "superseded" });
    paused = null;
    sought = null;
    stopAskedAt = null;
    let settle: PendingLoad["settle"] = () => {};
    const answer = new Promise<RemoteLoadResult>((resolve) => {
      settle = resolve;
    });
    const mine: PendingLoad = {
      request: { ...request, items, startIndex },
      startIndex,
      since: now(),
      sentAt: null,
      before:
        followed.leftAt === null ? (followed.played?.item.Id ?? null) : null,
      settle,
    };
    load = mine;
    publish();
    send(deviceId, async (to, sessionId) => {
      if (load !== mine) return;
      const askedAt = now();
      await to.play(sessionId, mine.request);
      mine.sentAt = askedAt;
    }).catch((error) => {
      writeErrorLog(
        "Play On: the play was refused",
        describeErrorForLog(error),
      );
      if (load !== mine) return;
      settleLoad({ outcome: "failed", error: String(error) });
      publish();
    });
    return answer;
  };

  /** Plays an item it played before again, in the list this phone sent when it is in it. */
  const loadAgain = (
    { item, mediaSourceId, audioIndex, subtitleIndex }: PlayedItem,
    positionSec: number,
  ): Promise<RemoteLoadResult> => {
    const ours = queue?.begun ? queue : null;
    const itemIds = ours?.itemIds ?? [item.Id ?? ""];
    return startLoad({
      items: itemIds.map((id) => ({
        id,
        name: (id === item.Id && item.Name) || undefined,
        isFolder: false,
      })),
      startIndex: ours?.index ?? 0,
      startPositionTicks: secondsToTicksExact(positionSec),
      mediaSourceId: mediaSourceId ?? undefined,
      audioStreamIndex: audioIndex ?? undefined,
      subtitleStreamIndex: subtitleIndex ?? undefined,
    });
  };

  /**
   * What it played last goes on where it stopped, or from its start once it ended, as a Cast receiver's does. One that
   * did not start rejects, to be said like any press.
   */
  const playAgain = (deviceId: string): Promise<unknown> | null => {
    if (deviceId !== target || load) return null;
    const { played } = followed;
    const phase = phaseNow();
    if (!played || (phase !== "stopped" && phase !== "ended")) return null;
    return loadAgain(played, phase === "ended" ? 0 : played.positionSec).then(
      ({ outcome, error }) => {
        if (outcome === "failed" || outcome === "timedOut")
          throw new Error(error ?? outcome);
      },
    );
  };

  const setPaused = (deviceId: string, value: boolean) => {
    if (deviceId === target) paused = { value, at: now() };
    publish();
    return send(deviceId, (to, id) =>
      to.playstate(
        id,
        value ? PlaystateCommand.Pause : PlaystateCommand.Unpause,
      ),
    );
  };

  const setVolume = (deviceId: string, level: number) => {
    if (deviceId === target) volume = { value: level, at: now() };
    publish();
    const waiting = volumesToSend.get(deviceId);
    if (waiting) {
      waiting.level = level;
      return Promise.resolve();
    }
    const mine = { level };
    volumesToSend.set(deviceId, mine);
    // On its way, or refused before that: the next press sends its own.
    const waitsNoMore = () => {
      if (volumesToSend.get(deviceId) === mine) volumesToSend.delete(deviceId);
    };
    return send(deviceId, (to, id) => {
      waitsNoMore();
      return to.command(id, GeneralCommandType.SetVolume, {
        Volume: String(percentOf(mine.level)),
      });
    }).finally(waitsNoMore);
  };

  const runPress = (
    deviceId: string,
    action: PlayOnPress,
  ): Promise<unknown> => {
    const playstate = (command: PlaystateCommand) =>
      send(deviceId, (to, id) => to.playstate(id, command));
    const track = (name: GeneralCommandType, index: number) =>
      send(deviceId, (to, id) =>
        to.command(id, name, { Index: String(index) }),
      );
    switch (action.type) {
      case "play":
        return playAgain(deviceId) ?? setPaused(deviceId, false);
      case "pause":
        return setPaused(deviceId, true);
      case "stop":
        if (deviceId === target) {
          settleLoad({ outcome: "superseded" });
          stopAskedAt = now();
          publish();
        }
        return playstate(PlaystateCommand.Stop);
      case "next":
        return playstate(PlaystateCommand.NextTrack);
      case "previous":
        return playstate(PlaystateCommand.PreviousTrack);
      case "seek":
        if (deviceId === target)
          sought = { value: action.positionSec, at: now() };
        publish();
        return send(deviceId, (to, id) =>
          to.playstate(
            id,
            PlaystateCommand.Seek,
            secondsToTicksExact(action.positionSec),
          ),
        );
      case "audio":
        return track(GeneralCommandType.SetAudioStreamIndex, action.index);
      case "subtitle":
        return track(GeneralCommandType.SetSubtitleStreamIndex, action.index);
      case "volume":
        return setVolume(deviceId, action.level);
      case "mute":
        if (deviceId === target) muted = { value: action.muted, at: now() };
        publish();
        return send(deviceId, (to, id) =>
          to.command(
            id,
            action.muted ? GeneralCommandType.Mute : GeneralCommandType.Unmute,
          ),
        );
      case "command":
        return send(deviceId, (to, id) =>
          to.command(id, action.name as GeneralCommandType),
        );
      case "text":
        return send(deviceId, (to, id) =>
          to.command(id, GeneralCommandType.SendString, {
            String: action.text,
          }),
        );
      case "message":
        return send(deviceId, (to, id) => to.message(id, action.text));
    }
  };

  /**
   * What was asked of a device, and whether the server took it; one it did not is said by whoever listens, not by each
   * caller.
   */
  const said = async (
    deviceId: string,
    what: string,
    asked: Promise<unknown>,
  ): Promise<boolean> => {
    const by = account;
    try {
      await asked;
      return true;
    } catch (error) {
      writeErrorLog(
        `Play On: ${what} was not taken`,
        describeErrorForLog(error),
      );
      // Not the next account's to hear of.
      if (by && sameAccount(by, account))
        for (const listener of [...refusedListeners]) listener(deviceId);
      return false;
    }
  };
  const run = (deviceId: string, action: PlayOnPress) =>
    said(deviceId, action.type, runPress(deviceId, action));

  return {
    /** The account to control devices with; null when signed out. Another one's device is let go of, playing on. */
    configure(next: PlayOnAccount | null) {
      const before = account;
      account = next;
      server = next ? deps.createServer(next) : null;
      // The first account after a reload of the app's JS takes up the device native still holds.
      if (before && !sameAccount(before, next)) {
        sessions = [];
        sessionIds.clear();
        volumesToSend.clear();
        listedDevices = null;
        void deps.native.setDevices([]);
        const left = target;
        setTarget(null);
        if (left) void deps.native.endSession(left, null);
      }
      // A read on its way is the other server's.
      reading = null;
      updateWork();
      if (discovering || target) void read();
    },

    /** The app's socket while it is open, null while it is not. */
    setSocket(next: PlayOnSocket | null) {
      socket = next;
      watchFrames();
    },

    /**
     * Follows native's target, at each of its changes: a Play On device is controlled while it is connected. Read from
     * native and not from the event, which comes late: the audio moves on what native says too, and would find no device.
     */
    followTarget() {
      const { state, target: held } = deps.native.target();
      // Let go of, or never reached: chosen again, it is to play on.
      if (state === "none") onlyControlled = null;
      setTarget(
        state === "connected" && held?.kind === "playon" ? held.id : null,
      );
    },

    /** A press from native. */
    async handle({ deviceId, action }: PlayOnActionPayload): Promise<void> {
      if (action.type === "discover") {
        discovering = action.active;
        updateWork();
        if (discovering) await read();
        return;
      }
      if (action.type === "load") {
        const result =
          deviceId === target
            ? await startLoad(action.request)
            : ({ outcome: "notSent" } as const);
        await deps.native.answerLoad(action.requestId, result);
        return;
      }
      if (deviceId) await run(deviceId, action);
    },

    /** A press from the app's own screens, on the device controlled. */
    async press(action: PlayOnPress): Promise<void> {
      if (target) await run(target, action);
    },

    /** Stops a device, the target or one left; whether the server took it. */
    stop: (deviceId: string): Promise<boolean> =>
      run(deviceId, { type: "stop" }),

    /** What the device does after the last item it holds, or after each; whether the server took it. */
    async setRepeat(mode: RepeatMode): Promise<boolean> {
      if (!target) return false;
      const set = send(target, (to, id) =>
        to.command(id, GeneralCommandType.SetRepeatMode, { RepeatMode: mode }),
      );
      return said(target, "repeat", set);
    },

    /** Plays on the device controlled; resolves once it shows the item, or did not in time. */
    load: startLoad,

    /**
     * Plays the item again where it is, with these tracks: how a subtitle the server just saved reaches the device,
     * which chooses only among the streams it read as it started the item.
     */
    async reload(tracks: {
      audioIndex?: number;
      subtitleIndex: number;
    }): Promise<RemoteLoadResult> {
      const { played, leftAt } = followed;
      if (!played || leftAt !== null) return { outcome: "notSent" };
      return loadAgain(
        {
          ...played,
          audioIndex: tracks.audioIndex ?? played.audioIndex,
          subtitleIndex: tracks.subtitleIndex,
        },
        sought?.value ?? played.positionSec,
      );
    },

    /** Puts items at the end of the queue this phone sent; rejects without one, or when the server does not take them. */
    async playLast(itemIds: string[]): Promise<void> {
      const deviceId = target;
      const held = queue;
      if (!deviceId || !held)
        throw new Error("The device plays no queue of this phone");
      await send(deviceId, (to, id) => to.playLast(id, itemIds));
      held.itemIds = [...held.itemIds, ...itemIds];
      publish();
    },

    /** What the device plays now, asked of the server; null for nothing, "unanswered" when it did not say. */
    async ask(): Promise<PlayedItem | null | "unanswered"> {
      const deviceId = target;
      if (!(await read()) || !deviceId || target !== deviceId)
        return "unanswered";
      if (followed.missingSince !== null) return "unanswered";
      return followed.leftAt === null ? followed.played : null;
    },

    /**
     * Makes the device with this Jellyfin id the target, to control what it plays: this phone's music stays here. False
     * when the server does not let this user control it.
     */
    async connect(jellyfinDeviceId: string): Promise<boolean> {
      const deviceId = playOnIdOf(jellyfinDeviceId);
      if (target === deviceId) return true;
      if (!(await read()) || !sessionOfDevice(sessions, deviceId)) return false;
      onlyControlled = deviceId;
      const accepted = await deps.native.connect(deviceId);
      if (!accepted) onlyControlled = null;
      return accepted;
    },

    /** Whether the target was connected by `connect`, and not chosen to play on. */
    isOnlyControlled: (deviceId: string): boolean =>
      onlyControlled === deviceId,

    /** Hears of each thing asked of a device that the server did not take; a play says so in its own answer. */
    onRefused(listener: (deviceId: string) => void): () => void {
      refusedListeners.add(listener);
      return () => {
        refusedListeners.delete(listener);
      };
    },

    /** The device controlled, by its `playon:` id. */
    target: (): string | null => target,

    state: (): PlayOnState | null => current,

    /** Hears every change of the state, the position's too; null once no device is controlled. */
    subscribe(listener: (state: PlayOnState | null) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

export type PlayOnController = ReturnType<typeof createPlayOnController>;
