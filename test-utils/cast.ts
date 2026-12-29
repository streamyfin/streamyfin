/**
 * Double for the native `StreamyfinCast` module as `modules/mpv-player/src/cast`
 * uses it: every function is a `jest.fn` reading a state the test owns, and
 * `addListener` records the listeners so a test can fire native events with
 * `emitCastEvent`.
 *
 * `jest.mock` factories run when the module under test is first imported, so
 * the double reads the state through a getter rather than capturing it:
 *
 *   jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
 *     __esModule: true,
 *     CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
 *   }));
 */
import {
  CAST_OTHER_SESSION_ERROR_CODE,
  type CastDevice,
  type CastMediaStatus,
  type CastNativeEvents,
  type CastSessionEvent,
  type CastSessionInfo,
  type CastStateValue,
  NO_REMOTE_PLAYBACK,
  NO_REMOTE_TARGET,
  type OutputPickerOptions,
  type PlayOnDevice,
  type PlayOnPlaybackRecord,
  type PlayServicesStateValue,
  type ReceiverPlayRequest,
  type ReceiverServerRecord,
  type RemoteLoadResult,
  type RemotePlaybackState,
  type RemoteTargetPhase,
  type RemoteTargetState,
} from "@/modules/mpv-player/src/cast/Cast.types";

/** One channel `addChannel` created; a send goes to the latest open one of its namespace. */
export interface CastDoubleChannel {
  namespace: string;
  connected: boolean;
  /** Messages sent on this channel, as the strings the native side receives. */
  sent: string[];
  removed: boolean;
}

export interface CastDoubleState {
  /** What `isAvailable()` answers: false on a TV or without Play Services. */
  available: boolean;
  castState: CastStateValue | null;
  playServicesState: PlayServicesStateValue | null;
  session: CastSessionInfo | null;
  devices: CastDevice[];
  mediaStatus: CastMediaStatus | null;
  /** What `requestMediaStatus` answers, the receiver asked now; the held status when unset. */
  freshMediaStatus: CastMediaStatus | null;
  /** Every channel `addChannel` created, in order. */
  channels: CastDoubleChannel[];
  /** Namespaces handed to `removeChannel`, in order. */
  removed: string[];
  /** Every message `sendMessage` received, in order. */
  sent: { namespace: string; message: string }[];
  /** Dialogs the module was asked to show, in order. */
  dialogs: string[];
  discoveryCalls: number;
  /** Whether a channel opened by `addChannel` reports itself connected. */
  connectOnAdd: boolean;
  /** When set, `addChannel` waits on it before creating the channel. */
  holdAdd: Promise<void> | null;
  /** When true, `addChannel` moves the session on, as a Cast session change would. */
  renewSessionOnAdd: boolean;
  /** When true, `requestMediaStatus` moves the session on while the receiver answers, and answers nothing. */
  renewSessionOnStatusRequest: boolean;
  /** When false, `requestMediaStatus` answers the held report, as after a timeout or a failed request. */
  statusRequestAnswered: boolean;
  /**
   * Android, back from a cut in which the receiver went on to other media (null: to none): it refuses the media session
   * the SDK still names, until a status asked without one tells the SDK. Undefined, nothing was missed.
   */
  missedMediaStatus: CastMediaStatus | null | undefined;
  /** A status was asked without a media session: its answer comes ahead of the next request's, refused as well. */
  missedStatusAsked: boolean;
  /** What `getRemoteTarget()` answers; none until a test sets it, whatever the session says. */
  remoteTarget: RemoteTargetState;
  /** What `connectToDevice` answers: false is a device discovery does not know. */
  connectAnswer: boolean;
  /** Device ids handed to `connectToDevice`, in order. */
  connectRequests: string[];
  /** The `stopPlayback` of each `disconnect` call, in order. */
  disconnectCalls: boolean[];
  /** Device ids handed to `reportReceiverStopped`, in order. */
  receiverStopReports: string[];
  /** Levels handed to `setTargetVolume`, in order. */
  volumeCalls: number[];
  /** Flags handed to `setTargetMuted`, in order. */
  muteCalls: boolean[];
  /** What `getRemotePlayback()` answers. */
  remotePlayback: RemotePlaybackState;
  /** Servers handed to `setRemoteServer`, in order, null for a drop. */
  remoteServerCalls: (ReceiverServerRecord | null)[];
  /** What `loadOnReceiver` answers. */
  loadAnswer: RemoteLoadResult;
  /** Loads handed to `loadOnReceiver`, in order, with the Cast session each was meant for. */
  loadCalls: {
    server: ReceiverServerRecord;
    request: ReceiverPlayRequest;
    sessionId: string | null;
  }[];
  /** What `reloadOnReceiver` answers. */
  reloadAnswer: RemoteLoadResult;
  /** Servers handed to `reloadOnReceiver`, in order. */
  reloadCalls: ReceiverServerRecord[];
  /** The subtitle index each `reloadOnReceiver` carried, null for the one the TV plays. */
  reloadSubtitles: (number | null)[];
  /** The audio index each `reloadOnReceiver` carried, null for the one the TV plays. */
  reloadAudios: (number | null)[];
  /** Directions handed to `skipOnReceiver`, in order. */
  skipCalls: ("next" | "previous")[];
  /** Tracks handed to `setRemoteAudioTrack` and `setRemoteSubtitleTrack`, in order. */
  trackCalls: { kind: "audio" | "subtitle"; index: number }[];
  /** Options handed to `presentOutputPicker`, in order. */
  outputPickerCalls: OutputPickerOptions[];
  /** What `presentOutputPicker` answers: false is a TV or a Mac. */
  outputPickerAnswer: boolean;
  /** A remote player request native keeps until JS takes it (`requestRemotePlayer`). */
  pendingRemotePlayerRequest: boolean;
  /** How long ago native says the kept request was made, in ms, when JS takes it. */
  pendingRemotePlayerRequestAgeMs: number;
  /** Lists handed to `setPlayOnDevices`, in order. */
  playOnDeviceLists: PlayOnDevice[][];
  /** Records handed to `publishPlayOnPlayback`, in order. */
  playOnRecords: PlayOnPlaybackRecord[];
  /** What `answerPlayOnLoad` was told, in order. */
  playOnLoadAnswers: { requestId: string; result: RemoteLoadResult }[];
  /** Sessions `endPlayOnSession` ended, in order. */
  playOnEnds: { deviceId: string; error: string | null }[];
  /** Listeners registered through `addListener`, by event. */
  listeners: { [K in keyof CastNativeEvents]: CastNativeEvents[K][] };
}

/** The media channel's namespace, which the SDK speaks on. */
export const CAST_DOUBLE_MEDIA_NAMESPACE = "urn:x-cast:com.google.cast.media";

export const CAST_DOUBLE_DEVICE_ID = "4f0c2b9d8e7a6b5c4d3e2f1a0b9c8d7e";

export const castDoubleDevice = (): CastDevice => ({
  deviceId: CAST_DOUBLE_DEVICE_ID,
  friendlyName: "Living Room TV",
  modelName: "Chromecast",
  videoOut: true,
});

export const createCastDoubleState = (): CastDoubleState => ({
  available: true,
  castState: "connected",
  playServicesState: "success",
  session: { id: "session-1", device: castDoubleDevice() },
  devices: [],
  mediaStatus: null,
  freshMediaStatus: null,
  channels: [],
  removed: [],
  sent: [],
  dialogs: [],
  discoveryCalls: 0,
  connectOnAdd: true,
  holdAdd: null,
  renewSessionOnAdd: false,
  renewSessionOnStatusRequest: false,
  statusRequestAnswered: true,
  missedMediaStatus: undefined,
  missedStatusAsked: false,
  remoteTarget: NO_REMOTE_TARGET,
  connectAnswer: true,
  connectRequests: [],
  disconnectCalls: [],
  receiverStopReports: [],
  volumeCalls: [],
  muteCalls: [],
  remotePlayback: NO_REMOTE_PLAYBACK,
  remoteServerCalls: [],
  loadAnswer: { outcome: "loaded" },
  loadCalls: [],
  reloadAnswer: { outcome: "loaded" },
  reloadCalls: [],
  reloadSubtitles: [],
  reloadAudios: [],
  skipCalls: [],
  trackCalls: [],
  outputPickerCalls: [],
  outputPickerAnswer: true,
  pendingRemotePlayerRequest: false,
  pendingRemotePlayerRequestAgeMs: 0,
  playOnDeviceLists: [],
  playOnRecords: [],
  playOnLoadAnswers: [],
  playOnEnds: [],
  listeners: {
    onCastStateChanged: [],
    onDevicesChanged: [],
    onSessionEvent: [],
    onMediaStatusChanged: [],
    onReceiverMessage: [],
    onRemoteTargetChanged: [],
    onRemotePlaybackChanged: [],
    onRemotePlaybackFailed: [],
    onOutputPickerAction: [],
    onRemotePlayerRequested: [],
    onReceiverStopping: [],
    onPlayOnAction: [],
  },
});

/** The double's device as a Cast target in the given phase, as the module publishes it. */
export const castDoubleTarget = (
  phase: Exclude<RemoteTargetPhase, "none">,
  device: CastDevice = castDoubleDevice(),
): RemoteTargetState => ({
  state: phase,
  target: {
    kind: "cast",
    id: device.deviceId,
    name: device.friendlyName,
    capabilities: { volume: true },
  },
  reconnecting: false,
  error: null,
  volume: null,
  muted: false,
  errorCode: null,
  failedTarget: null,
});

/** A Play On device connected, as the module publishes it. */
export const playOnDoubleTarget = (
  id = "playon:tablet",
  name = "Kitchen Tablet",
): RemoteTargetState => ({
  ...NO_REMOTE_TARGET,
  state: "connected",
  target: { kind: "playon", id, name, capabilities: { volume: true } },
});

/** A status as the native module answers it: with the SDK's estimate, which is the reported position at rest. */
const withEstimate = (status: CastMediaStatus | null): CastMediaStatus | null =>
  status && {
    ...status,
    approximateStreamPosition:
      status.approximateStreamPosition ?? status.streamPosition,
  };

/** Moves the module's target state on and publishes it, as the native hub does on a change. */
export const emitRemoteTarget = (
  state: CastDoubleState,
  target: RemoteTargetState,
): void => {
  state.remoteTarget = target;
  emitCastEvent(state, "onRemoteTargetChanged", target);
};

/** The changes native says as a target is reached from none, or in place of `from`, which ends first. */
export const targetChanges = (
  to: RemoteTargetState,
  from?: RemoteTargetState,
): RemoteTargetState[] => [
  ...(from ? [{ ...from, state: "ending" as const }] : []),
  { ...to, state: "connecting" },
  to,
];

/**
 * Says changes of the target as native does. It changes its state on its own thread and each event comes to JS in a
 * task of its own, so `remoteTarget()` is at the last change already while the first is being heard. `settle` runs the
 * work that waits between two tasks.
 */
export const sayTargetChanges = async (
  state: () => CastDoubleState,
  changes: RemoteTargetState[],
  settle: () => Promise<unknown>,
): Promise<void> => {
  state().remoteTarget = changes[changes.length - 1];
  for (const change of changes) {
    emitCastEvent(state(), "onRemoteTargetChanged", change);
    await settle();
  }
};

/**
 * A fresh double for the next test that keeps the listeners already registered. The native module lives as long as
 * the JS modules, and some subscribe once for their whole life (the receiver channel's session watch): with a fresh
 * list, the one native listener behind them stays on the double of the test before, and every event after it goes
 * unheard.
 */
export const nextCastDoubleState = (
  previous: CastDoubleState,
): CastDoubleState => ({
  ...createCastDoubleState(),
  listeners: previous.listeners,
});

/** Moves the double onto a session; the device stays unless given (null for a session without one). */
export const setCastSession = (
  state: CastDoubleState,
  id: string | null,
  device?: CastDevice | null,
): void => {
  state.session =
    id === null
      ? null
      : {
          id,
          device:
            device === undefined
              ? (state.session?.device ?? castDoubleDevice())
              : device,
        };
};

export const lastCastChannel = (state: CastDoubleState): CastDoubleChannel =>
  state.channels[state.channels.length - 1];

const openChannel = (
  state: CastDoubleState,
  namespace: string,
): CastDoubleChannel | undefined =>
  [...state.channels]
    .reverse()
    .find((channel) => channel.namespace === namespace && !channel.removed);

/** What was sent on a channel, parsed back; a message that is not JSON stays a string. */
export const sentOn = (channel: CastDoubleChannel): unknown[] =>
  channel.sent.map((message) => {
    try {
      return JSON.parse(message) as unknown;
    } catch {
      return message;
    }
  });

/** Fires every listener registered for a native event, as the module would. */
export const emitCastEvent = <K extends keyof CastNativeEvents>(
  state: CastDoubleState,
  event: K,
  payload: Parameters<CastNativeEvents[K]>[0],
): void => {
  for (const listener of [...state.listeners[event]]) {
    (listener as (value: typeof payload) => void)(payload);
  }
};

/** A session event for the current session, as the native listeners report it. */
export const emitCastSessionEvent = (
  state: CastDoubleState,
  event: CastSessionEvent,
  error: string | null = null,
  { withoutStop }: { withoutStop?: boolean } = {},
): void =>
  emitCastEvent(state, "onSessionEvent", {
    event,
    sessionId: state.session?.id ?? null,
    error,
    // Only on an end a disconnect without stop brought, as the module sends it.
    ...(withoutStop ? { withoutStop } : {}),
  });

/** The Cast notification or the local player's Remote, as native asks: the request is kept, then announced. */
export const requestRemotePlayer = (state: CastDoubleState): void => {
  state.pendingRemotePlayerRequest = true;
  emitCastEvent(state, "onRemotePlayerRequested", {});
};

/** A receiver message on a channel's namespace; the native side only ever hands over strings. */
export const receiveOnChannel = (
  state: CastDoubleState,
  channel: CastDoubleChannel,
  message: string | Record<string, unknown>,
): void =>
  emitCastEvent(state, "onReceiverMessage", {
    namespace: channel.namespace,
    message: typeof message === "string" ? message : JSON.stringify(message),
  });

export const castDoubleModule = (state: () => CastDoubleState) => ({
  isAvailable: jest.fn(() => state().available),
  getCastState: jest.fn(() => state().castState),
  getPlayServicesState: jest.fn(() => state().playServicesState),
  showPlayServicesErrorDialog: jest.fn(async (value: string) => {
    state().dialogs.push(`playServices:${value}`);
  }),
  getDevices: jest.fn(() => state().devices),
  startDiscovery: jest.fn(async () => {
    state().discoveryCalls += 1;
  }),
  stopDiscovery: jest.fn(async () => {}),
  // A fresh object per call, as the native bridge hands one over.
  getCurrentSession: jest.fn(() => {
    const session = state().session;
    return session ? { ...session } : null;
  }),
  // A fresh object per call, as the native bridge hands one over.
  getRemoteTarget: jest.fn(() => ({ ...state().remoteTarget })),
  connectToDevice: jest.fn(async (deviceId: string) => {
    state().connectRequests.push(deviceId);
    return state().connectAnswer;
  }),
  disconnect: jest.fn(async (stopPlayback: boolean) => {
    state().disconnectCalls.push(stopPlayback);
  }),
  reportReceiverStopped: jest.fn(async (deviceId: string) => {
    state().receiverStopReports.push(deviceId);
  }),
  setTargetVolume: jest.fn(async (level: number) => {
    state().volumeCalls.push(level);
  }),
  setTargetMuted: jest.fn(async (muted: boolean) => {
    state().muteCalls.push(muted);
  }),
  // A fresh object per call, as the native bridge hands one over.
  getRemotePlayback: jest.fn(() => ({ ...state().remotePlayback })),
  setRemoteServer: jest.fn(async (server: ReceiverServerRecord | null) => {
    state().remoteServerCalls.push(server);
  }),
  loadOnReceiver: jest.fn(
    async (
      server: ReceiverServerRecord,
      request: ReceiverPlayRequest,
      sessionId: string | null,
    ) => {
      state().loadCalls.push({ server, request, sessionId });
      return { ...state().loadAnswer };
    },
  ),
  reloadOnReceiver: jest.fn(
    async (
      server: ReceiverServerRecord,
      subtitleStreamIndex: number | null,
      audioStreamIndex: number | null,
    ) => {
      state().reloadCalls.push(server);
      state().reloadSubtitles.push(subtitleStreamIndex);
      state().reloadAudios.push(audioStreamIndex);
      return { ...state().reloadAnswer };
    },
  ),
  skipOnReceiver: jest.fn(async (direction: "next" | "previous") => {
    state().skipCalls.push(direction);
  }),
  setRemoteAudioTrack: jest.fn(async (index: number) => {
    state().trackCalls.push({ kind: "audio", index });
  }),
  setRemoteSubtitleTrack: jest.fn(async (index: number) => {
    state().trackCalls.push({ kind: "subtitle", index });
  }),
  consumePendingRemotePlayerRequest: jest.fn(() => {
    const kept = state().pendingRemotePlayerRequest;
    state().pendingRemotePlayerRequest = false;
    return kept ? state().pendingRemotePlayerRequestAgeMs : null;
  }),
  presentOutputPicker: jest.fn(async (options: OutputPickerOptions) => {
    state().outputPickerCalls.push(options);
    return state().outputPickerAnswer;
  }),
  dismissOutputPicker: jest.fn(async () => {}),
  setPlayOnDevices: jest.fn(async (devices: PlayOnDevice[]) => {
    state().playOnDeviceLists.push(devices);
  }),
  publishPlayOnPlayback: jest.fn(async (record: PlayOnPlaybackRecord) => {
    state().playOnRecords.push(record);
  }),
  answerPlayOnLoad: jest.fn(
    async (requestId: string, result: RemoteLoadResult) => {
      state().playOnLoadAnswers.push({ requestId, result });
    },
  ),
  endPlayOnSession: jest.fn(async (deviceId: string, error: string | null) => {
    state().playOnEnds.push({ deviceId, error });
  }),
  addChannel: jest.fn(async (namespace: string) => {
    const current = state();
    if (current.holdAdd) await current.holdAdd;
    if (current.renewSessionOnAdd && current.session) {
      current.session = {
        ...current.session,
        id: `${current.session.id}-renewed`,
      };
    }
    current.channels.push({
      namespace,
      connected: current.connectOnAdd,
      sent: [],
      removed: false,
    });
    return { namespace, connected: current.connectOnAdd };
  }),
  removeChannel: jest.fn(async (namespace: string) => {
    const current = state();
    const channel = openChannel(current, namespace);
    if (channel) channel.removed = true;
    current.removed.push(namespace);
  }),
  // The native side refuses, sending nothing, a message named for a session that is no longer current.
  sendMessage: jest.fn(
    async (namespace: string, message: string, sessionId?: string | null) => {
      const current = state();
      if (sessionId && current.session?.id !== sessionId) {
        throw Object.assign(new Error("Cast send named another session"), {
          code: CAST_OTHER_SESSION_ERROR_CODE,
        });
      }
      current.sent.push({ namespace, message });
      openChannel(current, namespace)?.sent.push(message);
      if (namespace !== CAST_DOUBLE_MEDIA_NAMESPACE) return;
      const { type, mediaSessionId } = JSON.parse(message);
      if (type === "GET_STATUS" && mediaSessionId === undefined) {
        current.missedStatusAsked = true;
      }
    },
  ),
  // The native side acts only on the session a transport call names, and adds the SDK's estimate to every record.
  getMediaStatus: jest.fn(async (sessionId?: string) =>
    sessionId && state().session?.id !== sessionId
      ? null
      : withEstimate(state().mediaStatus),
  ),
  // A renewed session has no client of the one asked, which cannot answer, as natively. Null is only the receiver
  // answering that it has no media.
  requestMediaStatus: jest.fn(async (sessionId: string, _timeoutMs: number) => {
    const current = state();
    const unanswered = { fresh: false } as const;
    if (current.session?.id !== sessionId) return unanswered;
    if (current.renewSessionOnStatusRequest && current.session) {
      current.session = {
        ...current.session,
        id: `${current.session.id}-renewed`,
      };
      return unanswered;
    }
    if (current.missedMediaStatus !== undefined) {
      if (current.missedStatusAsked) {
        const status = current.missedMediaStatus;
        current.mediaStatus = status;
        current.missedMediaStatus = undefined;
        emitCastEvent(current, "onMediaStatusChanged", { status });
        if (current.session?.id !== sessionId) return unanswered;
      }
      const held = withEstimate(current.mediaStatus);
      return held ? { ...held, fresh: false } : unanswered;
    }
    // An answer becomes the status the client holds, as the SDK keeps the last one the receiver sent.
    if (current.statusRequestAnswered && current.freshMediaStatus) {
      current.mediaStatus = current.freshMediaStatus;
    }
    const answer = withEstimate(
      current.statusRequestAnswered
        ? (current.freshMediaStatus ?? current.mediaStatus)
        : current.mediaStatus,
    );
    if (!answer) return current.statusRequestAnswered ? null : unanswered;
    return { ...answer, fresh: current.statusRequestAnswered };
  }),
  play: jest.fn(async (_sessionId?: string) => {}),
  pause: jest.fn(async (_sessionId?: string) => {}),
  stop: jest.fn(async (_sessionId?: string) => {}),
  seek: jest.fn(async (_positionSeconds: number, _sessionId?: string) => {}),
  addListener: jest.fn(
    <K extends keyof CastNativeEvents>(
      event: K,
      listener: CastNativeEvents[K],
    ) => {
      state().listeners[event].push(listener);
      return {
        remove: () => {
          const list = state().listeners[event];
          const index = list.indexOf(listener);
          if (index >= 0) list.splice(index, 1);
        },
      };
    },
  ),
});
