import {
  RECEIVER_CHANNEL_OPEN_ATTEMPTS,
  RECEIVER_EARLIER_PLAY_WAIT_MS,
  RECEIVER_UNCAPPED_BITRATE,
} from "@/constants/Cast";
import type { CastSessionEvent } from "@/modules/mpv-player/src/cast";
import { CastNative } from "@/modules/mpv-player/src/cast/CastModule";
import {
  CAST_DOUBLE_DEVICE_ID,
  castDoubleDevice,
  createCastDoubleState,
  emitCastSessionEvent,
  lastCastChannel,
  receiveOnChannel,
  sentOn,
  setCastSession,
} from "@/test-utils/cast";
import { makeApi } from "@/test-utils/jellyfinApi";
import {
  castToJellyfinReceiver,
  currentReceiverName,
  JELLYFIN_CAST_NAMESPACE,
  type JellyfinCastCommand,
  playOnJellyfinReceiver,
  queueWindow,
  ReceiverContainerRefusedError,
  receiverNameFor,
  sendJellyfinCastCommand,
  subscribeToJellyfinReceiverMessages,
  toReceiverDeviceName,
  watchReceiverLoadErrors,
} from "./jellyfinReceiver";

const mockCast = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  // The factory runs before this file's body, so the state is read lazily.
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));

const lastChannel = () => lastCastChannel(mockCast);

let nextSession = 0;

beforeEach(() => {
  // The module caches its channel per Cast session, so each test starts on a
  // session of its own rather than on whatever the last one left open.
  nextSession += 1;
  setCastSession(mockCast, `session-${nextSession}`, castDoubleDevice());
  mockCast.channels = [];
  mockCast.connectOnAdd = true;
  mockCast.holdAdd = null;
  mockCast.renewSessionOnAdd = false;
});

describe("playOnJellyfinReceiver", () => {
  test("hands the receiver the server, the user and the chosen streams", async () => {
    const api = makeApi();

    await playOnJellyfinReceiver(
      { api, userId: "user-1", receiverName: "Salon", maxBitrate: 8_000_000 },
      {
        items: [
          {
            Id: "item-1",
            Name: "Festen",
            Type: "Movie",
            MediaType: "Video",
            Overview: "Not needed by the receiver",
            MediaSources: [{ Id: "source-1" }],
          },
        ],
        startPositionTicks: 42,
        mediaSourceId: "source-1",
        audioStreamIndex: 2,
        subtitleStreamIndex: 5,
        liveStreamId: "live-1",
      },
    );

    expect(sentOn(lastChannel())[0]).toEqual({
      command: "PlayNow",
      serverAddress: "https://jellyfin.example.com",
      accessToken: "SECRET_TOKEN",
      userId: "user-1",
      receiverName: "Salon",
      receiverId: CAST_DOUBLE_DEVICE_ID,
      maxBitrate: 8_000_000,
      options: {
        items: [
          {
            Id: "item-1",
            Name: "Festen",
            Type: "Movie",
            MediaType: "Video",
            IsFolder: false,
          },
        ],
        startPositionTicks: 42,
        mediaSourceId: "source-1",
        audioStreamIndex: 2,
        subtitleStreamIndex: 5,
        liveStreamId: "live-1",
      },
    });
  });

  test("casts a live program through its channel, from the live edge", async () => {
    // The receiver has no program-to-channel lookup: handed the program, it
    // asks PlaybackInfo for an item with no media and the TV stays idle.
    await playOnJellyfinReceiver(
      { api: makeApi(), userId: "user-1" },
      {
        items: [
          {
            Id: "program-1",
            Name: "Evening News",
            Type: "Program",
            ChannelId: "channel-1",
            ChannelName: "News 24",
          },
        ],
        startPositionTicks: 600_000_000,
        mediaSourceId: "program-1",
        audioStreamIndex: 1,
        subtitleStreamIndex: 3,
      },
    );

    const message = sentOn(lastChannel())[0] as Record<string, unknown>;
    expect(message.options).toEqual({
      items: [
        {
          Id: "channel-1",
          Name: "News 24",
          Type: "TvChannel",
          MediaType: "Video",
          IsFolder: false,
        },
      ],
    });
  });

  test("sends the uncapped bitrate when none is picked, which lifts an earlier cap", async () => {
    // The receiver keeps the last cap it was given while its app runs: a cast
    // on "Max", or of music, that left the field out played under the cap of
    // the cast before it.
    const api = makeApi();
    await playOnJellyfinReceiver(
      { api, userId: "user-1", maxBitrate: 2_000_000 },
      { items: [{ Id: "item-1", Type: "Movie" }] },
    );
    await playOnJellyfinReceiver(
      { api, userId: "user-1" },
      { items: [{ Id: "item-2", Type: "Movie" }] },
    );

    const [capped, uncapped] = sentOn(lastChannel()) as Record<
      string,
      unknown
    >[];
    expect(capped.maxBitrate).toBe(2_000_000);
    expect(uncapped.maxBitrate).toBe(RECEIVER_UNCAPPED_BITRATE);
    expect(uncapped).not.toHaveProperty("receiverName");
  });

  test("refuses a container anywhere in the queue, before anything is sent", async () => {
    // Handed a playlist, the receiver plays an entry it picks itself, and no
    // item id tells that load from the media the TV already plays.
    const refusal = playOnJellyfinReceiver(
      { api: makeApi(), userId: "user-1" },
      {
        items: [
          { Id: "track-1", Type: "Audio", IsFolder: false },
          { Id: "playlist-1", Type: "Playlist" },
        ],
      },
    );

    await expect(refusal).rejects.toThrow(ReceiverContainerRefusedError);
    await expect(refusal).rejects.toMatchObject({
      name: "ReceiverContainerRefusedError",
      message: expect.stringContaining("Playlist playlist-1"),
    });
    expect(mockCast.channels.flatMap((channel) => channel.sent)).toEqual([]);
  });

  test.each<JellyfinCastCommand>(["PlayPause", "NextTrack", "PreviousTrack"])(
    "sends %s, a command the receiver acts on",
    async (command) => {
      await sendJellyfinCastCommand(command, {
        api: makeApi(),
        userId: "user-1",
      });

      expect(sentOn(lastChannel())[0]).toMatchObject({ command, options: {} });
    },
  );
});

describe("sendJellyfinCastCommand", () => {
  const session = () => ({
    api: makeApi(),
    userId: "user-1",
    receiverName: "Salon",
  });

  // The receiver takes it as its DeviceId: two TVs with the same name stay two
  // devices on the server, and video and music land on the same one.
  test("sends the Cast device's id as receiverId", async () => {
    setCastSession(mockCast, "session-device-a", {
      ...castDoubleDevice(),
      deviceId: "device-a",
    });

    await sendJellyfinCastCommand("Pause", session());

    expect(sentOn(lastChannel())[0]).toMatchObject({
      receiverName: "Salon",
      receiverId: "device-a",
    });
  });

  test.each([
    ["no device", null],
    ["a device without an id", { ...castDoubleDevice(), deviceId: "" }],
  ])("leaves receiverId out for %s", async (label, device) => {
    setCastSession(mockCast, `session-${label}`, device);

    await sendJellyfinCastCommand("Pause", session());

    expect(sentOn(lastChannel())[0]).not.toHaveProperty("receiverId");
  });
});

describe("receiver channel", () => {
  test("is opened on the Jellyfin namespace and reused while connected", async () => {
    const session = { api: makeApi(), userId: "user-1" };

    await sendJellyfinCastCommand("Pause", session);
    await sendJellyfinCastCommand("Unpause", session);

    expect(mockCast.channels).toHaveLength(1);
    expect(JELLYFIN_CAST_NAMESPACE).toBe("urn:x-cast:com.connectsdk");
  });

  test("is opened again for a new Cast session, and the old one removed", async () => {
    // Android never marks a channel disconnected, so a session change is the
    // only sign that the receiver callbacks have to be registered again.
    const session = { api: makeApi(), userId: "user-1" };

    await sendJellyfinCastCommand("Pause", session);
    const previous = lastChannel();
    setCastSession(mockCast, "session-next");
    await sendJellyfinCastCommand("Unpause", session);

    expect(mockCast.channels).toHaveLength(2);
    expect(previous.removed).toBe(true);
  });

  test.each(["ended", "suspended", "resumed"])(
    "is opened again after a session %s event, with the same session id",
    async (event) => {
      // Rejoining a receiver that kept playing gives back the same session id,
      // but the old channel was registered on the session object that is gone.
      const session = { api: makeApi(), userId: "user-1" };

      await sendJellyfinCastCommand("Pause", session);
      const previous = lastChannel();
      emitCastSessionEvent(mockCast, event as CastSessionEvent);
      await sendJellyfinCastCommand("Unpause", session);

      expect(mockCast.channels).toHaveLength(2);
      expect(previous.removed).toBe(true);
      expect(previous.sent).toHaveLength(1);
      expect(lastChannel().sent).toHaveLength(1);
    },
  );

  test("opens one channel for two commands sent at once", async () => {
    // Both would otherwise register on the session, with only the last one
    // tracked and the other left behind for good.
    let release = () => {};
    mockCast.holdAdd = new Promise<void>((resolve) => {
      release = resolve;
    });
    const session = { api: makeApi(), userId: "user-1" };

    const commands = Promise.all([
      sendJellyfinCastCommand("Pause", session),
      sendJellyfinCastCommand("Unpause", session),
    ]);
    release();
    await commands;

    expect(mockCast.channels).toHaveLength(1);
    expect(lastChannel().sent).toHaveLength(2);
  });

  test("opens a channel for the session the command is sent on", async () => {
    // The session can change while the open is pending; the old session's
    // channel would reach the receiver that is no longer there.
    let release = () => {};
    mockCast.holdAdd = new Promise<void>((resolve) => {
      release = resolve;
    });
    const command = sendJellyfinCastCommand("Pause", {
      api: makeApi(),
      userId: "user-1",
    });

    setCastSession(mockCast, "session-after");
    mockCast.holdAdd = null;
    release();
    await command;

    expect(mockCast.channels).toHaveLength(2);
    expect(mockCast.channels[0].sent).toHaveLength(0);
    expect(mockCast.channels[0].removed).toBe(true);
    expect(mockCast.channels[1].sent).toHaveLength(1);
  });

  test("gives up when the Cast session changes on every try", async () => {
    mockCast.renewSessionOnAdd = true;

    await expect(
      sendJellyfinCastCommand("Pause", { api: makeApi(), userId: "user-1" }),
    ).rejects.toThrow("the Cast session keeps changing");
    expect(mockCast.channels).toHaveLength(RECEIVER_CHANNEL_OPEN_ATTEMPTS);
    expect(
      mockCast.channels.every((channel) => channel.sent.length === 0),
    ).toBe(true);
  });

  test("refuses to send when the channel does not connect", async () => {
    mockCast.connectOnAdd = false;

    await expect(
      sendJellyfinCastCommand("Pause", { api: makeApi(), userId: "user-1" }),
    ).rejects.toThrow("not connected");
  });

  test("parses the raw JSON the native modules hand over", async () => {
    // Both native modules pass the receiver's payload as a string; read as an
    // object it has no `type` and every receiver error goes unnoticed.
    const received: unknown[] = [];
    subscribeToJellyfinReceiverMessages((message) => received.push(message));
    await sendJellyfinCastCommand("Pause", {
      api: makeApi(),
      userId: "user-1",
    });

    receiveOnChannel(
      mockCast,
      lastChannel(),
      '{"type":"connectionerror","message":""}',
    );
    receiveOnChannel(mockCast, lastChannel(), "not json");

    expect(received).toEqual([
      { type: "connectionerror", message: "" },
      "not json",
    ]);
  });

  test("says which Cast session a message came from, once another one is current too", async () => {
    const from: unknown[] = [];
    const unsubscribe = subscribeToJellyfinReceiverMessages((_, id) =>
      from.push(id),
    );
    await sendJellyfinCastCommand("Pause", {
      api: makeApi(),
      userId: "user-1",
    });
    const own = mockCast.session?.id;
    receiveOnChannel(mockCast, lastChannel(), { type: "error" });
    setCastSession(mockCast, "the-next-tv");
    receiveOnChannel(mockCast, lastChannel(), { type: "error" });
    unsubscribe();

    expect(from).toEqual([own, own]);
  });

  test("passes receiver messages to subscribers until they unsubscribe", async () => {
    const received: unknown[] = [];
    const unsubscribe = subscribeToJellyfinReceiverMessages((message) =>
      received.push(message),
    );
    await sendJellyfinCastCommand("Pause", {
      api: makeApi(),
      userId: "user-1",
    });

    receiveOnChannel(mockCast, lastChannel(), {
      type: "connectionerror",
      message: "",
    });
    unsubscribe();
    receiveOnChannel(mockCast, lastChannel(), {
      type: "error",
      message: "ignored",
    });

    expect(received).toEqual([{ type: "connectionerror", message: "" }]);
  });
});

describe("queueWindow", () => {
  const tracks = Array.from({ length: 250 }, (_, i) => `track-${i}`);

  test("sends a short queue whole", () => {
    expect(queueWindow(tracks.slice(0, 5), 3, 100)).toEqual({
      items: tracks.slice(0, 5),
      startIndex: 3,
    });
  });

  test("keeps a track picked past the limit in what gets sent", () => {
    const { items, startIndex } = queueWindow(tracks, 120, 100);

    expect(items).toHaveLength(100);
    expect(items[startIndex]).toBe("track-120");
  });

  test("fills the window backwards near the end of the queue", () => {
    const { items, startIndex } = queueWindow(tracks, 249, 100);

    expect(items[0]).toBe("track-150");
    expect(items[startIndex]).toBe("track-249");
  });

  test("clamps an index outside the queue", () => {
    expect(queueWindow(tracks.slice(0, 3), 7, 100).startIndex).toBe(2);
  });
});

describe("watchReceiverLoadErrors", () => {
  const openChannel = () =>
    sendJellyfinCastCommand("Pause", { api: makeApi(), userId: "user-1" });

  test("reports the first load error, then stops listening", async () => {
    await openChannel();
    const errors: string[] = [];
    watchReceiverLoadErrors((error) => errors.push(error), 1_000);

    receiveOnChannel(mockCast, lastChannel(), '{"type":"playbackprogress"}');
    // A failed PlaybackInfo request: the receiver always follows it with a
    // NoCompatibleStream that only says the request came back empty.
    receiveOnChannel(
      mockCast,
      lastChannel(),
      '{"message":"","type":"connectionerror"}',
    );
    receiveOnChannel(
      mockCast,
      lastChannel(),
      '{"message":"NoCompatibleStream","type":"playbackerror"}',
    );

    expect(errors).toEqual(["playback_info_failed"]);
  });

  test("only reports for the latest cast command", async () => {
    await openChannel();
    const first: string[] = [];
    const second: string[] = [];
    watchReceiverLoadErrors((error) => first.push(error), 1_000);
    watchReceiverLoadErrors((error) => second.push(error), 1_000);

    receiveOnChannel(mockCast, lastChannel(), {
      type: "error",
      message: "Missing params",
    });

    expect(first).toEqual([]);
    expect(second).toEqual(["rejected"]);
  });

  test("stops listening once the window is over", async () => {
    await openChannel();
    const errors: string[] = [];
    watchReceiverLoadErrors((error) => errors.push(error), 5);

    await new Promise((resolve) => setTimeout(resolve, 20));
    receiveOnChannel(mockCast, lastChannel(), {
      type: "playbackerror",
      message: "late",
    });

    expect(errors).toEqual([]);
  });

  // A receiver from before GetCapabilities answers it so, while the load sent
  // right after it is on its way: that load still plays.
  test("an Unknown command answer to GetCapabilities is never a load error", async () => {
    await openChannel();
    const errors: string[] = [];
    watchReceiverLoadErrors((error) => errors.push(error), 1_000);

    receiveOnChannel(mockCast, lastChannel(), {
      type: "error",
      message: "Unknown command: GetCapabilities",
    });
    expect(errors).toEqual([]);

    // Still watching: a rejected message after it fails the load.
    receiveOnChannel(mockCast, lastChannel(), {
      type: "error",
      message: "Missing params",
    });
    expect(errors).toEqual(["rejected"]);
  });

  test("stops listening when the command could not be sent", async () => {
    await openChannel();
    const errors: string[] = [];
    const stop = watchReceiverLoadErrors((error) => errors.push(error), 1_000);

    stop();
    receiveOnChannel(mockCast, lastChannel(), {
      type: "connectionerror",
      message: "",
    });

    expect(errors).toEqual([]);
  });
});

describe("currentReceiverName", () => {
  test("reads the device name off the live Cast session", async () => {
    expect(await currentReceiverName()).toBe("Living Room TV");
  });

  test("is undefined with no session or no device name", async () => {
    mockCast.session = null;
    expect(await currentReceiverName()).toBeUndefined();

    setCastSession(mockCast, "session-x", null);
    expect(await currentReceiverName()).toBeUndefined();
  });

  test("gives a TV with no ASCII letter in its name one the receiver can use", async () => {
    setCastSession(mockCast, "session-cyrillic", {
      ...castDoubleDevice(),
      friendlyName: "Гостиная",
    });
    expect(await currentReceiverName()).toBe("Chromecast 0b9c8d7e");
  });
});

describe("receiverNameFor", () => {
  const deviceId = "4f0c2b9d8e7a6b5c4d3e2f1a0b9c8d7e";

  test("passes a name the receiver can take through unchanged", () => {
    // The receiver then names the TV exactly as it does for jellyfin-web.
    expect(receiverNameFor({ friendlyName: "Télé du salon", deviceId })).toBe(
      "Télé du salon",
    );
    expect(
      receiverNameFor({ friendlyName: 'Salon (TV) — 55"', deviceId }),
    ).toBe('Salon (TV) — 55"');
  });

  test("swaps whitespace the receiver cannot encode for a plain space", () => {
    expect(
      receiverNameFor({ friendlyName: "Living\u3000Room\u202fTV", deviceId }),
    ).toBe("Living Room TV");
  });

  test.each(["Гостиная", "客厅电视", "リビング\u3000テレビ", ""])(
    "names a TV called %p after its Cast device id",
    (friendlyName) => {
      expect(receiverNameFor({ friendlyName, deviceId })).toBe(
        "Chromecast 0b9c8d7e",
      );
    },
  );

  test("falls back to a plain name when the device has no id", () => {
    expect(receiverNameFor({ friendlyName: "客厅电视" })).toBe("Chromecast");
  });

  test("is undefined with no device", () => {
    expect(receiverNameFor(null)).toBeUndefined();
    expect(receiverNameFor(undefined)).toBeUndefined();
  });

  test.each([
    "Living Room TV",
    "Télé du salon",
    "リビング\u3000テレビ",
    "Living\u3000Room",
    "Гостиная",
    "\u2003",
  ])("leaves the receiver a non-empty name it can encode, from %p", (name) => {
    // What the receiver does with the name before it calls btoa() on it.
    const kept = toReceiverDeviceName(
      receiverNameFor({ friendlyName: name, deviceId }) ?? "",
    );

    expect(kept.trim()).not.toBe("");
    expect(() => btoa(kept)).not.toThrow();
  });
});

describe("toReceiverDeviceName", () => {
  test("applies the receiver's own cleanup of the Cast device name", () => {
    expect(toReceiverDeviceName('Salon (TV) — 55"')).toBe("Salon TV  55");
  });
});

describe("castToJellyfinReceiver", () => {
  // A cast left waiting, or a PlayNow out the receiver never took, is followed past its test: its session ends here.
  afterEach(() => emitCastSessionEvent(mockCast, "ended"));

  type Status = {
    playerState: string;
    mediaInfo: { customData: { itemId: string; playSessionId: string } };
  };

  const status = (
    playerState: string,
    itemId: string,
    playSessionId: string,
  ): Status => ({
    playerState,
    mediaInfo: { customData: { itemId, playSessionId } },
  });

  /** A remote media client whose status updates the test emits, on the double's current session. */
  const makeClient = (current: Status | null = null) => {
    // Each subscription is its own, as on the module's event emitter.
    const listeners = new Set<(status: Status | null) => void>();
    return {
      // Bound to the session it was made on, as castClientFor binds one.
      sessionId: mockCast.session?.id ?? "no-session",
      stop: jest.fn(async () => {}),
      getMediaStatus: jest.fn(async () => current),
      onMediaStatusUpdated: jest.fn(
        (handler: (status: Status | null) => void) => {
          listeners.add(handler);
          return { remove: () => listeners.delete(handler) };
        },
      ),
      emit: (next: Status | null) => {
        for (const listener of [...listeners]) listener(next);
      },
    };
  };

  const movie = { Id: "item-1", Name: "Festen", Type: "Movie" as const };
  const session = () => ({ api: makeApi(), userId: "user-1" });
  // Lets the media status read and the channel open run before the test acts.
  const sent = () => new Promise((resolve) => setTimeout(resolve, 0));

  const settledWith = async (outcome: Promise<unknown>) => {
    let result: unknown = "pending";
    void outcome.then((value) => {
      result = value;
    });
    await sent();
    return result;
  };

  // The music player switches account under a cast still reading the media
  // status: the queue of the previous account must not reach the TV.
  test("sends nothing once its caller moved on while it read the media status", async () => {
    const client = makeClient();
    let stale = false;
    client.getMediaStatus.mockImplementationOnce(async () => {
      stale = true;
      return null;
    });

    const outcome = castToJellyfinReceiver(
      client as never,
      session(),
      { items: [movie] },
      1_000,
      () => stale,
    );

    expect(await outcome).toEqual({ status: "superseded" });
    expect(lastChannel()?.sent ?? []).toEqual([]);
  });

  // A first command opens the channel, a native round trip during which the
  // account can switch too.
  test("sends nothing once its caller moved on while the channel opened", async () => {
    const client = makeClient();
    let stale = false;
    let release = () => {};
    mockCast.holdAdd = new Promise<void>((resolve) => {
      release = resolve;
    });

    const onSending = jest.fn();
    const outcome = castToJellyfinReceiver(
      client as never,
      session(),
      { items: [movie] },
      1_000,
      () => stale,
      onSending,
    );
    await sent();
    stale = true;
    release();

    expect(await outcome).toEqual({ status: "superseded" });
    expect(lastChannel()?.sent ?? []).toEqual([]);
    expect(onSending).not.toHaveBeenCalled();
  });

  test("says it sends once the channel is open, before the message goes", async () => {
    const client = makeClient();
    let release = () => {};
    mockCast.holdAdd = new Promise<void>((resolve) => {
      release = resolve;
    });
    const before = mockCast.sent.length;
    const sentAt: number[] = [];

    void castToJellyfinReceiver(
      client as never,
      session(),
      { items: [movie] },
      1_000,
      undefined,
      () => sentAt.push(mockCast.sent.length - before),
    );
    await sent();
    expect(sentAt).toEqual([]);
    release();
    await sent();

    expect(sentAt).toEqual([0]);
    expect(mockCast.sent).toHaveLength(before + 1);
  });

  // The JS check passed, then another session became current before the native main queue ran
  // the send: the native side refuses it, and the load goes nowhere rather than fail.
  test("a load the native side refuses for another session sends nothing and is superseded", async () => {
    const client = makeClient();
    const native = jest.requireMock(
      "@/modules/mpv-player/src/cast/CastModule",
    ).CastNative;
    const send = native.sendMessage.getMockImplementation();
    native.sendMessage.mockImplementationOnce(
      async (namespace: string, message: string, sessionId?: string) => {
        setCastSession(mockCast, "session-2");
        return send(namespace, message, sessionId);
      },
    );

    const before = mockCast.sent.length;

    const outcome = castToJellyfinReceiver(
      client as never,
      session(),
      { items: [movie] },
      1_000,
    );

    expect(await outcome).toEqual({ status: "superseded" });
    expect(mockCast.sent.slice(before)).toEqual([]);
  });

  describe("a load settled while the channel opens", () => {
    const holdChannelOpen = () => {
      let release = () => {};
      mockCast.holdAdd = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => release();
    };

    // The receiver reporting the item first settles the load, not the cast:
    // PlayNow still goes out with the position and tracks asked for.
    test("still sends a cast the receiver reported loaded", async () => {
      const client = makeClient();
      const release = holdChannelOpen();
      const outcome = castToJellyfinReceiver(
        client as never,
        session(),
        { items: [movie] },
        1_000,
      );
      await sent();
      client.emit(status("playing", "item-1", "session-a"));
      expect(await outcome).toEqual({ status: "loaded" });

      release();
      await sent();

      expect(playNowIds()).toEqual(["item-1"]);
    });

    // Settled loaded does not keep the TV: a cast started after it is what
    // the user picked last, so the older PlayNow must not replace it there.
    test("sends nothing for a loaded cast a newer one followed", async () => {
      const client = makeClient();
      const release = holdChannelOpen();
      const first = castToJellyfinReceiver(
        client as never,
        session(),
        { items: [movie] },
        1_000,
      );
      await sent();
      client.emit(status("playing", "item-1", "session-a"));
      expect(await first).toEqual({ status: "loaded" });
      const second = castToJellyfinReceiver(
        client as never,
        session(),
        { items: [{ Id: "item-2", Type: "Movie" }] },
        1_000,
      );

      release();
      await sent();

      expect(playNowIds()).toEqual(["item-2"]);
      client.emit(status("buffering", "item-2", "session-b"));
      expect(await second).toEqual({ status: "loaded" });
    });

    // A newer cast owns the TV once it starts: the older one, still waiting
    // on the channel, must not load its item there as well.
    test("sends nothing for a cast a newer one replaced", async () => {
      const client = makeClient();
      const release = holdChannelOpen();
      const first = castToJellyfinReceiver(
        client as never,
        session(),
        { items: [movie] },
        1_000,
      );
      await sent();
      const second = castToJellyfinReceiver(
        client as never,
        session(),
        { items: [{ Id: "item-2", Type: "Movie" }] },
        1_000,
      );
      expect(await first).toEqual({ status: "superseded" });

      release();
      await sent();

      expect(playNowIds()).toEqual(["item-2"]);
      client.emit(status("buffering", "item-2", "session-b"));
      expect(await second).toEqual({ status: "loaded" });
    });

    // The caller told the user the TV did not start: it must not start later.
    test("sends nothing for a cast that timed out", async () => {
      const release = holdChannelOpen();
      const outcome = castToJellyfinReceiver(
        makeClient() as never,
        session(),
        { items: [movie] },
        20,
      );
      expect(await outcome).toEqual({ status: "timed_out" });

      release();
      await sent();

      expect(playNowIds()).toEqual([]);
    });

    // Nothing went out, so what the receiver plays is still the earlier cast: a Stop would end it.
    test("leaves the receiver alone for a cast that timed out unsent", async () => {
      const client = makeClient();
      const release = holdChannelOpen();
      const outcome = castToJellyfinReceiver(
        client as never,
        session(),
        { items: [movie] },
        20,
      );
      expect(await outcome).toEqual({ status: "timed_out" });

      release();
      await sent();

      expect(playNowIds()).toEqual([]);
      expect(client.stop).not.toHaveBeenCalled();
    });

    // Past the checks, the send cannot be called back: the item it starts late is stopped once it is out.
    test("stops a cast that went out after it timed out", async () => {
      const client = makeClient();
      const send = jest.mocked(CastNative!.sendMessage);
      const realSend = send.getMockImplementation();
      let releaseSend = () => {};
      const sendHeld = new Promise<void>((resolve) => {
        releaseSend = resolve;
      });
      send.mockImplementationOnce(async (...args) => {
        await sendHeld;
        return realSend?.(...args);
      });
      const outcome = castToJellyfinReceiver(
        client as never,
        session(),
        { items: [movie] },
        20,
      );
      expect(await outcome).toEqual({ status: "timed_out" });
      expect(client.stop).not.toHaveBeenCalled();

      releaseSend();
      await sent();

      expect(playNowIds()).toEqual(["item-1"]);
      expect(client.stop).toHaveBeenCalledTimes(1);
    });

    // A newer cast to the same TV by the time the late send is out: the Stop would end that one, which the receiver
    // plays or is about to.
    test("leaves a newer cast alone when a timed out send goes out late", async () => {
      const client = makeClient();
      const send = jest.mocked(CastNative!.sendMessage);
      const realSend = send.getMockImplementation();
      let releaseSend = () => {};
      const sendHeld = new Promise<void>((resolve) => {
        releaseSend = resolve;
      });
      send.mockImplementationOnce(async (...args) => {
        await sendHeld;
        return realSend?.(...args);
      });
      const outcome = castToJellyfinReceiver(
        client as never,
        session(),
        { items: [movie] },
        20,
      );
      expect(await outcome).toEqual({ status: "timed_out" });
      void castToJellyfinReceiver(
        client as never,
        session(),
        { items: [{ Id: "item-2", Type: "Movie" }] },
        1_000,
      );

      releaseSend();
      await sent();

      expect(client.stop).not.toHaveBeenCalled();
    });

    // The load watches the session it started on: another TV picked while
    // the channel opened must not get the item.
    test("sends nothing to the receiver the session switched to", async () => {
      const release = holdChannelOpen();
      const outcome = castToJellyfinReceiver(
        makeClient() as never,
        session(),
        { items: [movie] },
        50,
      );
      await sent();
      setCastSession(mockCast, "tv-b");

      release();
      await sent();

      expect(playNowIds()).toEqual([]);
      expect(await outcome).toEqual({ status: "superseded" });
    });
  });

  test("waits for the receiver to load the item, not for the send", async () => {
    const client = makeClient();
    const outcome = castToJellyfinReceiver(
      client as never,
      session(),
      { items: [movie] },
      1_000,
    );
    await sent();

    expect(lastChannel().sent).toHaveLength(1);
    expect(await settledWith(outcome)).toBe("pending");

    // The receiver reports the new item idle before it starts loading it.
    client.emit(status("idle", "item-1", "session-a"));
    expect(await settledWith(outcome)).toBe("pending");

    client.emit(status("buffering", "item-1", "session-a"));
    expect(await outcome).toEqual({ status: "loaded" });
  });

  test("does not take the media being replaced for the new load", async () => {
    // Recasting the item on the TV (another audio track, say): until the
    // receiver opens a new play session, the status is the old playback.
    const client = makeClient(status("playing", "item-1", "session-old"));
    const outcome = castToJellyfinReceiver(
      client as never,
      session(),
      { items: [movie] },
      1_000,
    );
    await sent();

    client.emit(status("playing", "item-1", "session-old"));
    client.emit(status("playing", "other-item", "session-b"));
    expect(await settledWith(outcome)).toBe("pending");

    client.emit(status("playing", "item-1", "session-new"));
    expect(await outcome).toEqual({ status: "loaded" });
  });

  test("waits for a live program's channel", async () => {
    const client = makeClient();
    const outcome = castToJellyfinReceiver(
      client as never,
      session(),
      {
        items: [{ Id: "program-1", Type: "Program", ChannelId: "channel-1" }],
      },
      1_000,
    );
    await sent();

    client.emit(status("buffering", "channel-1", "session-a"));
    expect(await outcome).toEqual({ status: "loaded" });
  });

  test("waits for the selected track of a queue", async () => {
    const client = makeClient();
    const outcome = castToJellyfinReceiver(
      client as never,
      session(),
      {
        items: [
          { Id: "track-1", Type: "Audio" },
          { Id: "track-2", Type: "Audio" },
        ],
        startIndex: 1,
      },
      1_000,
    );
    await sent();

    client.emit(status("playing", "track-1", "session-a"));
    expect(await settledWith(outcome)).toBe("pending");
    client.emit(status("playing", "track-2", "session-b"));
    expect(await outcome).toEqual({ status: "loaded" });
  });

  test("reports a load error the receiver sends back", async () => {
    const client = makeClient();
    const outcome = castToJellyfinReceiver(
      client as never,
      session(),
      { items: [movie] },
      1_000,
    );
    await sent();

    receiveOnChannel(
      mockCast,
      lastChannel(),
      '{"type":"playbackerror","message":"NoCompatibleStream"}',
    );

    expect(await outcome).toEqual({
      status: "failed",
      error: "playback_failed",
      message: { type: "playbackerror", message: "NoCompatibleStream" },
    });
  });

  test("gives up when the receiver neither loads nor answers", async () => {
    // What a TV that cannot reach the server does: its first request fails
    // and it says nothing to the phone.
    const client = makeClient();
    const outcome = castToJellyfinReceiver(
      client as never,
      session(),
      { items: [movie] },
      10,
    );

    expect(await outcome).toEqual({ status: "timed_out" });
  });

  // A load that did not start in time may still start later, alongside the phone that went on: it is stopped.
  test("stops a load that did not start in time", async () => {
    const client = makeClient();
    const outcome = castToJellyfinReceiver(
      client as never,
      session(),
      { items: [movie] },
      10,
    );

    expect(await outcome).toEqual({ status: "timed_out" });
    expect(client.stop).toHaveBeenCalledTimes(1);
  });

  // This phone or Stop in the sheet ends the session the load went to: nothing is coming, so it stops waiting.
  test("stops waiting once its Cast session ends", async () => {
    const client = makeClient();
    const outcome = castToJellyfinReceiver(
      client as never,
      session(),
      { items: [movie] },
      60_000,
    );
    await sent();

    emitCastSessionEvent(mockCast, "ended");

    expect(await settledWith(outcome)).toEqual({ status: "superseded" });
  });

  /** Holds the next media status read until the test answers it. */
  const holdMediaStatus = (client: ReturnType<typeof makeClient>) => {
    let answer = () => {};
    client.getMediaStatus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve(null);
        }),
    );
    return () => answer();
  };

  test.each([
    ["the older one", true],
    ["the newer one", false],
  ])(
    "sends only the newer of two casts started together, when %s reads its status first",
    async (_, olderAnswersFirst) => {
      // A double tap, or the music auto-cast overlapping a manual cast: both
      // are still reading the media status when the second one starts.
      const client = makeClient();
      const answerFirst = holdMediaStatus(client);
      const answerSecond = holdMediaStatus(client);
      const first = castToJellyfinReceiver(
        client as never,
        session(),
        { items: [movie] },
        1_000,
      );
      const second = castToJellyfinReceiver(
        client as never,
        session(),
        { items: [{ Id: "item-2", Type: "Movie" }] },
        1_000,
      );

      const [answerEarly, answerLate] = olderAnswersFirst
        ? [answerFirst, answerSecond]
        : [answerSecond, answerFirst];
      answerEarly();
      await sent();
      answerLate();
      await sent();

      expect(await settledWith(first)).toEqual({ status: "superseded" });
      const playNows = mockCast.channels
        .flatMap((channel) => sentOn(channel) as Record<string, any>[])
        .filter((message) => message.command === "PlayNow");
      expect(playNows).toHaveLength(1);
      expect(playNows[0].options.items[0].Id).toBe("item-2");

      client.emit(status("buffering", "item-2", "session-b"));
      expect(await second).toEqual({ status: "loaded" });
    },
  );

  // Auto measuring the bitrate holds a cast's session: a newer cast settles
  // it at once, and its session failing after that is no failure.
  test("settles a cast still waiting for its session when a newer one starts", async () => {
    const client = makeClient();
    let failSession: (error: Error) => void = () => {};
    const pending = new Promise<ReturnType<typeof session>>((_, reject) => {
      failSession = reject;
    });
    const first = castToJellyfinReceiver(
      client as never,
      pending,
      { items: [movie] },
      1_000,
    );
    await sent();
    const second = castToJellyfinReceiver(
      client as never,
      session(),
      { items: [{ Id: "item-2", Type: "Movie" }] },
      1_000,
    );
    await sent();

    expect(await settledWith(first)).toEqual({ status: "superseded" });
    failSession(new Error("The bitrate test answered 503"));
    await expect(first).resolves.toEqual({ status: "superseded" });
    client.emit(status("buffering", "item-2", "session-b"));
    expect(await second).toEqual({ status: "loaded" });
  });

  test("gives up on a session that never comes", async () => {
    jest.useFakeTimers();
    try {
      const client = makeClient();
      let result: unknown = "pending";
      void castToJellyfinReceiver(
        client as never,
        new Promise<never>(() => {}),
        { items: [movie] },
        1_000,
      ).then((value) => {
        result = value;
      });

      await jest.advanceTimersByTimeAsync(1_000);

      expect(result).toEqual({ status: "timed_out" });
    } finally {
      jest.useRealTimers();
    }
  });

  // The film a Change carries goes out as the next TV connects, a Play a moment later: the receiver runs each PlayNow
  // on its own and loads the one whose server reads end last, the carried film over the Play (bench of #2621).
  test.each<[string, (client: ReturnType<typeof makeClient>) => void]>([
    [
      "reports its item",
      (client) => client.emit(status("loading", "item-1", "session-a")),
    ],
    [
      "sends back a load error",
      () =>
        receiveOnChannel(
          mockCast,
          lastChannel(),
          '{"type":"playbackerror","message":"NoCompatibleStream"}',
        ),
    ],
  ])(
    "sends a newer cast once the receiver %s for the PlayNow already sent",
    async (_, take) => {
      const client = makeClient();
      const first = castToJellyfinReceiver(
        client as never,
        session(),
        { items: [movie] },
        1_000,
      );
      await sent();
      const second = castToJellyfinReceiver(
        client as never,
        session(),
        { items: [{ Id: "item-2", Type: "Movie" }] },
        1_000,
      );
      await sent();

      expect(await settledWith(first)).toEqual({ status: "superseded" });
      expect(playNowIds()).toEqual(["item-1"]);

      take(client);
      await sent();

      expect(playNowIds()).toEqual(["item-1", "item-2"]);
      client.emit(status("buffering", "item-2", "session-b"));
      expect(await second).toEqual({ status: "loaded" });
    },
  );

  // A receiver that dropped the PlayNow without a word: the newer cast goes anyway once the wait is over.
  test("a PlayNow the receiver never takes holds a newer cast for a bounded wait", async () => {
    jest.useFakeTimers();
    try {
      const client = makeClient();
      void castToJellyfinReceiver(
        client as never,
        session(),
        { items: [movie] },
        60_000,
      );
      await jest.advanceTimersByTimeAsync(0);
      void castToJellyfinReceiver(
        client as never,
        session(),
        { items: [{ Id: "item-2", Type: "Movie" }] },
        60_000,
      );
      await jest.advanceTimersByTimeAsync(RECEIVER_EARLIER_PLAY_WAIT_MS - 1);
      expect(playNowIds()).toEqual(["item-1"]);
      await jest.advanceTimersByTimeAsync(1);
      expect(playNowIds()).toEqual(["item-1", "item-2"]);
    } finally {
      jest.useRealTimers();
    }
  });

  // A Play of the film the Change carries: its own load is the one after the carried one, not that one going on.
  test("a newer cast of the item already sent waits for a load of its own", async () => {
    const client = makeClient();
    const first = castToJellyfinReceiver(
      client as never,
      session(),
      { items: [movie] },
      1_000,
    );
    await sent();
    const second = castToJellyfinReceiver(
      client as never,
      session(),
      { items: [movie] },
      1_000,
    );
    await sent();
    expect(await settledWith(first)).toEqual({ status: "superseded" });

    client.getMediaStatus.mockImplementation(async () =>
      status("idle", "item-1", "session-a"),
    );
    client.emit(status("idle", "item-1", "session-a"));
    await sent();
    client.emit(status("buffering", "item-1", "session-a"));

    expect(await settledWith(second)).toBe("pending");
    client.emit(status("buffering", "item-1", "session-b"));
    expect(await second).toEqual({ status: "loaded" });
  });

  // A Play that woke up after a newer one (its session or the receiver's name read meanwhile) replaced it, then gave
  // up as stale: neither played (review of #2580).
  test("a cast its caller already left does not replace the cast still loading", async () => {
    const client = makeClient();
    const first = castToJellyfinReceiver(
      client as never,
      session(),
      { items: [movie] },
      1_000,
    );
    await sent();

    const stale = castToJellyfinReceiver(
      client as never,
      session(),
      { items: [{ Id: "item-2", Type: "Movie" }] },
      1_000,
      () => true,
    );

    expect(await stale).toEqual({ status: "superseded" });
    client.emit(status("buffering", "item-1", "session-a"));
    expect(await first).toEqual({ status: "loaded" });
  });

  test("refuses a container without replacing the cast still loading", async () => {
    // Nothing reaches the TV, so the cast before it is still the one to wait for.
    const client = makeClient();
    const first = castToJellyfinReceiver(
      client as never,
      session(),
      { items: [movie] },
      1_000,
    );
    await sent();

    await expect(
      castToJellyfinReceiver(
        client as never,
        session(),
        { items: [{ Id: "album-1", Type: "MusicAlbum", IsFolder: true }] },
        1_000,
      ),
    ).rejects.toThrow(ReceiverContainerRefusedError);
    expect(lastChannel().sent).toHaveLength(1);

    client.emit(status("buffering", "item-1", "session-a"));
    expect(await first).toEqual({ status: "loaded" });
  });

  const playNows = () =>
    mockCast.channels
      .flatMap((channel) => sentOn(channel))
      .filter(
        (
          message,
        ): message is {
          command: string;
          maxBitrate?: number;
          options: { items: { Id: string }[] };
        } => (message as { command?: string })?.command === "PlayNow",
      );
  const playNowBitrate = () => playNows()[0]?.maxBitrate;
  const playNowIds = () =>
    playNows().map((message) => message.options.items[0].Id);

  // A music cast named none, and the receiver kept the cap of the video cast
  // before it for the whole album.
  test("hands the receiver its ceiling when the cast names no bitrate", async () => {
    void castToJellyfinReceiver(
      makeClient() as never,
      session(),
      { items: [movie] },
      1_000,
    );
    await sent();

    expect(playNowBitrate()).toBe(120_000_000);
  });

  // Auto in the server's network gives at least 140 Mb/s, more than a
  // Chromecast takes, which the receiver applies as it is.
  test("hands the receiver no more than its ceiling", async () => {
    void castToJellyfinReceiver(
      makeClient() as never,
      { ...session(), maxBitrate: 140_000_000 },
      { items: [movie] },
      1_000,
    );
    await sent();

    expect(playNowBitrate()).toBe(120_000_000);
  });

  test("hands the receiver a lower bitrate as it is", async () => {
    void castToJellyfinReceiver(
      makeClient() as never,
      { ...session(), maxBitrate: 8_000_000 },
      { items: [movie] },
      1_000,
    );
    await sent();

    expect(playNowBitrate()).toBe(8_000_000);
  });

  // The session waited on Auto's measure before the cast took its turn: a
  // cast picked after it, at a fixed quality, loaded first and was replaced.
  test("takes its turn before its session is ready", async () => {
    const client = makeClient();
    let ready: (value: ReturnType<typeof session>) => void = () => {};
    const first = castToJellyfinReceiver(
      client as never,
      new Promise<ReturnType<typeof session>>((resolve) => (ready = resolve)),
      { items: [movie] },
      1_000,
    );
    const second = castToJellyfinReceiver(
      client as never,
      session(),
      { items: [{ Id: "item-2", Type: "Movie" }] },
      1_000,
    );
    await sent();
    ready(session());
    await sent();

    expect(await settledWith(first)).toEqual({ status: "superseded" });
    expect(playNows().map((message) => message.options.items[0].Id)).toEqual([
      "item-2",
    ]);
    client.emit(status("buffering", "item-2", "session-b"));
    expect(await second).toEqual({ status: "loaded" });
  });

  test("rejects when the command cannot be sent", async () => {
    mockCast.connectOnAdd = false;

    await expect(
      castToJellyfinReceiver(
        makeClient() as never,
        session(),
        { items: [movie] },
        1_000,
      ),
    ).rejects.toThrow("not connected");
  });
});
