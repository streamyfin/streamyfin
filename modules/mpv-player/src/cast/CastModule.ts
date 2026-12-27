import { type NativeModule, requireNativeModule } from "expo";
import type {
  CastDevice,
  CastMediaStatus,
  CastNativeEvents,
  CastReceiverChannel,
  CastSessionInfo,
  CastStateValue,
  OutputPickerOptions,
  PlayOnDevice,
  PlayOnPlaybackRecord,
  PlayServicesStateValue,
  ReceiverChannelState,
  ReceiverPlayRequest,
  ReceiverServerRecord,
  RemoteLoadResult,
  RemotePlaybackState,
  RemoteTargetState,
  UnansweredMediaStatus,
} from "./Cast.types";

export declare class CastNativeModule extends NativeModule<CastNativeEvents> {
  /** False on a TV, on Catalyst and on an Android without Play Services. */
  isAvailable(): boolean;
  getCastState(): CastStateValue | null;
  getPlayServicesState(): PlayServicesStateValue | null;
  /** Null on a TV. */
  getReceiverChannel(): ReceiverChannelState | null;
  /** Keeps the choice natively, null to follow the build's default again. iOS applies it at the next launch;
   * Android at once, which ends a cast in progress when the receiver changes. */
  setReceiverChannel(
    channel: CastReceiverChannel | null,
  ): Promise<ReceiverChannelState | null>;
  /** Absent from the tvOS stub, and called without isAvailable() first. */
  showPlayServicesErrorDialog?(state: PlayServicesStateValue): Promise<void>;
  getDevices(): CastDevice[];
  startDiscovery(): Promise<void>;
  stopDiscovery(): Promise<void>;
  getCurrentSession(): CastSessionInfo | null;
  getRemoteTarget(): RemoteTargetState;
  /** False when discovery does not know the device; otherwise the state follows the session events. */
  connectToDevice(deviceId: string): Promise<boolean>;
  /** Ends the session, or a connection the SDK has not started yet. */
  disconnect(stopPlayback: boolean): Promise<void>;
  /** The server has the stop of that receiver, which a Stop waits for before it closes the receiver app. */
  reportReceiverStopped(deviceId: string): Promise<void>;
  /** The connected receiver's own volume, 0 to 1; the state follows what the SDK reports back. */
  setTargetVolume(level: number): Promise<void>;
  setTargetMuted(muted: boolean): Promise<void>;
  /** What the TV plays, as the native holder of the remote engine publishes it. */
  getRemotePlayback(): RemotePlaybackState;
  /** The account's server for the remote engine; null drops the engine, sending nothing to the TV. */
  setRemoteServer(server: ReceiverServerRecord | null): Promise<void>;
  /**
   * Loads on the TV through the session's engine; resolves when the load settles. `sessionId`: the session meant,
   * not sent once another is current; null for the current one.
   */
  loadOnReceiver(
    server: ReceiverServerRecord,
    request: ReceiverPlayRequest,
    sessionId: string | null,
  ): Promise<RemoteLoadResult>;
  /**
   * Reloads what the TV plays under this server, from where it is; resolves once it settles, as a load. The audio
   * index goes only with a subtitle.
   */
  reloadOnReceiver(
    server: ReceiverServerRecord,
    subtitleStreamIndex: number | null,
    audioStreamIndex: number | null,
  ): Promise<RemoteLoadResult>;
  /** Next or previous inside the receiver's queue, through the session's engine. */
  skipOnReceiver(direction: "next" | "previous"): Promise<void>;
  /** The audio track the TV plays, by Jellyfin index, through the session's engine. */
  setRemoteAudioTrack(index: number): Promise<void>;
  /** The subtitle the TV shows, by Jellyfin index, -1 for none, through the session's engine. */
  setRemoteSubtitleTrack(index: number): Promise<void>;
  /**
   * A remote player request native kept (the app started from the notification): how long ago it was made, in ms,
   * once, then null.
   */
  consumePendingRemotePlayerRequest(): number | null;
  /** The output sheet: true once on screen, false on a TV or a Mac, which have none. */
  presentOutputPicker(options: OutputPickerOptions): Promise<boolean>;
  /** Closes the output sheet at once, for a player about to open over it. */
  dismissOutputPicker(): Promise<void>;
  /** The Jellyfin clients the sheet lists next to the Cast receivers. The Play On calls work without Cast too. */
  setPlayOnDevices(devices: PlayOnDevice[]): Promise<void>;
  /** What the connected Play On device plays; ignored for any other device. */
  publishPlayOnPlayback(record: PlayOnPlaybackRecord): Promise<void>;
  /** How the load of a `load` action ended. */
  answerPlayOnLoad(requestId: string, result: RemoteLoadResult): Promise<void>;
  /** The device is gone: its session ends natively, with this error or as if the user had ended it. */
  endPlayOnSession(deviceId: string, error: string | null): Promise<void>;
  addChannel(
    namespace: string,
  ): Promise<{ namespace: string; connected: boolean }>;
  removeChannel(namespace: string): Promise<void>;
  /** `sessionId`: the session meant, refused once another is current; null for the current one. */
  sendMessage(
    namespace: string,
    message: string,
    sessionId: string | null,
  ): Promise<void>;
  /** Transport calls name the session they were meant for; another current session ignores them. */
  getMediaStatus(sessionId?: string): Promise<CastMediaStatus | null>;
  /** Asks the receiver for its status and answers with it, or with the one held after `timeoutMs`. */
  requestMediaStatus(
    sessionId: string,
    timeoutMs: number,
  ): Promise<CastMediaStatus | UnansweredMediaStatus | null>;
  play(sessionId?: string): Promise<void>;
  pause(sessionId?: string): Promise<void>;
  stop(sessionId?: string): Promise<void>;
  seek(positionSeconds: number, sessionId?: string): Promise<void>;
}

// The Cast support ships with the module on every platform it is built for
// (tvOS gets a stub that answers unavailable), but a bundle can still load
// where the module is absent, web for one. Resolved optionally so importing
// this file never crashes, same pattern as NativePlayerPresentation.
let native: CastNativeModule | null = null;
try {
  native = requireNativeModule<CastNativeModule>("StreamyfinCast");
} catch {
  native = null;
}

export const CastNative: CastNativeModule | null = native;
