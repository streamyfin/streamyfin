/**
 * The JS face of the module's Cast support. The names follow what the app used
 * from react-native-google-cast, so the screens kept their vocabulary when the
 * library left; the values are the strings the native side emits.
 */

// Type-only: nothing of the config plugin is bundled into the app.
import type { CastReceiverChannel } from "@/plugins/withCast";

export type { CastReceiverChannel };

/** The receiver channel as the native copy holds it; a TV, which has no Cast, has none. */
export interface ReceiverChannelState {
  /** What the next launch uses; on Android, what the SDK uses now. */
  channel: CastReceiverChannel;
  /** The build's default, followed while nothing is chosen. */
  defaultChannel: CastReceiverChannel;
}

export const CastState = {
  NO_DEVICES_AVAILABLE: "noDevicesAvailable",
  NOT_CONNECTED: "notConnected",
  CONNECTING: "connecting",
  CONNECTED: "connected",
} as const;
export type CastStateValue = (typeof CastState)[keyof typeof CastState];

export const PlayServicesState = {
  SUCCESS: "success",
  MISSING: "missing",
  UPDATING: "updating",
  UPDATE_REQUIRED: "updateRequired",
  DISABLED: "disabled",
  INVALID: "invalid",
} as const;
export type PlayServicesStateValue =
  (typeof PlayServicesState)[keyof typeof PlayServicesState];

export const CastMediaPlayerState = {
  UNKNOWN: "unknown",
  IDLE: "idle",
  PLAYING: "playing",
  PAUSED: "paused",
  BUFFERING: "buffering",
  LOADING: "loading",
} as const;
export type CastMediaPlayerStateValue =
  (typeof CastMediaPlayerState)[keyof typeof CastMediaPlayerState];

/** Why an idle receiver stopped, as both SDKs name it. */
export const CastIdleReason = {
  NONE: "none",
  FINISHED: "finished",
  CANCELLED: "cancelled",
  INTERRUPTED: "interrupted",
  ERROR: "error",
} as const;
export type CastIdleReasonValue =
  (typeof CastIdleReason)[keyof typeof CastIdleReason];

export interface CastDevice {
  deviceId: string;
  friendlyName: string;
  modelName: string | null;
  /** False for a receiver without a screen: a speaker or a speaker group. */
  videoOut: boolean;
}

export interface CastSessionInfo {
  id: string;
  device: CastDevice | null;
}

export type CastSessionEvent =
  | "starting"
  | "started"
  | "startFailed"
  | "suspended"
  | "resuming"
  | "resumed"
  | "ending"
  | "ended";

export interface CastSessionEventPayload {
  event: CastSessionEvent;
  sessionId: string | null;
  /**
   * Why the session ended, or null when the user ended it: the module
   * reports no error only for a stop or a disconnect asked from this phone.
   */
  error: string | null;
  /**
   * True on an `ended` that a disconnect without stop brought: the TV still
   * plays when this session joined a receiver app already running, and has
   * closed when this session launched it. Absent otherwise, where an end
   * without an error closed the receiver app.
   */
  withoutStop?: boolean;
}

export interface CastMediaMetadata {
  title: string | null;
  subtitle: string | null;
}

export interface CastMediaInfo {
  contentId: string | null;
  /** What the receiver put on its media: item id, play session, play method. */
  customData: Record<string, unknown> | null;
  metadata: CastMediaMetadata | null;
  /** The ids of the media's text tracks; the receiver names each by its subtitle stream index. */
  textTrackIds?: number[];
}

export interface CastMediaStatus {
  playerState: CastMediaPlayerStateValue;
  /**
   * Why an idle receiver stopped: a stop, the end, another load, or a stream it could not play ("error"); "none"
   * while it plays. Both modules always send it; a status built by hand may leave it out.
   */
  idleReason?: CastIdleReasonValue;
  currentItemId: number | null;
  /** The position at the receiver's last report, which comes on events only (a seek, a pause, a buffer). */
  streamPosition: number;
  /**
   * Where the receiver is now, as the SDK estimates it from its last report, rate and time since. Only a
   * read carries it (`getMediaStatus`, `requestMediaStatus`), never a pushed status. The iOS SDK answers 0
   * once the channel is gone.
   */
  approximateStreamPosition?: number;
  /**
   * Only from `requestMediaStatus`: false when the receiver did not answer (a timeout, a failed request, or a
   * session resumed meanwhile), and the record is the report held, which falls behind while the receiver plays.
   */
  fresh?: boolean;
  playbackRate: number;
  volume: number;
  isMuted: boolean;
  mediaInfo: CastMediaInfo | null;
  customData: Record<string, unknown> | null;
  /** The tracks the receiver shows. A track switched there (its captions) changes these, not the custom data. */
  activeTrackIds?: number[];
}

/**
 * What `requestMediaStatus` answers when the receiver did not answer and no report is held, as after a resume that
 * handed the session a new client: nothing about its media. Null is the receiver answering that it has none.
 */
export interface UnansweredMediaStatus {
  fresh: false;
}

export type ReceiverMessage = Record<string, unknown> | string;

/** The code a send named for a session that is no longer current is refused with, natively. */
export const CAST_OTHER_SESSION_ERROR_CODE = "ERR_CAST_OTHER_SESSION";

export interface CastChannel {
  namespace: string;
  /** Whether the receiver had the namespace open when the channel was added. */
  connected: boolean;
  /**
   * `sessionId`: the Cast session the message is meant for. The native side refuses it, sending
   * nothing, once another session is current (`CAST_OTHER_SESSION_ERROR_CODE`); left out, it goes
   * to the current one.
   */
  sendMessage(message: ReceiverMessage, sessionId?: string): Promise<void>;
  remove(): Promise<void>;
}

/** What a screen needs from the session it casts to. */
export interface CastClient {
  sessionId: string;
  /** The status held: the receiver's last report, which comes on events only. */
  getMediaStatus(): Promise<CastMediaStatus | null>;
  /**
   * A status asked of the receiver now, which says where it is; the one held
   * when it does not answer within `timeoutMs`. Null only when it answered
   * with no media.
   */
  requestMediaStatus(
    timeoutMs: number,
  ): Promise<CastMediaStatus | UnansweredMediaStatus | null>;
  onMediaStatusUpdated(
    listener: (status: CastMediaStatus | null) => void,
  ): CastSubscription;
  play(): Promise<void>;
  pause(): Promise<void>;
  stop(): Promise<void>;
  seek(positionSeconds: number): Promise<void>;
}

export interface CastSubscription {
  remove(): void;
}

/** Where playback goes: nothing, a receiver being reached, a connected receiver, or one being left. */
export type RemoteTargetPhase = "none" | "connecting" | "connected" | "ending";

/** `playon` is another Jellyfin client, controlled through the server's sessions API; AirPlay has no engine yet. */
export type RemoteTargetKind = "cast" | "playon" | "airplay" | "local";

export interface RemoteTarget {
  kind: RemoteTargetKind;
  /** The id discovery lists: CastDevice.deviceId for a Cast target, PlayOnDevice.id for a Play On one. */
  id: string;
  name: string;
  capabilities: { volume: boolean };
}

/**
 * The target the module holds natively and publishes. JS reads it and asks for
 * a connection or a disconnection; the state itself only follows the SDK.
 */
export interface RemoteTargetState {
  state: RemoteTargetPhase;
  target: RemoteTarget | null;
  /** The SDK is reaching a session it lost, or one it resumes after a relaunch. */
  reconnecting: boolean;
  /**
   * Why the last session ended, or why a request the native side refused at once
   * left the target as it was; null when nothing went wrong, or when the user
   * ended the session.
   */
  error: string | null;
  /** The receiver's own volume, 0 to 1, as the SDK last reported it; null before it has, or with no target. */
  volume: number | null;
  /** The receiver is muted: the device, or on Android the playing stream, which is what the app mutes there. */
  muted: boolean;
  /**
   * The SDK's status code for `error`: null with no error, and for a refusal of the native side's own.
   * Each platform has its own codes (CastStatusCodes on Android, GCKErrorCode on iOS): one failure
   * comes with a different number on each.
   */
  errorCode: number | null;
  /** The receiver `error` belongs to, which may not be the target: a refused switch keeps the one that holds. */
  failedTarget: RemoteTarget | null;
}

export const NO_REMOTE_TARGET: RemoteTargetState = Object.freeze({
  state: "none",
  target: null,
  reconnecting: false,
  error: null,
  volume: null,
  muted: false,
  errorCode: null,
  failedTarget: null,
});

/**
 * Where the TV is in what it plays. `between`: an item just finished and the TV
 * fetches the next one of its list; `stopped`: stopped before the end, play
 * resumes where it was; `ended`: the list is over.
 */
export type RemotePlaybackPhase =
  | "none"
  | "loading"
  | "playing"
  | "paused"
  | "between"
  | "stopped"
  | "ended";

/**
 * What the TV plays, as the native holder publishes it: the remote engine lives
 * with the session, whatever screen is open. Track indexes are Jellyfin's, -1
 * unknown.
 */
export interface RemotePlaybackState {
  /** A session holds, suspended included, and native has a server to play from. */
  connected: boolean;
  phase: RemotePlaybackPhase;
  /** The session is suspended: what the engine holds may be stale. */
  reconnecting: boolean;
  itemId: string | null;
  positionSec: number;
  durationSec: number;
  audioIndex: number;
  subtitleIndex: number;
  /** The list the native engine cast, and where in it the TV plays, -1 when nowhere. */
  queueItemIds: string[];
  playingIndex: number;
  /** The TV holds media without the receiver's item id: another app or sender loaded it. */
  foreign: boolean;
  /** The Cast metadata's title and first image of what the TV holds, whoever loaded it. */
  title: string | null;
  imageUrl: string | null;
  /** How the receiver plays the item, from its customData: "DirectPlay", "DirectStream", "Transcode"; null unknown. */
  playMethod: string | null;
  /** What the Play On device can be asked; null for a Cast receiver, whose controls follow its own rules. */
  capabilities: PlayOnCapabilities | null;
}

export const NO_REMOTE_PLAYBACK: RemotePlaybackState = Object.freeze({
  connected: false,
  phase: "none",
  reconnecting: false,
  itemId: null,
  positionSec: 0,
  durationSec: 0,
  audioIndex: -1,
  subtitleIndex: -1,
  queueItemIds: [],
  playingIndex: -1,
  foreign: false,
  title: null,
  imageUrl: null,
  playMethod: null,
  capabilities: null,
}) as RemotePlaybackState;

/** The TV failing while no remote player is up, with the state it failed in: the closed screen can no longer say it. */
export interface RemotePlaybackFailure {
  error: string;
  state: RemotePlaybackState;
}

/** The ids of Play On devices start with it, so that none equals a Cast device's: `playon:<Jellyfin DeviceId>`. */
export const PLAY_ON_ID_PREFIX = "playon:";

/** Another Jellyfin client this user may control, as the output sheet lists it. */
export interface PlayOnDevice {
  /** `playon:<Jellyfin DeviceId>`: it stays when the client reconnects under a new session id. */
  id: string;
  name: string;
  /** The client's name, "Jellyfin Web" for one: the row's second line. */
  client: string | null;
  volume: boolean;
}

/** What the device can be asked, from its SupportedCommands and PlayState: a control it lacks is not drawn. */
export interface PlayOnCapabilities {
  seek: boolean;
  /** Next and previous. */
  skip: boolean;
  audioTracks: boolean;
  subtitleTracks: boolean;
  volume: boolean;
  mute: boolean;
  navigate: boolean;
  text: boolean;
  message: boolean;
  shuffle: boolean;
  repeat: boolean;
}

/** What a Play On device plays, which JS reads from the server and native only shows. */
export interface PlayOnPlaybackRecord {
  /** The PlayOnDevice's id; native ignores a record of a device that is not the target. */
  deviceId: string;
  phase: RemotePlaybackPhase;
  /** The device is out of reach or no longer answers: what the record says may be stale. */
  reconnecting: boolean;
  /** Stopped, by this phone or on the device, or this phone just asked for it: the remote closes on it. */
  stopRequested: boolean;
  itemId: string | null;
  title: string | null;
  imageUrl: string | null;
  playMethod: string | null;
  positionSec: number;
  durationSec: number;
  /** Jellyfin's stream indexes, -1 for none or unknown. */
  audioIndex: number;
  subtitleIndex: number;
  /** The list this phone sent, while the device plays an item of it; empty for playback started elsewhere. */
  queueItemIds: string[];
  playingIndex: number;
  /** 0 to 1; null while the device reports none. */
  volume: number | null;
  muted: boolean;
  /** A video of this server, neither live TV nor audio: the sheet offers to continue it on this phone. */
  goesOnHere: boolean;
  capabilities: PlayOnCapabilities;
}

/** The remote's navigation pad and its shuffle and repeat, by the server's own command names but for the repeats. */
export type PlayOnCommand =
  | "MoveUp"
  | "MoveDown"
  | "MoveLeft"
  | "MoveRight"
  | "Select"
  | "Back"
  | "GoHome"
  | "ToggleContextMenu"
  | "ToggleShuffle"
  | "RepeatOff"
  | "RepeatOne"
  | "RepeatAll";

/** What native asks of JS: one action per press, never the server record nor a token. */
export type PlayOnAction =
  /** The sheet opened or closed: devices are looked for only while it is active. */
  | { type: "discover"; active: boolean }
  /** Answered with `answerPlayOnLoad` under the same request id. */
  | { type: "load"; requestId: string; request: ReceiverPlayRequest }
  | { type: "play" | "pause" | "stop" | "next" | "previous" }
  | { type: "seek"; positionSec: number }
  /** By Jellyfin index; -1 turns subtitles off. */
  | { type: "audio" | "subtitle"; index: number }
  /** 0 to 1. */
  | { type: "volume"; level: number }
  | { type: "mute"; muted: boolean }
  | { type: "command"; name: PlayOnCommand }
  | { type: "text"; text: string }
  | { type: "message"; text: string };

export interface PlayOnActionPayload {
  /** The PlayOnDevice the action is for; null for `discover`. */
  deviceId: string | null;
  action: PlayOnAction;
}

/** The envelope every receiver message carries, which native needs to play from the account's server. */
export interface ReceiverServerRecord {
  serverAddress: string;
  accessToken: string;
  userId: string;
  /** The name the receiver takes as its Jellyfin device name: see `receiverNameFor`. */
  receiverName?: string;
  /** The Cast device's own id, which the receiver takes as its DeviceId instead of one made from the name. */
  receiverId?: string;
  /** Bit/s; none sends the receiver's own ceiling. */
  maxBitrate?: number;
}

/** One item of a load, as the receiver's PlayNow names it. */
export interface ReceiverPlayItem {
  id: string;
  name?: string;
  type?: string;
  mediaType?: string;
  isFolder: boolean;
}

/** What the remote engine loads on the TV: the items, where to start, and the tracks. */
export interface ReceiverPlayRequest {
  items: ReceiverPlayItem[];
  startIndex?: number;
  startPositionTicks?: number;
  mediaSourceId?: string;
  audioStreamIndex?: number;
  subtitleStreamIndex?: number;
  liveStreamId?: string;
}

/**
 * How a load ended: `superseded` when a later load replaced it, `notSent` when no
 * engine took it (no session, no server, or no module).
 */
export type RemoteLoadOutcome =
  | "loaded"
  | "superseded"
  | "timedOut"
  | "failed"
  | "notSent";

/** `error` is the receiver's code for `failed`, the reason for `notSent`. */
export interface RemoteLoadResult {
  outcome: RemoteLoadOutcome;
  error?: string;
}

/**
 * The texts of the remote's pad for a Play On device: a TV remote's keys, and what it types and shows there. The remote
 * screen opens the pad, and so does the output sheet for a device that plays nothing: both get them.
 */
export type RemotePadStringKey =
  | "remotePad"
  | "remoteUp"
  | "remoteDown"
  | "remoteLeft"
  | "remoteRight"
  | "remoteSelect"
  | "remoteBack"
  | "remoteHome"
  | "remoteMenu"
  | "remoteText"
  | "remoteMessage"
  | "remoteSend";

/** The keys of the output sheet's texts, those of OutputPickerStrings.kt and OutputPickerStrings.swift. */
export type OutputPickerStringKey =
  | RemotePadStringKey
  | "title"
  | "thisPhone"
  | "thisTablet"
  | "playing"
  | "continueHere"
  | "castCaption"
  | "searching"
  | "noDevices"
  | "playServicesMissing"
  | "playServicesUpdate"
  | "playServicesAction"
  | "connecting"
  | "cancel"
  | "connected"
  | "connectedPlayOn"
  | "reconnecting"
  | "change"
  | "mute"
  | "unmute"
  | "volume"
  | "remote"
  | "playOn"
  | "stopPlayback"
  | "disconnect"
  | "deviceGone"
  | "receiverUnavailable"
  | "network"
  | "failed"
  | "airPlay"
  | "airPlayCaption";

export type OutputPickerStrings = Record<OutputPickerStringKey, string>;

/** A frame in window coordinates, points on iOS and dp on Android, as measureInWindow gives it. */
export interface OutputPickerAnchor {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OutputPickerOptions {
  /** A key left out falls back to the sheet's own English text. */
  strings: Partial<OutputPickerStrings>;
  /** The button a popover points at on a wide window; it is centred without one. */
  anchor?: OutputPickerAnchor | null;
  /**
   * The button's native view (`findNodeHandle`), which the popover follows when the window turns or resizes;
   * `anchor` is the fallback when the view cannot be found.
   */
  anchorTag?: number | null;
  /** What plays on this device, for its row; null when nothing does. */
  playingHere?: string | null;
  /**
   * Whether this device can take the receiver's video over ("Continue here"); without it this device only stops the
   * receiver. Left out, it can.
   */
  playHere?: boolean;
}

/**
 * Asked from the sheet, after it has closed: the panel's remote, or this device chosen while the receiver plays,
 * which takes the receiver's video over here.
 */
export type OutputPickerAction = "remote" | "playHere";

export type CastNativeEvents = {
  onCastStateChanged: (payload: { state: CastStateValue }) => void;
  onDevicesChanged: (payload: { devices: CastDevice[] }) => void;
  onSessionEvent: (payload: CastSessionEventPayload) => void;
  onMediaStatusChanged: (payload: { status: CastMediaStatus | null }) => void;
  /** The raw string the receiver sent; parsing is the caller's. */
  onReceiverMessage: (payload: { namespace: string; message: string }) => void;
  /**
   * Carries the new state, sent on each change only. A listener reads
   * remoteTarget() once, when it subscribes, for the state until the first event.
   */
  onRemoteTargetChanged: (payload: RemoteTargetState) => void;
  /** Carries the new state, sent on each change but the position; remotePlayback() reads the present. */
  onRemotePlaybackChanged: (payload: RemotePlaybackState) => void;
  onRemotePlaybackFailed: (payload: RemotePlaybackFailure) => void;
  onOutputPickerAction: (payload: { action: OutputPickerAction }) => void;
  /** The Cast notification (Android) or the local player's Remote, the local player gone; kept natively too. */
  onRemotePlayerRequested: (payload: Record<string, never>) => void;
  /**
   * The output sheet's Stop stopped this receiver's media and waits, the Cast port's wait at most, for the server to
   * have the receiver's stop before it closes the receiver app: reportReceiverStopped tells it the server has it.
   */
  onReceiverStopping: (payload: { deviceId: string }) => void;
  /** A press on a control of a Play On device, or the sheet looking for such devices. */
  onPlayOnAction: (payload: PlayOnActionPayload) => void;
};
