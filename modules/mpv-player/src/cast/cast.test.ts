import {
  CAST_DOUBLE_MEDIA_NAMESPACE,
  type CastDoubleState,
  castDoubleDevice,
  castDoubleTarget,
  createCastDoubleState,
  emitCastEvent,
  emitRemoteTarget,
  playOnDoubleTarget,
  requestRemotePlayer,
} from "@/test-utils/cast";
import { stubReactNative } from "@/test-utils/reactNative";
import {
  type CastMediaStatus,
  NO_REMOTE_TARGET,
  type RemoteTargetState,
} from "./Cast.types";
import { CastNative } from "./CastModule";
import {
  addCastChannel,
  castClientFor,
  castDevices,
  castState,
  connectToCastDevice,
  consumePendingRemotePlayerRequest,
  currentCastSession,
  currentRemoteSession,
  disconnectRemoteTarget,
  onCastSessionEvent,
  onOutputPickerAction,
  onReceiverStopping,
  onRemotePlayerRequested,
  onRemoteTargetChanged,
  playServicesState,
  presentOutputPicker,
  remoteTarget,
  reportReceiverStopped,
  setRemoteTargetMuted,
  setRemoteTargetVolume,
  showPlayServicesErrorDialog,
} from "./cast";

let mockCast: CastDoubleState = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  // The factory runs before this file's body, so the state is read lazily.
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));

const NAMESPACE = "urn:x-cast:com.connectsdk";

const status = (
  playerState: CastMediaStatus["playerState"],
): CastMediaStatus => ({
  playerState,
  currentItemId: 1,
  streamPosition: 0,
  playbackRate: 1,
  volume: 1,
  isMuted: false,
  mediaInfo: null,
  customData: null,
});

beforeEach(() => {
  mockCast = createCastDoubleState();
});

test("every call is a no-op when the module says it is unavailable", async () => {
  mockCast.available = false;

  expect(castState()).toBeNull();
  expect(castDevices()).toEqual([]);
  expect(currentCastSession()).toBeNull();
  expect(consumePendingRemotePlayerRequest()).toBeNull();

  const channel = await addCastChannel(NAMESPACE, () => {});
  expect(channel.connected).toBe(false);
  await expect(channel.sendMessage("hi")).rejects.toThrow(
    "Cast is not available on this platform",
  );
  expect(mockCast.channels).toHaveLength(0);

  // The listener still reaches the module: it emits nothing while unavailable
  // and starts to once Play Services are back, without a new subscription.
  const subscription = onCastSessionEvent(() => {});
  expect(mockCast.listeners.onSessionEvent).toHaveLength(1);
  subscription.remove();
  expect(mockCast.listeners.onSessionEvent).toHaveLength(0);
});

test("Play Services report their state and show their dialog while Cast is unavailable", async () => {
  // Android answers unavailable whenever Play Services are not SUCCESS: this is
  // the only pairing it produces, and the one both calls are made for.
  mockCast.available = false;
  mockCast.playServicesState = "updating";

  expect(playServicesState()).toBe("updating");
  await showPlayServicesErrorDialog("updating");
  expect(mockCast.dialogs).toEqual(["playServices:updating"]);
});

test("addCastChannel registers the receiver listener for its namespace only", async () => {
  const received: unknown[] = [];
  const channel = await addCastChannel(NAMESPACE, (message) =>
    received.push(message),
  );

  emitCastEvent(mockCast, "onReceiverMessage", {
    namespace: "urn:x-cast:other",
    message: "{}",
  });
  emitCastEvent(mockCast, "onReceiverMessage", {
    namespace: NAMESPACE,
    message: '{"type":"playbackstart"}',
  });

  // The raw string reaches the listener; parsing is the receiver module's job.
  expect(received).toEqual(['{"type":"playbackstart"}']);
  await channel.remove();
});

test("a channel's remove drops its listener and the native channel", async () => {
  const received: unknown[] = [];
  const channel = await addCastChannel(NAMESPACE, (message) =>
    received.push(message),
  );

  await channel.remove();
  emitCastEvent(mockCast, "onReceiverMessage", {
    namespace: NAMESPACE,
    message: "{}",
  });

  expect(received).toEqual([]);
  expect(mockCast.removed).toEqual([NAMESPACE]);
  expect(mockCast.listeners.onReceiverMessage).toHaveLength(0);
});

test("sendMessage stringifies an object once and sends a string as is", async () => {
  const channel = await addCastChannel(NAMESPACE, () => {});

  await channel.sendMessage({ command: "Pause", options: {} });
  await channel.sendMessage("raw");

  expect(mockCast.sent).toEqual([
    { namespace: NAMESPACE, message: '{"command":"Pause","options":{}}' },
    { namespace: NAMESPACE, message: "raw" },
  ]);
  await channel.remove();
});

// The native side sends only on the session a message names: the current one may have changed between the JS
// check and the main-queue run, and a load meant for one TV must not reach the next.
test("sendMessage names the session it is meant for to the native send", async () => {
  const native = jest.requireMock(
    "@/modules/mpv-player/src/cast/CastModule",
  ).CastNative;
  const channel = await addCastChannel(NAMESPACE, () => {});

  await channel.sendMessage("named", "session-1");
  await channel.sendMessage("unnamed");

  expect(native.sendMessage.mock.calls).toEqual([
    [NAMESPACE, "named", "session-1"],
    [NAMESPACE, "unnamed", null],
  ]);
  await channel.remove();
});

// The receiver reports on events only: a status asked of it now says where it is, within the wait given.
test("castClientFor asks its own session's receiver for a fresh status", async () => {
  const native = jest.requireMock(
    "@/modules/mpv-player/src/cast/CastModule",
  ).CastNative;
  mockCast.mediaStatus = status("playing");
  mockCast.freshMediaStatus = status("paused");
  const client = castClientFor(mockCast.session!);

  // As the native module answers: with the SDK's estimate, and whether the receiver answered.
  await expect(client.requestMediaStatus(2_000)).resolves.toEqual({
    ...status("paused"),
    approximateStreamPosition: 0,
    fresh: true,
  });
  expect(native.requestMediaStatus).toHaveBeenLastCalledWith(
    "session-1",
    2_000,
  );

  // Another session cannot answer for the one asked: not answered, which null (no media) would not say.
  mockCast.session = { id: "session-2", device: castDoubleDevice() };
  await expect(client.requestMediaStatus(2_000)).resolves.toEqual({
    fresh: false,
  });
});

// The TV went on to its next track while the network was cut (#2751): the Android SDK went on naming the media session
// before it, and the TV refused its status requests, Pause and Play until that track ended.
describe("a receiver on other media since a cut", () => {
  const film = {
    ...status("playing"),
    streamPosition: 1_200,
    mediaInfo: {
      contentId: "stream",
      customData: { itemId: "film", playSessionId: "ps-1" },
      metadata: { title: "Film", subtitle: null },
    },
  };
  const next = {
    ...film,
    streamPosition: 9,
    mediaInfo: {
      ...film.mediaInfo,
      customData: { itemId: "next", playSessionId: "ps-2" },
    },
  };
  const held = { ...film, approximateStreamPosition: 1_200, fresh: false };
  const ask = () => castClientFor(mockCast.session!).requestMediaStatus(2_000);
  const sent = () =>
    mockCast.sent.map(({ namespace, message }) => ({
      namespace,
      ...JSON.parse(message),
    }));
  // Past any number the SDK gives its own requests, which start under 655 360 000.
  const unnamed = {
    namespace: CAST_DOUBLE_MEDIA_NAMESPACE,
    type: "GET_STATUS",
    requestId: 2_147_483_647,
  };

  beforeEach(() => {
    jest.useFakeTimers();
    stubReactNative({ OS: "android" });
    mockCast.mediaStatus = film;
  });
  afterEach(() => {
    jest.useRealTimers();
    stubReactNative();
  });

  test("is asked without naming a media session, and answers what it plays", async () => {
    mockCast.missedMediaStatus = next;
    const heard: (CastMediaStatus | null)[] = [];
    const updates = castClientFor(mockCast.session!).onMediaStatusUpdated(
      (value) => heard.push(value),
    );

    await expect(ask()).resolves.toEqual({
      ...next,
      approximateStreamPosition: 9,
      fresh: true,
    });
    updates.remove();

    expect(sent()).toEqual([unnamed]);
    expect(heard).toEqual([next]);
    expect(mockCast.listeners.onMediaStatusChanged).toHaveLength(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("answers no media once it stopped meanwhile", async () => {
    mockCast.missedMediaStatus = null;

    await expect(ask()).resolves.toBeNull();
  });

  // Android holds the timers of an app in the background: none may be what ends the wait.
  test("is asked so once: still refused, the status held is not fresh", async () => {
    mockCast.statusRequestAnswered = false;

    await expect(ask()).resolves.toEqual(held);
    expect(sent()).toEqual([unnamed]);
    expect(mockCast.listeners.onMediaStatusChanged).toHaveLength(0);
  });

  test("a send the session refuses leaves the status held, not fresh", async () => {
    mockCast.missedMediaStatus = next;
    jest
      .mocked(CastNative!.sendMessage)
      .mockRejectedValueOnce(new Error("No Cast session to send on"));

    await expect(ask()).resolves.toEqual(held);
    expect(mockCast.listeners.onMediaStatusChanged).toHaveLength(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("a send that never settles holds nothing back", async () => {
    mockCast.statusRequestAnswered = false;
    jest
      .mocked(CastNative!.sendMessage)
      .mockImplementationOnce(() => new Promise(() => {}));

    await expect(ask()).resolves.toEqual(held);
  });

  test("a session gone while it is asked again says nothing of its media", async () => {
    mockCast.missedMediaStatus = next;
    const updates = castClientFor(mockCast.session!).onMediaStatusUpdated(
      () => {
        mockCast.session = null;
      },
    );

    await expect(ask()).resolves.toMatchObject({ fresh: false });
    updates.remove();
  });

  test("a film's status answered at once is given as it comes, nothing sent", async () => {
    await expect(ask()).resolves.toEqual({ ...held, fresh: true });
    expect(sent()).toEqual([]);
  });

  // Not a refusal: the TV did not answer, the session went, or its new client holds nothing and names no media.
  test.each([
    [
      "a request that ran its whole wait",
      () => {
        jest
          .mocked(CastNative!.requestMediaStatus)
          .mockImplementationOnce(
            () =>
              new Promise((resolve) => setTimeout(() => resolve(held), 2_000)),
          );
      },
    ],
    [
      "a session renewed meanwhile",
      () => {
        mockCast.renewSessionOnStatusRequest = true;
      },
    ],
    [
      "a client that holds no status",
      () => {
        mockCast.mediaStatus = null;
        mockCast.statusRequestAnswered = false;
      },
    ],
  ])("%s sends nothing", async (_name, arrange) => {
    arrange();
    const answer = ask();
    await jest.advanceTimersByTimeAsync(2_000);

    await expect(answer).resolves.toMatchObject({ fresh: false });
    expect(sent()).toEqual([]);
  });

  // The iOS SDK drops its status with the connection, so it names no media session once back.
  test("is left to the SDK on iOS", async () => {
    stubReactNative({ OS: "ios" });
    mockCast.statusRequestAnswered = false;

    await expect(ask()).resolves.toEqual(held);
    expect(sent()).toEqual([]);
  });
});

test("castClientFor reads and follows the media status of its session", async () => {
  mockCast.mediaStatus = status("playing");
  const client = castClientFor(mockCast.session!);

  expect(client.sessionId).toBe("session-1");
  await expect(client.getMediaStatus()).resolves.toEqual({
    ...status("playing"),
    approximateStreamPosition: 0,
  });

  const seen: (CastMediaStatus | null)[] = [];
  const subscription = client.onMediaStatusUpdated((value) => seen.push(value));
  emitCastEvent(mockCast, "onMediaStatusChanged", { status: status("paused") });
  subscription.remove();
  emitCastEvent(mockCast, "onMediaStatusChanged", { status: status("idle") });

  expect(seen).toEqual([status("paused")]);
});

test("opens the channel on a session that was resumed before any listener", async () => {
  mockCast.session = { id: "resumed-7", device: castDoubleDevice() };

  expect(currentCastSession()?.id).toBe("resumed-7");
  const channel = await addCastChannel(NAMESPACE, () => {});

  expect(channel.connected).toBe(true);
  expect(mockCast.channels).toMatchObject([
    { namespace: NAMESPACE, connected: true },
  ]);
  await channel.remove();
});

test("listeners share one native subscription per event and release it with the last remove", () => {
  const first = onCastSessionEvent(() => {});
  const second = onCastSessionEvent(() => {});
  expect(mockCast.listeners.onSessionEvent).toHaveLength(1);

  first.remove();
  expect(mockCast.listeners.onSessionEvent).toHaveLength(1);
  second.remove();
  expect(mockCast.listeners.onSessionEvent).toHaveLength(0);
});

test("a session event reaches every listener with its payload", () => {
  const seen: string[] = [];
  const first = onCastSessionEvent(({ event, error }) =>
    seen.push(`${event}:${error}`),
  );
  const second = onCastSessionEvent(({ event }) => seen.push(event));

  emitCastEvent(mockCast, "onSessionEvent", {
    event: "ended",
    sessionId: "session-1",
    error: null,
  });

  expect(seen).toEqual(["ended:null", "ended"]);
  first.remove();
  second.remove();
});

test("two subscriptions of the same function stay independent", () => {
  const seen: string[] = [];
  const listener = ({ event }: { event: string }) => seen.push(event);
  const first = onCastSessionEvent(listener);
  const second = onCastSessionEvent(listener);

  first.remove();
  emitCastEvent(mockCast, "onSessionEvent", {
    event: "started",
    sessionId: "session-1",
    error: null,
  });
  second.remove();

  // The second subscription is still there: the event reaches it once.
  expect(seen).toEqual(["started"]);
});

test("a message sent while the channel opens reaches its listener", async () => {
  mockCast.session = { id: "session-1", device: castDoubleDevice() };
  let release: () => void = () => {};
  mockCast.holdAdd = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen: unknown[] = [];

  const pending = addCastChannel(NAMESPACE, (message) => seen.push(message));
  // The receiver answers as soon as the namespace opens, before the native
  // addChannel has returned to JS.
  emitCastEvent(mockCast, "onReceiverMessage", {
    namespace: NAMESPACE,
    message: "early",
  });
  release();
  const channel = await pending;

  expect(seen).toEqual(["early"]);
  await channel.remove();
});

test("a subscription made while Cast is unavailable hears events once it is", () => {
  mockCast.available = false;
  const seen: string[] = [];
  const subscription = onCastSessionEvent(({ event }) => seen.push(event));

  // Play Services finished updating: the module is the same, only its answer changed.
  mockCast.available = true;
  emitCastEvent(mockCast, "onSessionEvent", {
    event: "started",
    sessionId: "session-1",
    error: null,
  });
  subscription.remove();

  expect(seen).toEqual(["started"]);
});

test("a client drives its own session only", async () => {
  const native = jest.requireMock(
    "@/modules/mpv-player/src/cast/CastModule",
  ).CastNative;
  native.pause.mockClear();
  const client = castClientFor(mockCast.session!);

  await client.pause();
  expect(native.pause).toHaveBeenCalledTimes(1);

  // The TV changed under a client captured across an await.
  mockCast.session = { id: "session-2", device: castDoubleDevice() };
  await client.pause();
  await expect(client.getMediaStatus()).resolves.toBeNull();
  expect(native.pause).toHaveBeenCalledTimes(1);
});

test("a native addChannel that throws gives its namespace back", async () => {
  const native = jest.requireMock(
    "@/modules/mpv-player/src/cast/CastModule",
  ).CastNative;
  native.addChannel.mockRejectedValueOnce(
    new Error("No active service connection"),
  );

  await expect(addCastChannel(NAMESPACE, () => {})).rejects.toThrow(
    "No active service connection",
  );

  // Left with the native side, the namespace would make the next open skip
  // registering it, and the receiver would go unheard until the session ends.
  expect(mockCast.removed).toEqual([NAMESPACE]);
});

// Kept after the tests that open channels: one that leaves its channel open
// keeps cast.ts's receiver subscription on its own double, and this test then
// hears nothing.
test("a channel opened after a failed open hears each receiver message once", async () => {
  const native = jest.requireMock(
    "@/modules/mpv-player/src/cast/CastModule",
  ).CastNative;
  native.addChannel.mockRejectedValueOnce(
    new Error("No active service connection"),
  );
  const seen: unknown[] = [];
  const onMessage = (message: unknown) => seen.push(message);

  await expect(addCastChannel(NAMESPACE, onMessage)).rejects.toThrow();
  const channel = await addCastChannel(NAMESPACE, onMessage);
  emitCastEvent(mockCast, "onReceiverMessage", {
    namespace: NAMESPACE,
    message: '{"type":"playbackstart"}',
  });

  // jellyfinReceiver hands every open the same callback: a listener left by
  // the failed open would deliver each message twice.
  expect(seen).toEqual(['{"type":"playbackstart"}']);
  await channel.remove();
});

test("the caller gets the open's error even when giving the namespace back fails", async () => {
  const native = jest.requireMock(
    "@/modules/mpv-player/src/cast/CastModule",
  ).CastNative;
  native.addChannel.mockRejectedValueOnce(
    new Error("No active service connection"),
  );
  // The session the open failed on may be gone by then.
  native.removeChannel.mockRejectedValueOnce(new Error("No Cast session"));

  await expect(addCastChannel(NAMESPACE, () => {})).rejects.toThrow(
    "No active service connection",
  );
});

// Another Jellyfin client is a target through the server: Google Play services have no part in it.
test("a Play On device is a target while Cast is unavailable", async () => {
  mockCast.available = false;
  mockCast.remoteTarget = playOnDoubleTarget("playon:tablet", "Tablet");

  expect(remoteTarget().target?.id).toBe("playon:tablet");
  expect(currentRemoteSession()).toEqual({
    id: "playon:tablet",
    castSessionId: null,
    device: {
      deviceId: "playon:tablet",
      friendlyName: "Tablet",
      modelName: null,
    },
  });
  await expect(connectToCastDevice("playon:tablet")).resolves.toBe(true);
  await disconnectRemoteTarget({ stopPlayback: false });
  await setRemoteTargetVolume(0.5);
  await setRemoteTargetMuted(true);
  expect(mockCast.connectRequests).toEqual(["playon:tablet"]);
  expect(mockCast.disconnectCalls).toEqual([false]);
  expect(mockCast.volumeCalls).toEqual([0.5]);
  expect(mockCast.muteCalls).toEqual([true]);
});

test("the remote session of a receiver is its Cast session, and none with nothing connected", () => {
  mockCast.remoteTarget = castDoubleTarget("connected");
  expect(currentRemoteSession()).toMatchObject({
    id: "session-1",
    castSessionId: "session-1",
    device: { friendlyName: "Living Room TV" },
  });

  mockCast.session = null;
  mockCast.remoteTarget = NO_REMOTE_TARGET;
  expect(currentRemoteSession()).toBeNull();
});

test("remoteTarget reads the state the module holds", () => {
  mockCast.remoteTarget = castDoubleTarget("connected");

  expect(remoteTarget()).toEqual({
    state: "connected",
    target: {
      kind: "cast",
      id: castDoubleDevice().deviceId,
      name: castDoubleDevice().friendlyName,
      capabilities: { volume: true },
    },
    reconnecting: false,
    error: null,
    volume: null,
    muted: false,
    errorCode: null,
    failedTarget: null,
  });
});

test("connectToCastDevice hands the id over and answers what the module answers", async () => {
  mockCast.connectAnswer = false;
  await expect(connectToCastDevice("missing")).resolves.toBe(false);

  mockCast.connectAnswer = true;
  await expect(connectToCastDevice("device-a")).resolves.toBe(true);
  expect(mockCast.connectRequests).toEqual(["missing", "device-a"]);
});

test("disconnectRemoteTarget stops the receiver's playback unless asked not to", async () => {
  await disconnectRemoteTarget();
  await disconnectRemoteTarget({ stopPlayback: false });

  expect(mockCast.disconnectCalls).toEqual([true, false]);
});

test("onReceiverStopping names the receiver whose stop a Stop waits for", () => {
  const seen: string[] = [];
  const subscription = onReceiverStopping((deviceId) => seen.push(deviceId));

  emitCastEvent(mockCast, "onReceiverStopping", { deviceId: "device-a" });
  subscription.remove();
  emitCastEvent(mockCast, "onReceiverStopping", { deviceId: "device-a" });

  expect(seen).toEqual(["device-a"]);
  expect(mockCast.listeners.onReceiverStopping).toHaveLength(0);
});

test("reportReceiverStopped tells native the server has that receiver's stop", async () => {
  await reportReceiverStopped("device-a");

  expect(mockCast.receiverStopReports).toEqual(["device-a"]);
});

test("setRemoteTargetVolume sends the level to native", async () => {
  mockCast.remoteTarget = castDoubleTarget("connected");

  await setRemoteTargetVolume(0.4);

  expect(mockCast.volumeCalls).toEqual([0.4]);
});

test("setRemoteTargetMuted sends the flag to native", async () => {
  mockCast.remoteTarget = castDoubleTarget("connected");

  await setRemoteTargetMuted(true);
  await setRemoteTargetMuted(false);

  expect(mockCast.muteCalls).toEqual([true, false]);
});

test("presentOutputPicker passes the strings, the anchor and what plays here", async () => {
  const options = {
    strings: { title: "Lire sur", cancel: "Annuler" },
    anchor: { x: 312, y: 48, width: 44, height: 44 },
    playingHere: "Big Buck Bunny",
  };

  await expect(presentOutputPicker(options)).resolves.toBe(true);

  expect(mockCast.outputPickerCalls).toEqual([options]);
});

// The sheet is where Android explains missing or outdated Play Services: it opens while Cast cannot.
test("presentOutputPicker asks the module while Cast is unavailable", async () => {
  mockCast.available = false;

  await presentOutputPicker({ strings: {} });

  expect(mockCast.outputPickerCalls).toHaveLength(1);
});

test("presentOutputPicker resolves what the module answers", async () => {
  mockCast.outputPickerAnswer = false;

  await expect(presentOutputPicker({ strings: {} })).resolves.toBe(false);
});

test("onOutputPickerAction relays remote", () => {
  const seen: string[] = [];
  const subscription = onOutputPickerAction((action) => seen.push(action));

  emitCastEvent(mockCast, "onOutputPickerAction", { action: "remote" });
  subscription.remove();
  emitCastEvent(mockCast, "onOutputPickerAction", { action: "remote" });

  expect(seen).toEqual(["remote"]);
  expect(mockCast.listeners.onOutputPickerAction).toHaveLength(0);
});

// The remote player took their place: the Cast notification and the local player's Remote ask for it, and a
// request native kept is taken once.
test("the Cast module no longer offers the expanded controls", () => {
  expect(jest.requireActual("./cast")).not.toHaveProperty(
    "showExpandedControls",
  );
  let heard = 0;
  const subscription = onRemotePlayerRequested(() => heard++);

  requestRemotePlayer(mockCast);
  subscription.remove();

  expect(heard).toBe(1);
  // Its age, then nothing: taken once.
  expect(consumePendingRemotePlayerRequest()).toBe(0);
  expect(consumePendingRemotePlayerRequest()).toBeNull();
  expect(mockCast.listeners.onRemotePlayerRequested).toHaveLength(0);
});

test("onRemoteTargetChanged hands each state the module publishes", () => {
  const seen: RemoteTargetState[] = [];
  const subscription = onRemoteTargetChanged((state) => seen.push(state));

  emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  subscription.remove();
  emitRemoteTarget(mockCast, NO_REMOTE_TARGET);

  expect(seen.map(({ state }) => state)).toEqual(["connecting", "connected"]);
  expect(mockCast.listeners.onRemoteTargetChanged).toHaveLength(0);
});
