import type { Api } from "@jellyfin/sdk";
import { RECEIVER_STATUS_TIMEOUT_MS } from "@/constants/Cast";
import {
  createCastDoubleState,
  lastCastChannel,
  receiveOnChannel,
  sentOn,
  setCastSession,
} from "@/test-utils/cast";
import type { JellyfinCastSession } from "./jellyfinReceiver";
import {
  NO_RECEIVER_CAPABILITIES,
  onReceiverCapabilitiesChanged,
  parseReceiverCapabilities,
  type ReceiverCapabilities,
  receiverCapabilities,
  requestReceiverCapabilities,
} from "./receiverCapabilities";

const mockCast = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  // The factory runs before this file's body, so the state is read lazily.
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));

const account: JellyfinCastSession = {
  api: { basePath: "https://a.example", accessToken: "token-a" } as Api,
  userId: "user-a",
};

const answer = (
  features: Record<string, unknown>,
  version = "1a2b3c4",
): Record<string, unknown> => ({
  data: { features, protocol: 1, version },
  type: "capabilities",
});

/** Every GetCapabilities the double sent, on any channel. */
const asked = () =>
  mockCast.channels
    .flatMap((channel) => sentOn(channel) as Array<{ command?: string }>)
    .filter((message) => message.command === "GetCapabilities").length;

// Enough turns for the send to open the channel, go out and arm its wait.
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

let session = 0;
beforeEach(() => {
  session += 1;
  setCastSession(mockCast, `session-${session}`);
  mockCast.channels = [];
  mockCast.sent = [];
  mockCast.connectOnAdd = true;
  jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });
});
afterEach(() => {
  jest.useRealTimers();
});

describe("parseReceiverCapabilities", () => {
  test("a message that is not a capabilities answer is none", () => {
    expect(parseReceiverCapabilities({ type: "playbackprogress" })).toBeNull();
    expect(
      parseReceiverCapabilities({
        type: "error",
        message: "Unknown command: GetCapabilities",
      }),
    ).toBeNull();
    expect(parseReceiverCapabilities("not json at all")).toBeNull();
  });

  test("a speed range without two numbers in order is left out", () => {
    for (const playbackRate of [
      { min: "0.5", max: 2 },
      { min: 2, max: 0.5 },
      { min: 0, max: 2 },
      { max: 2 },
    ]) {
      expect(
        parseReceiverCapabilities(answer({ playbackRate, queueEdit: {} })),
      ).toEqual({ version: "1a2b3c4", features: { queueEdit: {} } });
    }
  });

  test("a feature whose details are not an object is left out", () => {
    expect(
      parseReceiverCapabilities(
        answer({ queueEdit: true, sleepTimer: [], m4b: null }),
      ),
    ).toEqual({ version: "1a2b3c4", features: {} });
  });

  test("a version that is not a string is none", () => {
    expect(parseReceiverCapabilities(answer({}, 7 as never))).toEqual({
      version: null,
      features: {},
    });
  });
});

describe("requestReceiverCapabilities", () => {
  test("asks once per Cast session", async () => {
    const first = requestReceiverCapabilities(account);
    const second = requestReceiverCapabilities(account);
    await flush();
    receiveOnChannel(mockCast, lastCastChannel(mockCast), answer({}));

    expect(await first).toEqual({ version: "1a2b3c4", features: {} });
    expect(await second).toEqual({ version: "1a2b3c4", features: {} });
    await requestReceiverCapabilities(account);
    expect(asked()).toBe(1);
  });

  test("features follow the receiver's answer", async () => {
    const request = requestReceiverCapabilities(account);
    // From here: the request first forgets what the last session's TV said.
    const heard: ReceiverCapabilities[] = [];
    const stop = onReceiverCapabilitiesChanged((next) => heard.push(next));
    await flush();
    receiveOnChannel(mockCast, lastCastChannel(mockCast), answer({}));
    await request;
    // Sent again by the receiver after a load that changed them.
    receiveOnChannel(
      mockCast,
      lastCastChannel(mockCast),
      answer({ queueEdit: {} }),
    );
    stop();

    expect(receiverCapabilities()).toEqual({
      version: "1a2b3c4",
      features: { queueEdit: {} },
    });
    expect(heard).toEqual([
      { version: "1a2b3c4", features: {} },
      { version: "1a2b3c4", features: { queueEdit: {} } },
    ]);
  });

  test("an answer past the wait still counts", async () => {
    const request = requestReceiverCapabilities(account);
    await flush();
    jest.advanceTimersByTime(RECEIVER_STATUS_TIMEOUT_MS);

    expect(await request).toEqual(NO_RECEIVER_CAPABILITIES);
    receiveOnChannel(
      mockCast,
      lastCastChannel(mockCast),
      answer({ sleepTimer: {} }),
    );
    expect(receiverCapabilities().features).toEqual({ sleepTimer: {} });
  });

  test("an Unknown command answer to another command is not this one's", async () => {
    const request = requestReceiverCapabilities(account);
    await flush();
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      type: "error",
      message: "Unknown command: SetPlaybackRate",
    });
    receiveOnChannel(mockCast, lastCastChannel(mockCast), answer({ m4b: {} }));

    expect(await request).toEqual({
      version: "1a2b3c4",
      features: { m4b: {} },
    });
  });

  test("features go back to empty on another Cast session", async () => {
    const request = requestReceiverCapabilities(account);
    await flush();
    receiveOnChannel(
      mockCast,
      lastCastChannel(mockCast),
      answer({ queueEdit: {} }),
    );
    await request;

    setCastSession(mockCast, "another-session");
    expect(receiverCapabilities()).toEqual(NO_RECEIVER_CAPABILITIES);

    const next = requestReceiverCapabilities(account);
    await flush();
    expect(asked()).toBe(2);
    jest.advanceTimersByTime(RECEIVER_STATUS_TIMEOUT_MS);
    expect(await next).toEqual(NO_RECEIVER_CAPABILITIES);
  });

  test("the next TV's answer is not the one before's", async () => {
    const first = requestReceiverCapabilities(account);
    await flush();
    setCastSession(mockCast, `next-${session}`);
    const second = requestReceiverCapabilities(account);
    await flush();
    receiveOnChannel(mockCast, lastCastChannel(mockCast), answer({ m4b: {} }));

    expect((await second).features).toEqual({ m4b: {} });
    jest.advanceTimersByTime(RECEIVER_STATUS_TIMEOUT_MS);
    expect(await first).toEqual(NO_RECEIVER_CAPABILITIES);
    expect(receiverCapabilities().features).toEqual({ m4b: {} });
  });

  test("a late word of the TV before says nothing of the next one", async () => {
    const request = requestReceiverCapabilities(account);
    await flush();
    receiveOnChannel(mockCast, lastCastChannel(mockCast), answer({}));
    await request;
    const heard: ReceiverCapabilities[] = [];
    const stop = onReceiverCapabilitiesChanged((next) => heard.push(next));

    setCastSession(mockCast, `next-${session}`);
    receiveOnChannel(mockCast, lastCastChannel(mockCast), answer({ m4b: {} }));
    stop();

    expect(heard).toEqual([]);
    expect(receiverCapabilities()).toEqual(NO_RECEIVER_CAPABILITIES);
  });

  test("another account that asks while the first one's request waits gets its own", async () => {
    let release = () => {};
    mockCast.holdAdd = new Promise<void>((resolve) => {
      release = resolve;
    });
    let left = false;
    const first = requestReceiverCapabilities(account, () => left);
    left = true;
    const second = requestReceiverCapabilities({
      api: { basePath: "https://b.example", accessToken: "token-b" } as Api,
      userId: "user-b",
    });
    mockCast.holdAdd = null;
    release();
    await flush();
    receiveOnChannel(mockCast, lastCastChannel(mockCast), answer({ m4b: {} }));

    expect(await first).toEqual(NO_RECEIVER_CAPABILITIES);
    expect((await second).features).toEqual({ m4b: {} });
    expect(receiverCapabilities().features).toEqual({ m4b: {} });
    expect(mockCast.sent.map(({ message }) => JSON.parse(message))).toEqual([
      expect.objectContaining({ userId: "user-b", accessToken: "token-b" }),
    ]);
  });

  test("a request that could not be sent is asked again", async () => {
    mockCast.connectOnAdd = false;
    expect(await requestReceiverCapabilities(account)).toEqual(
      NO_RECEIVER_CAPABILITIES,
    );

    mockCast.connectOnAdd = true;
    const request = requestReceiverCapabilities(account);
    await flush();
    receiveOnChannel(mockCast, lastCastChannel(mockCast), answer({}));

    expect(await request).toEqual({ version: "1a2b3c4", features: {} });
  });
});
