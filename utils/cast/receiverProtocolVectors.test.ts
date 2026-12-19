/**
 * Replays the shared receiver protocol vectors from e2e/fixtures/receiver-protocol
 * against the TypeScript sender. The Python bench sender and the native engines
 * replay the same files; see the README there before changing a case.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { RECEIVER_STATUS_TIMEOUT_MS } from "@/constants/Cast";
import type { CastClient } from "@/modules/mpv-player/src/cast";
import {
  castDoubleDevice,
  createCastDoubleState,
  lastCastChannel,
  receiveOnChannel,
  sentOn,
  setCastSession,
} from "@/test-utils/cast";
import {
  castToJellyfinReceiver,
  type JellyfinCastSession,
  parseReceiverCustomData,
  playOnJellyfinReceiver,
  queueWindow,
  ReceiverContainerRefusedError,
  type ReceiverMessage,
  receiverNameFor,
  receiverPositionInItem,
  sendJellyfinCastCommand,
  subscribeToJellyfinReceiverMessages,
  toReceiverDeviceName,
} from "./jellyfinReceiver";
import {
  parseReceiverCapabilities,
  receiverRateWithin,
  requestReceiverCapabilities,
} from "./receiverCapabilities";
import {
  parseReceiverQueue,
  parseReceiverQueueRejection,
  planReceiverQueueEdits,
  type ReceiverQueueEdit,
  requestReceiverQueue,
  sendReceiverQueueEdit,
} from "./receiverQueue";
import {
  parseReceiverSleepTimer,
  RECEIVER_SLEEP_AT_END,
  RECEIVER_SLEEP_OFF,
  type ReceiverSleepTimerRequest,
  receiverSleepAtPosition,
  receiverSleepDuration,
  sendReceiverSleepTimer,
} from "./receiverSleepTimer";

const mockCast = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  // The factory runs before this file's body, so the state is read lazily.
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));

type Vector = any;

const vectors = (file: string): Vector =>
  JSON.parse(
    readFileSync(
      join(__dirname, "../../e2e/fixtures/receiver-protocol", file),
      "utf8",
    ),
  );

const table = (cases: Array<{ name: string }>): Array<[string, Vector]> =>
  cases.map((c) => [c.name, c]);

const sessionFrom = (raw: {
  basePath: string;
  accessToken: string;
  userId: string;
  receiverName?: string;
  maxBitrate?: number;
}): JellyfinCastSession => ({
  // The sender only reads the base path and the token off the API object.
  api: {
    basePath: raw.basePath,
    accessToken: raw.accessToken,
  } as unknown as Api,
  userId: raw.userId,
  ...(raw.receiverName ? { receiverName: raw.receiverName } : {}),
  ...(raw.maxBitrate ? { maxBitrate: raw.maxBitrate } : {}),
});

const sentMessages = () =>
  mockCast.channels.flatMap((channel) => sentOn(channel));

let session = 0;
beforeEach(() => {
  session += 1;
  setCastSession(mockCast, `session-${session}`);
  mockCast.channels = [];
  mockCast.connectOnAdd = true;
});

describe("play-now.json", () => {
  const { cases } = vectors("play-now.json");
  test.each(table(cases))("%s", async (_name, vector) => {
    const castSession = sessionFrom(vector.session);
    // The sender reads receiverId off the Cast session's device at send time,
    // so the vector's id goes there; a vector without one has no device.
    const { receiverId } = vector.session;
    setCastSession(
      mockCast,
      mockCast.session?.id ?? null,
      receiverId === undefined
        ? null
        : { ...castDoubleDevice(), deviceId: receiverId },
    );
    if (vector.expected.refused === "container") {
      await expect(
        playOnJellyfinReceiver(castSession, vector.request),
      ).rejects.toThrow(ReceiverContainerRefusedError);
      expect(sentMessages()).toEqual([]);
      return;
    }
    if (vector.request) {
      await playOnJellyfinReceiver(castSession, vector.request);
    } else {
      await sendJellyfinCastCommand(
        vector.command,
        castSession,
        vector.options,
      );
    }
    expect(sentOn(lastCastChannel(mockCast))[0]).toEqual(vector.expected);
  });
});

describe("receiver-name.json", () => {
  const { receiverNameFor: nameCases, toReceiverDeviceName: cleanupCases } =
    vectors("receiver-name.json");
  test.each(table(nameCases))("receiverNameFor: %s", (_name, vector) => {
    expect(receiverNameFor(vector.input) ?? null).toBe(vector.expected);
  });
  test.each(table(cleanupCases))(
    "toReceiverDeviceName: %s",
    (_name, vector) => {
      expect(toReceiverDeviceName(vector.input)).toBe(vector.expected);
    },
  );
});

describe("queue-window.json", () => {
  const { cases } = vectors("queue-window.json");
  test.each(table(cases))("%s", (_name, vector) => {
    const { queue, selectedIndex, maxItems } = vector.input;
    expect(queueWindow(queue, selectedIndex, maxItems)).toEqual(
      vector.expected,
    );
  });
});

describe("bus-messages.json", () => {
  const { cases } = vectors("bus-messages.json");
  test.each(table(cases))("%s", async (_name, vector) => {
    const received: ReceiverMessage[] = [];
    const unsubscribe = subscribeToJellyfinReceiverMessages((message) =>
      received.push(message),
    );
    await sendJellyfinCastCommand(
      "Identify",
      sessionFrom(vectors("play-now.json").cases[0].session),
    );
    receiveOnChannel(mockCast, lastCastChannel(mockCast), vector.input);
    unsubscribe();
    if (vector.expected.invalid) {
      expect(received).toEqual([vector.input]);
    } else {
      expect(received).toEqual([vector.expected]);
    }
  });
});

describe("media-status-custom-data.json", () => {
  const { cases } = vectors("media-status-custom-data.json");
  test.each(table(cases))("%s", (_name, vector) => {
    expect(parseReceiverCustomData(vector.input)).toEqual(vector.expected);
  });
});

describe("media-position.json", () => {
  const { cases } = vectors("media-position.json");
  test.each(table(cases))("%s", (_name, vector) => {
    const { currentTime, customData } = vector.input;
    expect(
      receiverPositionInItem(currentTime, parseReceiverCustomData(customData)),
    ).toBe(vector.expected);
  });
});

describe("load-outcomes.json", () => {
  const file = vectors("load-outcomes.json");
  const statusOf = (data: Record<string, unknown>) => ({
    playerState: data.playerState,
    mediaInfo: { customData: { ...data, playerState: undefined } },
  });

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  test.each(table(file.cases))("%s", async (_name, vector) => {
    const request: { items: BaseItemDto[] } = vector.request ?? file.request;
    let listener: ((status: unknown) => void) | undefined;
    const client = {
      sessionId: mockCast.session?.id,
      getMediaStatus: async () =>
        vector.previous
          ? {
              playerState: "playing",
              mediaInfo: { customData: vector.previous },
            }
          : null,
      onMediaStatusUpdated: (handler: (status: unknown) => void) => {
        listener = handler;
        return { remove: () => {} };
      },
    } as unknown as CastClient;
    const castSession = sessionFrom(vectors("play-now.json").cases[1].session);
    // A refused cast rejects at once: caught here, so that its events still
    // play out before the outcome is read.
    const outcome = castToJellyfinReceiver(
      client,
      castSession,
      request,
      file.timeoutMs,
    ).then(
      (result) => ({ result, error: undefined }),
      (error: unknown) => ({ result: undefined, error }),
    );
    await flush();
    for (const event of vector.events) {
      if (event.status) listener?.(statusOf(event.status));
      if (event.message)
        receiveOnChannel(
          mockCast,
          lastCastChannel(mockCast),
          JSON.stringify(event.message),
        );
      if (event.timeout) jest.advanceTimersByTime(file.timeoutMs);
      if (event.supersede) {
        void castToJellyfinReceiver(
          client,
          castSession,
          request,
          file.timeoutMs,
        );
      }
      await flush();
    }
    const { result, error } = await outcome;
    if (vector.expected.refused === "container") {
      expect(error).toBeInstanceOf(ReceiverContainerRefusedError);
      expect(sentMessages()).toEqual([]);
      return;
    }
    expect(error).toBeUndefined();
    expect(result?.status).toBe(vector.expected.status);
    if (vector.expected.error) {
      expect((result as { error?: string }).error).toBe(vector.expected.error);
    }
  });
});

describe("capabilities.json", () => {
  const file = vectors("capabilities.json");

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  // Enough turns for the send to open the channel, go out and arm its wait.
  const flush = async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };

  test("the sender waits as long as the file says", () => {
    expect(RECEIVER_STATUS_TIMEOUT_MS).toBe(file.timeoutMs);
  });

  test.each(table(file.cases))("%s", async (_name, vector) => {
    const answer = requestReceiverCapabilities(
      sessionFrom(vectors("play-now.json").cases[0].session),
    );
    await flush();
    const [sent] = sentOn(lastCastChannel(mockCast)) as Array<
      Record<string, unknown>
    >;
    expect({ command: sent.command, options: sent.options }).toEqual(
      file.request,
    );
    if (vector.input === null) {
      jest.advanceTimersByTime(file.timeoutMs);
    } else {
      receiveOnChannel(
        mockCast,
        lastCastChannel(mockCast),
        JSON.stringify(vector.input),
      );
    }
    expect(await answer).toEqual(vector.expected);
  });
});

describe("queue-edit.json", () => {
  const file = vectors("queue-edit.json");
  const castSession = () =>
    sessionFrom(vectors("play-now.json").cases[0].session);
  const editOf = (request: Vector): ReceiverQueueEdit => {
    const { baseVersion: _base, ...options } = request.options;
    return { command: request.command, options } as ReceiverQueueEdit;
  };
  // The cases a sender plans itself: an edit after the item playing. The
  // others pin the receiver's own checks, which a sender never asks for.
  const PLANNED = [
    "insert next lands after the current item",
    "the same item twice is removed at the index given",
  ];

  test.each(table(file.cases))(
    "%s: what a sender sends",
    async (_n, vector) => {
      const { request } = vector.input;
      const sent =
        request.command === "GetQueue"
          ? await requestReceiverQueue(castSession())
          : await sendReceiverQueueEdit(
              castSession(),
              editOf(request),
              request.options.baseVersion,
            );
      expect(sent).toBe(true);
      const [message] = sentOn(lastCastChannel(mockCast)) as Array<
        Record<string, unknown>
      >;
      expect({ command: message.command, options: message.options }).toEqual(
        request,
      );
    },
  );

  test.each(table(file.cases))("%s: what a sender reads", (_n, vector) => {
    const read = (data: Vector) => ({
      version: data.version,
      index: data.index,
      ids: data.items.map((item: { id: string }) => item.id),
    });
    expect(
      parseReceiverQueue({ type: "queue", data: vector.input.queue }),
    ).toEqual(read(vector.input.queue));
    for (const message of vector.expected) {
      if (message.type === "queue") {
        expect(parseReceiverQueue(message)).toEqual(read(message.data));
      } else {
        expect(parseReceiverQueueRejection(message)).toEqual(message.data);
      }
    }
  });

  test.each(PLANNED)("%s: what a sender plans", (name) => {
    const vector = file.cases.find((c: Vector) => c.name === name);
    const { queue, request } = vector.input;
    const published = vector.expected[0].data;
    const held = queue.items.map((item: { id: string }, at: number) => ({
      key: `held-${at}`,
      item: { Id: item.id },
    }));
    // What follows the item playing once the edit is applied, as entries:
    // a held one for each id still there, in order, a new one otherwise.
    const pool = held.slice(queue.index + 1);
    const wanted = published.items
      .slice(published.index + 1)
      .map((item: { id: string }, at: number) => {
        const found = pool.findIndex(
          (entry: { item: { Id: string } }) => entry.item.Id === item.id,
        );
        return found < 0
          ? { key: `new-${at}`, item: request.options.items[at] }
          : pool.splice(found, 1)[0];
      });
    expect(planReceiverQueueEdits(held, queue.index, wanted).edits).toEqual([
      editOf(request),
    ]);
  });
});

describe("sleep-timer.json", () => {
  const file = vectors("sleep-timer.json");
  const castSession = () =>
    sessionFrom(vectors("play-now.json").cases[0].session);
  // Every SetSleepTimer a case sends: the steps hold the requests after the first.
  const timersOf = (vector: Vector): Vector[] =>
    [
      vector.input.request,
      ...vector.input.steps
        .filter((step: Vector) => step.request)
        .map((step: Vector) => step.request),
    ].filter((request: Vector) => request.command === "SetSleepTimer");
  // What the session asks for, as the TV output turns it into a request.
  const askedFor = (options: Vector): ReceiverSleepTimerRequest => {
    switch (options.mode) {
      case "duration":
        return receiverSleepDuration(options.seconds * 1000);
      case "position":
        return receiverSleepAtPosition(options.positionSeconds);
      case "endOfItem":
        return RECEIVER_SLEEP_AT_END;
      default:
        return RECEIVER_SLEEP_OFF;
    }
  };

  test.each(table(file.cases))(
    "%s: what a sender sends",
    async (_n, vector) => {
      for (const request of timersOf(vector)) {
        expect(
          await sendReceiverSleepTimer(
            castSession(),
            askedFor(request.options),
          ),
        ).toBe(true);
        const sent = sentOn(lastCastChannel(mockCast)) as Array<
          Record<string, unknown>
        >;
        const message = sent[sent.length - 1];
        expect({ command: message.command, options: message.options }).toEqual(
          request,
        );
      }
    },
  );

  test.each(table(file.cases))("%s: what a sender reads", (_n, vector) => {
    for (const message of vector.expected.messages) {
      expect(parseReceiverSleepTimer(message)).toEqual(message.data);
    }
  });
});

describe("playback-rate.json", () => {
  const file = vectors("playback-rate.json");
  const castSession = () =>
    sessionFrom(vectors("play-now.json").cases[0].session);
  // The range the receiver announces for the media every case plays but the live one.
  const range = file.cases.find((vector: Vector) => vector.expected.feature)
    .expected.feature;

  test.each(table(file.cases))(
    "%s: what a sender sends",
    async (_n, vector) => {
      const { request } = vector.input;
      expect(
        await sendJellyfinCastCommand(
          request.command,
          castSession(),
          request.options,
        ),
      ).toBe(true);
      const sent = sentOn(lastCastChannel(mockCast)) as Array<
        Record<string, unknown>
      >;
      const message = sent[sent.length - 1];
      expect({ command: message.command, options: message.options }).toEqual(
        request,
      );
    },
  );

  test.each(table(file.cases))("%s: what a sender reads", (_n, vector) => {
    if ("playbackRate" in vector.expected) {
      // The sender sends a rate within the range itself: the TV plays what it expects.
      expect(receiverRateWithin(vector.input.request.options.rate, range)).toBe(
        vector.expected.playbackRate,
      );
      return;
    }
    const { feature } = vector.expected;
    const answer = parseReceiverCapabilities({
      data: { features: feature ? { playbackRate: feature } : {} },
      type: "capabilities",
    });
    expect(answer?.features.playbackRate ?? null).toEqual(feature);
  });
});
