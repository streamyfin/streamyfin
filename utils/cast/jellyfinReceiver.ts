import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  RECEIVER_CHANNEL_OPEN_ATTEMPTS,
  RECEIVER_EARLIER_PLAY_WAIT_MS,
  RECEIVER_FALLBACK_ID_LENGTH,
  RECEIVER_FALLBACK_NAME,
  RECEIVER_UNCAPPED_BITRATE,
  RECEIVER_UNKNOWN_COMMAND,
} from "@/constants/Cast";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import {
  addCastChannel,
  CAST_OTHER_SESSION_ERROR_CODE,
  type CastChannel,
  type CastClient,
  CastMediaPlayerState,
  type CastMediaStatus,
  currentCastSession,
  onCastSessionEvent,
} from "@/modules/mpv-player/src/cast";

/**
 * The Streamyfin receiver, a fork of the Jellyfin one that keeps its protocol,
 * speaks that protocol over this channel instead of taking a plain media URL:
 * we hand it the server address, a token and the item ids, and it runs the
 * PlaybackInfo negotiation itself. That is also why it shows up in the Jellyfin
 * dashboard: the receiver opens a real session and reports progress, which the
 * default Google receiver never does.
 */
export const JELLYFIN_CAST_NAMESPACE = "urn:x-cast:com.connectsdk";

/**
 * The commands the receiver acts on. Its volume commands (Mute, Unmute,
 * ToggleMute, SetVolume, VolumeUp, VolumeDown) are left out: the receiver only
 * logs them, and its volume goes through the Cast session's own.
 */
export type JellyfinCastCommand =
  | "PlayNow"
  // Appends to the receiver's queue exactly as PlayLast does, starts nothing
  // when nothing plays, and gets no answer.
  | "PlayNext"
  | "PlayLast"
  | "PlayPause"
  | "NextTrack"
  | "PreviousTrack"
  // Its options.position is in seconds.
  | "Seek"
  | "Stop"
  | "Pause"
  | "Unpause"
  | "SetAudioStreamIndex"
  | "SetSubtitleStreamIndex"
  | "SetRepeatMode"
  | "Shuffle"
  | "InstantMix"
  | "DisplayContent"
  | "Identify"
  // Asks what the receiver can do: see receiverCapabilities.ts.
  | "GetCapabilities"
  // The queue the receiver holds, and edits of it made on a version of it:
  // see receiverQueue.ts.
  | "GetQueue"
  | "QueueInsertNext"
  | "QueueRemove"
  | "QueueMove"
  // A sleep timer the receiver keeps itself: see receiverSleepTimer.ts.
  | "SetSleepTimer"
  // Its options.rate is clamped to the range the receiver announces, and holds
  // over the next items of its queue; a new queue starts at 1.
  | "SetPlaybackRate";

/**
 * The receiver only reads Id/Name/Type/MediaType/IsFolder off the items it is
 * handed and refetches everything else from the server, so send just those:
 * whole BaseItemDto objects would blow past the 64 KB Cast message limit on a
 * long queue.
 */
export const slimItem = (item: BaseItemDto) => ({
  Id: item.Id,
  Name: item.Name,
  Type: item.Type,
  MediaType: item.MediaType,
  IsFolder: item.IsFolder ?? false,
});

export interface JellyfinCastSession {
  api: Api;
  userId: string;
  /**
   * Device name shown in the Jellyfin dashboard. The receiver derives its
   * DeviceId from it only when no `receiverId` comes with it, which
   * `sendJellyfinCastCommand` reads off the Cast session. Build it with
   * `receiverNameFor`.
   */
  receiverName?: string;
  /**
   * Bitrate cap in bit/s; none sends `RECEIVER_UNCAPPED_BITRATE`. Every
   * message sets the cap the receiver's next loads use, so the commands that
   * follow a cast carry the cap it was started with.
   */
  maxBitrate?: number;
  /**
   * The Cast session the commands are meant for: the native send refuses them once another
   * session is current, so a load started on one TV never reaches the next.
   */
  castSessionId?: string;
}

export interface JellyfinCastPlayRequest {
  /**
   * The media to play. A container among them is refused before anything is
   * sent: see `ReceiverContainerRefusedError`.
   */
  items: BaseItemDto[];
  startIndex?: number;
  startPositionTicks?: number;
  mediaSourceId?: string;
  audioStreamIndex?: number;
  subtitleStreamIndex?: number;
  /** A live stream already open, passed on to the receiver's PlaybackInfo. */
  liveStreamId?: string;
}

export type ReceiverMessage = Record<string, any> | string;

interface OpenChannel {
  /** The Cast session the receiver callbacks were registered on. */
  sessionId: string | undefined;
  channel: CastChannel;
}

let open: OpenChannel | null = null;
/** Hears a message with the Cast session its channel was opened for, which may no longer be the current one. */
type ReceiverMessageListener = (
  message: ReceiverMessage,
  castSessionId: string | undefined,
) => void;
const listeners = new Set<ReceiverMessageListener>();

/**
 * The receiver sends JSON, but both native modules hand the payload to JS as
 * the raw string, so it arrives unparsed. An unparseable one is passed on as
 * it came.
 */
const parseReceiverMessage = (message: ReceiverMessage): ReceiverMessage => {
  if (typeof message !== "string") return message;

  try {
    return JSON.parse(message) as Record<string, unknown>;
  } catch {
    return message;
  }
};

/**
 * The receiver answers on the same channel it listens on, and that is the only
 * place it reports its own failures (a rejected message, a failed PlaybackInfo
 * request) -- without a listener those errors are lost and the cast just sits
 * on the idle screen.
 */
export const subscribeToJellyfinReceiverMessages = (
  listener: ReceiverMessageListener,
): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const closeChannel = async (): Promise<void> => {
  const previous = open;
  open = null;
  // Its session may be gone already, which makes the native removal fail; the
  // listeners it holds are dropped by `remove()` either way.
  await previous?.channel.remove().catch(() => {});
};

let releasesOnSessionChange = false;

/**
 * The channel only hears the receiver through the native session object it was
 * registered on, and a session id does not identify that object: rejoining a
 * receiver that kept playing gives the same id, and Android rebuilds the Cast
 * client on a resume. Kept past those, the channel stops hearing the receiver
 * (Android) or cannot send at all (iOS), so it is dropped and the next command
 * opens a fresh one.
 */
const releaseChannelOnSessionChange = () => {
  if (releasesOnSessionChange) return;
  releasesOnSessionChange = true;

  onCastSessionEvent(({ event }) => {
    if (event === "ended" || event === "suspended" || event === "resumed") {
      void closeChannel();
    }
  });
};

const openChannel = async (
  sessionId: string | undefined,
): Promise<CastChannel> => {
  releaseChannelOnSessionChange();
  await closeChannel();
  const channel = await addCastChannel(JELLYFIN_CAST_NAMESPACE, (message) => {
    const parsed = parseReceiverMessage(message);
    for (const listener of listeners) listener(parsed, sessionId);
  });

  if (!channel.connected) {
    await channel.remove().catch(() => {});
    throw new Error(
      `Jellyfin cast channel ${JELLYFIN_CAST_NAMESPACE} is not connected`,
    );
  }

  open = { sessionId, channel };

  return channel;
};

let opening: Promise<CastChannel> | null = null;

const getChannel = async (): Promise<CastChannel> => {
  for (let attempt = 0; attempt < RECEIVER_CHANNEL_OPEN_ATTEMPTS; attempt++) {
    const session = currentCastSession();

    // `connected` is not maintained on Android: the native module answers
    // `true` when the channel is created and never sends an update. So the
    // channel is keyed on the session whose receiver callbacks it registered,
    // and a new session gets a new channel rather than a stale one that hears
    // nothing.
    if (open && open.sessionId === session?.id) return open.channel;

    // Two commands sent at once (a cast started from two screens) would both
    // open a channel, and only the last one would be tracked, leaving the
    // other registered on the session with nothing able to remove it.
    opening ??= openChannel(session?.id).finally(() => {
      opening = null;
    });

    // The open may have been started for the session before this one, so the
    // loop reads the session again rather than trusting what the wait returns.
    await opening;
  }

  throw new Error(
    `Jellyfin cast channel ${JELLYFIN_CAST_NAMESPACE} could not be opened: the Cast session keeps changing`,
  );
};

/**
 * The receiver strips these characters from the name it is given before using
 * it as its Jellyfin device name, so compare against the same cleanup.
 */
export const toReceiverDeviceName = (receiverName: string): string =>
  receiverName.replace(/[^\w\s]/gi, "");

/** The parts of a Cast device the receiver's Jellyfin device name comes from. */
interface ReceiverDevice {
  friendlyName?: string | null;
  deviceId?: string | null;
}

/**
 * The name to hand the receiver as `receiverName`. The receiver keeps only
 * ASCII letters, digits, `_` and whitespace, then calls btoa() on what is left
 * to make its DeviceId, so two kinds of Cast name break it:
 * - whitespace above U+00FF (the ideographic space a Japanese keyboard types)
 *   survives the cleanup and makes btoa() throw, and the receiver then drops
 *   every message without a word back;
 * - a name with no ASCII letter or digit ("Гостиная", "客厅电视") cleans to
 *   nothing, and an empty DeviceId makes the server fold the TV into the
 *   phone's own device.
 * Any other name goes through unchanged, so the receiver names the TV as it
 * does for jellyfin-web.
 */
export const receiverNameFor = (
  device: ReceiverDevice | null | undefined,
): string | undefined => {
  if (!device) return undefined;

  const name = (device.friendlyName ?? "").replace(/\s/g, (space) =>
    space.charCodeAt(0) > 0xff ? " " : space,
  );
  if (toReceiverDeviceName(name).trim()) return name;

  // The end of the id is the part that differs between devices.
  const id = (device.deviceId ?? "")
    .replace(/[^a-z0-9]/gi, "")
    .slice(-RECEIVER_FALLBACK_ID_LENGTH);
  return id ? `${RECEIVER_FALLBACK_NAME} ${id}` : RECEIVER_FALLBACK_NAME;
};

/**
 * The name the receiver takes as its Jellyfin device name, read at send time.
 * `useCastDevice()` resolves it a render late, and a cast fired on the render
 * the session connects would otherwise send nothing: the receiver would then
 * name itself "Google Cast" and the stop reporter could not find its session.
 */
export const currentReceiverName = async (): Promise<string | undefined> => {
  return receiverNameFor(currentCastSession()?.device);
};

/**
 * The receiver turns a Seek position into ticks without rounding it, and when
 * it cannot seek in the stream it reloads it from there: a fraction of a
 * second then becomes a StartTimeTicks that is not a whole number, which the
 * server may reject. So the position goes out in whole seconds.
 */
const receiverOptions = (
  command: JellyfinCastCommand,
  options: Record<string, unknown>,
): Record<string, unknown> =>
  command === "Seek" && typeof options.position === "number"
    ? { ...options, position: Math.round(options.position) }
    : options;

export const sendJellyfinCastCommand = async (
  command: JellyfinCastCommand,
  session: JellyfinCastSession,
  options: Record<string, unknown> = {},
  /** True once the caller moved on: nothing is sent. */
  isStale?: () => boolean,
  /** The message goes out now. */
  onSending?: () => void,
): Promise<boolean> => {
  const target = await getChannel();
  // Opening the channel is a native round trip: the account may have switched.
  if (isStale?.()) return false;
  onSending?.();

  // The receiver takes the Cast device's own id as its DeviceId. Read here, at
  // send time, so every send carries it, the music ones too: a message without
  // it gets an id made from the name, and the TV would show as two devices.
  const receiverId = currentCastSession()?.device?.deviceId;

  // The receiver rejects any message missing command/serverAddress/accessToken,
  // and it re-reads the server info on every message, so they all carry it.
  // It also keeps the last cap it was given until its app closes, so every
  // message states one: left out, the cap of an earlier cast would stay.
  try {
    await target.sendMessage(
      {
        command,
        serverAddress: session.api.basePath,
        accessToken: session.api.accessToken,
        userId: session.userId,
        ...(session.receiverName ? { receiverName: session.receiverName } : {}),
        ...(receiverId ? { receiverId } : {}),
        maxBitrate: session.maxBitrate || RECEIVER_UNCAPPED_BITRATE,
        options: receiverOptions(command, options),
      },
      session.castSessionId,
    );
  } catch (error) {
    // Another session became current after the checks above: nothing went out, as for a stale caller.
    if ((error as { code?: unknown })?.code === CAST_OTHER_SESSION_ERROR_CODE) {
      return false;
    }
    throw error;
  }
  return true;
};

/**
 * A guide program is not playable itself and the receiver has no lookup from a
 * program to its channel, so it would ask PlaybackInfo for the program and
 * fail. jellyfin-web plays the program's channel instead, live, with none of
 * the program page's stream picks, and so does this.
 */
export const toReceiverRequest = (
  request: JellyfinCastPlayRequest,
): JellyfinCastPlayRequest => {
  const [first] = request.items;
  if (request.items.length !== 1 || first?.Type !== "Program") return request;
  if (!first.ChannelId) return request;

  return {
    items: [
      {
        Id: first.ChannelId,
        Name: first.ChannelName ?? first.Name,
        Type: "TvChannel",
        MediaType: "Video",
        IsFolder: false,
      },
    ],
  };
};

/**
 * Handed one of these first, or any folder, the receiver plays children it
 * picks itself (a playlist's entries, an artist's or a genre's tracks, the
 * media under the folder) and drops the other items sent; one further down
 * the queue goes to its PlaybackInfo as it is, and fails there.
 */
const CONTAINER_TYPES = new Set(["Playlist", "MusicArtist", "MusicGenre"]);

const isContainer = (item: BaseItemDto): boolean =>
  CONTAINER_TYPES.has(item.Type ?? "") || !!item.IsFolder;

/**
 * A request holding a container, refused before anything is sent. The
 * receiver picks the child itself, and startIndex counts in its own list of
 * them, so no item id tells that load from the media the TV already plays.
 * Callers send the items to play instead, as music does with its tracks.
 */
export class ReceiverContainerRefusedError extends Error {
  constructor(item: BaseItemDto) {
    super(
      `Cannot cast ${item.Type ?? "item"} ${item.Id}: the receiver plays a container through children it picks, so cast its items instead`,
    );
    this.name = "ReceiverContainerRefusedError";
  }
}

const refuseContainers = (items: BaseItemDto[]): void => {
  const container = items.find(isContainer);
  if (container) throw new ReceiverContainerRefusedError(container);
};

export const playOnJellyfinReceiver = async (
  session: JellyfinCastSession,
  request: JellyfinCastPlayRequest,
  isStale?: () => boolean,
  onSending?: () => void,
): Promise<boolean> => {
  refuseContainers(request.items);
  const { items, ...rest } = toReceiverRequest(request);

  return sendJellyfinCastCommand(
    "PlayNow",
    session,
    { ...rest, items: items.map(slimItem) },
    isStale,
    onSending,
  );
};

/**
 * Adds items to the queue the receiver plays. The receiver appends both at
 * the end of it, PlayNext included.
 */
export const queueOnJellyfinReceiver = async (
  command: "PlayNext" | "PlayLast",
  session: JellyfinCastSession,
  items: BaseItemDto[],
  isStale?: () => boolean,
): Promise<boolean> => {
  refuseContainers(items);
  return sendJellyfinCastCommand(
    command,
    session,
    { items: items.map(slimItem) },
    isStale,
  );
};

/**
 * Picks the part of a queue that fits in one PlayNow message while keeping the
 * selected item in it, and gives that item's index within the part. Cutting
 * the queue from the start instead dropped the selected track as soon as it
 * sat past the limit.
 */
export const queueWindow = <T>(
  queue: T[],
  selectedIndex: number,
  maxItems: number,
): { items: T[]; startIndex: number } => {
  const selected = Math.max(0, Math.min(selectedIndex, queue.length - 1));
  const start = Math.max(0, Math.min(selected, queue.length - maxItems));

  return {
    items: queue.slice(start, start + maxItems),
    startIndex: selected - start,
  };
};

/**
 * What a load error the receiver sent back means. It sends one per failure:
 * - `playback_info_failed`: a connectionerror, its PlaybackInfo request or
 *   the item lookups before it failed (network, 401, 400, 500), a server the
 *   TV cannot reach at all among them.
 * - `playback_failed`: a playbackerror, carrying the PlaybackInfo error code
 *   (NotAllowed, NoCompatibleStream, RateLimitExceeded).
 * - `rejected`: an error, the receiver's answer to a message missing one of
 *   the fields it requires. Its answer to a command it does not know is no
 *   load error: see `isUnknownCommandAnswer`.
 */
export type ReceiverLoadError =
  | "playback_info_failed"
  | "playback_failed"
  | "rejected";

/**
 * The receiver's answer to `command` when it does not know it, or to any
 * command when none is named.
 */
export const isUnknownCommandAnswer = (
  message: ReceiverMessage,
  command?: JellyfinCastCommand,
): boolean => {
  if (typeof message !== "object" || message?.type !== "error") return false;
  const text = typeof message.message === "string" ? message.message : "";
  return command
    ? text === `${RECEIVER_UNKNOWN_COMMAND}${command}`
    : text.startsWith(RECEIVER_UNKNOWN_COMMAND);
};

const loadErrorOf = (message: ReceiverMessage): ReceiverLoadError | null => {
  const type = typeof message === "object" ? message?.type : undefined;
  if (type === "connectionerror") return "playback_info_failed";
  if (type === "playbackerror") return "playback_failed";
  // A receiver older than a command answers it so, maybe while a load is on
  // its way: that load still plays.
  if (type === "error") {
    return isUnknownCommandAnswer(message) ? null : "rejected";
  }
  return null;
};

let stopWatchingCurrentLoad: (() => void) | null = null;

/**
 * Calls `onError` with the first load error the receiver sends back within
 * `windowMs`, then stops listening. Only the latest cast command is watched:
 * starting a new watch ends the previous one, so a receiver error never shows
 * one alert per earlier attempt.
 *
 * Returns a function that stops watching, for a command that failed to send.
 */
export const watchReceiverLoadErrors = (
  onError: (error: ReceiverLoadError, message: ReceiverMessage) => void,
  windowMs: number,
): (() => void) => {
  stopWatchingCurrentLoad?.();

  let unsubscribe = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    clearTimeout(timer);
    unsubscribe();
    if (stopWatchingCurrentLoad === stop) stopWatchingCurrentLoad = null;
  };

  unsubscribe = subscribeToJellyfinReceiverMessages((message) => {
    const error = loadErrorOf(message);
    if (!error) return;
    stop();
    onError(error, message);
  });
  timer = setTimeout(stop, windowMs);
  stopWatchingCurrentLoad = stop;

  return stop;
};

export type ReceiverLoadOutcome =
  | { status: "loaded" }
  | { status: "failed"; error: ReceiverLoadError; message: ReceiverMessage }
  | { status: "timed_out" }
  /** A newer cast replaced this one before it settled. */
  | { status: "superseded" };

/** The part of the receiver's media customData that tells its loads apart. */
interface ReceiverMediaData {
  itemId?: string;
  playSessionId?: string;
}

/**
 * What the receiver puts in its media customData. It writes the same keys on
 * every load, but a status for media another sender loaded has none, so each
 * field is read as optional.
 */
export interface ReceiverCustomData {
  itemId: string | null;
  playSessionId: string | null;
  audioStreamIndex: number | null;
  subtitleStreamIndex: number | null;
  mediaSourceId: string | null;
  playMethod: string | null;
  runtimeTicks: number | null;
  startPositionTicks: number | null;
  canSeek: boolean | null;
  /**
   * Whether the receiver seeks in the stream itself. When it cannot, a Seek
   * reloads the stream from the new position, and the status's currentTime
   * counts from the position the stream was loaded at: see
   * `receiverPositionInItem`.
   */
  canClientSeek: boolean | null;
  liveStreamId: string | null;
}

const stringOrNull = (value: unknown): string | null =>
  typeof value === "string" ? value : null;
const numberOrNull = (value: unknown): number | null => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

/**
 * Reads the receiver's media customData. The receiver writes numbers as
 * numbers, but a value forwarded through a native bridge may arrive as a
 * string, so numeric fields are parsed rather than typed.
 */
export const parseReceiverCustomData = (
  customData: unknown,
): ReceiverCustomData => {
  const data =
    typeof customData === "object" && customData !== null
      ? (customData as Record<string, unknown>)
      : {};

  return {
    itemId: stringOrNull(data.itemId),
    playSessionId: stringOrNull(data.playSessionId),
    audioStreamIndex: numberOrNull(data.audioStreamIndex),
    subtitleStreamIndex: numberOrNull(data.subtitleStreamIndex),
    mediaSourceId: stringOrNull(data.mediaSourceId),
    playMethod: stringOrNull(data.playMethod),
    runtimeTicks: numberOrNull(data.runtimeTicks),
    startPositionTicks: numberOrNull(data.startPositionTicks),
    canSeek: typeof data.canSeek === "boolean" ? data.canSeek : null,
    canClientSeek:
      typeof data.canClientSeek === "boolean" ? data.canClientSeek : null,
    liveStreamId: stringOrNull(data.liveStreamId),
  };
};

/** The item a status says the Jellyfin receiver plays; null for media it did not load. */
export const receiverItemId = (status: CastMediaStatus | null): string | null =>
  parseReceiverCustomData(status?.mediaInfo?.customData).itemId;

/**
 * Where the receiver is in the item, in seconds, from the currentTime of its
 * media status (`streamPosition` on ours). A stream the receiver seeks in
 * itself runs on the item's clock. One it cannot, transcoded music or live
 * TV, runs from the position it was loaded at, so that start is added back.
 */
export const receiverPositionInItem = (
  currentTime: number,
  customData: ReceiverCustomData,
): number =>
  customData.canClientSeek === false
    ? currentTime +
      (customData.startPositionTicks ?? 0) / JELLYFIN_TICKS_PER_SECOND
    : currentTime;

const receiverMediaData = (
  status: CastMediaStatus | null | undefined,
): ReceiverMediaData | undefined => {
  if (!status?.mediaInfo?.customData) return undefined;
  const data = parseReceiverCustomData(status.mediaInfo.customData);
  return {
    itemId: data.itemId ?? undefined,
    playSessionId: data.playSessionId ?? undefined,
  };
};

let supersedeCurrentCast: (() => void) | null = null;
/** Counts casts, so that one a newer cast overtook can tell. */
let castCount = 0;

/** The PlayNow last sent, until its receiver took it: a newer one sent before then can load first and lose. */
let earlierPlay: { sessionId: string; taken: Promise<void> } | null = null;

/** Settles once the receiver took the PlayNow sent before on this session; null when none is out. */
const earlierPlayOn = (sessionId: string): Promise<void> | null =>
  earlierPlay?.sessionId === sessionId ? earlierPlay.taken : null;

/**
 * Takes the turn for a load the remote player's engine sends on `sessionId`: the cast waiting here is settled as
 * superseded, so it neither sends nor stops the TV when its own wait runs out, and a PlayNow already out on the session
 * is let land first. Resolves once the engine may send.
 */
export const takeReceiverTurn = async (sessionId: string): Promise<void> => {
  ++castCount;
  supersedeCurrentCast?.();
  await earlierPlayOn(sessionId);
};

/**
 * Follows a PlayNow about to go out until its receiver takes it: a status naming its item in a play session of its
 * own (idle as it starts loading counts), a load error, the end of its session, or the wait running out. Kept past
 * its cast, which a newer one settles at once. Returns the end of the follow, for a send that did not go out.
 */
const followPlayTaken = (
  client: CastClient,
  itemId: string | undefined,
  previous: ReceiverMediaData | undefined,
): (() => void) => {
  let done = () => {};
  const entry = {
    sessionId: client.sessionId,
    taken: new Promise<void>((resolve) => {
      done = resolve;
    }),
  };
  let statusUpdates: { remove: () => void } | undefined;
  let sessionEvents: { remove: () => void } | undefined;
  let stopListening = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = () => {
    clearTimeout(timer);
    statusUpdates?.remove();
    sessionEvents?.remove();
    stopListening();
    if (earlierPlay === entry) earlierPlay = null;
    done();
  };
  earlierPlay = entry;
  statusUpdates = client.onMediaStatusUpdated((status) => {
    const media = receiverMediaData(status);
    if (
      itemId &&
      media?.itemId === itemId &&
      media.playSessionId !== previous?.playSessionId
    )
      finish();
  });
  sessionEvents = onCastSessionEvent(({ event, sessionId }) => {
    if (
      event === "ended" &&
      (sessionId === null || sessionId === client.sessionId)
    )
      finish();
  });
  stopListening = subscribeToJellyfinReceiverMessages((message) => {
    if (loadErrorOf(message)) finish();
  });
  timer = setTimeout(finish, RECEIVER_EARLIER_PLAY_WAIT_MS);
  return finish;
};

/**
 * Waits for what a cast needs before it is sent: settled at once by a newer
 * cast, and given up after `timeoutMs`.
 */
const untilReady = <T>(
  ready: Promise<T>,
  timeoutMs: number,
): Promise<{ ready: T } | { status: "superseded" | "timed_out" }> =>
  new Promise((resolve, reject) => {
    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (supersedeCurrentCast === supersede) supersedeCurrentCast = null;
      finish();
    };
    const supersede = () =>
      settle(() => resolve({ status: "superseded" as const }));
    const timer = setTimeout(
      () => settle(() => resolve({ status: "timed_out" as const })),
      timeoutMs,
    );
    supersedeCurrentCast = supersede;
    ready.then(
      (value) => settle(() => resolve({ ready: value })),
      (error) => settle(() => reject(error)),
    );
  });

/**
 * Casts and resolves once the receiver has a media session for the requested
 * item, has sent a load error back, or has done neither within `timeoutMs`.
 * A request holding a container is refused before anything is sent.
 *
 * Sending PlayNow only means the message left the phone. A receiver that
 * cannot reach the server fails on its first request without a word back, and
 * one that replaces playing media goes idle before loading the new item.
 *
 * The cast takes its turn when called, and `session` may still be on its way
 * (Auto measuring the bitrate): a cast made while it is replaces this one.
 * The receiver applies the bitrate a cast names as it is and keeps it for the
 * casts after it, so every cast names one, its ceiling at most.
 */
export const castToJellyfinReceiver = async (
  client: CastClient,
  session: JellyfinCastSession | Promise<JellyfinCastSession>,
  request: JellyfinCastPlayRequest,
  timeoutMs: number,
  /** True once the caller moved on, an account switch say: nothing is sent. */
  isStale?: () => boolean,
  /** The PlayNow goes out now: what the receiver reported until then is no word on this load. */
  onSending?: () => void,
): Promise<ReceiverLoadOutcome> => {
  // Refused before it counts as a cast: nothing reaches the TV, so the cast
  // still loading there is not replaced.
  refuseContainers(request.items);
  // The send goes to whatever session is current: another TV picked since
  // the cast started gets nothing.
  const movedOn = () =>
    currentCastSession()?.id !== client.sessionId || !!isStale?.();
  // A caller that moved on before the call, waking after a newer cast, would
  // replace that cast and then send nothing itself.
  if (movedOn()) return { status: "superseded" };
  const cast = ++castCount;
  supersedeCurrentCast?.();

  const sent = toReceiverRequest(request);
  const itemId = sent.items[sent.startIndex ?? 0]?.Id;
  // Every load gets a new play session, which is what tells a recast of the
  // item already on the TV from the media it replaces. Read once the receiver
  // took a PlayNow sent before this one: sent alongside it, this one could
  // load first and be replaced by it.
  const readStatus = () => client.getMediaStatus().catch(() => null);
  const earlier = earlierPlayOn(client.sessionId);
  const waited = await untilReady(
    Promise.all([session, earlier ? earlier.then(readStatus) : readStatus()]),
    timeoutMs,
  );
  if ("status" in waited) return waited;
  const [ready, status] = waited.ready;
  const previous = receiverMediaData(status);
  // A cast started while this one got ready owns the TV now: sending this one
  // after it would replace it there.
  if (cast !== castCount || movedOn()) return { status: "superseded" };
  const loadSession: JellyfinCastSession = {
    ...ready,
    castSessionId: client.sessionId,
    maxBitrate: Math.min(
      ready.maxBitrate ?? RECEIVER_UNCAPPED_BITRATE,
      RECEIVER_UNCAPPED_BITRATE,
    ),
  };

  const isThisLoad = (status: CastMediaStatus | null): boolean => {
    const media = receiverMediaData(status);
    if (!media || !status?.playerState) return false;
    if (
      previous?.playSessionId &&
      media.playSessionId === previous.playSessionId
    ) {
      return false;
    }
    return (
      !!itemId &&
      media.itemId === itemId &&
      status.playerState !== CastMediaPlayerState.IDLE
    );
  };

  return new Promise<ReceiverLoadOutcome>((resolve, reject) => {
    let settled = false;
    // Replaced or timed out, the load drops its send. Reported loaded or
    // failed first, it still sends, unless a newer cast started since: the
    // cast was asked for.
    let abandoned = false;
    // A Stop is only for a PlayNow that went out: before that the receiver still plays the earlier cast.
    let timedOut = false;
    let sentOut = false;
    const stopLateLoad = () =>
      void Promise.resolve()
        .then(() => client.stop())
        .catch(() => {});
    let stopWatchingErrors = () => {};
    let statusUpdates: { remove: () => void } | undefined;
    let sessionEvents: { remove: () => void } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Followed from before the send: a newer cast that starts while it is out waits for it.
    const endFollow = followPlayTaken(client, itemId, previous);

    // Settled by a newer cast, the PlayNow out is still the receiver's to take: the follow stays for that cast.
    const settle = (finish: () => void, keepFollow = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      statusUpdates?.remove();
      sessionEvents?.remove();
      stopWatchingErrors();
      if (!keepFollow) endFollow();
      if (supersedeCurrentCast === supersede) supersedeCurrentCast = null;
      finish();
    };
    const abandon = (status: "superseded" | "timed_out", keepFollow = false) =>
      settle(() => {
        abandoned = true;
        resolve({ status });
      }, keepFollow);
    const supersede = () => abandon("superseded", true);
    supersedeCurrentCast = supersede;

    stopWatchingErrors = watchReceiverLoadErrors(
      (error, message) =>
        settle(() => resolve({ status: "failed", error, message })),
      timeoutMs,
    );
    statusUpdates = client.onMediaStatusUpdated((status) => {
      if (isThisLoad(status)) settle(() => resolve({ status: "loaded" }));
    });
    // This phone or Stop in the sheet ends the session the load went to: nothing is coming. Android reports an
    // ended session without its id.
    sessionEvents = onCastSessionEvent(({ event, sessionId }) => {
      if (
        event === "ended" &&
        (sessionId === null || sessionId === client.sessionId)
      ) {
        abandon("superseded");
      }
    });
    // A load that did not start in time may still start later, alongside whatever the caller goes on with: the
    // receiver stops it, now if it was sent, or once the send in flight is out. The timer goes with the settle, so
    // this runs only on a load still waiting.
    timer = setTimeout(() => {
      timedOut = true;
      abandon("timed_out");
      if (sentOut) stopLateLoad();
    }, timeoutMs);

    // Opening the channel can outlast the load: timed out by then, or followed
    // by a newer cast even once settled, it sends nothing.
    playOnJellyfinReceiver(
      loadSession,
      request,
      () => abandoned || cast !== castCount || movedOn(),
      onSending,
    )
      .then((sent) => {
        sentOut = sent;
        if (!sent) {
          // Nothing went out: the follow a newer cast's settle kept ends as well.
          endFollow();
          settle(() => resolve({ status: "superseded" }));
        }
        // A newer cast by then takes the TV over: the Stop would end that one.
        else if (timedOut && cast === castCount) stopLateLoad();
      })
      .catch((error) => {
        endFollow();
        settle(() => reject(error));
      });
  });
};
