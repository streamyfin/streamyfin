import { Platform } from "react-native";
import type {
  CastChannel,
  CastClient,
  CastDevice,
  CastMediaStatus,
  CastNativeEvents,
  CastSessionEventPayload,
  CastSessionInfo,
  CastStateValue,
  CastSubscription,
  OutputPickerAction,
  OutputPickerOptions,
  PlayServicesStateValue,
  ReceiverMessage,
  RemoteTargetState,
  UnansweredMediaStatus,
} from "./Cast.types";
import { NO_REMOTE_TARGET } from "./Cast.types";
import { CastNative, type CastNativeModule } from "./CastModule";

const UNAVAILABLE = "Cast is not available on this platform";

/**
 * The module when it can cast, else null: every call through it turns into a no-op. Not for the target, its volume and
 * the remote player's requests: a Play On device is one without Cast too, so those ask the module itself.
 */
const native = (): CastNativeModule | null =>
  CastNative?.isAvailable() ? CastNative : null;

export const castState = (): CastStateValue | null =>
  native()?.getCastState() ?? null;

// The module itself, not native(): Android answers unavailable for as long as
// Play Services are not SUCCESS, which is exactly when these two are needed.
export const playServicesState = (): PlayServicesStateValue | null =>
  CastNative?.getPlayServicesState() ?? null;

export const showPlayServicesErrorDialog = (
  state: PlayServicesStateValue,
): Promise<void> =>
  CastNative?.showPlayServicesErrorDialog?.(state) ?? Promise.resolve();

export const castDevices = (): CastDevice[] => native()?.getDevices() ?? [];

export const startCastDiscovery = (): Promise<void> =>
  native()?.startDiscovery() ?? Promise.resolve();

export const stopCastDiscovery = (): Promise<void> =>
  native()?.stopDiscovery() ?? Promise.resolve();

export const currentCastSession = (): CastSessionInfo | null =>
  native()?.getCurrentSession() ?? null;

export const remoteTarget = (): RemoteTargetState =>
  CastNative?.getRemoteTarget() ?? NO_REMOTE_TARGET;

/** What holds the target connected: a Cast session, or a Play On device, which has none of its own. */
export interface RemoteSession {
  /** Another one once the target was let go of, or its Cast session started anew. */
  id: string;
  /** What a load names, so that native sends it to no other Cast session; null for a Play On device. */
  castSessionId: string | null;
  device: Pick<CastDevice, "deviceId" | "friendlyName" | "modelName"> | null;
}

/**
 * The session of the connected target, of either kind. Null with none, while a Cast session is suspended, and for the
 * moment iOS takes to give a TV that just connected its session.
 */
export const currentRemoteSession = (): RemoteSession | null => {
  const { state, target } = remoteTarget();
  if (state === "connected" && target?.kind === "playon") {
    return {
      id: target.id,
      castSessionId: null,
      device: {
        deviceId: target.id,
        friendlyName: target.name,
        modelName: null,
      },
    };
  }
  const session = currentCastSession();
  return session && { ...session, castSessionId: session.id };
};

/**
 * Asks for a connection to a device the output sheet lists, a Cast receiver or
 * a Play On device, without the SDK's dialog. False when the device is
 * unknown; otherwise the outcome arrives through onRemoteTargetChanged.
 */
export const connectToCastDevice = (deviceId: string): Promise<boolean> =>
  CastNative?.connectToDevice(deviceId) ?? Promise.resolve(false);

/**
 * Ends the session. `stopPlayback` (true unless set) also closes the receiver
 * app. False keeps it playing only when this session joined a receiver app
 * already running: the session that launched it stops it at its end on both
 * platforms, whatever it asks. The `ended` that follows carries `withoutStop`.
 * A Play On device plays on whenever it is not asked to stop.
 */
export const disconnectRemoteTarget = ({
  stopPlayback = true,
}: {
  stopPlayback?: boolean;
} = {}): Promise<void> =>
  CastNative?.disconnect(stopPlayback) ?? Promise.resolve();

/**
 * Sets the connected receiver's own volume, 0 to 1, and does nothing without a
 * connected target. The state's volume follows once the receiver reports it.
 * Android sets it in the Cast route's steps, 20 on a Chromecast.
 */
export const setRemoteTargetVolume = (level: number): Promise<void> =>
  CastNative?.setTargetVolume(level) ?? Promise.resolve();

/**
 * Mutes the connected receiver: the device on iOS, the playing stream on
 * Android, where the device's mute through the session would stop it following
 * the receiver. The stream's needs media loaded.
 */
export const setRemoteTargetMuted = (muted: boolean): Promise<void> =>
  CastNative?.setTargetMuted(muted) ?? Promise.resolve();

/**
 * Takes the remote player request native kept while JS did not listen (the app started from the Cast
 * notification): how long ago it was made, in ms, once, then null. The event and the mount both take it, so one
 * opens the player.
 */
export const consumePendingRemotePlayerRequest = (): number | null =>
  CastNative?.consumePendingRemotePlayerRequest() ?? null;

/**
 * Opens the output sheet: this device, the Cast receivers, and AirPlay on iOS.
 * True once it is on screen, false without the module, on a TV and on a Mac.
 * The module itself, not native(): without Play Services the sheet is where
 * Android says so and offers the fix.
 */
export const presentOutputPicker = (
  options: OutputPickerOptions,
): Promise<boolean> =>
  CastNative?.presentOutputPicker(options) ?? Promise.resolve(false);

/**
 * Closes the output sheet at once, letting go of its discovery: a player about to open over it (the music player
 * after a queue moved from it) is presented from the screen under it. Nothing to do when it is not up.
 */
export const dismissOutputPicker = (): Promise<void> =>
  CastNative?.dismissOutputPicker() ?? Promise.resolve();

type EventName = keyof CastNativeEvents;
type Listener<K extends EventName> = CastNativeEvents[K];

const listeners: { [K in EventName]: Set<Listener<K>> } = {
  onCastStateChanged: new Set(),
  onDevicesChanged: new Set(),
  onSessionEvent: new Set(),
  onMediaStatusChanged: new Set(),
  onReceiverMessage: new Set(),
  onRemoteTargetChanged: new Set(),
  onRemotePlaybackChanged: new Set(),
  onRemotePlaybackFailed: new Set(),
  onOutputPickerAction: new Set(),
  onRemotePlayerRequested: new Set(),
  onReceiverStopping: new Set(),
  onPlayOnAction: new Set(),
};
const nativeSubscriptions: Partial<Record<EventName, CastSubscription>> = {};

/**
 * One native subscription per event, shared by every JS listener and released
 * with the last of them: the module only emits while something observes it,
 * and a listener dropped by one screen must not silence another.
 */
const subscribe = <K extends EventName>(
  event: K,
  listener: Listener<K>,
): CastSubscription => {
  // The module itself, not native(): a subscription made while Cast is
  // unavailable (Play Services updating) has to hear the events once it is.
  const module = CastNative;
  if (!module) return { remove() {} };

  const set = listeners[event] as Set<Listener<K>>;
  if (!nativeSubscriptions[event]) {
    nativeSubscriptions[event] = module.addListener(event, ((
      payload: Parameters<Listener<K>>[0],
    ) => {
      for (const current of [...set]) {
        (current as (value: typeof payload) => void)(payload);
      }
    }) as Listener<K>);
  }
  set.add(listener);

  return {
    remove() {
      set.delete(listener);
      if (set.size === 0) {
        nativeSubscriptions[event]?.remove();
        delete nativeSubscriptions[event];
      }
    },
  };
};

/** The shared subscription, for the module's other files (remotePlayback.ts). */
export { subscribe as subscribeToCast };

export const onCastStateChanged = (
  listener: (state: CastStateValue) => void,
): CastSubscription =>
  subscribe("onCastStateChanged", ({ state }) => listener(state));

export const onCastDevicesChanged = (
  listener: (devices: CastDevice[]) => void,
): CastSubscription =>
  subscribe("onDevicesChanged", ({ devices }) => listener(devices));

export const onCastSessionEvent = (
  listener: (payload: CastSessionEventPayload) => void,
): CastSubscription =>
  // Wrapped like the others: the set would merge two subscriptions of one function.
  subscribe("onSessionEvent", (payload) => listener(payload));

export const onCastMediaStatusChanged = (
  listener: (status: CastMediaStatus | null) => void,
): CastSubscription =>
  subscribe("onMediaStatusChanged", ({ status }) => listener(status));

export const onRemoteTargetChanged = (
  listener: (state: RemoteTargetState) => void,
): CastSubscription =>
  subscribe("onRemoteTargetChanged", (state) => listener(state));

/**
 * The output sheet's Stop stopped this receiver's media and waits for the server to have the receiver's own stop
 * before it closes the receiver app: on the Google TV Streamer, closing it first drops that stop. The wait is
 * bounded natively; reportReceiverStopped ends it sooner.
 */
export const onReceiverStopping = (
  listener: (deviceId: string) => void,
): CastSubscription =>
  subscribe("onReceiverStopping", ({ deviceId }) => listener(deviceId));

/** The server has the stop of that receiver: a Stop waiting for it closes the receiver app now. */
export const reportReceiverStopped = (deviceId: string): Promise<void> =>
  native()?.reportReceiverStopped(deviceId) ?? Promise.resolve();

/**
 * What the sheet asked of the app: the remote (its connected panel), or this device's video while the receiver
 * plays (Continue here). The sheet has closed by then.
 */
export const onOutputPickerAction = (
  listener: (action: OutputPickerAction) => void,
): CastSubscription =>
  subscribe("onOutputPickerAction", ({ action }) => listener(action));

/** The remote player asked from native: the Cast notification, the local player's Remote. */
export const onRemotePlayerRequested = (
  listener: () => void,
): CastSubscription => subscribe("onRemotePlayerRequested", () => listener());

/**
 * Opens a custom channel on the current session and hands every message the
 * receiver sends on it, as the raw string, to `onMessage`. `connected` says
 * whether the receiver had the namespace open at that moment; a channel on a
 * session that has since changed hears nothing, which is the caller's to track.
 */
export const addCastChannel = async (
  namespace: string,
  onMessage: (message: ReceiverMessage) => void,
): Promise<CastChannel> => {
  const module = native();
  if (!module) {
    return {
      namespace,
      connected: false,
      sendMessage: () => Promise.reject(new Error(UNAVAILABLE)),
      remove: () => Promise.resolve(),
    };
  }

  // The receiver can answer the moment the namespace opens natively, before
  // addChannel has returned to JS: the listener has to be there first.
  const subscription = subscribe("onReceiverMessage", (payload) => {
    if (payload.namespace === namespace) onMessage(payload.message);
  });
  let info: { namespace: string; connected: boolean };
  try {
    info = await module.addChannel(namespace);
  } catch (error) {
    subscription.remove();
    // A namespace the native side kept from the failed open would make the
    // next open skip registering it, and the receiver would go unheard. The
    // caller still gets why the open failed, whatever the removal does.
    await module.removeChannel(namespace).catch(() => {});
    throw error;
  }

  return {
    namespace,
    connected: info.connected,
    sendMessage: (message, sessionId) =>
      module.sendMessage(
        namespace,
        typeof message === "string" ? message : JSON.stringify(message),
        sessionId ?? null,
      ),
    remove: async () => {
      subscription.remove();
      await module.removeChannel(namespace);
    },
  };
};

const MEDIA_NAMESPACE = "urn:x-cast:com.google.cast.media";

/**
 * Past any number the Android SDK gives its own requests, which start under 655 360 000 and go up by one: the answer
 * to this one settles none of them.
 */
const UNNAMED_STATUS_REQUEST_ID = 2_147_483_647;

/**
 * The status asked of the receiver, by an Android SDK that can be behind it: back from a cut, it names the media
 * session it held, and a receiver that went on to its next track refuses it, as it refuses every pause. Asked once
 * without a name, the receiver says all it plays, which the SDK takes in. The iOS SDK drops what it held with the
 * connection, and names none.
 */
const requestStatus = async (
  own: () => CastNativeModule | null,
  sessionId: string,
  timeoutMs: number,
): Promise<CastMediaStatus | UnansweredMediaStatus | null> => {
  const deadline = performance.now() + timeoutMs;
  const ask = (waitMs: number) =>
    // Another session by then: the one asked can no longer answer, which is not the receiver saying it has no media.
    own()?.requestMediaStatus(sessionId, waitMs) ??
    Promise.resolve({ fresh: false } as const);

  const status = await ask(timeoutMs);
  const module = own();
  const leftMs = deadline - performance.now();
  // Unanswered at the end of the wait, or with nothing held to name: not a refusal.
  const refused =
    status?.fresh === false && "playerState" in status && leftMs > 0;
  if (Platform.OS !== "android" || !module || !refused) return status;

  let heard = false;
  const updates = onCastMediaStatusChanged(() => {
    heard = true;
  });
  try {
    const message = {
      type: "GET_STATUS",
      requestId: UNNAMED_STATUS_REQUEST_ID,
    };
    // One that fails brings no status, which is what is looked at.
    module
      .sendMessage(MEDIA_NAMESPACE, JSON.stringify(message), sessionId)
      .catch(() => {});
    // Sent right behind it, this one still names the old media session: its refusal says the answer is in, within a
    // wait native keeps, where Android holds the timers of an app in the background.
    const again = await ask(leftMs);
    if (!heard || !own() || again?.fresh !== false) return again;
    return "playerState" in again ? { ...again, fresh: true } : null;
  } finally {
    updates.remove();
  }
};

/** The client of a session: media status and transport, nothing about discovery. */
export const castClientFor = (
  session: Pick<CastSessionInfo, "id">,
): CastClient => {
  // The native transport acts on whatever session is current: a client kept
  // across an await must not drive the next TV, as the library's client, bound
  // to one remote media client, never did.
  const own = (): CastNativeModule | null =>
    currentCastSession()?.id === session.id ? native() : null;
  return {
    sessionId: session.id,
    getMediaStatus: () =>
      own()?.getMediaStatus(session.id) ?? Promise.resolve(null),
    requestMediaStatus: (timeoutMs) =>
      requestStatus(own, session.id, timeoutMs),
    onMediaStatusUpdated: (listener) =>
      onCastMediaStatusChanged((status) => {
        if (own()) listener(status);
      }),
    play: () => own()?.play(session.id) ?? Promise.resolve(),
    pause: () => own()?.pause(session.id) ?? Promise.resolve(),
    stop: () => own()?.stop(session.id) ?? Promise.resolve(),
    seek: (positionSeconds) =>
      own()?.seek(positionSeconds, session.id) ?? Promise.resolve(),
  };
};
