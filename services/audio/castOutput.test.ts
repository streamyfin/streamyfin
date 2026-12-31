import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  RECEIVER_EARLIER_PLAY_WAIT_MS,
  RECEIVER_LATE_ADD_WAIT_MS,
  RECEIVER_LOAD_TIMEOUT_MS,
  RECEIVER_MAX_QUEUE_ITEMS,
  RECEIVER_NEXT_ITEM_WAIT_MS,
  RECEIVER_STATUS_TIMEOUT_MS,
} from "@/constants/Cast";
import {
  castClientFor,
  currentCastSession,
} from "@/modules/mpv-player/src/cast";
import {
  CAST_DOUBLE_DEVICE_ID,
  CAST_DOUBLE_MEDIA_NAMESPACE,
  type CastDoubleState,
  castDoubleTarget,
  createCastDoubleState,
  emitCastEvent,
  emitCastSessionEvent,
  emitRemoteTarget,
  lastCastChannel,
  receiveOnChannel,
  setCastSession,
} from "@/test-utils/cast";
import { fakeAudioOutput } from "@/test-utils/fakeAudioOutput";
import { stubReactNative } from "@/test-utils/reactNative";
import type { PlaybackReport } from "@/utils/audio/reportQueue";
import {
  type ReceiverLoadOutcome,
  takeReceiverTurn,
} from "@/utils/cast/jellyfinReceiver";
import {
  receiverCapabilities,
  requestReceiverCapabilities,
} from "@/utils/cast/receiverCapabilities";
import { type AudioSession, createAudioSession } from "./AudioSession";
import { type CastAccount, createCastOutput } from "./castOutput";
import type { AudioOutput, OutputEvent, SessionEntry } from "./output";

let mockCast: CastDoubleState = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));
jest.mock("@/utils/log", () => ({
  logAndCaptureError: jest.fn(),
  writeErrorLog: jest.fn(),
  writeInfoLog: jest.fn(),
}));
jest.mock("@/providers/AudioStorage", () => ({ getLocalPath: () => null }));

const castNative = () =>
  jest.requireMock("@/modules/mpv-player/src/cast/CastModule").CastNative as {
    pause: jest.Mock;
    play: jest.Mock;
    seek: jest.Mock;
    stop: jest.Mock;
    sendMessage: jest.Mock;
    requestMediaStatus: jest.Mock;
    showPlayServicesErrorDialog: jest.Mock;
  };

const TICKS = 10_000_000;
const track = (id: string, seconds = 150): BaseItemDto => ({
  Id: id,
  Name: id,
  RunTimeTicks: seconds * TICKS,
});

const apiA = { basePath: "https://a.example", accessToken: "token-a" } as Api;
const apiB = { basePath: "https://b.example", accessToken: "token-b" } as Api;
let castAccount: CastAccount | null;

let sessions = 0;
/** Every test's double: the channel hears the session events of the first one that opened it. */
const doubles: CastDoubleState[] = [];
let loads: {
  items: (string | undefined)[];
  startIndex: number;
  startPositionTicks?: number;
}[];
let loadAnswer: ReceiverLoadOutcome | Promise<ReceiverLoadOutcome>;
/** What a load waits for before it goes out. */
let beforeSending: Promise<void> | null;
/** How many messages had gone to the TV when each load went out. */
let sentAtLoad: number[];
let notStarted: ReceiverLoadOutcome[];
let revealed: number;
let kept: number;

beforeEach(() => {
  sessions += 1;
  mockCast = createCastDoubleState();
  doubles.push(mockCast);
  setCastSession(mockCast, `session-${sessions}`);
  mockCast.remoteTarget = castDoubleTarget("connected");
  for (const mock of Object.values(castNative())) {
    if (typeof mock?.mockClear === "function") mock.mockClear();
  }
  castAccount = { api: apiA, userId: "user-a" };
  loads = [];
  sentAtLoad = [];
  loadAnswer = { status: "loaded" };
  beforeSending = null;
  notStarted = [];
  revealed = 0;
  kept = 0;
});

// One native subscription per event is shared by every listener: an output
// left listening would keep it on this test's double, deaf to the next one's.
let made: AudioOutput[] = [];
afterEach(async () => {
  for (const output of made) await output.stop();
  made = [];
  jest.useRealTimers();
});

const flush = async () => {
  for (let tick = 0; tick < 20; tick++) await Promise.resolve();
};

const makeOutput = (maxItems?: number) => {
  const output = createCastOutput({
    session: () => castAccount,
    maxItems,
    load: async (_client, _session, request, _timeoutMs, _stale, onSending) => {
      if (beforeSending) await beforeSending;
      onSending?.();
      sentAtLoad.push(mockCast.sent.length);
      loads.push({
        items: request.items.map((item) => item.Id),
        startIndex: request.startIndex ?? 0,
        startPositionTicks: request.startPositionTicks,
      });
      return loadAnswer;
    },
    onNotStarted: (outcome) => notStarted.push(outcome),
    onRevealed: () => {
      revealed += 1;
    },
    onBookKept: () => {
      kept += 1;
    },
  });
  made.push(output);
  return output;
};

const recordEvents = (output: AudioOutput) => {
  const events: OutputEvent[] = [];
  output.subscribe((event) => events.push(event));
  return events;
};

let keyCount = 0;
const entries = (...ids: string[]): SessionEntry[] =>
  ids.map((id) => ({ key: `e${keyCount++}-${id}`, item: track(id) }));

/** The receiver reporting an item under one of its play sessions. */
const receiverStatus = async (
  itemId: string,
  playSessionId: string,
  playerState = "playing",
  streamPosition = 0,
  idleReason?: string,
  customData: Record<string, unknown> = {},
) => {
  const status = {
    playerState,
    idleReason,
    currentItemId: 1,
    streamPosition,
    playbackRate: 1,
    volume: 1,
    isMuted: false,
    mediaInfo: { customData: { itemId, playSessionId, ...customData } },
    customData: null,
  } as never;
  mockCast.mediaStatus = status;
  emitCastEvent(mockCast, "onMediaStatusChanged", { status });
  await flush();
};

const rawStatus = async (status: unknown) => {
  mockCast.mediaStatus = status as never;
  emitCastEvent(mockCast, "onMediaStatusChanged", { status: status as never });
  await flush();
};

const allSent = () =>
  mockCast.sent
    .filter((entry) => entry.namespace !== CAST_DOUBLE_MEDIA_NAMESPACE)
    .map(
      (entry) =>
        JSON.parse(entry.message) as {
          command: string;
          options: Record<string, unknown>;
          accessToken: string;
        },
    );

// What drives the TV: GetCapabilities goes out once per Cast session and moves nothing.
const sentCommands = () =>
  allSent().filter((sent) => sent.command !== "GetCapabilities");

const startOn = async (
  output: AudioOutput,
  queue: SessionEntry[],
  index = 0,
  startSeconds = 0,
  reveal = false,
) => {
  await output.start({
    previous: queue.slice(0, index),
    current: queue[index],
    upcoming: queue.slice(index + 1),
    startSeconds,
    play: true,
    rate: 1,
    ...(reveal ? { reveal } : {}),
  });
  await flush();
};

const ids = (list: SessionEntry[]) => list.map((entry) => entry.item.Id);

const lastState = (events: OutputEvent[]) =>
  [...events].reverse().find((event) => event.type === "state") as
    | Extract<OutputEvent, { type: "state" }>
    | undefined;

const vectors = (file: string): { cases: any[] } =>
  JSON.parse(
    readFileSync(
      join(__dirname, "../../e2e/fixtures/receiver-protocol", file),
      "utf8",
    ),
  );

describe("start sends the window of the queue around the current entry", () => {
  const cases = vectors("queue-window.json").cases.filter(
    (vector) =>
      vector.input.selectedIndex >= 0 &&
      vector.input.selectedIndex < vector.input.queue.length,
  );
  test.each(cases.map((vector) => [vector.name, vector]))(
    "%s",
    async (_name, vector) => {
      const output = makeOutput(vector.input.maxItems);
      await startOn(
        output,
        entries(...vector.input.queue),
        vector.input.selectedIndex,
      );
      expect(loads).toEqual([
        {
          items: vector.expected.items,
          startIndex: vector.expected.startIndex,
          startPositionTicks: 0,
        },
      ]);
    },
  );
});

describe("the position comes from the media status and its custom data", () => {
  // Media without the receiver's data is another sender's: it gives the queue back (tested below).
  const cases = vectors("media-position.json").cases.filter(
    (vector) => vector.input.customData !== null,
  );
  test.each(cases.map((vector) => [vector.name, vector]))(
    "%s",
    async (_name, vector) => {
      const output = makeOutput();
      const events = recordEvents(output);
      const { itemId, playSessionId, ...rest } = vector.input.customData;
      await startOn(output, entries(itemId));
      await receiverStatus(
        itemId,
        playSessionId,
        "playing",
        vector.input.currentTime,
        undefined,
        rest,
      );
      expect(lastState(events)?.positionSeconds).toBeCloseTo(
        vector.expected,
        3,
      );
    },
  );
});

test("the TV moving to its next item is an advanced event for the next entry key", async () => {
  const output = makeOutput();
  const events = recordEvents(output);
  const queue = entries("a", "b", "c");
  await startOn(output, queue);
  await receiverStatus("a", "ps-1", "playing", 148);
  await receiverStatus("a", "ps-1", "idle", 0, "finished");
  expect(events.some((event) => event.type === "ended")).toBe(false);
  expect(lastState(events)?.playWhenReady).toBe(true);

  await receiverStatus("b", "ps-2", "playing", 0);
  expect(events.filter((event) => event.type === "advanced")).toEqual([
    {
      type: "advanced",
      fromKey: queue[0].key,
      fromPositionSeconds: 148,
      toKey: queue[1].key,
    },
  ]);
});

test("the same track twice in a row advances by one entry", async () => {
  const output = makeOutput();
  const session = createAudioSession({ output, send: async () => {} });
  session.configure({ api: apiA, userId: "user-a" });
  await session.playEntries("music", [track("a"), track("a"), track("b")], {
    index: 0,
  });
  await flush();
  await receiverStatus("a", "ps-1", "playing", 148);
  await receiverStatus("a", "ps-1", "idle", 0, "finished");
  await receiverStatus("a", "ps-2", "playing", 1);
  expect(session.getSnapshot().index).toBe(1);
  await receiverStatus("a", "ps-2", "playing", 30);
  expect(session.getSnapshot().index).toBe(1);
});

// A removal can reach the TV after the track it followed ended (the queue
// edits make that a tap away): the TV goes on to the entry removed, and the
// session, with nothing left to play, stops on that very report.
test("a session that stops on the TV's move to an entry it removed stops the TV, with no error", async () => {
  const output = makeOutput();
  const session = createAudioSession({ output, send: async () => {} });
  session.configure({ api: apiA, userId: "user-a" });
  await session.playEntries("music", [track("a"), track("b")], { index: 0 });
  await flush();
  await receiverStatus("a", "ps-1", "playing", 148);
  session.removeAt(1);
  await flush();
  await receiverStatus("a", "ps-1", "idle", 0, "finished");

  await receiverStatus("b", "ps-2", "playing", 1);
  await flush();

  expect(castNative().stop).toHaveBeenCalledTimes(1);
  expect(session.getSnapshot().state).not.toBe("playing");
  // Let go, the output reads no more of the TV.
  await receiverStatus("b", "ps-2", "playing", 5);
  expect(castNative().stop).toHaveBeenCalledTimes(1);
});

// The bench's loop: the TV went on to another entry than the session's next,
// the session started its own next, and the output took the TV's entry back
// over it, then chased the TV one entry at a time to the end.
test("a TV that went on to another entry than the next is brought back once", async () => {
  const output = makeOutput();
  const session = createAudioSession({ output, send: async () => {} });
  session.configure({ api: apiA, userId: "user-a" });
  await session.playEntries(
    "music",
    ["a", "b", "c", "d"].map((id) => track(id)),
    { index: 0 },
  );
  await flush();
  await receiverStatus("a", "ps-1", "playing", 148);
  await receiverStatus("a", "ps-1", "idle", 0, "finished");

  await receiverStatus("c", "ps-2", "playing", 1);
  await flush();

  expect(ids(session.getSnapshot().entries)[session.getSnapshot().index]).toBe(
    "b",
  );
  expect(sentCommands().map((sent) => sent.command)).toEqual(["PreviousTrack"]);
  await receiverStatus("b", "ps-3", "playing", 1);
  await receiverStatus("b", "ps-3", "playing", 5);
  expect(session.getSnapshot().index).toBe(1);
  expect(sentCommands().map((sent) => sent.command)).toEqual(["PreviousTrack"]);
  expect(loads).toHaveLength(1);
});

// Seen on a TV (#2751): another phone started an album that holds a track of
// our queue, and the app took the TV back, then left it paused.
describe("our queue stopped on the TV by another play", () => {
  const onTv = async (features?: Record<string, unknown>) => {
    const output = makeOutput();
    const session = createAudioSession({ output, send: async () => {} });
    session.configure({ api: apiA, userId: "user-a" });
    await session.playEntries(
      "music",
      ["a", "b", "c", "d"].map((id) => track(id)),
      { index: 0 },
    );
    await flush();
    if (features) {
      receiveOnChannel(mockCast, lastCastChannel(mockCast), {
        data: { features, protocol: 1, version: "1a2b3c4" },
        type: "capabilities",
      });
    }
    await receiverStatus("a", "ps-1", "playing", 20);
    return session;
  };
  const publish = async (version: number, index: number, items: string[]) => {
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      data: { version, index, items: items.map((id) => ({ id })) },
      type: "queue",
    });
    await flush();
  };
  const kept = (session: AudioSession) => {
    const { entries: held, index, state } = session.getSnapshot();
    return [ids(held).join(""), index, state];
  };

  test.each([
    ["another album with a track of ours", ["x", "c", "y"], 1],
    ["another track of the same album", ["a", "b", "c", "d"], 2],
  ])("%s leaves the TV to the other phone", async (_label, album, index) => {
    const session = await onTv({ queueEdit: {} });
    await publish(4, 0, ["a", "b", "c", "d"]);
    const sent = sentCommands().length;
    // The order read on the TV: the queue, our track's end, then the track.
    await publish(5, index, album);
    await receiverStatus("a", "ps-1", "idle", 0, "cancelled");
    await receiverStatus("c", "ps-b", "loading", 0, "cancelled");
    await receiverStatus("c", "ps-b", "playing", 1, "cancelled");
    expect(sentCommands()).toHaveLength(sent);
    expect(loads).toHaveLength(1);
    expect(kept(session)).toEqual(["abcd", 0, "idle"]);
    expect(castNative().pause).not.toHaveBeenCalled();
  });

  test("a TV that publishes no queue is left to the other phone too", async () => {
    const session = await onTv();
    await receiverStatus("a", "ps-1", "idle", 0, "cancelled");
    await receiverStatus("c", "ps-b", "loading", 0, "cancelled");
    expect(sentCommands()).toEqual([]);
    expect(loads).toHaveLength(1);
    expect(kept(session)).toEqual(["abcd", 0, "idle"]);
  });

  // The receiver stops the track before a Next or a Previous too.
  test("a Next from another phone is followed, a Previous is not undone", async () => {
    const session = await onTv();
    await receiverStatus("a", "ps-1", "idle", 0, "cancelled");
    await receiverStatus("b", "ps-2", "playing", 1, "cancelled");
    expect(kept(session)).toEqual(["abcd", 1, "playing"]);
    await receiverStatus("b", "ps-2", "idle", 0, "cancelled");
    await receiverStatus("a", "ps-3", "playing", 1, "cancelled");
    expect(sentCommands()).toEqual([]);
    expect(kept(session)).toEqual(["abcd", 1, "idle"]);
  });

  test("our Previous is followed", async () => {
    const session = await onTv();
    await receiverStatus("b", "ps-2", "playing", 1);
    await session.previous();
    await flush();
    await receiverStatus("b", "ps-2", "idle", 0, "cancelled");
    await receiverStatus("a", "ps-3", "playing", 1, "cancelled");
    expect(kept(session)).toEqual(["abcd", 0, "playing"]);
  });

  test("our Previous is followed when the TV opens the track after the wait", async () => {
    jest.useFakeTimers();
    const session = await onTv();
    await receiverStatus("b", "ps-2", "playing", 1);
    await receiverStatus("c", "ps-3", "playing", 1);
    await session.previous();
    await flush();
    await receiverStatus("c", "ps-3", "idle", 0, "cancelled");
    jest.advanceTimersByTime(RECEIVER_NEXT_ITEM_WAIT_MS);
    await flush();
    expect(kept(session)).toEqual(["abcd", 1, "paused"]);
    await receiverStatus("b", "ps-4", "playing", 1, "cancelled");
    expect(kept(session)).toEqual(["abcd", 1, "playing"]);
    expect(loads).toHaveLength(1);
  });

  test("the track stopped, played again on the TV, is followed", async () => {
    const session = await onTv();
    await receiverStatus("a", "ps-1", "idle", 0, "cancelled");
    await receiverStatus("a", "ps-2", "playing", 1, "cancelled");
    expect(kept(session)).toEqual(["abcd", 0, "playing"]);
  });

  test("a queue that comes round is followed to its first track", async () => {
    const session = await onTv();
    session.setRepeat("all");
    await session.jumpToIndex(3);
    await flush();
    await receiverStatus("d", "ps-2", "playing", 1);
    await receiverStatus("d", "ps-2", "idle", 0, "cancelled");
    await receiverStatus("a", "ps-3", "playing", 1, "cancelled");
    expect(kept(session)).toEqual(["abcd", 0, "playing"]);
    session.setRepeat("off");
  });

  test("an entry moved just before the TV goes to it is still caught", async () => {
    const session = await onTv({ queueEdit: {} });
    await publish(4, 0, ["a", "b", "c", "d"]);
    session.move(1, 3);
    await flush();
    await receiverStatus("a", "ps-1", "idle", 0, "finished");
    await publish(4, 1, ["a", "b", "c", "d"]);
    await receiverStatus("b", "ps-2", "loading");
    const { entries: held, index } = session.getSnapshot();
    expect(held[index].item.Id).toBe("c");
    expect(loads).toHaveLength(2);
  });

  test("our own Next goes on after the stop of the track before", async () => {
    const session = await onTv();
    await session.next();
    await receiverStatus("a", "ps-1", "idle", 0, "cancelled");
    await receiverStatus("b", "ps-2", "playing", 1, "cancelled");
    expect(kept(session)).toEqual(["abcd", 1, "playing"]);
    expect(loads).toHaveLength(1);
  });

  // The TV says the track before stopped about 0.4 s after a Next, and names
  // the next one 0.8 s later: what is asked in between waits for it.
  describe("a press between two tracks", () => {
    const commands = () => sentCommands().map((sent) => sent.command);
    const inTheGap = async () => {
      const session = await onTv();
      await session.next();
      await receiverStatus("a", "ps-1", "idle", 0, "cancelled");
      return session;
    };

    test("a second Next goes one track further, with no new queue", async () => {
      const session = await inTheGap();
      await session.next();
      await flush();
      expect(commands()).toEqual(["NextTrack"]);
      await receiverStatus("b", "ps-2", "playing", 0);
      expect(commands()).toEqual(["NextTrack", "NextTrack"]);
      await receiverStatus("b", "ps-2", "idle", 0, "cancelled");
      await receiverStatus("c", "ps-3", "playing", 1);
      expect(kept(session)).toEqual(["abcd", 2, "playing"]);
      expect(loads).toHaveLength(1);
    });

    test("a pause holds the track the TV comes to", async () => {
      const session = await inTheGap();
      castNative().pause.mockClear();
      await session.pause();
      await receiverStatus("b", "ps-2", "playing", 0);
      expect(castNative().pause).toHaveBeenCalledTimes(1);
      await receiverStatus("b", "ps-2", "paused", 0);
      expect(kept(session)).toEqual(["abcd", 1, "paused"]);
      // Once: played again from the TV, it plays.
      await receiverStatus("b", "ps-2", "playing", 1);
      expect(castNative().pause).toHaveBeenCalledTimes(1);
    });

    test("a pause before the TV left the track holds the next one too", async () => {
      const session = await onTv();
      await session.next();
      await session.pause();
      castNative().pause.mockClear();
      await receiverStatus("a", "ps-1", "idle", 0, "cancelled");
      await receiverStatus("b", "ps-2", "playing", 0);
      expect(castNative().pause).toHaveBeenCalledTimes(1);
    });

    test("a pause after a second Next holds the last track, a play takes it back", async () => {
      const session = await inTheGap();
      castNative().pause.mockClear();
      await session.next();
      await session.pause();
      await receiverStatus("b", "ps-2", "playing", 0);
      expect(castNative().pause).not.toHaveBeenCalled();
      await session.play();
      await session.pause();
      castNative().pause.mockClear();
      await receiverStatus("c", "ps-3", "playing", 0);
      expect(castNative().pause).toHaveBeenCalledTimes(1);
      await session.next();
      await receiverStatus("c", "ps-3", "idle", 0, "cancelled");
      await session.pause();
      await session.play();
      castNative().pause.mockClear();
      await receiverStatus("d", "ps-4", "playing", 0);
      expect(castNative().pause).not.toHaveBeenCalled();
    });

    test("a track tapped as another ends plays, not the one after it", async () => {
      const session = await onTv();
      await receiverStatus("a", "ps-1", "idle", 0, "finished");
      await session.jumpToIndex(2);
      await flush();
      await receiverStatus("b", "ps-2", "playing", 0);
      expect(kept(session)[1]).toBe(2);
      await receiverStatus("c", "ps-3", "playing", 1);
      expect(kept(session)).toEqual(["abcd", 2, "playing"]);
      expect(commands()).toEqual(["NextTrack"]);
      expect(loads).toHaveLength(1);
    });

    test("a TV that never comes to the next track shows it paused, and play sends it", async () => {
      jest.useFakeTimers();
      const session = await inTheGap();
      jest.advanceTimersByTime(RECEIVER_NEXT_ITEM_WAIT_MS);
      await flush();
      expect(kept(session)).toEqual(["abcd", 1, "paused"]);
      await session.play();
      await flush();
      expect(loads.at(-1)?.startIndex).toBe(1);
    });

    test("a TV lost there gives back the next track, playing", async () => {
      const session = await inTheGap();
      const lost: OutputEvent[] = [];
      session.subscribeEvents((event) => lost.push(event));
      emitRemoteTarget(mockCast, castDoubleTarget("disconnected"));
      await flush();
      expect(lost).toContainEqual(
        expect.objectContaining({
          type: "lost",
          playing: true,
          positionSeconds: 0,
        }),
      );
      expect(kept(session)[1]).toBe(1);
    });
  });
});

test("follows a track queued twice to the copy the receiver plays", async () => {
  const output = makeOutput();
  const session = createAudioSession({ output, send: async () => {} });
  session.configure({ api: apiA, userId: "user-a" });
  await session.playEntries(
    "music",
    ["a", "b", "a", "c"].map((id) => track(id)),
    { index: 0 },
  );
  await flush();
  const indexes: number[] = [];
  for (const [id, ps] of [
    ["a", "ps-1"],
    ["b", "ps-2"],
    ["a", "ps-3"],
    ["c", "ps-4"],
  ]) {
    await receiverStatus(id, ps, "playing", 1);
    indexes.push(session.getSnapshot().index);
  }
  expect(indexes).toEqual([0, 1, 2, 3]);
});

test("the session sends no report while the TV plays", async () => {
  const output = makeOutput();
  const sent: PlaybackReport[] = [];
  const session = createAudioSession({
    output,
    send: async (_api, report) => {
      sent.push(report);
    },
  });
  session.configure({ api: apiA, userId: "user-a" });
  await session.playEntries("music", [track("a"), track("b")], { index: 0 });
  await flush();
  await receiverStatus("a", "ps-1", "playing", 10);
  await receiverStatus("a", "ps-1", "paused", 12);
  await receiverStatus("a", "ps-1", "playing", 12);
  await receiverStatus("a", "ps-1", "idle", 0, "finished");
  await receiverStatus("b", "ps-2", "playing", 0);
  await flush();
  expect(sent).toEqual([]);
});

test("features are empty until the receiver says otherwise", () => {
  expect(makeOutput().features()).toEqual({
    rate: null,
    queueEdit: false,
    sleepTimer: false,
  });
  expect(makeOutput().reportsItself).toBe(true);
  expect(makeOutput().id).toBe("cast");
});

// A film still plays while the queue loads: a pause then would pause the film.
test("controls wait for the receiver to report the queue", async () => {
  const output = makeOutput();
  await receiverStatus("film", "ps-film", "playing", 100);
  await startOn(output, entries("a", "b"));
  await output.pause();
  expect(castNative().pause).not.toHaveBeenCalled();

  await receiverStatus("a", "ps-1");
  await output.pause();
  expect(castNative().pause).toHaveBeenCalledTimes(1);
});

test("commands name the Cast session they drive", async () => {
  const output = makeOutput();
  const queue = entries("a", "b", "c");
  await startOn(output, queue);
  await receiverStatus("a", "ps-1", "playing", 30);
  castNative().sendMessage.mockClear();
  await startOn(output, queue, 1);
  expect(sentCommands().map((sent) => sent.command)).toEqual(["NextTrack"]);
  expect(castNative().sendMessage.mock.calls[0][2]).toBe(mockCast.session?.id);
  expect(loads).toHaveLength(1);

  await receiverStatus("b", "ps-2", "playing", 30);
  await startOn(output, queue, 0);
  expect(sentCommands().map((sent) => sent.command)).toEqual([
    "NextTrack",
    "PreviousTrack",
  ]);
});

test("starts wait while the receiver moves on", async () => {
  const output = makeOutput();
  const queue = entries("a", "b", "c");
  await startOn(output, queue);
  await receiverStatus("a", "ps-1", "playing", 148);
  await receiverStatus("a", "ps-1", "idle", 0, "finished");
  // Next to the track the receiver fetches already: nothing to send.
  await startOn(output, queue, 1);
  expect(sentCommands()).toEqual([]);
  expect(castNative().seek).not.toHaveBeenCalled();
  await receiverStatus("b", "ps-2", "playing", 0);
  expect(sentCommands()).toEqual([]);
  expect(loads).toHaveLength(1);
});

test("a stream the receiver reloads keeps playing", async () => {
  const output = makeOutput();
  const events = recordEvents(output);
  await startOn(output, entries("a", "b"));
  await receiverStatus("a", "ps-1", "playing", 30);
  await receiverStatus("a", "ps-1", "idle", 0, "interrupted");
  expect(lastState(events)?.playWhenReady).toBe(true);
  expect(events.some((event) => event.type === "advanced")).toBe(false);
});

test("a receiver idle past the wait is stopped, from its first idle report", async () => {
  jest.useFakeTimers();
  const output = makeOutput();
  const events = recordEvents(output);
  const queue = entries("a", "b");
  await startOn(output, queue);
  await receiverStatus("a", "ps-1", "playing", 30);
  jest.advanceTimersByTime(1_000);
  await receiverStatus("a", "ps-1", "idle", 0, "interrupted");
  jest.advanceTimersByTime(RECEIVER_NEXT_ITEM_WAIT_MS - 1_000);
  // Sent again (a volume change, say): the wait does not start over.
  await receiverStatus("a", "ps-1", "idle", 0, "interrupted");
  jest.advanceTimersByTime(1_000);
  await flush();
  const state = lastState(events);
  expect(state?.key).toBe(queue[0].key);
  expect(state?.playWhenReady).toBe(false);
  expect(state?.positionSeconds).toBeCloseTo(31, 0);
});

test("a session lost between two tracks gives back the next entry at 0", async () => {
  const output = makeOutput();
  const events = recordEvents(output);
  const queue = entries("a", "b", "c");
  await startOn(output, queue, 1);
  await receiverStatus("b", "ps-1", "playing", 148);
  await receiverStatus("b", "ps-1", "idle", 0, "finished");
  emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
  await flush();
  expect(events.filter((event) => event.type === "lost")).toEqual([
    { type: "lost", key: queue[2].key, positionSeconds: 0, playing: true },
  ]);
});

test("the last track finished ends the queue at once", async () => {
  const output = makeOutput();
  const events = recordEvents(output);
  const queue = entries("a", "b");
  await startOn(output, queue, 1);
  await receiverStatus("b", "ps-1", "playing", 148);
  await receiverStatus("b", "ps-1", "idle", 0, "finished");
  expect(events.filter((event) => event.type === "ended")).toEqual([
    { type: "ended", key: queue[1].key, positionSeconds: 150 },
  ]);
});

test("with repeat, the last track finished goes on", async () => {
  const output = makeOutput();
  const events = recordEvents(output);
  const queue = entries("a", "b");
  // Repeat all: the session's upcoming list goes round to the first entry.
  await output.start({
    previous: [queue[0]],
    current: queue[1],
    upcoming: [queue[0], queue[1]],
    startSeconds: 0,
    play: true,
    rate: 1,
  });
  await flush();
  expect(sentCommands().map((sent) => sent.options.RepeatMode)).toEqual([
    "RepeatAll",
  ]);
  await receiverStatus("b", "ps-1", "playing", 148);
  await receiverStatus("b", "ps-1", "idle", 0, "finished");
  expect(events.some((event) => event.type === "ended")).toBe(false);
  await receiverStatus("a", "ps-2", "playing", 0);
  expect(events.filter((event) => event.type === "advanced")).toEqual([
    expect.objectContaining({ fromKey: queue[1].key, toKey: queue[0].key }),
  ]);
});

test("the repeat the receiver plays follows the session's upcoming list", async () => {
  const output = makeOutput();
  const queue = entries("a", "b");
  await startOn(output, queue);
  await receiverStatus("a", "ps-1", "playing", 10);
  await output.setUpcoming([queue[0]]);
  await flush();
  await output.setUpcoming([queue[1]]);
  await flush();
  expect(
    sentCommands()
      .filter((sent) => sent.command === "SetRepeatMode")
      .map((sent) => sent.options.RepeatMode),
  ).toEqual(["RepeatOne", "RepeatNone"]);
});

test("a stop from the TV's remote is a pause where it stopped, and play loads it again there", async () => {
  const output = makeOutput();
  const events = recordEvents(output);
  const queue = entries("a", "b");
  await startOn(output, queue);
  await receiverStatus("b", "ps-0", "playing", 0);
  await receiverStatus("b", "ps-0", "playing", 30);
  await receiverStatus("b", "ps-0", "idle", 0, "cancelled");
  const state = lastState(events);
  expect(state?.key).toBe(queue[1].key);
  expect(state?.playWhenReady).toBe(false);
  expect(state?.positionSeconds).toBeCloseTo(30, 0);

  await output.play();
  expect(loads.at(-1)).toEqual({
    items: ["a", "b"],
    startIndex: 1,
    startPositionTicks: 30 * TICKS,
  });
});

describe("an idle status without its media, as on iOS, is about the entry last reported", () => {
  const idleWithoutMedia = (idleReason: string) =>
    rawStatus({
      playerState: "idle",
      idleReason,
      currentItemId: 1,
      streamPosition: 0,
      playbackRate: 1,
      volume: 1,
      isMuted: false,
      mediaInfo: null,
      customData: null,
    });

  test.each(["finished", "interrupted"])("%s keeps playing", async (reason) => {
    const output = makeOutput();
    const events = recordEvents(output);
    const queue = entries("a", "b", "c");
    await startOn(output, queue, 1);
    await receiverStatus("b", "ps-1", "playing", 148);
    await idleWithoutMedia(reason);
    expect(lastState(events)).toEqual(
      expect.objectContaining({ key: queue[1].key, playWhenReady: true }),
    );
  });

  test("finished on the last track ends the queue", async () => {
    const output = makeOutput();
    const events = recordEvents(output);
    const queue = entries("a", "b");
    await startOn(output, queue, 1);
    await receiverStatus("b", "ps-1", "playing", 148);
    await idleWithoutMedia("finished");
    expect(events.some((event) => event.type === "ended")).toBe(true);
  });

  test("cancelled stops where it was", async () => {
    const output = makeOutput();
    const events = recordEvents(output);
    const queue = entries("a", "b");
    await startOn(output, queue, 1);
    await receiverStatus("b", "ps-1", "playing", 30);
    await idleWithoutMedia("cancelled");
    expect(lastState(events)).toEqual(
      expect.objectContaining({ key: queue[1].key, playWhenReady: false }),
    );
    expect(lastState(events)?.positionSeconds).toBeCloseTo(30, 0);
  });
});

test.each([
  ["a film cast from its page", { itemId: "film", playSessionId: "ps-film" }],
  ["media another sender loaded", null],
])(
  "%s gives the queue back, paused where it was",
  async (_name, customData) => {
    const output = makeOutput();
    const events = recordEvents(output);
    const queue = entries("a", "b");
    await startOn(output, queue);
    await receiverStatus("b", "ps-1", "playing", 30);
    await rawStatus({
      playerState: "playing",
      currentItemId: 7,
      streamPosition: 4,
      playbackRate: 1,
      volume: 1,
      isMuted: false,
      mediaInfo: { customData },
      customData: null,
    });
    const lost = events.filter((event) => event.type === "lost");
    expect(lost).toHaveLength(1);
    expect(lost[0]).toEqual(
      expect.objectContaining({ key: queue[1].key, playing: false }),
    );
    expect(
      (lost[0] as { positionSeconds: number }).positionSeconds,
    ).toBeCloseTo(30, 0);
    // The film is not the queue's: a stop leaves it alone.
    await output.stop();
    expect(castNative().stop).not.toHaveBeenCalled();
  },
);

test("a pick still loading gives back the place the receiver reported", async () => {
  const output = makeOutput();
  const events = recordEvents(output);
  const queue = entries("a", "b", "c", "d");
  await startOn(output, queue);
  await receiverStatus("a", "ps-1", "playing", 10);
  loadAnswer = { status: "timed_out" };
  const loading = output.start({
    previous: queue.slice(0, 3),
    current: queue[3],
    upcoming: [],
    startSeconds: 0,
    play: true,
    rate: 1,
  });
  emitRemoteTarget(mockCast, { ...mockCast.remoteTarget, state: "none" });
  await loading;
  await flush();
  expect(events.filter((event) => event.type === "lost")[0]).toEqual(
    expect.objectContaining({ key: queue[0].key }),
  );
});

test("a load the receiver refuses gives the queue back to the phone with its message", async () => {
  const output = makeOutput();
  const events = recordEvents(output);
  loadAnswer = { status: "timed_out" };
  const queue = entries("a", "b");
  await startOn(output, queue, 0, 42);
  expect(notStarted).toEqual([{ status: "timed_out" }]);
  expect(events.filter((event) => event.type === "lost")).toEqual([
    { type: "lost", key: queue[0].key, positionSeconds: 42, playing: false },
  ]);
});

test("a load that went stale shows nothing and sends nothing more", async () => {
  const output = makeOutput();
  const events = recordEvents(output);
  loadAnswer = { status: "superseded" };
  await startOn(output, entries("a", "b"));
  expect(notStarted).toEqual([]);
  expect(events.filter((event) => event.type === "lost")).toEqual([]);
});

// #2531: the SDK's controls are gone, the queue the TV took shows in the app's music player. Only for a press: a pick
// in the queue or a resume comes from that player already.
describe("a queue the user sent to the TV", () => {
  test("says so once the TV took it, and a start nothing pressed for does not", async () => {
    const output = makeOutput();
    const queue = entries("a", "b", "c");
    await startOn(output, queue, 0, 0, true);
    expect(revealed).toBe(1);

    await startOn(output, queue, 2);
    expect(loads).toHaveLength(2);
    expect(revealed).toBe(1);
  });

  test("says nothing when the TV refused it or the load went stale", async () => {
    const output = makeOutput();
    loadAnswer = { status: "timed_out" };
    await startOn(output, entries("a"), 0, 0, true);
    loadAnswer = { status: "superseded" };
    await startOn(output, entries("b"), 0, 0, true);
    expect(loads).toHaveLength(2);
    expect(revealed).toBe(0);
  });
});

// The receiver takes the Cast device's id as its DeviceId, for music as for video: one device per TV on the server.
test("every command carries the Cast device's id", async () => {
  const output = makeOutput();
  const queue = entries("a", "b");
  await startOn(output, queue);
  await receiverStatus("a", "ps-1", "playing", 30);
  await startOn(output, queue, 1);
  const sent = allSent() as { command: string; receiverId?: string }[];
  expect(sent.map((message) => message.command)).toContain("NextTrack");
  expect(sent.map((message) => message.receiverId)).toEqual(
    sent.map(() => CAST_DOUBLE_DEVICE_ID),
  );
});

test("a start with Play Services out of date shows their dialog and gives the queue back", async () => {
  mockCast.playServicesState = "updateRequired";
  const output = makeOutput();
  const events = recordEvents(output);
  await startOn(output, entries("a"));
  expect(loads).toEqual([]);
  expect(mockCast.dialogs).toHaveLength(1);
  expect(events.filter((event) => event.type === "lost")).toHaveLength(1);
});

test("a command still waiting when the account switched sends nothing", async () => {
  const output = makeOutput();
  const queue = entries("a", "b", "c");
  await startOn(output, queue);
  await receiverStatus("a", "ps-1", "playing", 10);
  let release = () => {};
  mockCast.holdAdd = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = [
    output.start({
      previous: [queue[0]],
      current: queue[1],
      upcoming: [queue[2]],
      startSeconds: 0,
      play: true,
      rate: 1,
    }),
    output.setUpcoming([queue[1], queue[2], ...entries("n")]),
  ];
  castAccount = { api: apiB, userId: "user-b" };
  release();
  await Promise.all(pending);
  await flush();
  expect(sentCommands()).toEqual([]);
});

test("a track added as the same server changes address still reaches the TV", async () => {
  castAccount = { api: apiA, userId: "user-a", serverId: "server-1" };
  const output = makeOutput();
  const queue = entries("a", "b");
  await startOn(output, queue);
  await receiverStatus("a", "ps-1", "playing", 10);
  let release = () => {};
  mockCast.holdAdd = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = output.setUpcoming([queue[1], ...entries("n")]);
  castAccount = { api: apiB, userId: "user-a", serverId: "server-1" };
  release();
  await pending;
  await flush();
  expect(sentCommands().map((sent) => sent.command)).toEqual(["PlayLast"]);
});

test("the TV plays on, asked nothing, when the same server changes address", async () => {
  const output = makeOutput();
  const session = createAudioSession({ output, send: async () => {} });
  const account = { api: apiA, userId: "user-a", serverId: "server-1" };
  session.configure(account);
  await session.playEntries("music", [track("a"), track("b")], { index: 0 });
  await flush();
  await receiverStatus("a", "ps-1", "playing", 10);

  session.configure({ ...account, api: apiB });
  await flush();

  expect(loads).toHaveLength(1);
  expect(sentCommands()).toEqual([]);
  expect(session.getSnapshot().entries).toHaveLength(2);
});

test("tracks appended reach the receiver once, for the queue it plays", async () => {
  const output = makeOutput();
  const queue = entries("a", "b");
  await startOn(output, queue);
  await receiverStatus("a", "ps-1", "playing", 10);
  const [added] = entries("n");
  await output.setUpcoming([queue[1], added]);
  await output.setUpcoming([queue[1], added]);
  await flush();
  const queued = sentCommands().filter((sent) => sent.command === "PlayLast");
  expect(queued).toHaveLength(1);
  expect(
    (queued[0].options.items as { Id: string }[]).map((item) => item.Id),
  ).toEqual(["n"]);
});

test("a TV lost while it plays is a lost event at the position, said playing", async () => {
  jest.useFakeTimers();
  const output = makeOutput();
  const events = recordEvents(output);
  const queue = entries("a", "b");
  await startOn(output, queue);
  await receiverStatus("a", "ps-1", "playing", 20);
  jest.advanceTimersByTime(5_000);
  emitRemoteTarget(mockCast, { ...mockCast.remoteTarget, state: "none" });
  await flush();
  const lost = events.filter((event) => event.type === "lost");
  expect(lost).toHaveLength(1);
  expect(lost[0]).toEqual(
    expect.objectContaining({ key: queue[0].key, playing: true }),
  );
  expect((lost[0] as { positionSeconds: number }).positionSeconds).toBeCloseTo(
    25,
    0,
  );
});

// The receiver's NextTrack plays the same item again under its repeat one.
test("with repeat one on the TV, a pick of the next entry loads it", async () => {
  const output = makeOutput();
  const queue = entries("a", "b");
  await startOn(output, queue);
  await receiverStatus("a", "ps-1", "playing", 10);
  await output.setUpcoming([queue[0]]);
  await startOn(output, queue, 1);
  expect(
    sentCommands()
      .map((sent) => sent.command)
      .filter((name) => name !== "SetRepeatMode"),
  ).toEqual([]);
  expect(loads).toHaveLength(2);
});

describe("a book on the TV", () => {
  /** A book's parts, in the container the server names (`m4b` as it gives it, none when it says nothing). */
  const bookParts = (container: string | null, ...ids: string[]) =>
    entries(...ids).map((entry) => ({
      ...entry,
      item: {
        ...entry.item,
        Type: "AudioBook",
        MediaType: "Audio",
        ...(container ? { Container: container } : {}),
      } as BaseItemDto,
    }));
  const startBook = (
    output: AudioOutput,
    parts: SessionEntry[],
    index: number,
    startSeconds: number,
  ) =>
    output.start({
      kind: "book",
      previous: parts.slice(0, index),
      current: parts[index],
      upcoming: parts.slice(index + 1),
      startSeconds,
      play: true,
      rate: 1,
    });
  const announce = (features: Record<string, unknown>) =>
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      data: { features, protocol: 1, version: "1a2b3c4" },
      type: "capabilities",
    });

  test("a book goes to the TV as a queue of its parts, at the part and position resumed", async () => {
    const output = makeOutput();
    const events = recordEvents(output);
    const parts = bookParts("mp3", "p1", "p2", "p3");
    await startBook(output, parts, 1, 42);
    await flush();
    expect(loads).toEqual([
      {
        items: ["p1", "p2", "p3"],
        startIndex: 1,
        startPositionTicks: 42 * TICKS,
      },
    ]);
    expect(events.filter((event) => event.type === "lost")).toEqual([]);
    expect(kept).toBe(0);
  });

  test("a chapter in another part is a jump to that part at the chapter", async () => {
    const output = makeOutput();
    const parts = bookParts("mp3", "p1", "p2", "p3");
    await startBook(output, parts, 0, 0);
    await receiverStatus("p1", "ps-1", "playing", 30);
    await startBook(output, parts, 2, 95);
    await flush();
    expect(loads).toEqual([
      { items: ["p1", "p2", "p3"], startIndex: 0, startPositionTicks: 0 },
      {
        items: ["p1", "p2", "p3"],
        startIndex: 2,
        startPositionTicks: 95 * TICKS,
      },
    ]);
    expect(sentCommands()).toEqual([]);
  });

  // The TV took AAC straight only in an m4a file: an m4b went as a stream it could not play. Our receiver plays m4b
  // once it says so; until then the book plays here, and the user is told why.
  test("an m4b book stays on the phone, with its sentence, until the receiver says m4b", async () => {
    const output = makeOutput();
    const events = recordEvents(output);
    const parts = bookParts("m4b", "p1", "p2");
    const asking = startBook(output, parts, 1, 12);
    await flush();
    announce({ sleepTimer: {} });
    await asking;
    await flush();
    expect(loads).toEqual([]);
    expect(kept).toBe(1);
    expect(events.filter((event) => event.type === "lost")).toEqual([
      {
        type: "lost",
        key: parts[1].key,
        positionSeconds: 12,
        playing: true,
        handedBack: true,
      },
    ]);

    announce({ m4b: {}, sleepTimer: {} });
    await startBook(output, parts, 1, 12);
    await flush();
    expect(loads).toEqual([
      { items: ["p1", "p2"], startIndex: 1, startPositionTicks: 12 * TICKS },
    ]);
    expect(kept).toBe(1);
  });

  // The question to the TV can take seconds: what the user asks meanwhile counts.
  test("a pause and a seek while the TV is asked about m4b come back with the book", async () => {
    const output = makeOutput();
    const events = recordEvents(output);
    const parts = bookParts("m4b", "p1", "p2");
    const asking = startBook(output, parts, 1, 12);
    await flush();
    await output.pause();
    await output.seekTo(50);
    announce({});
    await asking;
    expect(events.filter((event) => event.type === "lost")).toEqual([
      expect.objectContaining({
        key: parts[1].key,
        positionSeconds: 50,
        playing: false,
        handedBack: true,
      }),
    ]);
  });

  test("a seek while the TV that plays music is asked about m4b moves the book, not the music", async () => {
    const output = makeOutput();
    await startOn(output, entries("a", "b"));
    await receiverStatus("a", "ps-1", "playing", 10);
    const asking = startBook(output, bookParts("m4b", "p1"), 0, 12);
    await flush();
    await output.seekTo(50);
    expect(castNative().seek).not.toHaveBeenCalled();
    announce({ m4b: {} });
    await asking;
    expect(loads.at(-1)).toEqual({
      items: ["p1"],
      startIndex: 0,
      startPositionTicks: 50 * TICKS,
    });
  });

  test("an m4b book started while the TV plays the queue stops the TV", async () => {
    const output = makeOutput();
    await startOn(output, entries("a", "b"));
    announce({});
    await receiverStatus("a", "ps-1", "playing", 10);
    await startBook(output, bookParts("m4b", "p1"), 0, 0);
    expect(castNative().stop).toHaveBeenCalledTimes(1);
    expect(kept).toBe(1);
  });
});

test("the next TV refusing the queue gives back the position it was asked for", async () => {
  jest.useFakeTimers();
  const output = makeOutput();
  const events = recordEvents(output);
  const queue = entries("a", "b");
  await startOn(output, queue);
  await receiverStatus("a", "ps-1", "playing", 60);
  emitRemoteTarget(mockCast, { ...mockCast.remoteTarget, state: "none" });
  await flush();
  jest.advanceTimersByTime(10_000);
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  loadAnswer = { status: "timed_out" };
  await startOn(output, queue, 0, 60);
  const lost = events.filter((event) => event.type === "lost");
  expect(lost).toHaveLength(2);
  expect(lost[1]).toEqual(
    expect.objectContaining({ key: queue[0].key, positionSeconds: 60 }),
  );
});

test("a play while another pick loads does not load the stopped track again", async () => {
  const output = makeOutput();
  const queue = entries("a", "b", "c");
  await startOn(output, queue);
  await receiverStatus("a", "ps-1", "playing", 30);
  await receiverStatus("a", "ps-1", "idle", 0, "cancelled");
  await startOn(output, queue, 2);
  await output.play();
  expect(loads).toHaveLength(2);
});

test("a TV lost while a load starts gives back the position it was asked for", async () => {
  const output = makeOutput();
  const events = recordEvents(output);
  const queue = entries("a", "b");
  const starting = output.start({
    previous: [],
    current: queue[0],
    upcoming: [queue[1]],
    startSeconds: 42,
    play: true,
    rate: 1,
  });
  emitRemoteTarget(mockCast, { ...mockCast.remoteTarget, state: "none" });
  await starting;
  expect(events.filter((event) => event.type === "lost")).toEqual([
    { type: "lost", key: queue[0].key, positionSeconds: 42, playing: true },
  ]);
});

test("the TV takes as many upcoming entries as it can hold", () => {
  expect(makeOutput().upcomingLimit).toBe(RECEIVER_MAX_QUEUE_ITEMS);
});

describe("what the receiver can do", () => {
  const asked = () =>
    allSent().filter((sent) => sent.command === "GetCapabilities");

  test("is asked once per Cast session", async () => {
    const output = makeOutput();
    await startOn(output, entries("a", "b"));
    await startOn(output, entries("c", "d"));

    expect(asked()).toHaveLength(1);
    expect(mockCast.sent).toHaveLength(1);
    expect(loads).toHaveLength(2);
  });

  // Every message signs the TV in with its sender.
  test.each([
    [
      "the account switched",
      (_output: AudioOutput) => {
        castAccount = { api: apiB, userId: "user-b" };
      },
    ],
    [
      "the music stopped",
      (output: AudioOutput) => {
        void output.stop();
      },
    ],
  ])(
    "is asked nothing when %s before the question went",
    async (_name, leave) => {
      let release = () => {};
      mockCast.holdAdd = new Promise<void>((resolve) => {
        release = resolve;
      });
      const output = makeOutput();
      const starting = startOn(output, entries("a", "b"));
      await flush();
      leave(output);
      mockCast.holdAdd = null;
      release();
      await starting;
      await flush();

      expect(allSent()).toEqual([]);
    },
  );

  // A phone on another account joins a TV that plays the first one's music.
  // Every message signs the receiver in with its sender, whatever the
  // receiver: the phone that takes the TV says nothing before a load.
  test("a session that takes a TV that plays sends nothing to the receiver before a load", async () => {
    castAccount = { api: apiB, userId: "user-b" };
    await receiverStatus("a", "ps-other", "playing", 30);
    const output = makeOutput();
    const session = createAudioSession({
      output: fakeAudioOutput(),
      send: async () => {},
    });
    session.configure({ api: apiB, userId: "user-b" });

    await session.setOutput(output);
    await flush();

    expect(mockCast.sent).toHaveLength(0);
    expect(loads).toHaveLength(0);
  });

  // The output sends the queue edits, the sleep timer and the speed only: on
  // the receiver's word alone, the screens would show other controls that do
  // nothing on the TV.
  test("turns on the queue edits, the sleep timer and the speed range it announces", async () => {
    const output = makeOutput();
    await startOn(output, entries("a"));
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      data: {
        features: {
          m4b: {},
          playbackRate: { max: 2, min: 0.5 },
          queueEdit: {},
          sleepTimer: {},
        },
        protocol: 1,
        version: "1a2b3c4",
      },
      type: "capabilities",
    });

    expect(receiverCapabilities().features).toHaveProperty("queueEdit");
    expect(output.features()).toEqual({
      rate: { min: 0.5, max: 2 },
      queueEdit: true,
      sleepTimer: true,
    });
  });

  // A live stream on the TV, or a receiver from before the speed: one speed only.
  test("offers no speed when the receiver leaves it out", async () => {
    const output = makeOutput();
    await startOn(output, entries("a"));
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      data: { features: { sleepTimer: {} }, protocol: 1, version: "1a2b3c4" },
      type: "capabilities",
    });

    expect(output.features().rate).toBeNull();
  });
});

describe("the queue on a TV that edits it", () => {
  const announce = (features: Record<string, unknown> = { queueEdit: {} }) =>
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      data: { features, protocol: 1, version: "1a2b3c4" },
      type: "capabilities",
    });
  const publish = async (version: number, index: number, ids: string[]) => {
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      data: { version, index, items: ids.map((id) => ({ id })) },
      type: "queue",
    });
    await flush();
  };
  const refuse = (version: number, reason: "stale" | "range") =>
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      data: { version, reason },
      type: "queueRejected",
    });
  const queueCommands = () =>
    sentCommands().filter(
      (sent) => sent.command.startsWith("Queue") || sent.command === "PlayLast",
    );
  const ids = (list: SessionEntry[]) => list.map((entry) => entry.item.Id);

  test("an edit goes out with the version last published", async () => {
    const output = makeOutput();
    const queue = entries("a", "b", "c");
    await startOn(output, queue);
    announce();
    await receiverStatus("a", "ps-1", "playing", 10);
    await publish(5, 0, ["a", "b", "c"]);

    await output.setUpcoming([queue[2]]);
    await flush();
    expect(queueCommands().map((sent) => [sent.command, sent.options])).toEqual(
      [["QueueRemove", { index: 1, id: "b", baseVersion: 5 }]],
    );

    // One edit at a time: the next waits for the queue it was computed on.
    const [added] = entries("n");
    await output.setUpcoming([added, queue[2]]);
    await flush();
    expect(queueCommands()).toHaveLength(1);
    await publish(6, 0, ["a", "c"]);
    expect(queueCommands().map((sent) => [sent.command, sent.options])).toEqual(
      [
        ["QueueRemove", { index: 1, id: "b", baseVersion: 5 }],
        [
          "QueueInsertNext",
          {
            items: [
              {
                Id: "n",
                Name: "n",
                Type: undefined,
                MediaType: undefined,
                IsFolder: false,
              },
            ],
            baseVersion: 6,
          },
        ],
      ],
    );
  });

  // The phone asleep when the TV went on hears the track, not the queue that
  // says so: every edit then waited for a queue that never came.
  describe("a queue published while the phone was away", () => {
    const back = async (reconnects: boolean) => {
      const session = createAudioSession({
        output: makeOutput(),
        send: async () => {},
      });
      session.configure({ api: apiA, userId: "user-a" });
      await session.playEntries(
        "music",
        ["a", "b", "c", "d"].map((id) => track(id)),
        { index: 0 },
      );
      await flush();
      announce();
      await receiverStatus("a", "ps-1", "playing", 10);
      await publish(1, 0, ["a", "b", "c", "d"]);
      mockCast.sent.length = 0;
      if (reconnects) {
        const target = castDoubleTarget("connected");
        emitRemoteTarget(mockCast, { ...target, reconnecting: true });
        emitRemoteTarget(mockCast, target);
        await flush();
      }
      await receiverStatus("b", "ps-2", "playing", 20);
      return session;
    };
    const asked = () =>
      sentCommands().filter((sent) => sent.command === "GetQueue").length;

    test("is asked for at the return, once, and the edits go", async () => {
      const session = await back(true);
      expect(asked()).toBe(1);
      session.removeAt(2);
      await flush();
      expect(asked()).toBe(1);
      expect(queueCommands()).toEqual([]);

      await publish(1, 1, ["a", "b", "c", "d"]);
      expect(queueCommands().map((sent) => sent.options)).toEqual([
        { index: 2, id: "c", baseVersion: 1 },
      ]);
    });

    test("is asked for by an edit when the connection never said it dropped", async () => {
      jest.useFakeTimers();
      const session = await back(false);
      // On its way as a rule: nothing is asked at each track.
      expect(asked()).toBe(0);
      jest.advanceTimersByTime(RECEIVER_STATUS_TIMEOUT_MS);
      session.removeAt(2);
      await flush();
      expect(asked()).toBe(1);
      await publish(1, 1, ["a", "b", "c", "d"]);
      expect(queueCommands()).toHaveLength(1);
    });
  });

  test("a refused edit rereads the queue and the session follows the TV", async () => {
    const output = makeOutput();
    const session = createAudioSession({ output, send: async () => {} });
    session.configure({ api: apiA, userId: "user-a" });
    await session.playEntries("music", [track("a"), track("b"), track("c")], {
      index: 0,
    });
    await flush();
    announce();
    await receiverStatus("a", "ps-1", "playing", 10);
    await publish(1, 0, ["a", "b", "c"]);
    expect(session.getSnapshot().features.queueEdit).toBe(true);

    session.removeAt(1);
    await flush();
    expect(queueCommands().map((sent) => sent.command)).toEqual([
      "QueueRemove",
    ]);
    // Another phone moved c first: the receiver refuses the edit made on the
    // queue before, and publishes its own.
    refuse(2, "stale");
    await publish(2, 0, ["a", "c", "b"]);

    expect(ids(session.getSnapshot().entries)).toEqual(["a", "c", "b"]);
    expect(session.getSnapshot().index).toBe(0);
    // The session's queue is the TV's: nothing more to send.
    expect(queueCommands()).toHaveLength(1);
  });

  test("an item another sender added is fetched and shown", async () => {
    const fetched: string[][] = [];
    const output = createCastOutput({
      session: () => castAccount,
      load: async () => ({ status: "loaded" }),
      fetchItems: async (_account, wanted) => {
        fetched.push(wanted);
        return wanted.map((id) => track(id));
      },
    });
    made.push(output);
    const session = createAudioSession({ output, send: async () => {} });
    session.configure({ api: apiA, userId: "user-a" });
    await session.playEntries("music", [track("a"), track("b")], { index: 0 });
    await flush();
    announce();
    await receiverStatus("a", "ps-1", "playing", 10);
    await publish(1, 0, ["a", "b"]);
    await publish(2, 0, ["a", "x", "b"]);

    expect(fetched).toEqual([["x"]]);
    expect(ids(session.getSnapshot().entries)).toEqual(["a", "x", "b"]);
    expect(queueCommands()).toEqual([]);
  });

  test("a queue published while items are fetched is followed after them", async () => {
    const answers: Array<(items: BaseItemDto[]) => void> = [];
    const output = createCastOutput({
      session: () => castAccount,
      load: async () => ({ status: "loaded" }),
      fetchItems: (_account, wanted) =>
        new Promise((resolve) => {
          answers.push(() => resolve(wanted.map((id) => track(id))));
        }),
    });
    made.push(output);
    const session = createAudioSession({ output, send: async () => {} });
    session.configure({ api: apiA, userId: "user-a" });
    await session.playEntries("music", [track("a"), track("b")], { index: 0 });
    await flush();
    announce();
    await receiverStatus("a", "ps-1", "playing", 10);
    await publish(1, 0, ["a", "b"]);
    await publish(2, 0, ["a", "x", "b"]);
    // Another phone removes b while x is fetched.
    await publish(3, 0, ["a", "x"]);
    answers[0]([]);
    await flush();

    expect(ids(session.getSnapshot().entries)).toEqual(["a", "x"]);
  });

  /** A session on the TV whose reads of added items wait for `answers`. */
  const followWithFetches = async (...ids: string[]) => {
    const answers: { resolve: () => void; reject: () => void }[] = [];
    const output = createCastOutput({
      session: () => castAccount,
      load: async () => ({ status: "loaded" }),
      fetchItems: (account, wanted) =>
        new Promise((resolve, reject) => {
          answers.push({
            resolve: () =>
              resolve(
                wanted.map((id) => ({
                  ...track(id),
                  Name: `${id} on ${account.api.basePath}`,
                })),
              ),
            reject: () => reject(new Error("no server")),
          });
        }),
    });
    made.push(output);
    const session = createAudioSession({ output, send: async () => {} });
    session.configure({ api: apiA, userId: "user-a" });
    await session.playEntries(
      "music",
      ids.map((id) => track(id)),
      { index: 0 },
    );
    await flush();
    announce();
    await receiverStatus("a", "ps-1", "playing", 10);
    await publish(1, 0, ids);
    const shown = () => session.getSnapshot().entries;
    return { answers, output, session, shown };
  };

  test("a queue published while items are fetched is followed when the fetch fails", async () => {
    const { answers, shown } = await followWithFetches("a", "b", "c");
    await publish(2, 0, ["a", "x", "b", "c"]);
    // Another phone takes x and b back off: nothing is left to fetch.
    await publish(3, 0, ["a", "c"]);
    answers[0].reject();
    await flush();

    expect(ids(shown())).toEqual(["a", "c"]);
  });

  test("items that could not be fetched are asked again when the TV goes on", async () => {
    const { answers, shown } = await followWithFetches("a", "b", "c");
    await publish(2, 0, ["a", "b", "c", "x"]);
    answers[0].reject();
    await flush();
    expect(ids(shown())).toEqual(["a", "b", "c"]);

    // The next track: the same version, another index.
    await receiverStatus("b", "ps-2", "playing", 0);
    await publish(2, 1, ["a", "b", "c", "x"]);
    answers[1]?.resolve();
    await flush();

    expect(answers).toHaveLength(2);
    expect(ids(shown())).toEqual(["a", "b", "c", "x"]);
  });

  test("items of the server left are not shown for the next one", async () => {
    const { answers, output } = await followWithFetches("a", "b");
    await publish(2, 0, ["a", "x", "b"]);
    castAccount = { api: apiB, userId: "user-b" };
    const queue = entries("c", "d");
    await startOn(output, queue);
    // The first server answers late.
    answers[0].resolve();
    await flush();
    await receiverStatus("c", "ps-2", "playing", 10);
    const events = recordEvents(output);
    await publish(3, 0, ["c", "x", "d"]);
    answers[1]?.resolve();
    await flush();

    const followed = events.find((event) => event.type === "queue");
    expect(followed?.type === "queue" && followed.entries[1].item.Name).toBe(
      "x on https://b.example",
    );
  });

  test("a track that ends while items are fetched leaves them to the next publication", async () => {
    const { answers, shown } = await followWithFetches("a", "b");
    await publish(2, 0, ["a", "b", "x"]);
    await receiverStatus("b", "ps-2", "playing", 0);
    answers[0].resolve();
    await flush();
    await publish(2, 1, ["a", "b", "x"]);
    answers[1]?.resolve();
    await flush();

    expect(ids(shown())).toEqual(["a", "b", "x"]);
    expect(queueCommands()).toEqual([]);
  });

  test("the TV's queue is asked again after a request that did not go", async () => {
    const output = makeOutput();
    const queue = entries("a", "b", "c");
    await startOn(output, queue);
    announce();
    castNative().sendMessage.mockRejectedValueOnce(new Error("not sent"));
    await receiverStatus("a", "ps-1", "playing", 10);
    const asked = () =>
      sentCommands().filter((sent) => sent.command === "GetQueue").length;
    const before = asked();

    await output.setUpcoming([queue[2]]);
    await flush();
    expect(asked() - before).toBe(1);

    // On its way, it is not asked twice.
    await output.setUpcoming([queue[1]]);
    await flush();
    expect(asked() - before).toBe(1);
  });

  test("a track moved next stays when another phone edits the TV's queue first", async () => {
    const output = makeOutput(3);
    const session = createAudioSession({ output, send: async () => {} });
    session.configure({ api: apiA, userId: "user-a" });
    await session.playEntries(
      "music",
      ["a", "b", "c", "d", "e", "f"].map((id) => track(id)),
      { index: 0 },
    );
    await flush();
    announce();
    await receiverStatus("a", "ps-1", "playing", 10);
    await publish(1, 0, ["a", "b", "c"]);
    await publish(2, 0, ["a", "b", "c", "d"]);
    session.move(5, 1);
    await flush();
    // The TV gives d back first: it never held f.
    expect(queueCommands().at(-1)?.command).toBe("QueueRemove");
    // Another phone removed b before that edit came.
    refuse(3, "stale");
    await publish(3, 0, ["a", "c", "d"]);

    expect(ids(session.getSnapshot().entries)).toEqual([
      "a",
      "f",
      "c",
      "d",
      "e",
    ]);
  });

  // The TV holds a window of a long queue: the rest stays the session's.
  test("following the TV keeps what the TV does not hold", async () => {
    const output = makeOutput(3);
    const session = createAudioSession({ output, send: async () => {} });
    session.configure({ api: apiA, userId: "user-a" });
    await session.playEntries(
      "music",
      ["a", "b", "c", "d", "e", "f"].map((id) => track(id)),
      { index: 0 },
    );
    await flush();
    announce();
    await receiverStatus("a", "ps-1", "playing", 10);
    await publish(1, 0, ["a", "b", "c"]);
    // d, the third upcoming entry, goes at the TV's end.
    await publish(2, 0, ["a", "b", "c", "d"]);
    // Another phone removed b.
    await publish(3, 0, ["a", "c", "d"]);

    expect(ids(session.getSnapshot().entries)).toEqual([
      "a",
      "c",
      "d",
      "e",
      "f",
    ]);
  });

  test("the session index follows the published index", async () => {
    const output = makeOutput();
    const session = createAudioSession({ output, send: async () => {} });
    session.configure({ api: apiA, userId: "user-a" });
    await session.playEntries("music", [track("a"), track("b"), track("c")], {
      index: 1,
    });
    await flush();
    announce();
    await receiverStatus("b", "ps-1", "playing", 10);
    await publish(1, 1, ["a", "b", "c"]);
    // Another phone removed the track before the one playing.
    await publish(2, 0, ["b", "c"]);

    expect(ids(session.getSnapshot().entries)).toEqual(["b", "c"]);
    expect(session.getSnapshot().index).toBe(0);
    expect(session.getSnapshot().state).toBe("playing");
  });

  test("without the feature the queue cannot be edited, as today", async () => {
    const output = makeOutput();
    const queue = entries("a", "b", "c");
    await startOn(output, queue);
    announce({});
    await receiverStatus("a", "ps-1", "playing", 10);
    const [added] = entries("n");

    await output.setUpcoming([queue[2], added]);
    await flush();

    expect(output.features().queueEdit).toBe(false);
    // b stays on the TV; the track added goes at its end, as before.
    expect(queueCommands().map((sent) => sent.command)).toEqual(["PlayLast"]);
    expect(sentCommands().some((sent) => sent.command === "GetQueue")).toBe(
      false,
    );
  });

  // A receiver started again counts its versions from the start.
  test("a new Cast session reads the queue from its first version", async () => {
    const output = makeOutput();
    const first = entries("a", "b");
    await startOn(output, first);
    announce();
    await receiverStatus("a", "ps-1", "playing", 10);
    await publish(7, 0, ["a", "b"]);
    await output.stop();

    sessions += 1;
    setCastSession(mockCast, `session-${sessions}`);
    const queue = entries("c", "d", "e");
    await startOn(output, queue);
    announce();
    await receiverStatus("c", "ps-2", "playing", 10);
    await publish(1, 0, ["c", "d", "e"]);
    await output.setUpcoming([queue[2]]);
    await flush();

    expect(queueCommands().map((sent) => [sent.command, sent.options])).toEqual(
      [["QueueRemove", { index: 1, id: "d", baseVersion: 1 }]],
    );
  });

  test("repeat one leaves what follows on the TV for when it is turned off", async () => {
    const output = makeOutput();
    const queue = entries("a", "b");
    await startOn(output, queue);
    announce();
    await receiverStatus("a", "ps-1", "playing", 10);
    await publish(3, 0, ["a", "b"]);

    await output.setUpcoming([queue[0], queue[0]]);
    await flush();

    expect(queueCommands()).toEqual([]);
  });

  /**
   * Our receiver, as `queue-edit.json` pins it: it applies what the phone
   * sends, publishes its queue after each change, and moves on by itself.
   */
  const receiverDouble = () => {
    const tv = {
      entries: [] as { id: string }[],
      index: -1,
      version: 0,
      repeat: "RepeatNone",
      plays: 0,
      read: 0,
      loads: 0,
    };
    let loaded = false;
    const idsOf = () => tv.entries.map((entry) => entry.id);
    const publishTv = () => publish(tv.version, tv.index, idsOf());
    const playing = async () => {
      tv.plays += 1;
      await receiverStatus(idsOf()[tv.index], `tv-${tv.plays}`, "playing", 1);
    };
    const output = createCastOutput({
      session: () => castAccount,
      load: async (
        _client,
        _session,
        request,
        _timeoutMs,
        _stale,
        onSending,
      ) => {
        onSending?.();
        tv.entries = request.items.map((item) => ({ id: item.Id ?? "" }));
        tv.index = request.startIndex ?? 0;
        tv.version += 1;
        tv.loads += 1;
        loaded = true;
        return { status: "loaded" };
      },
    });
    made.push(output);
    const edit = async (sent: { command: string; options: any }) => {
      const { options } = sent;
      if (options.baseVersion !== undefined) {
        if (options.baseVersion !== tv.version) {
          refuse(tv.version, "stale");
          await publishTv();
          return;
        }
        const at = options.index ?? options.from;
        if (
          at !== undefined &&
          (tv.entries[at]?.id !== options.id ||
            (sent.command === "QueueRemove" && at === tv.index))
        ) {
          refuse(tv.version, "range");
          await publishTv();
          return;
        }
      }
      const current = tv.entries[tv.index];
      const added = (options.items ?? []).map((item: BaseItemDto) => ({
        id: item.Id ?? "",
      }));
      if (sent.command === "QueueRemove") tv.entries.splice(options.index, 1);
      if (sent.command === "QueueMove") {
        const [moved] = tv.entries.splice(options.from, 1);
        tv.entries.splice(options.to, 0, moved);
      }
      if (sent.command === "QueueInsertNext") {
        tv.entries.splice(tv.index + 1, 0, ...added);
      }
      if (sent.command === "PlayLast") tv.entries.push(...added);
      tv.index = tv.entries.indexOf(current);
      tv.version += 1;
      await publishTv();
    };
    /** Plays out what the phone sent, until the two settle. */
    const settle = async () => {
      for (let round = 0; round < 30; round++) {
        await flush();
        if (loaded) {
          loaded = false;
          await publishTv();
          await playing();
          continue;
        }
        const sent = allSent().slice(tv.read);
        if (sent.length === 0) return;
        tv.read += sent.length;
        for (const message of sent) {
          if (message.command === "GetQueue") await publishTv();
          else if (message.command === "SetRepeatMode") {
            tv.repeat = message.options.RepeatMode as string;
          } else if (message.command === "NextTrack") {
            tv.index += 1;
            await publishTv();
            await playing();
          } else if (
            message.command.startsWith("Queue") ||
            message.command === "PlayLast"
          ) {
            await edit(message);
          }
        }
      }
      throw new Error("the phone and the TV never settle");
    };
    /** The track playing ends: the TV goes on by its own repeat. */
    const finish = async () => {
      await receiverStatus(
        idsOf()[tv.index],
        `tv-${tv.plays}`,
        "idle",
        150,
        "finished",
      );
      if (tv.index === tv.entries.length - 1 && tv.repeat === "RepeatNone") {
        return;
      }
      tv.index = (tv.index + 1) % tv.entries.length;
      await publishTv();
      await playing();
      await settle();
    };
    /** What the phone sent since the TV last read never reaches it. */
    const lose = () => {
      const lost = allSent().slice(tv.read);
      tv.read += lost.length;
      return lost;
    };
    /** The TV's status of the track it plays. */
    const report = (position: number) =>
      receiverStatus(idsOf()[tv.index], `tv-${tv.plays}`, "playing", position);
    return {
      tv,
      idsOf,
      output,
      settle,
      finish,
      lose,
      report,
      deliver: edit,
    };
  };

  // Seen on a TV (#2751): the network cut 7 s with the Cast session kept. The
  // SDK says "sent" and the TV never gets it, then its statuses come back.
  describe("an edit lost in a network cut", () => {
    const start = async (index: number) => {
      const double = receiverDouble();
      const session = createAudioSession({
        output: double.output,
        send: async () => {},
      });
      session.configure({ api: apiA, userId: "user-a" });
      await session.playEntries("music", [track("a"), track("b"), track("c")], {
        index,
      });
      announce();
      await double.settle();
      const shown = () => ids(session.getSnapshot().entries);
      return { ...double, session, shown };
    };
    const added = () =>
      queueCommands().filter((sent) => sent.options.items !== undefined);

    test("a track added on the last one goes to the TV once it is back, and plays once", async () => {
      const { tv, session, shown, idsOf, lose, report, settle, finish } =
        await start(2);
      session.append([track("n")]);
      await flush();
      lose();
      // Three statuses in 140 ms, as on the TV.
      await report(140.1);
      await report(140.1);
      await report(140.1);
      await settle();
      expect(idsOf()).toEqual(["a", "b", "c", "n"]);
      expect(shown()).toEqual(["a", "b", "c", "n"]);
      expect(added()).toHaveLength(2);

      await finish();
      expect(idsOf()[tv.index]).toBe("n");
      expect(session.getSnapshot().index).toBe(3);
      const { plays } = tv;
      await finish();
      expect(tv.plays).toBe(plays);
    });

    test("a track added with others to come goes to the TV once it is back", async () => {
      const { session, shown, idsOf, lose, report, settle } = await start(0);
      session.append([track("n")]);
      await flush();
      lose();
      await report(40);
      // The TV answers between two statuses: a second question would read as a second loss.
      await publish(1, 0, ["a", "b", "c"]);
      await report(40);
      await settle();
      expect(idsOf()).toEqual(["a", "b", "c", "n"]);
      expect(shown()).toEqual(["a", "b", "c", "n"]);
      expect(added()).toHaveLength(2);
    });

    test("a track added that only comes late is not sent again", async () => {
      const { session, shown, idsOf, report, settle } = await start(2);
      session.append([track("n")]);
      await flush();
      await report(136);
      await settle();
      expect(idsOf()).toEqual(["a", "b", "c", "n"]);
      expect(shown()).toEqual(["a", "b", "c", "n"]);
      expect(added()).toHaveLength(1);
    });

    test.each([
      ["the last one", 2],
      ["one with others to come", 0],
    ])(
      "a queue published before the add on %s, and read after the question, adds it once",
      async (_label, index) => {
        const { tv, session, shown, idsOf, report, settle } =
          await start(index);
        session.append([track("n")]);
        await flush();
        await report(40);
        await publish(tv.version, tv.index, idsOf());
        await settle();
        expect(idsOf()).toEqual(["a", "b", "c", "n"]);
        expect(shown()).toEqual(["a", "b", "c", "n"]);
      },
    );

    test.each([
      ["the last one", 2],
      ["one with others to come", 0],
    ])(
      "an add on %s that reaches the TV after it was sent again is there once",
      async (_label, index) => {
        const { session, shown, idsOf, lose, report, settle, deliver } =
          await start(index);
        session.append([track("n")]);
        await flush();
        const [late] = lose();
        await report(40);
        await settle();
        await deliver(late);
        await settle();
        expect(idsOf()).toEqual(["a", "b", "c", "n"]);
        expect(shown()).toEqual(["a", "b", "c", "n"]);
      },
    );

    test("an add that reaches the TV after it was sent again and the track changed is there once", async () => {
      const { session, shown, idsOf, lose, report, settle, finish, deliver } =
        await start(0);
      session.append([track("n")]);
      await flush();
      const [late] = lose();
      await report(149);
      await settle();
      await finish();
      expect(session.getSnapshot().index).toBe(1);
      await deliver(late);
      await settle();
      expect(idsOf()).toEqual(["a", "b", "c", "n"]);
      expect(shown()).toEqual(["a", "b", "c", "n"]);
    });

    test("a track added goes at the end when the TV went on meanwhile", async () => {
      const { tv, session, shown, idsOf, lose, settle, finish } =
        await start(0);
      session.append([track("n")]);
      await flush();
      lose();
      await finish();
      await settle();
      expect(idsOf()[tv.index]).toBe("b");
      expect(idsOf()).toEqual(["a", "b", "c", "n"]);
      expect(shown()).toEqual(["a", "b", "c", "n"]);
      expect(session.getSnapshot().index).toBe(1);
    });

    test("another phone's edit meanwhile: the queue is the TV's, with nothing twice", async () => {
      const { tv, session, shown, idsOf, lose, report, settle } =
        await start(0);
      session.append([track("n")]);
      await flush();
      lose();
      tv.entries.splice(1, 1);
      tv.version += 1;
      await report(40);
      await settle();
      expect(shown()).toEqual(idsOf());
      expect(idsOf().filter((id) => id === "n").length).toBeLessThan(2);
    });

    test.each([
      [
        "removed",
        (session: AudioSession) => void session.removeAt(1),
        ["a", "c", "d"],
      ],
      [
        "moved",
        (session: AudioSession) => void session.move(1, 3),
        ["a", "c", "d", "b"],
      ],
      [
        "played next",
        (session: AudioSession) => void session.insertNext([track("n")]),
        ["a", "n", "b", "c", "d"],
      ],
    ])(
      "a track %s goes to the TV once it is back",
      async (_label, edit, expected) => {
        const { session, shown, idsOf, lose, report, settle } = await start(0);
        session.append([track("d")]);
        await settle();
        edit(session);
        await flush();
        lose();
        await report(40);
        await settle();
        expect(idsOf()).toEqual(expected);
        expect(shown()).toEqual(expected);
      },
    );

    test("a shuffle goes to the TV once it is back", async () => {
      const { session, shown, idsOf, lose, report, settle } = await start(0);
      session.append([track("d"), track("e")]);
      await settle();
      const random = jest.spyOn(Math, "random").mockReturnValue(0.3);
      session.setShuffled(true);
      await flush();
      random.mockRestore();
      expect(shown()).not.toEqual(["a", "b", "c", "d", "e"]);
      const wanted = shown();
      lose();
      await report(40);
      await settle();
      expect(idsOf()).toEqual(wanted);
      expect(shown()).toEqual(wanted);
    });

    test("an edit lost again leaves the TV's queue on screen, and is not sent for ever", async () => {
      jest.useFakeTimers();
      const { session, shown, lose, report } = await start(0);
      session.append([track("n")]);
      await flush();
      for (let cut = 0; cut < 4; cut++) {
        lose();
        await report(40 + cut);
        await publish(1, 0, ["a", "b", "c"]);
        jest.advanceTimersByTime(RECEIVER_STATUS_TIMEOUT_MS);
      }
      expect(added()).toHaveLength(2);
      expect(shown()).toEqual(["a", "b", "c"]);
    });

    test("a second edit lost after the first one came goes again too", async () => {
      jest.useFakeTimers();
      const { session, shown, idsOf, lose, report, settle } = await start(0);
      for (const id of ["n", "o"]) {
        session.append([track(id)]);
        await flush();
        lose();
        await report(40);
        await settle();
        jest.advanceTimersByTime(RECEIVER_STATUS_TIMEOUT_MS);
      }
      expect(idsOf()).toEqual(["a", "b", "c", "n", "o"]);
      expect(shown()).toEqual(["a", "b", "c", "n", "o"]);
    });

    test("an edit lost twice, then another queue: an edit lost there goes again", async () => {
      jest.useFakeTimers();
      const { session, idsOf, lose, report, settle } = await start(0);
      session.append([track("n")]);
      await flush();
      lose();
      await report(40);
      await publish(1, 0, ["a", "b", "c"]);
      lose();
      await session.playEntries("music", [track("x"), track("y")], {
        index: 0,
      });
      await settle();
      jest.advanceTimersByTime(RECEIVER_STATUS_TIMEOUT_MS);
      session.append([track("m")]);
      await flush();
      lose();
      await report(40);
      await settle();
      expect(idsOf()).toEqual(["x", "y", "m"]);
    });

    test("the TV stopped before it answered: a play sends the track added", async () => {
      const { tv, session, idsOf, lose, report } = await start(0);
      session.append([track("n")]);
      await flush();
      lose();
      await report(40);
      await receiverStatus("a", `tv-${tv.plays}`, "idle", 0, "cancelled");
      await publish(1, 0, ["a", "b", "c"]);
      await session.play();
      await flush();
      expect(tv.loads).toBe(2);
      // As the load took it, before any edit.
      expect(idsOf()).toEqual(["a", "b", "c", "n"]);
    });

    test("the last track ended before the TV answered: a play sends the track added", async () => {
      jest.useFakeTimers();
      const { tv, session, idsOf, lose, report } = await start(2);
      session.append([track("n")]);
      await flush();
      lose();
      await report(149);
      await receiverStatus("c", `tv-${tv.plays}`, "idle", 150, "finished");
      await publish(1, 2, ["a", "b", "c"]);
      jest.advanceTimersByTime(RECEIVER_NEXT_ITEM_WAIT_MS);
      await session.play();
      await flush();
      expect(tv.loads).toBe(2);
      // As the load took it, before any edit.
      expect(idsOf()).toEqual(["a", "b", "c", "n"]);
    });

    test("the same track added by another phone after a late copy stays", async () => {
      const { tv, session, idsOf, lose, report, settle, deliver } =
        await start(0);
      session.append([track("n")]);
      await flush();
      const [late] = lose();
      await report(40);
      await settle();
      await deliver(late);
      await settle();
      expect(idsOf()).toEqual(["a", "b", "c", "n"]);
      tv.entries.push({ ...tv.entries[3] });
      tv.version += 1;
      await publish(tv.version, tv.index, idsOf());
      await settle();
      expect(idsOf()).toEqual(["a", "b", "c", "n", "n"]);
    });

    test("a shuffle that moves a track before the one playing goes again", async () => {
      const { tv, session, shown, idsOf, lose, report, settle } =
        await start(2);
      const random = jest.spyOn(Math, "random").mockReturnValue(0.3);
      session.setShuffled(true);
      await flush();
      random.mockRestore();
      const wanted = shown();
      lose();
      await report(40);
      await settle();
      expect(idsOf().slice(tv.index)).toEqual(wanted);
    });

    test("in repeat all, a track added on the last one goes at the end", async () => {
      const { session, settle } = await start(2);
      session.setRepeat("all");
      await settle();
      session.append([track("n")]);
      await flush();
      expect(added().map((sent) => sent.command)).toEqual(["PlayLast"]);
      session.setRepeat("off");
    });

    test("an edit is not sent again for the account that signed in since", async () => {
      const { session, lose, report } = await start(0);
      session.append([track("n")]);
      await flush();
      lose();
      await report(40);
      castAccount = { api: apiB, userId: "user-b" };
      await publish(1, 0, ["a", "b", "c"]);
      expect(added()).toHaveLength(1);
    });

    test("the TV's answer between two tracks leaves the add for the next one", async () => {
      const { tv, session, shown, idsOf, lose, report, settle } =
        await start(0);
      session.append([track("n")]);
      await flush();
      lose();
      await report(149);
      await receiverStatus("a", `tv-${tv.plays}`, "idle", 150, "finished");
      tv.index = 1;
      await publish(tv.version, tv.index, idsOf());
      expect(shown()).toEqual(["a", "b", "c", "n"]);
      tv.plays += 1;
      await receiverStatus("b", `tv-${tv.plays}`, "playing", 1);
      await settle();
      expect(idsOf()).toEqual(["a", "b", "c", "n"]);
      expect(shown()).toEqual(["a", "b", "c", "n"]);
    });

    test("an add and a Next lost together: the add goes once the TV is on that track", async () => {
      const { session, shown, idsOf, lose, report, settle, finish } =
        await start(1);
      session.append([track("n")]);
      await flush();
      await session.next();
      await flush();
      lose();
      await report(149);
      await settle();
      await finish();
      expect(session.getSnapshot().index).toBe(2);
      expect(idsOf()).toEqual(["a", "b", "c", "n"]);
      expect(shown()).toEqual(["a", "b", "c", "n"]);
    });

    test("an edit sent again that the SDK refuses leaves the next lost one its turn", async () => {
      jest.useFakeTimers();
      const { session, shown, idsOf, lose, report, settle } = await start(0);
      session.append([track("n")]);
      await flush();
      lose();
      await report(40);
      castNative().sendMessage.mockRejectedValueOnce(new Error("offline"));
      await publish(1, 0, ["a", "b", "c"]);
      lose();
      session.append([track("o")]);
      await flush();
      lose();
      await publish(1, 0, ["a", "b", "c"]);
      expect(added()).toHaveLength(2);
      jest.advanceTimersByTime(RECEIVER_STATUS_TIMEOUT_MS);
      session.append([track("p")]);
      await settle();
      expect(idsOf()).toEqual(["a", "b", "c", "n", "o", "p"]);
      expect(shown()).toEqual(["a", "b", "c", "n", "o", "p"]);
    });

    // Seen on a TV (#2751): "No Cast session to send on", 0.5 s before the next status.
    test("a question the SDK refuses is asked again on the next status", async () => {
      const { session, shown, idsOf, lose, report, settle } = await start(0);
      session.append([track("n")]);
      await flush();
      lose();
      castNative().sendMessage.mockRejectedValueOnce(new Error("offline"));
      await report(40);
      lose();
      await report(40.5);
      await settle();
      expect(idsOf()).toEqual(["a", "b", "c", "n"]);
      expect(shown()).toEqual(["a", "b", "c", "n"]);
    });

    test("the TV is asked for its queue once per load", async () => {
      const double = receiverDouble();
      const session = createAudioSession({
        output: double.output,
        send: async () => {},
      });
      session.configure({ api: apiA, userId: "user-a" });
      await session.playEntries("music", [track("a"), track("b")], {
        index: 0,
      });
      announce();
      await double.report(1);
      await double.report(1.1);
      expect(
        allSent().filter((sent) => sent.command === "GetQueue"),
      ).toHaveLength(1);
    });

    test("two edits after the cut ask once: an answer from before the resend is no second loss", async () => {
      const { session, shown, idsOf, lose, report, settle } = await start(0);
      session.append([track("d")]);
      await settle();
      session.append([track("n")]);
      await flush();
      lose();
      void session.move(1, 3);
      await flush();
      void session.removeAt(1);
      await flush();
      const questions = lose().length;
      const wanted = shown();
      for (let answer = 0; answer < questions; answer++) {
        await publish(2, 0, ["a", "b", "c", "d"]);
        await report(40);
      }
      await settle();
      expect(shown()).toEqual(wanted);
      expect(idsOf()).toEqual(wanted);
    });

    test("an add taken off before the TV answered: the next edit lost goes again", async () => {
      jest.useFakeTimers();
      const { session, shown, idsOf, lose, report, settle } = await start(0);
      session.append([track("n")]);
      await flush();
      lose();
      session.removeAt(3);
      await settle();
      expect(idsOf()).toEqual(["a", "b", "c"]);
      jest.advanceTimersByTime(RECEIVER_STATUS_TIMEOUT_MS);
      session.append([track("m")]);
      await flush();
      lose();
      await report(40);
      await settle();
      expect(idsOf()).toEqual(["a", "b", "c", "m"]);
      expect(shown()).toEqual(["a", "b", "c", "m"]);
    });

    test("an add taken off before the TV answered: another phone's add of it stays", async () => {
      const { tv, session, idsOf, lose, settle } = await start(0);
      session.append([track("n")]);
      await flush();
      lose();
      session.removeAt(3);
      await settle();
      tv.entries.push({ id: "n" });
      tv.version += 1;
      await publish(tv.version, tv.index, idsOf());
      await settle();
      expect(idsOf()).toEqual(["a", "b", "c", "n"]);
    });

    test("a shuffle goes on when the TV refuses a move sent twice", async () => {
      const { tv, session, shown, idsOf, lose, report, settle, deliver } =
        await start(0);
      session.append([track("d"), track("e"), track("f")]);
      await settle();
      const random = jest.spyOn(Math, "random").mockReturnValue(0.3);
      session.setShuffled(true);
      await flush();
      random.mockRestore();
      const wanted = shown();
      const [first] = lose();
      await report(40);
      // Published before the first move came, read after the question.
      await publish(tv.version, tv.index, idsOf());
      const again = lose().filter((sent) => sent.command === "QueueMove");
      expect(again).toEqual([first]);
      await deliver(first);
      await deliver(again[0]);
      await settle();
      expect(shown()).toEqual(wanted);
      expect(idsOf()).toEqual(wanted);
    });

    test("the track playing added next, lost, and the TV on its own copy: the player follows it", async () => {
      const { tv, session, shown, idsOf, lose, report, settle, finish } =
        await start(1);
      session.insertNext([track("c")]);
      await flush();
      lose();
      await finish();
      await report(40);
      await settle();
      await report(60);
      expect(tv.index).toBe(2);
      expect(session.getSnapshot().index).toBe(2);
      expect(session.getPosition()).toBe(60);
      expect(shown()).toEqual(["a", "b", "c", "c"]);
      expect(idsOf()).toEqual(["a", "b", "c", "c"]);
    });

    test("a track queued twice and moved, lost, and the TV on that copy: one move puts it right", async () => {
      const { tv, session, shown, idsOf, lose, report, settle, finish } =
        await start(1);
      session.append([track("c"), track("d")]);
      await settle();
      session.move(2, 4);
      await flush();
      lose();
      const sent = queueCommands().length;
      await finish();
      await report(40);
      await settle();
      expect(tv.index).toBe(2);
      expect(shown()).toEqual(["a", "b", "c", "d", "c"]);
      expect(idsOf()).toEqual(["a", "b", "c", "d", "c"]);
      expect(
        queueCommands()
          .slice(sent)
          .map((command) => command.command),
      ).toEqual(["QueueMove"]);
    });

    test("the TV answers from its next track before its status says so: the add goes there", async () => {
      const { tv, session, shown, idsOf, lose, report, settle } =
        await start(0);
      session.append([track("n")]);
      await flush();
      lose();
      await report(149);
      tv.index = 1;
      await publish(tv.version, tv.index, idsOf());
      tv.plays += 1;
      await receiverStatus("b", `tv-${tv.plays}`, "playing", 1);
      await settle();
      expect(session.getSnapshot().index).toBe(1);
      expect(idsOf()).toEqual(["a", "b", "c", "n"]);
      expect(shown()).toEqual(["a", "b", "c", "n"]);
    });

    test("the same track added by another phone long after the TV changed track stays", async () => {
      jest.useFakeTimers();
      const { tv, session, idsOf, lose, report, settle, finish } =
        await start(0);
      session.append([track("n")]);
      await flush();
      lose();
      await report(149);
      await settle();
      jest.advanceTimersByTime(2_000);
      await finish();
      jest.advanceTimersByTime(120_000);
      tv.entries.push({ id: "n" });
      tv.version += 1;
      await publish(tv.version, tv.index, idsOf());
      await settle();
      expect(idsOf()).toEqual(["a", "b", "c", "n", "n"]);
    });

    test("the same track added by another phone later stays", async () => {
      jest.useFakeTimers();
      const { tv, session, idsOf, lose, report, settle, finish } =
        await start(0);
      session.append([track("n")]);
      await flush();
      lose();
      await report(40);
      await settle();
      jest.advanceTimersByTime(RECEIVER_LATE_ADD_WAIT_MS);
      await finish();
      tv.entries.push({ id: "n" });
      tv.version += 1;
      await publish(tv.version, tv.index, idsOf());
      await settle();
      expect(idsOf()).toEqual(["a", "b", "c", "n", "n"]);
    });
  });

  // Shuffle puts the entry playing first: the entries the TV holds before it
  // are the session's next ones, not a way round the queue.
  test("shuffle with the entry playing past the first sends the TV every entry that follows", async () => {
    const random = jest.spyOn(Math, "random").mockReturnValue(0.3);
    const { tv, idsOf, output, settle, finish } = receiverDouble();
    const session = createAudioSession({ output, send: async () => {} });
    session.configure({ api: apiA, userId: "user-a" });
    const album = ["dc", "dv", "bf", "js", "eb", "ca", "oe", "fb"];
    await session.playEntries(
      "music",
      album.map((id) => track(id)),
      { index: 0 },
    );
    announce();
    await settle();
    await session.next();
    await settle();
    await session.next();
    await settle();
    expect(idsOf()[tv.index]).toBe("bf");

    session.setShuffled(true);
    await settle();
    random.mockRestore();

    const shown = ids(session.getSnapshot().entries);
    expect(shown[0]).toBe("bf");
    expect(idsOf().slice(tv.index)).toEqual(shown);
    expect(tv.repeat).toBe("RepeatNone");
    expect(tv.loads).toBe(1);

    // To the end of the queue, the TV plays what the phone shows next.
    for (let at = 1; at < shown.length; at++) {
      await finish();
      expect(session.getSnapshot().index).toBe(at);
      expect(idsOf()[tv.index]).toBe(shown[at]);
    }
    expect(tv.loads).toBe(1);
  });

  test("shuffle turned off with an entry before the one playing sends the TV the album order", async () => {
    const random = jest.spyOn(Math, "random").mockReturnValue(0.7);
    const { tv, idsOf, output, settle } = receiverDouble();
    const session = createAudioSession({ output, send: async () => {} });
    session.configure({ api: apiA, userId: "user-a" });
    const album = ["dc", "dv", "bf", "js", "eb", "ca", "oe", "fb"];
    await session.playEntries(
      "music",
      album.map((id) => track(id)),
      { index: 2 },
    );
    announce();
    await settle();
    session.setShuffled(true);
    await settle();
    await session.next();
    await settle();
    random.mockRestore();
    const playing = idsOf()[tv.index];

    session.setShuffled(false);
    await settle();

    expect(ids(session.getSnapshot().entries)).toEqual(album);
    const after = album.slice(album.indexOf(playing));
    expect(idsOf().slice(tv.index)).toEqual(after);
    expect(tv.repeat).toBe("RepeatNone");
  });

  // The bench's order (Streamer): the last entry removed as the one before it
  // ends. The TV goes on to it before the removal reaches it, then refuses to
  // remove the entry it plays; the session, with nothing left, stops it.
  test("the last entry removed as the one before it ends: the TV gone on to it is stopped", async () => {
    const { tv, idsOf, output, settle } = receiverDouble();
    const session = createAudioSession({ output, send: async () => {} });
    session.configure({ api: apiA, userId: "user-a" });
    const album = ["dc", "dv", "bf", "js", "eb", "ca", "vb", "fb"];
    await session.playEntries(
      "music",
      album.map((id) => track(id)),
      { index: 6 },
    );
    announce();
    await settle();
    expect(idsOf()[tv.index]).toBe("vb");

    session.removeAt(7);
    await flush();
    await receiverStatus("vb", `tv-${tv.plays}`, "idle", 150, "finished");
    tv.index = 7;
    await publish(tv.version, tv.index, idsOf());
    await settle();
    tv.plays += 1;
    await receiverStatus("fb", `tv-${tv.plays}`, "playing", 1);

    expect(castNative().stop).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().state).not.toBe("playing");
    expect(ids(session.getSnapshot().entries)).toEqual(album.slice(0, 7));
    expect(
      jest.requireMock("@/utils/log").logAndCaptureError,
    ).not.toHaveBeenCalled();
  });

  // The same race in the middle of the queue: the session brings the TV from
  // the entry it removed to its own next.
  test("an entry removed as the one before it ends: the TV gone on to it is brought to the session's next", async () => {
    const { tv, idsOf, output, settle } = receiverDouble();
    const session = createAudioSession({ output, send: async () => {} });
    session.configure({ api: apiA, userId: "user-a" });
    await session.playEntries(
      "music",
      ["dc", "dv", "bf"].map((id) => track(id)),
      { index: 0 },
    );
    announce();
    await settle();

    session.removeAt(1);
    await flush();
    await receiverStatus("dc", `tv-${tv.plays}`, "idle", 150, "finished");
    tv.index = 1;
    await publish(tv.version, tv.index, idsOf());
    await settle();
    tv.plays += 1;
    await receiverStatus("dv", `tv-${tv.plays}`, "playing", 1);
    await settle();

    expect(idsOf()[tv.index]).toBe("bf");
    const snapshot = session.getSnapshot();
    expect(ids(snapshot.entries)).toEqual(["dc", "bf"]);
    expect(ids(snapshot.entries)[snapshot.index]).toBe("bf");
    expect(snapshot.state).toBe("playing");
    expect(castNative().stop).not.toHaveBeenCalled();
  });

  /** Plays an album on the double's TV, from the entry at `index`. */
  const castAlbum = async (album: string[], index: number) => {
    const double = receiverDouble();
    const session = createAudioSession({
      output: double.output,
      send: async () => {},
    });
    session.configure({ api: apiA, userId: "user-a" });
    await session.playEntries(
      "music",
      album.map((id) => track(id)),
      { index },
    );
    announce();
    await double.settle();
    const keyOf = (id: string) =>
      session.getSnapshot().entries.find((entry) => entry.item.Id === id)?.key;
    return { ...double, session, keyOf };
  };

  /** The TV reports an item with no wait for the phone in between. */
  const statusNow = (
    itemId: string,
    playSessionId: string,
    playerState: string,
  ) => {
    const status = {
      playerState,
      currentItemId: 1,
      streamPosition: 1,
      playbackRate: 1,
      volume: 1,
      isMuted: false,
      mediaInfo: { customData: { itemId, playSessionId } },
      customData: null,
    } as never;
    mockCast.mediaStatus = status;
    emitCastEvent(mockCast, "onMediaStatusChanged", { status });
  };

  // The TV reports the entry removed again (buffering, then playing) before
  // the session's load reaches it: the second report is not another move.
  test("an entry removed late and reported twice by the TV is answered once", async () => {
    const { tv, idsOf, settle, session } = await castAlbum(
      ["dc", "dv", "bf"],
      0,
    );

    session.removeAt(1);
    await flush();
    await receiverStatus("dc", `tv-${tv.plays}`, "idle", 150, "finished");
    tv.index = 1;
    await publish(tv.version, tv.index, idsOf());
    await settle();
    tv.plays += 1;
    statusNow("dv", `tv-${tv.plays}`, "buffering");
    statusNow("dv", `tv-${tv.plays}`, "playing");
    await settle();

    expect(idsOf()[tv.index]).toBe("bf");
    const snapshot = session.getSnapshot();
    expect(ids(snapshot.entries)[snapshot.index]).toBe("bf");
    expect(snapshot.state).toBe("playing");
    expect(castNative().stop).not.toHaveBeenCalled();
  });

  // The TV lost while it goes on to the entry removed: the session goes on
  // from its own next, as between two tracks.
  test("the TV lost while it goes on to an entry removed late gives back the session's next at 0", async () => {
    const { tv, output, session, keyOf } = await castAlbum(
      ["dc", "dv", "bf"],
      0,
    );
    const events = recordEvents(output);

    session.removeAt(1);
    await flush();
    await receiverStatus("dc", `tv-${tv.plays}`, "playing", 120);
    await receiverStatus("dc", `tv-${tv.plays}`, "idle", 150, "finished");
    emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
    await flush();

    expect(events.filter((event) => event.type === "lost")).toEqual([
      { type: "lost", key: keyOf("bf"), positionSeconds: 0, playing: true },
    ]);
  });

  // The TV applied the removal of the last entry just before the end, and
  // says so after it: nothing follows on the TV, the queue ends at once.
  test("the last entry removed in time, the TV's word after the end: the queue ends at once", async () => {
    const { tv, idsOf, settle, session } = await castAlbum(
      ["dc", "dv", "bf"],
      1,
    );

    session.removeAt(2);
    await flush();
    await receiverStatus("dv", `tv-${tv.plays}`, "idle", 150, "finished");
    await settle();

    expect(idsOf()).toEqual(["dc", "dv"]);
    expect(session.getSnapshot().state).toBe("ended");
  });

  // Repeat all: the session's next is the first entry, one step from no
  // entry at all. The TV is on the entry removed: only a load brings it back.
  test("an entry removed late with repeat all: the TV is loaded on the session's next, not skipped", async () => {
    const { tv, idsOf, settle, session } = await castAlbum(
      ["dc", "bf", "dv"],
      1,
    );
    session.setRepeat("all");
    // The session stores its repeat: left on, the next tests would start with it.
    try {
      await settle();
      expect(tv.repeat).toBe("RepeatAll");
      const loads = tv.loads;

      session.removeAt(2);
      await flush();
      await receiverStatus("bf", `tv-${tv.plays}`, "idle", 150, "finished");
      tv.index = 2;
      await publish(tv.version, tv.index, idsOf());
      await settle();
      const sent = sentCommands().length;
      tv.plays += 1;
      await receiverStatus("dv", `tv-${tv.plays}`, "playing", 1);
      await settle();

      expect(
        sentCommands()
          .slice(sent)
          .filter((command) => command.command.endsWith("Track")),
      ).toEqual([]);
      expect(tv.loads).toBe(loads + 1);
      expect(idsOf()[tv.index]).toBe("dc");
      const snapshot = session.getSnapshot();
      expect(ids(snapshot.entries)[snapshot.index]).toBe("dc");
    } finally {
      session.setRepeat("off");
    }
  });
});

describe("the sleep timer on a TV that keeps it", () => {
  const announce = (features: Record<string, unknown> = { sleepTimer: {} }) =>
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      data: { features, protocol: 1, version: "1a2b3c4" },
      type: "capabilities",
    });
  const timerOnTv = async (data: {
    mode: string;
    remainingSeconds: number | null;
    expired: boolean;
  }) => {
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      data,
      type: "sleepTimer",
    });
    await flush();
  };
  const timerCommands = () =>
    allSent()
      .filter((sent) => sent.command === "SetSleepTimer")
      .map((sent) => sent.options);
  const playingOnTv = async (features?: Record<string, unknown>) => {
    const output = makeOutput();
    const session = createAudioSession({ output, send: async () => {} });
    session.configure({ api: apiA, userId: "user-a" });
    await session.playEntries("music", [track("a"), track("b")], {
      index: 0,
    });
    await flush();
    if (features) announce(features);
    await receiverStatus("a", "ps-1", "playing", 10);
    const events: OutputEvent[] = [];
    session.subscribeEvents((event) => events.push(event));
    return { output, session, events };
  };

  /** The queue sent to a TV that still plays what it had. */
  const loadingOnTv = async () => {
    const session = createAudioSession({
      output: makeOutput(),
      send: async () => {},
    });
    session.configure({ api: apiA, userId: "user-a" });
    await session.playEntries("music", [track("a"), track("b")], { index: 0 });
    await flush();
    announce();
    return { session };
  };
  /** Another sender's media takes the TV. */
  const otherMedia = () =>
    rawStatus({
      playerState: "PLAYING",
      streamPosition: 5,
      playbackRate: 1,
      mediaInfo: { contentId: "other", customData: {} },
    });

  test("the timer set on the phone is sent to the TV with the feature, and the entry is hidden without it", async () => {
    const without = await playingOnTv();
    expect(without.session.getSnapshot().features.sleepTimer).toBe(false);
    await without.session.setSleepTimer({ durationMs: 600_000, fadeMs: 5_000 });
    await flush();
    expect(timerCommands()).toEqual([]);

    announce({ sleepTimer: {}, queueEdit: {} });
    await flush();
    expect(without.session.getSnapshot().features.sleepTimer).toBe(true);
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      data: { version: 1, index: 0, items: [{ id: "a" }, { id: "b" }] },
      type: "queue",
    });
    await flush();
    const session = without.session;
    await session.setSleepTimer({ durationMs: 600_000, fadeMs: 5_000 });
    await session.setSleepTimer("endOfTrack");
    await session.setStopAt(95);
    await session.setStopAt(null);
    await flush();
    expect(timerCommands()).toEqual([
      { mode: "duration", seconds: 600 },
      { mode: "endOfItem" },
      { mode: "position", positionSeconds: 95 },
      { mode: "off" },
    ]);
    // The TV stops at the end of the track itself: what follows stays on it.
    expect(
      allSent().filter((sent) => sent.command.startsWith("Queue")),
    ).toEqual([]);
  });

  test("a phone that reconnects shows the time left", async () => {
    const { session } = await playingOnTv({ sleepTimer: {} });
    await session.setSleepTimer({ durationMs: 1_800_000, fadeMs: 5_000 });
    await flush();
    // The phone loses the TV, which plays on and keeps its timer.
    emitRemoteTarget(mockCast, { ...mockCast.remoteTarget, state: "none" });
    await flush();
    expect(timerCommands()).toEqual([{ mode: "duration", seconds: 1_800 }]);

    // Back on the same Cast session, the queue started there again.
    emitRemoteTarget(mockCast, castDoubleTarget("connected"));
    await session.play();
    await flush();
    expect(
      allSent().filter((sent) => sent.command === "GetCapabilities"),
    ).toHaveLength(2);
    await timerOnTv({
      mode: "duration",
      remainingSeconds: 1_200,
      expired: false,
    });

    expect(session.getSnapshot().sleepTimer).toEqual({
      mode: "duration",
      remainingMs: 1_200_000,
    });
  });

  test.each([
    ["the TV's word first", true],
    ["the TV's stop first", false],
  ])(
    "the expiry leaves the session stopped on the TV output, at the position: %s",
    async (_name, wordFirst) => {
      const { session, events } = await playingOnTv({ sleepTimer: {} });
      await session.setSleepTimer({ durationMs: 60_000, fadeMs: 5_000 });
      await timerOnTv({
        mode: "duration",
        remainingSeconds: 60,
        expired: false,
      });
      await receiverStatus("a", "ps-1", "playing", 70);
      const expired = () =>
        timerOnTv({ mode: "duration", remainingSeconds: 0, expired: true });
      const stoppedThere = () =>
        receiverStatus("a", "ps-1", "idle", 0, "cancelled");
      if (wordFirst) {
        await expired();
        await stoppedThere();
      } else {
        await stoppedThere();
        await expired();
      }

      const snapshot = session.getSnapshot();
      expect(snapshot.output).toBe("cast");
      expect(snapshot.state).toBe("paused");
      expect(snapshot.playWhenReady).toBe(false);
      expect(session.getPosition()).toBeCloseTo(70, 0);
      expect(snapshot.sleepTimer).toEqual({ mode: "off", remainingMs: null });
      const ended = events.filter((event) => event.type === "sleepTimer");
      expect(ended).toEqual([
        {
          type: "sleepTimer",
          reason: "elapsed",
          positionSeconds: expect.closeTo(70, 0),
        },
      ]);
      // The TV stopped itself and reported its stop: the phone sends nothing.
      expect(castNative().stop).not.toHaveBeenCalled();
      expect(sentCommands().map((sent) => sent.command)).toEqual([
        "SetSleepTimer",
      ]);
    },
  );

  test.each([
    ["the TV's word first", true],
    ["the TV's end first", false],
  ])(
    "the end of the track ends there, the session waiting on the next one: %s",
    async (_name, wordFirst) => {
      const { session, events } = await playingOnTv({ sleepTimer: {} });
      await session.setSleepTimer("endOfTrack");
      await timerOnTv({
        mode: "endOfItem",
        remainingSeconds: null,
        expired: false,
      });
      await receiverStatus("a", "ps-1", "playing", 148);
      const expired = () =>
        timerOnTv({ mode: "endOfItem", remainingSeconds: null, expired: true });
      const endedThere = () =>
        receiverStatus("a", "ps-1", "idle", 0, "finished");
      if (wordFirst) {
        await expired();
        await endedThere();
      } else {
        await endedThere();
        await expired();
      }

      const snapshot = session.getSnapshot();
      expect(snapshot.index).toBe(1);
      expect(snapshot.playWhenReady).toBe(false);
      expect(snapshot.state).toBe("paused");
      expect(snapshot.sleepTimer.mode).toBe("off");
      expect(events.filter((event) => event.type === "sleepTimer")).toEqual([
        expect.objectContaining({ reason: "elapsed" }),
      ]);
    },
  );

  test("a stop on the phone leaves no timer on the TV", async () => {
    const { session } = await playingOnTv({ sleepTimer: {} });
    await session.setSleepTimer({ durationMs: 600_000, fadeMs: 5_000 });
    await flush();
    await session.stop();
    await flush();
    expect(timerCommands()).toEqual([
      { mode: "duration", seconds: 600 },
      { mode: "off" },
    ]);
  });

  test("a timer another phone set shows on this one", async () => {
    const { session } = await playingOnTv({ sleepTimer: {} });
    await timerOnTv({
      mode: "endOfItem",
      remainingSeconds: null,
      expired: false,
    });
    expect(session.getSnapshot().sleepTimer).toEqual({
      mode: "endOfTrack",
      remainingMs: null,
    });
    await timerOnTv({ mode: "off", remainingSeconds: null, expired: false });
    expect(session.getSnapshot().sleepTimer.mode).toBe("off");
  });

  // Every message signs the receiver in with its sender's account.
  test("another account signing in sends the TV nothing with its token", async () => {
    const { session } = await playingOnTv({ sleepTimer: {} });
    await session.setSleepTimer({ durationMs: 600_000, fadeMs: 5_000 });
    await flush();
    castAccount = { api: apiB, userId: "user-b" };
    session.configure({ api: apiB, userId: "user-b" });
    await flush();
    expect(allSent().filter((sent) => sent.accessToken === "token-b")).toEqual(
      [],
    );
  });

  test("a play right after a stop with a timer on the TV plays", async () => {
    const { session } = await playingOnTv({ sleepTimer: {} });
    await session.setSleepTimer({ durationMs: 600_000, fadeMs: 5_000 });
    await flush();
    const stopping = session.stop();
    const playing = session.playEntries("music", [track("c"), track("d")], {
      index: 0,
    });
    await Promise.all([stopping, playing]);
    await flush();
    await receiverStatus("c", "ps-2", "playing", 1);

    expect(loads.at(-1)?.items).toEqual(["c", "d"]);
    expect(session.getSnapshot().output).toBe("cast");
    expect(session.getSnapshot().state).toBe("playing");
    expect(timerCommands()).toEqual([
      { mode: "duration", seconds: 600 },
      { mode: "off" },
    ]);
  });

  test("a timer set while another sender holds the TV goes to it with the next play", async () => {
    const { session } = await playingOnTv({ sleepTimer: {} });
    // Another sender's media: the queue waits on the TV for a play.
    await otherMedia();
    await session.setSleepTimer({ durationMs: 1_800_000, fadeMs: 5_000 });
    await flush();
    expect(session.getSnapshot().sleepTimer.mode).toBe("duration");

    // The TV still plays the other media: the timer would act on it.
    await session.play();
    await flush();
    expect(timerCommands()).toEqual([]);
    await receiverStatus("a", "ps-2", "playing", 1);
    expect(timerCommands()).toEqual([{ mode: "duration", seconds: 1_800 }]);
  });

  test("a timer set for a queue the TV refuses goes with the next one it takes", async () => {
    const { session } = await playingOnTv({ sleepTimer: {} });
    await otherMedia();
    await session.setSleepTimer("endOfTrack");
    loadAnswer = { status: "failed", error: "playback_failed", message: "no" };
    await session.play();
    await flush();
    expect(timerCommands()).toEqual([]);
    expect(session.getSnapshot().sleepTimer.mode).toBe("endOfTrack");

    loadAnswer = { status: "loaded" };
    await session.play();
    await flush();
    await receiverStatus("a", "ps-2", "playing", 1);
    expect(timerCommands()).toEqual([{ mode: "endOfItem" }]);
  });

  test("a timer set while the TV loads the queue waits for it", async () => {
    const { session } = await loadingOnTv();
    await session.setSleepTimer("endOfTrack");
    // The timer of what the TV still plays is not the one asked.
    await timerOnTv({
      mode: "duration",
      remainingSeconds: 300,
      expired: false,
    });
    expect(timerCommands()).toEqual([]);
    expect(session.getSnapshot().sleepTimer.mode).toBe("endOfTrack");

    await receiverStatus("a", "ps-1", "playing", 1);
    expect(timerCommands()).toEqual([{ mode: "endOfItem" }]);
  });

  test.each([
    ["a stop before the TV took the queue leaves another phone's timer", false],
    ["a stop of the queue on the TV clears the timer over it", true],
  ])("%s", async (_name, taken) => {
    const { session } = await loadingOnTv();
    await timerOnTv({
      mode: "duration",
      remainingSeconds: 300,
      expired: false,
    });
    if (taken) await receiverStatus("a", "ps-1", "playing", 1);
    await session.stop();
    await flush();
    expect(timerCommands()).toEqual(taken ? [{ mode: "off" }] : []);
  });

  test("a timer the TV did not get is not shown", async () => {
    const { session } = await playingOnTv({ sleepTimer: {} });
    castNative().sendMessage.mockRejectedValueOnce(new Error("not sent"));
    await session.setSleepTimer({ durationMs: 600_000, fadeMs: 5_000 });
    await flush();
    expect(session.getSnapshot().sleepTimer).toEqual({
      mode: "off",
      remainingMs: null,
    });
  });

  test("a timer the TV was not told to drop still shows, and the time left is asked", async () => {
    const { session } = await playingOnTv({ sleepTimer: {} });
    await timerOnTv({
      mode: "duration",
      remainingSeconds: 1_200,
      expired: false,
    });
    const asked = () =>
      allSent().filter((sent) => sent.command === "GetCapabilities").length;
    const before = asked();
    castNative().sendMessage.mockRejectedValueOnce(new Error("not sent"));
    await session.setSleepTimer(null);
    await flush();
    const { sleepTimer } = session.getSnapshot();
    expect(sleepTimer.mode).toBe("duration");
    expect(sleepTimer.remainingMs).toBeGreaterThan(1_190_000);
    expect(sleepTimer.remainingMs).toBeLessThanOrEqual(1_200_000);
    expect(asked()).toBe(before + 1);
  });

  test("a stop while another sender holds the TV drops the timer set meanwhile", async () => {
    const { session } = await playingOnTv({ sleepTimer: {} });
    await otherMedia();
    await session.setSleepTimer({ durationMs: 1_800_000, fadeMs: 5_000 });
    await session.stop();
    await session.playEntries("music", [track("c")], { index: 0 });
    await flush();
    await receiverStatus("c", "ps-2", "playing", 1);
    expect(timerCommands()).toEqual([]);
  });

  test("a timer of a TV another sender took is no longer shown", async () => {
    const { session } = await playingOnTv({ sleepTimer: {} });
    await timerOnTv({
      mode: "duration",
      remainingSeconds: 1_200,
      expired: false,
    });
    await otherMedia();
    // That sender may turn it off: this phone would not hear of it.
    expect(session.getSnapshot().sleepTimer.mode).toBe("off");
    // Back on the TV, nothing it does not run is cleared there.
    await session.play();
    await flush();
    await receiverStatus("a", "ps-2", "playing", 1);
    await session.stop();
    await flush();
    expect(timerCommands()).toEqual([]);
  });

  test("a timer that ends in the last seconds gives the position the session keeps", async () => {
    const { session, events } = await playingOnTv({ sleepTimer: {} });
    await receiverStatus("a", "ps-1", "playing", 149);
    await timerOnTv({ mode: "duration", remainingSeconds: 0, expired: true });
    expect(session.getPosition()).toBe(0);
    expect(events.filter((event) => event.type === "sleepTimer")).toEqual([
      { type: "sleepTimer", reason: "elapsed", positionSeconds: 0 },
    ]);
  });

  test("a timer set then turned off while another sender holds the TV goes nowhere", async () => {
    const { session } = await playingOnTv({ sleepTimer: {} });
    await otherMedia();
    await session.setSleepTimer({ durationMs: 1_800_000, fadeMs: 5_000 });
    await session.setSleepTimer(null);
    await session.play();
    await flush();
    await receiverStatus("a", "ps-2", "playing", 1);
    expect(timerCommands()).toEqual([]);
  });
});

describe("the playback speed on a TV that sets it", () => {
  const announce = (
    features: Record<string, unknown> = { playbackRate: { max: 2, min: 0.5 } },
  ) =>
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      data: { features, protocol: 1, version: "1a2b3c4" },
      type: "capabilities",
    });
  /** The TV answered before the queue goes: a second cast in the same Cast session. */
  const announcedFirst = async (features?: Record<string, unknown>) => {
    const asking = requestReceiverCapabilities({
      api: apiA,
      userId: "user-a",
    });
    await flush();
    announce(features);
    await asking;
  };
  const rateCommands = () =>
    allSent()
      .filter((sent) => sent.command === "SetPlaybackRate")
      .map((sent) => sent.options);
  /** The receiver's status of an item it plays at `rate`. */
  const playingAt = (
    itemId: string,
    playSessionId: string,
    rate: number,
    streamPosition = 0,
    playerState = "playing",
  ) =>
    rawStatus({
      playerState,
      currentItemId: 1,
      streamPosition,
      playbackRate: rate,
      volume: 1,
      isMuted: false,
      mediaInfo: { customData: { itemId, playSessionId } },
      customData: null,
    });
  /** What the TV answers when it is asked where it is. */
  const answersAt = (rate: number) => {
    mockCast.freshMediaStatus = {
      playerState: "playing",
      currentItemId: 1,
      streamPosition: 36.4,
      playbackRate: rate,
      volume: 1,
      isMuted: false,
      mediaInfo: { customData: { itemId: "p1", playSessionId: "ps-1" } },
      customData: null,
    } as never;
  };
  const bookOnTv = async (rate: number, announced: "first" | "late" | null) => {
    const output = makeOutput();
    const session = createAudioSession({ output, send: async () => {} });
    session.configure({ api: apiA, userId: "user-a" });
    if (announced === "first") await announcedFirst();
    await session.playEntries("book", [track("p1"), track("p2")], {
      index: 0,
      rate,
    });
    await flush();
    if (announced === "late") announce();
    await flush();
    return { output, session };
  };

  test.each([
    ["announced before the load", "first"],
    ["announced once the load went", "late"],
  ] as const)(
    "a book sent to the TV at 1.5 plays at 1.5 there: %s",
    async (_name, announced) => {
      jest.useFakeTimers();
      const { session } = await bookOnTv(1.5, announced);
      // The TV starts a new queue at 1: a status of it from before the rate
      // landed does not take the book down to 1.
      answersAt(1.5);
      await playingAt("p1", "ps-1", 1, 10);
      expect(session.getSnapshot().rate).toBe(1.5);

      expect(rateCommands()).toEqual([{ rate: 1.5 }]);
      // After the load: sent before, the new queue would start over at 1.
      const sentAt = allSent().findIndex(
        (sent) => sent.command === "SetPlaybackRate",
      );
      expect(sentAt).toBeGreaterThanOrEqual(sentAtLoad[0]);

      await playingAt("p1", "ps-1", 1.5, 10);
      jest.advanceTimersByTime(10_000);
      await flush();
      expect(session.getSnapshot().rate).toBe(1.5);
      expect(session.getPosition()).toBeCloseTo(25, 0);
    },
  );

  test("the speed shown holds while the TV loads the next part", async () => {
    const { session } = await bookOnTv(1.5, "first");
    await playingAt("p1", "ps-1", 1.5, 290);
    await playingAt("p2", "ps-2", 1, 0, "loading");
    expect(session.getSnapshot().rate).toBe(1.5);
    await playingAt("p2", "ps-2", 1.5, 0);
    expect(session.getSnapshot().rate).toBe(1.5);
    expect(rateCommands()).toEqual([{ rate: 1.5 }]);
  });

  test("a speed the TV cannot play goes to it within its range", async () => {
    const { session } = await bookOnTv(1, "first");
    await playingAt("p1", "ps-1", 1);
    await session.setRate(3);
    await flush();
    expect(rateCommands()).toEqual([{ rate: 2 }]);
    await playingAt("p1", "ps-1", 2);
    expect(session.getSnapshot().rate).toBe(2);
  });

  test("a TV without the speed gets no rate, and the book shows the speed the TV plays", async () => {
    const { output, session } = await bookOnTv(1.5, null);
    announce({ sleepTimer: {} });
    await flush();
    await playingAt("p1", "ps-1", 1);
    expect(output.features().rate).toBeNull();
    expect(rateCommands()).toEqual([]);
    expect(session.getSnapshot().rate).toBe(1);
  });

  test("each queue sent to the TV gets the speed again, a skip in it does not", async () => {
    const { output } = await bookOnTv(1.5, "first");
    await playingAt("p1", "ps-1", 1.5);
    const parts = [
      { key: "x1", item: track("p1") },
      { key: "x2", item: track("p2") },
    ];
    // A chapter further in the part: a new queue, at its place.
    await output.start({
      kind: "book",
      previous: [],
      current: parts[0],
      upcoming: [parts[1]],
      startSeconds: 40,
      play: true,
      rate: 1.5,
    });
    await flush();
    expect(loads).toHaveLength(2);
    expect(rateCommands()).toEqual([{ rate: 1.5 }, { rate: 1.5 }]);

    await playingAt("p1", "ps-2", 1.5, 40);
    // The next part from its start: the TV moves in the queue it holds.
    await output.start({
      kind: "book",
      previous: [parts[0]],
      current: parts[1],
      upcoming: [],
      startSeconds: 0,
      play: true,
      rate: 1.5,
    });
    await flush();
    expect(sentCommands().map((sent) => sent.command)).toContain("NextTrack");
    expect(loads).toHaveLength(2);
    expect(rateCommands()).toHaveLength(2);
  });

  test("a speed set while another sender holds the TV goes with the next play", async () => {
    const { session } = await bookOnTv(1, "first");
    await playingAt("p1", "ps-1", 1);
    await rawStatus({
      playerState: "PLAYING",
      streamPosition: 5,
      playbackRate: 1,
      mediaInfo: { contentId: "other", customData: {} },
    });
    await session.setRate(1.25);
    await flush();
    expect(rateCommands()).toEqual([]);

    await session.play();
    await flush();
    expect(rateCommands()).toEqual([{ rate: 1.25 }]);
  });

  // Another phone, or the TV's own voice remote: the TV's word is the speed,
  // and the book goes on at it there.
  test("the session follows a speed the TV changes itself", async () => {
    const { session } = await bookOnTv(1.5, "first");
    await playingAt("p1", "ps-1", 1.5);
    await playingAt("p1", "ps-1", 1.25, 3);
    expect(session.getSnapshot().rate).toBe(1.25);
    expect(rateCommands()).toEqual([{ rate: 1.5 }]);

    // Stopped from the TV's remote, then played again: a new queue.
    await receiverStatus("p1", "ps-1", "idle", 0, "cancelled");
    await session.play();
    await flush();
    expect(loads).toHaveLength(2);
    expect(rateCommands()).toEqual([{ rate: 1.5 }, { rate: 1.25 }]);

    await playingAt("p1", "ps-2", 1.25, 3);
    await session.jumpToIndex(1, { startSeconds: 30 });
    await flush();
    expect(loads).toHaveLength(3);
    expect(rateCommands()).toEqual([
      { rate: 1.5 },
      { rate: 1.25 },
      { rate: 1.25 },
    ]);
  });

  test("a speed the TV announces once it plays the book goes then", async () => {
    const { session } = await bookOnTv(1.5, null);
    await playingAt("p1", "ps-1", 1, 10);
    expect(rateCommands()).toEqual([]);

    announce();
    await flush();
    expect(rateCommands()).toEqual([{ rate: 1.5 }]);
    await playingAt("p1", "ps-1", 1.5, 10);
    expect(session.getSnapshot().rate).toBe(1.5);
  });

  describe("the review of the speed on the TV", () => {
    // iOS hands the status's rate over as a float: 1.2 comes as 1.2000000476837158.
    test("the speed shown is the one sent, not the float the TV reports it as", async () => {
      const { session } = await bookOnTv(1.2, "first");
      await playingAt("p1", "ps-1", Math.fround(1.2));
      expect(session.getSnapshot().rate).toBe(1.2);
      await playingAt("p1", "ps-1", Math.fround(1.1), 2);
      expect(session.getSnapshot().rate).toBe(1.1);
    });

    test("a speed that could not be sent leaves the TV's on screen", async () => {
      const { session } = await bookOnTv(1.5, "first");
      await playingAt("p1", "ps-1", 1.5);
      castNative().sendMessage.mockRejectedValueOnce(
        new Error("The channel closed"),
      );
      await session.setRate(2);
      await flush();
      await playingAt("p1", "ps-1", 1.5, 3);
      expect(session.getSnapshot().rate).toBe(1.5);
    });

    test("a speed changed while the queue loads leaves no wait behind", async () => {
      await announcedFirst();
      const output = makeOutput();
      const session = createAudioSession({ output, send: async () => {} });
      session.configure({ api: apiA, userId: "user-a" });
      let loaded = () => {};
      loadAnswer = new Promise<ReceiverLoadOutcome>((resolve) => {
        loaded = () => resolve({ status: "loaded" });
      }) as never;
      const playing = session.playEntries("book", [track("p1"), track("p2")], {
        index: 0,
        rate: 1.5,
      });
      await flush();
      await session.setRate(1);
      loaded();
      await playing;
      await flush();
      await playingAt("p1", "ps-1", 1);
      // Another sender sets the TV's speed: the session shows it.
      await playingAt("p1", "ps-1", 2, 3);
      expect(session.getSnapshot().rate).toBe(2);
      expect(rateCommands()).toEqual([]);
    });

    test("a start that moves the TV in its queue at another speed sends it", async () => {
      const { output, session } = await bookOnTv(1.5, "first");
      await playingAt("p1", "ps-1", 1.5);
      const [first, second] = session.getSnapshot().entries;
      await output.start({
        kind: "book",
        previous: [first],
        current: second,
        upcoming: [],
        startSeconds: 0,
        play: true,
        rate: 2,
      });
      await flush();
      expect(sentCommands().map((sent) => sent.command)).toContain("NextTrack");
      expect(rateCommands()).toEqual([{ rate: 1.5 }, { rate: 2 }]);
    });

    test("once the queue left the TV, the next play goes at the book's own speed", async () => {
      const { session } = await bookOnTv(1.5, "first");
      await playingAt("p1", "ps-1", 1.5);
      await playingAt("p1", "ps-1", 1.25, 3);
      // Another sender's media takes the TV.
      await rawStatus({
        playerState: "PLAYING",
        streamPosition: 5,
        playbackRate: 1,
        mediaInfo: { contentId: "other", customData: {} },
      });
      expect(session.getSnapshot().rate).toBe(1.5);
      await session.play();
      await flush();
      expect(rateCommands()).toEqual([{ rate: 1.5 }, { rate: 1.5 }]);
    });
  });

  // Seen on a TV (#2751): the phone's network cut for 10 s, the Cast session
  // kept. The SDK says "sent" within 32 ms and the TV never gets the message.
  describe("a speed the SDK sent and the TV never got", () => {
    /** The book plays at 1, 1.5 is lost in the cut, the network is back. */
    const lostSpeed = async () => {
      const { output, session } = await bookOnTv(1, "first");
      await playingAt("p1", "ps-1", 1, 26.4);
      await session.setRate(1.5);
      await flush();
      expect(rateCommands()).toEqual([{ rate: 1.5 }]);
      expect(session.getSnapshot().rate).toBe(1.5);
      return { output, session };
    };
    test("the TV's speed is back on screen, and the same one asked again goes", async () => {
      const { session } = await lostSpeed();
      answersAt(1);
      // The three statuses the TV sent as the network came back.
      for (let i = 0; i < 3; i++) await playingAt("p1", "ps-1", 1, 36.4);
      expect(session.getSnapshot().rate).toBe(1);

      await session.setRate(1.5);
      await flush();
      expect(rateCommands()).toEqual([{ rate: 1.5 }, { rate: 1.5 }]);
      await playingAt("p1", "ps-1", 1.5, 40);
      expect(session.getSnapshot().rate).toBe(1.5);
    });

    test("asked again before the TV said anything, it goes", async () => {
      const { session } = await lostSpeed();
      await session.setRate(1.5);
      await flush();
      expect(rateCommands()).toEqual([{ rate: 1.5 }, { rate: 1.5 }]);
    });

    test("no answer from the TV says nothing, its next status asks again", async () => {
      const { session } = await lostSpeed();
      mockCast.statusRequestAnswered = false;
      await playingAt("p1", "ps-1", 1, 30);
      expect(session.getSnapshot().rate).toBe(1.5);
      mockCast.statusRequestAnswered = true;
      await playingAt("p1", "ps-1", 1, 36.4);
      expect(session.getSnapshot().rate).toBe(1);
    });

    test("a status that comes while the TV is asked in vain asks again", async () => {
      const { session } = await lostSpeed();
      let timeOut = () => {};
      castNative().requestMediaStatus.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            timeOut = () => resolve({ fresh: false });
          }),
      );
      await playingAt("p1", "ps-1", 1, 30);
      await playingAt("p1", "ps-1", 1, 36.4);
      timeOut();
      await flush();
      expect(session.getSnapshot().rate).toBe(1);
    });

    test("an old status right after a speed the TV got does not move the one shown", async () => {
      const { output, session } = await lostSpeed();
      const events = recordEvents(output);
      answersAt(1.5);
      await playingAt("p1", "ps-1", 1, 27);
      await playingAt("p1", "ps-1", 1.5, 27.2);
      expect(
        events.flatMap((event) => (event.type === "rate" ? [event.rate] : [])),
      ).toEqual([1.5]);
      expect(session.getSnapshot().rate).toBe(1.5);
      expect(rateCommands()).toEqual([{ rate: 1.5 }]);
    });

    test("an answer from before another speed went says nothing of it", async () => {
      const { session } = await lostSpeed();
      let answer = () => {};
      castNative().requestMediaStatus.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            const { mediaStatus } = mockCast;
            answer = () => resolve({ ...mediaStatus, fresh: true } as never);
          }),
      );
      await playingAt("p1", "ps-1", 1, 27);
      await session.setRate(1.75);
      await flush();
      answer();
      await flush();
      expect(session.getSnapshot().rate).toBe(1.75);
      await playingAt("p1", "ps-1", 1.75, 28);
      expect(session.getSnapshot().rate).toBe(1.75);
      expect(rateCommands()).toEqual([{ rate: 1.5 }, { rate: 1.75 }]);
    });

    /** The TV asked its speed answers `status` once told to, over the one held. */
    const holdAnswer = () => {
      let answer: (status?: Record<string, unknown>) => void = () => {};
      castNative().requestMediaStatus.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            const { mediaStatus } = mockCast;
            answer = (status) =>
              resolve({ ...mediaStatus, fresh: true, ...status } as never);
          }),
      );
      return async (status?: Record<string, unknown>) => {
        answer(status);
        await flush();
      };
    };

    test("an answer that comes while another speed is on its way says nothing of it", async () => {
      const { session } = await lostSpeed();
      const answer = holdAnswer();
      await playingAt("p1", "ps-1", 1, 27);
      let go = () => {};
      castNative().sendMessage.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            go = resolve;
          }),
      );
      void session.setRate(1.75);
      await flush();
      await answer();
      expect(session.getSnapshot().rate).toBe(1.75);
      go();
      await flush();
    });

    test.each([
      ["while it buffers", { playerState: "buffering" }],
      [
        "about the next part",
        { mediaInfo: { customData: { itemId: "p2", playSessionId: "ps-2" } } },
      ],
    ])("an answer %s does not settle the speed", async (_name, status) => {
      const { session } = await lostSpeed();
      const answer = holdAnswer();
      await playingAt("p1", "ps-1", 1, 27);
      await answer(status);
      expect(session.getSnapshot().rate).toBe(1.5);
    });

    test("three speeds in a row, the last one lost: the TV's one is shown", async () => {
      const { session } = await bookOnTv(1, "first");
      await playingAt("p1", "ps-1", 1, 25);
      for (const rate of [1.25, 1.75, 1.5]) await session.setRate(rate);
      await flush();
      expect(rateCommands()).toEqual([
        { rate: 1.25 },
        { rate: 1.75 },
        { rate: 1.5 },
      ]);
      answersAt(1.75);
      await playingAt("p1", "ps-1", 1.25, 25);
      expect(session.getSnapshot().rate).toBe(1.75);
    });

    test("three speeds in a row, all of them got: the last one stays", async () => {
      const { session } = await bookOnTv(1, "first");
      await playingAt("p1", "ps-1", 1, 25);
      for (const rate of [1.25, 1.75, 1.5]) await session.setRate(rate);
      // Asked at the first status, the TV answers after the ones it sent before.
      let answer = () => {};
      castNative().requestMediaStatus.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = () =>
              resolve({ ...mockCast.mediaStatus, fresh: true } as never);
          }),
      );
      for (const rate of [1.25, 1.75, 1.5]) {
        await playingAt("p1", "ps-1", rate, 25);
        expect(session.getSnapshot().rate).toBe(1.5);
      }
      answer();
      await flush();
      expect(session.getSnapshot().rate).toBe(1.5);
      expect(rateCommands()).toHaveLength(3);
    });

    test("a speed past the TV's range, lost: asked again, it goes within it", async () => {
      const { session } = await bookOnTv(1, "first");
      await playingAt("p1", "ps-1", 1);
      await session.setRate(3);
      await playingAt("p1", "ps-1", 1, 5);
      expect(session.getSnapshot().rate).toBe(1);
      await session.setRate(3);
      await flush();
      expect(rateCommands()).toEqual([{ rate: 2 }, { rate: 2 }]);
    });

    test("another phone's speed set meanwhile is the one shown", async () => {
      const { session } = await lostSpeed();
      answersAt(1.25);
      await playingAt("p1", "ps-1", 1.25, 36.4);
      expect(session.getSnapshot().rate).toBe(1.25);
      expect(rateCommands()).toEqual([{ rate: 1.5 }]);
    });

    test("one that could not be sent after one that went: the one that went is checked", async () => {
      const { session } = await lostSpeed();
      castNative().sendMessage.mockRejectedValueOnce(new Error("not sent"));
      await session.setRate(1.75);
      await flush();
      expect(session.getSnapshot().rate).toBe(1.5);
      await playingAt("p1", "ps-1", 1, 36.4);
      expect(session.getSnapshot().rate).toBe(1);
    });
  });

  // CodeRabbit on #2716.
  describe("while a speed is on its way to the TV", () => {
    /** Messages to the TV wait from now on, until `release` lets them go or fail. */
    const holdSends = () => {
      const { sendMessage } = castNative();
      const send = sendMessage.getMockImplementation() as (
        ...args: unknown[]
      ) => Promise<void>;
      const held: { go: () => void; fail: () => void }[] = [];
      sendMessage.mockImplementation(
        (...args: unknown[]) =>
          new Promise<void>((resolve, reject) => {
            held.push({
              go: () => void send(...args).then(resolve, reject),
              fail: () => reject(new Error("not sent")),
            });
          }),
      );
      return async (how: "go" | "fail") => {
        sendMessage.mockImplementation(send);
        for (const message of held) message[how]();
        await flush();
      };
    };

    test("one asked while another fails goes once that one failed", async () => {
      const { session } = await bookOnTv(1.5, "first");
      await playingAt("p1", "ps-1", 1.5);
      const release = holdSends();
      void session.setRate(2);
      await flush();
      void session.setRate(1.75);
      await flush();
      await release("fail");
      await playingAt("p1", "ps-1", 1.75, 2);
      expect(session.getSnapshot().rate).toBe(1.75);
      expect(rateCommands()).toEqual([{ rate: 1.5 }, { rate: 1.75 }]);
    });

    // The picker writes the setting, which sets the speed, then sets it itself.
    test("the same one set twice at once goes once", async () => {
      const { session } = await bookOnTv(1.5, "first");
      await playingAt("p1", "ps-1", 1.5);
      void session.setRate(2);
      await session.setRate(2);
      await flush();
      expect(rateCommands()).toEqual([{ rate: 1.5 }, { rate: 2 }]);
    });

    test("one the TV shows before the SDK says it went is not sent twice", async () => {
      const { session } = await bookOnTv(1.5, "first");
      await playingAt("p1", "ps-1", 1.5);
      const release = holdSends();
      void session.setRate(2);
      await flush();
      await playingAt("p1", "ps-1", 2, 2);
      await release("go");
      await session.setRate(2);
      await flush();
      expect(rateCommands()).toEqual([{ rate: 1.5 }, { rate: 2 }]);
    });

    test("back to the TV's speed while another one fails: the TV's stays on screen", async () => {
      const { session } = await bookOnTv(1.5, "first");
      await playingAt("p1", "ps-1", 1.5);
      const release = holdSends();
      void session.setRate(2);
      await flush();
      void session.setRate(1.5);
      await flush();
      await release("fail");
      expect(session.getSnapshot().rate).toBe(1.5);

      await session.setRate(2);
      await flush();
      expect(rateCommands()).toEqual([{ rate: 1.5 }, { rate: 2 }]);
    });

    test("back to the TV's speed while another one goes: the TV gets both, in that order", async () => {
      const { session } = await bookOnTv(1.5, "first");
      await playingAt("p1", "ps-1", 1.5);
      const release = holdSends();
      void session.setRate(2);
      await flush();
      void session.setRate(1.5);
      await flush();
      await release("go");
      expect(rateCommands()).toEqual([
        { rate: 1.5 },
        { rate: 2 },
        { rate: 1.5 },
      ]);
      // The TV's word on the first one is not the speed to show.
      answersAt(1.5);
      await playingAt("p1", "ps-1", 2, 2);
      expect(session.getSnapshot().rate).toBe(1.5);
    });

    test("a speed that waits for the channel does not go to the queue sent since", async () => {
      const { output, session } = await bookOnTv(1.5, "first");
      await playingAt("p1", "ps-1", 1.5);
      // The connection came back: the next message opens its channel again.
      for (const double of doubles) emitCastSessionEvent(double, "suspended");
      let opened = () => {};
      mockCast.holdAdd = new Promise<void>((resolve) => {
        opened = resolve;
      });
      void session.setRate(2);
      await flush();
      void output.start({
        kind: "music",
        previous: [],
        current: { key: "m1", item: track("m") },
        upcoming: [],
        startSeconds: 0,
        play: true,
        rate: 1,
      });
      await flush();
      expect(loads).toHaveLength(2);
      mockCast.holdAdd = null;
      opened();
      await flush();
      expect(rateCommands()).toEqual([{ rate: 1.5 }]);
    });

    /** A book sent paused, its load through and its speed on its way. */
    const pausedBook = async () => {
      await announcedFirst();
      const output = makeOutput();
      let loaded = () => {};
      loadAnswer = new Promise<ReceiverLoadOutcome>((resolve) => {
        loaded = () => resolve({ status: "loaded" });
      });
      void output.start({
        kind: "book",
        previous: [],
        current: { key: "x1", item: track("p1") },
        upcoming: [],
        startSeconds: 40,
        play: false,
        rate: 1.5,
      });
      await flush();
      const release = holdSends();
      loaded();
      await flush();
      await playingAt("p1", "ps-1", 1, 40, "loading");
      return { output, release };
    };

    test("a book sent paused is paused once its speed went", async () => {
      const { release } = await pausedBook();
      await release("go");
      expect(castNative().pause).toHaveBeenCalledTimes(1);
    });

    test("a film that took the TV meanwhile is not paused", async () => {
      const { release } = await pausedBook();
      await rawStatus({
        playerState: "playing",
        streamPosition: 5,
        playbackRate: 1,
        mediaInfo: { contentId: "other", customData: {} },
      });
      await release("go");
      expect(castNative().pause).not.toHaveBeenCalled();
    });

    test("a skip at another speed sends the queue as it is by then, not as it was", async () => {
      const { output } = await bookOnTv(1.5, "first");
      await playingAt("p1", "ps-1", 1.5);
      const [first, second, old, picked] = entries("p1", "p2", "old", "picked");
      await output.start({
        previous: [],
        current: first,
        upcoming: [second],
        startSeconds: 0,
        play: true,
        rate: 1.5,
      });
      await playingAt("p1", "ps-2", 1.5);
      const release = holdSends();
      void output.start({
        previous: [first],
        current: second,
        upcoming: [old],
        startSeconds: 0,
        play: true,
        rate: 2,
      });
      await flush();
      void output.setUpcoming([picked], [first]);
      await flush();
      await release("go");
      const added = sentCommands()
        .filter((sent) => sent.command === "PlayLast")
        .flatMap((sent) => sent.options.items as { Id: string }[])
        .map((item) => item.Id);
      expect(added).toEqual(["picked"]);
    });
  });

  test("back on the phone the book keeps its own rate", async () => {
    const { session } = await bookOnTv(3, "first");
    await playingAt("p1", "ps-1", 2, 30);
    expect(rateCommands()).toEqual([{ rate: 2 }]);
    expect(session.getSnapshot().rate).toBe(2);

    const phone = fakeAudioOutput();
    await session.setOutput(phone, { play: true });
    await flush();
    expect(session.getSnapshot().rate).toBe(3);
    expect(phone.argsOf("start")).toEqual([
      expect.objectContaining({ rate: 3 }),
    ]);
  });
});

// CodeRabbit on #2695.
describe("a queue still loading on the TV", () => {
  /** A queue sent to the TV, whose word on the load the test gives with `answer`. */
  const loading = async (play = true) => {
    const output = makeOutput();
    const events = recordEvents(output);
    const queue = entries("a", "b");
    let answer: (outcome: ReceiverLoadOutcome) => void = () => {};
    loadAnswer = new Promise((resolve) => {
      answer = resolve;
    });
    const starting = output.start({
      previous: [],
      current: queue[0],
      upcoming: [queue[1]],
      startSeconds: 0,
      play,
      rate: 1,
    });
    await flush();
    return {
      output,
      events,
      queue,
      settle: async (outcome: ReceiverLoadOutcome = { status: "loaded" }) => {
        answer(outcome);
        await starting;
        await flush();
      },
    };
  };

  test("stopped before the TV reports it, is stopped there once it starts", async () => {
    const { output, settle } = await loading();
    await output.stop();
    // What plays on the TV until then is not this queue.
    expect(castNative().stop).not.toHaveBeenCalled();
    await settle();
    expect(castNative().stop).toHaveBeenCalledTimes(1);
  });

  test("stopped, then refused by the TV, leaves what the TV plays alone", async () => {
    const { output, settle } = await loading();
    await output.stop();
    await settle({
      status: "failed",
      error: "playback_failed",
      message: "no",
    });
    expect(castNative().stop).not.toHaveBeenCalled();
  });

  test("stopped, then another queue sent: the TV is not stopped under it", async () => {
    const { output, settle } = await loading();
    await output.stop();
    loadAnswer = { status: "loaded" };
    await startOn(output, entries("x"));
    await settle();
    expect(castNative().stop).not.toHaveBeenCalled();
  });

  test("a pause pressed meanwhile holds once the TV takes the queue", async () => {
    const { output, settle } = await loading();
    await output.pause();
    expect(castNative().pause).not.toHaveBeenCalled();
    await receiverStatus("a", "ps-1");
    await settle();
    expect(castNative().pause).toHaveBeenCalledTimes(1);
  });

  test("a pause then a play pressed meanwhile lets it play", async () => {
    const { output, settle } = await loading();
    await output.pause();
    await output.play();
    await receiverStatus("a", "ps-1");
    await settle();
    expect(castNative().pause).not.toHaveBeenCalled();
  });

  test("a place picked meanwhile is where the TV goes once it takes the queue", async () => {
    const { output, events, queue, settle } = await loading();
    await output.seekTo(80);
    expect(castNative().seek).not.toHaveBeenCalled();
    await receiverStatus("a", "ps-1");
    await settle();
    expect(castNative().seek.mock.calls.map(([seconds]) => seconds)).toEqual([
      80,
    ]);
    expect(events.at(-1)).toEqual({
      type: "seeked",
      key: queue[0].key,
      positionSeconds: 80,
    });
  });

  test("a repeat changed meanwhile stays the one the TV plays", async () => {
    const { output, queue, settle } = await loading();
    await receiverStatus("a", "ps-1");
    await output.setUpcoming([queue[0]]);
    await settle();
    expect(
      sentCommands()
        .filter((sent) => sent.command === "SetRepeatMode")
        .map((sent) => sent.options.RepeatMode),
    ).toEqual(["RepeatOne"]);
  });
});

describe("a command the TV did not get", () => {
  /** The next message to the TV fails when the test says so. */
  const holdNextSend = () => {
    let fail = () => {};
    castNative().sendMessage.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = () => reject(new Error("not sent"));
        }),
    );
    return () => fail();
  };
  const repeatsSent = () =>
    sentCommands()
      .filter((sent) => sent.command === "SetRepeatMode")
      .map((sent) => sent.options.RepeatMode);

  test("a seek refused shows the place the TV is still at", async () => {
    const output = makeOutput();
    const events = recordEvents(output);
    const queue = entries("a", "b");
    await startOn(output, queue);
    await receiverStatus("a", "ps-1", "paused", 20);
    castNative().seek.mockRejectedValueOnce(new Error("refused"));
    await output.seekTo(90);
    expect(events.some((event) => event.type === "seeked")).toBe(false);
    expect(events.at(-1)).toEqual(
      expect.objectContaining({
        type: "state",
        key: queue[0].key,
        state: "paused",
        playWhenReady: false,
        positionSeconds: 20,
      }),
    );
  });

  test("an append that fails after another queue was sent takes nothing from it", async () => {
    const output = makeOutput();
    const events = recordEvents(output);
    const queue = entries("a", "b", "c");
    await startOn(output, queue.slice(0, 1));
    await receiverStatus("a", "ps-1");
    const fail = holdNextSend();
    const appending = output.setUpcoming(queue.slice(1));
    await flush();
    // A pick further down: the whole queue goes, those two with it.
    await startOn(output, queue, 2);
    fail();
    await appending;
    await flush();
    await receiverStatus("c", "ps-2");
    expect(events.filter((event) => event.type === "lost")).toEqual([]);
    expect(lastState(events)?.key).toBe(queue[2].key);
  });

  test("a repeat asked again while its first send fails goes out again", async () => {
    const output = makeOutput();
    const queue = entries("a", "b");
    await startOn(output, queue);
    await receiverStatus("a", "ps-1");
    const fail = holdNextSend();
    const first = output.setUpcoming([queue[0]]);
    await flush();
    await output.setUpcoming([queue[0]]);
    expect(repeatsSent()).toEqual([]);
    fail();
    await first;
    await flush();
    expect(repeatsSent()).toEqual(["RepeatOne"]);
  });

  test("a repeat whose send fails is not sent over and over", async () => {
    const output = makeOutput();
    const queue = entries("a", "b");
    await startOn(output, queue);
    await receiverStatus("a", "ps-1");
    castNative().sendMessage.mockClear();
    castNative().sendMessage.mockRejectedValueOnce(new Error("not sent"));
    await output.setUpcoming([queue[0]]);
    await flush();
    expect(castNative().sendMessage).toHaveBeenCalledTimes(1);
  });

  test("a track the TV did not get goes to it once the connection is back", async () => {
    const output = makeOutput();
    const [current, added] = entries("a", "n");
    await startOn(output, [current]);
    await receiverStatus("a", "ps-1");
    castNative().sendMessage.mockRejectedValueOnce(new Error("not sent"));
    await output.setUpcoming([added]);
    expect(sentCommands()).toEqual([]);

    const target = mockCast.remoteTarget;
    emitRemoteTarget(mockCast, { ...target, reconnecting: true });
    await flush();
    expect(sentCommands()).toEqual([]);
    emitRemoteTarget(mockCast, { ...target, reconnecting: false });
    await flush();
    expect(sentCommands().map((sent) => sent.command)).toEqual(["PlayLast"]);
  });
});

// The network cut with the Cast session kept (#2751): the SDK says "sent" and
// the TV never gets the message. Here nothing answers what was sent.
describe("a command the SDK sent and the TV never got, asked again", () => {
  const announce = (features: Record<string, unknown>) =>
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      data: { features, protocol: 1, version: "1a2b3c4" },
      type: "capabilities",
    });
  const musicOnTv = async (features: Record<string, unknown> = {}) => {
    const session = createAudioSession({
      output: makeOutput(),
      send: async () => {},
    });
    session.configure({ api: apiA, userId: "user-a" });
    await session.playEntries("music", [track("a"), track("b"), track("c")], {
      index: 0,
    });
    await flush();
    announce(features);
    await receiverStatus("a", "ps-1", "playing", 10);
    return session;
  };
  const publish = async (version: number, index: number, items: string[]) => {
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      data: { version, index, items: items.map((id) => ({ id })) },
      type: "queue",
    });
    await flush();
  };
  const commands = (...names: string[]) =>
    sentCommands().filter((sent) => names.includes(sent.command));
  const titles = (session: {
    getSnapshot: () => { entries: SessionEntry[] };
  }) => ids(session.getSnapshot().entries);

  test("a pause, a play and a seek go each time", async () => {
    const session = await musicOnTv();
    const { pause, play, seek } = castNative();
    await session.pause();
    await session.pause();
    expect(pause).toHaveBeenCalledTimes(2);
    await session.play();
    await session.play();
    expect(play).toHaveBeenCalledTimes(2);
    await session.seekTo(60);
    await session.seekTo(60);
    expect(seek).toHaveBeenCalledTimes(2);
  });

  test("a seek in a stream the TV loads again goes each time", async () => {
    const session = await musicOnTv();
    await receiverStatus("a", "ps-1", "playing", 11, undefined, {
      canClientSeek: false,
    });
    await session.seekTo(60);
    await session.seekTo(60);
    await flush();
    expect(commands("Seek")).toHaveLength(2);
  });

  test("the next track picked again is sent as a queue", async () => {
    const session = await musicOnTv();
    await session.next();
    await flush();
    expect(commands("NextTrack")).toHaveLength(1);
    await receiverStatus("a", "ps-1", "playing", 30);
    await session.jumpToIndex(1);
    await flush();
    expect(loads.at(-1)).toEqual(expect.objectContaining({ startIndex: 1 }));
    expect(loads).toHaveLength(2);
  });

  test("a repeat gone round again goes", async () => {
    const session = await musicOnTv();
    for (const mode of ["one", "off", "all", "one"] as const) {
      session.setRepeat(mode);
      await flush();
    }
    expect(
      commands("SetRepeatMode").map((sent) => sent.options.RepeatMode),
    ).toEqual(["RepeatOne", "RepeatNone", "RepeatAll", "RepeatOne"]);
    // The session stores it, for the next test's too.
    session.setRepeat("off");
  });

  test("a timer goes each time", async () => {
    const session = await musicOnTv({ sleepTimer: {} });
    await session.setSleepTimer({ durationMs: 600_000, fadeMs: 0 });
    await session.setSleepTimer({ durationMs: 600_000, fadeMs: 0 });
    await flush();
    expect(commands("SetSleepTimer")).toHaveLength(2);
  });

  test("a timer turned off that still runs on the TV shows again, and off goes again", async () => {
    const session = await musicOnTv({ sleepTimer: {} });
    const timerOnTv = async (remainingSeconds: number) => {
      receiveOnChannel(mockCast, lastCastChannel(mockCast), {
        data: { mode: "duration", remainingSeconds, expired: false },
        type: "sleepTimer",
      });
      await flush();
    };
    await session.setSleepTimer({ durationMs: 600_000, fadeMs: 0 });
    await timerOnTv(600);
    await session.setSleepTimer(null);
    await flush();
    const asked = () =>
      allSent().filter((sent) => sent.command === "GetCapabilities").length;
    const before = asked();
    // The network is back: the TV's status, then its answer.
    await receiverStatus("a", "ps-1", "playing", 40);
    expect(asked()).toBe(before + 1);
    announce({ sleepTimer: {} });
    await timerOnTv(560);
    expect(session.getSnapshot().sleepTimer.mode).toBe("duration");
    await session.setSleepTimer(null);
    await flush();
    expect(commands("SetSleepTimer").map((sent) => sent.options.mode)).toEqual([
      "duration",
      "off",
      "off",
    ]);
  });

  test("a timer turned off that the TV says is off is not asked about", async () => {
    const session = await musicOnTv({ sleepTimer: {} });
    await session.setSleepTimer({ durationMs: 600_000, fadeMs: 0 });
    await session.setSleepTimer(null);
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      data: { mode: "off", remainingSeconds: null, expired: false },
      type: "sleepTimer",
    });
    await flush();
    const before = allSent().length;
    await receiverStatus("a", "ps-1", "playing", 40);
    expect(allSent()).toHaveLength(before);
  });

  test("a timer turned off is asked about until the TV answered", async () => {
    const session = await musicOnTv({ sleepTimer: {} });
    await session.setSleepTimer({ durationMs: 600_000, fadeMs: 0 });
    await session.setSleepTimer(null);
    await flush();
    await receiverStatus("a", "ps-1", "playing", 40);
    // It runs none: its answer has no timer after it.
    announce({ sleepTimer: {} });
    const before = allSent().length;
    await receiverStatus("a", "ps-1", "playing", 50);
    expect(allSent()).toHaveLength(before);
  });

  describe("a timer set in a network cut", () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });
    type Session = Awaited<ReturnType<typeof musicOnTv>>;
    const timers = () => commands("SetSleepTimer").map((sent) => sent.options);
    const questions = () =>
      allSent().filter((sent) => sent.command === "GetCapabilities").length;
    const shown = (session: Session) => session.getSnapshot().sleepTimer.mode;
    const timerOnTv = async (
      mode: string,
      remainingSeconds: number | null = null,
    ) => {
      receiveOnChannel(mockCast, lastCastChannel(mockCast), {
        data: { mode, remainingSeconds, expired: false },
        type: "sleepTimer",
      });
      await flush();
    };
    const wait = (seconds: number) => jest.advanceTimersByTime(seconds * 1_000);
    /** The network is back: the TV's status, then its answers, which name the timer it runs. */
    const back = async (
      running?: [string, (number | null)?],
      [id, playSession, state, position] = ["a", "ps-1", "playing", 40] as [
        string,
        string,
        "playing" | "paused",
        number,
      ],
    ) => {
      wait(RECEIVER_STATUS_TIMEOUT_MS / 1_000);
      const before = questions();
      await receiverStatus(id, playSession, state, position);
      for (let answer = questions() - before; answer > 0; answer--) {
        announce({ sleepTimer: {} });
        if (running) await timerOnTv(...running);
        await flush();
      }
    };
    const set = (session: Session, seconds: number) =>
      session.setSleepTimer({ durationMs: seconds * 1_000, fadeMs: 0 });

    test("goes again with the time left, once", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 600);
      wait(8);
      await back();
      expect(timers()).toEqual([
        { mode: "duration", seconds: 600 },
        { mode: "duration", seconds: 590 },
      ]);
      expect(shown(session)).toBe("duration");
      await timerOnTv("duration", 590);
      const sent = allSent().length;
      await back();
      expect(allSent()).toHaveLength(sent);
      expect(session.getSnapshot().sleepTimer.remainingMs).toBe(590_000);
    });

    // The question went as the session was suspended (#2751, once on a TV): the timer stayed on screen, the TV without it.
    describe("the TV asked as the session goes", () => {
      const refuse = () =>
        castNative().sendMessage.mockRejectedValueOnce(
          new Error("No Cast session to send on"),
        );
      const status = () => receiverStatus("a", "ps-1", "playing", 40);
      const answer = async () => {
        announce({ sleepTimer: {} });
        await flush();
      };

      test("a question refused is asked again on the next status", async () => {
        const session = await musicOnTv({ sleepTimer: {} });
        await set(session, 600);
        wait(8);
        refuse();
        await status();
        wait(0.5);
        const before = questions();
        await status();
        expect(questions() - before).toBe(2);
        await answer();
        await answer();

        expect(timers()).toEqual([
          { mode: "duration", seconds: 600 },
          { mode: "duration", seconds: 592 },
        ]);
      });

      test("the time played until its answers is taken off too", async () => {
        const session = await musicOnTv({ sleepTimer: {} });
        await set(session, 600);
        wait(8);
        await status();
        wait(10);
        await answer();
        await answer();

        expect(timers().at(-1)).toEqual({ mode: "duration", seconds: 582 });
      });

      test.each([
        ["it reloads the stream", "interrupted", 582],
        ["it finished the track", "finished", 582],
      ])(
        "the wait before the TV plays on is not counted, %s",
        async (_name, reason, seconds) => {
          const session = await musicOnTv({ sleepTimer: {} });
          await set(session, 600);
          wait(8);
          await status();
          wait(10);
          await receiverStatus("a", "ps-1", "idle", 0, reason);
          wait(4);
          await answer();
          await answer();

          expect(timers().at(-1)).toEqual({ mode: "duration", seconds });
        },
      );

      test("nor once the TV plays the next track", async () => {
        const session = await musicOnTv({ sleepTimer: {} });
        await set(session, 600);
        wait(8);
        await receiverStatus("a", "ps-1", "idle", 0, "finished");
        wait(4);
        await receiverStatus("b", "ps-2", "playing", 0);
        wait(10);
        await answer();
        await answer();

        expect(timers().at(-1)).toEqual({ mode: "duration", seconds: 582 });
      });

      test("the answer to half a question does not count for the next one", async () => {
        const session = await musicOnTv({ sleepTimer: {} });
        await set(session, 600);
        wait(8);
        // The first half goes out and is answered, the second is refused.
        const { sendMessage } = castNative();
        const send = sendMessage.getMockImplementation()!;
        sendMessage.mockImplementationOnce(async (...sent: unknown[]) => {
          await send(...sent);
          announce({ sleepTimer: {} });
        });
        refuse();
        await status();
        wait(0.5);
        await status();
        await answer();
        expect(timers()).toHaveLength(1);
        await timerOnTv("duration", 590);
        await answer();

        expect(timers()).toHaveLength(1);
        expect(shown(session)).toBe("duration");
      });

      test("a burst of statuses asks once", async () => {
        const session = await musicOnTv({ sleepTimer: {} });
        await set(session, 600);
        wait(8);
        refuse();
        const before = castNative().sendMessage.mock.calls.length;
        await Promise.all([status(), status(), status()]);
        expect(castNative().sendMessage.mock.calls.length - before).toBe(1);

        await Promise.all([status(), status(), status()]);
        await status();
        expect(castNative().sendMessage.mock.calls.length - before).toBe(3);
      });
    });

    test("lost again, it is no longer shown", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 600);
      await back();
      await back();
      expect(shown(session)).toBe("off");
      const sent = allSent().length;
      await back();
      expect(allSent()).toHaveLength(sent);
      expect(timers()).toHaveLength(2);
    });

    test("one whose time ran out in the cut stops the TV at once", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 5);
      wait(10);
      await back();
      expect(timers().at(-1)).toEqual({ mode: "duration", seconds: 1 });
    });

    test("the time the TV was paused is not counted", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await receiverStatus("a", "ps-1", "paused", 20);
      await set(session, 600);
      wait(3_000);
      await back(undefined, ["a", "ps-1", "playing", 20]);
      expect(timers().at(-1)).toEqual({ mode: "duration", seconds: 600 });
    });

    test("the time another queue takes to load is not counted", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 600);
      wait(8);
      await session.playEntries("music", [track("d")], { index: 0 });
      await flush();
      wait(4);
      await receiverStatus("d", "ps-9", "playing", 0);
      await back(undefined, ["d", "ps-9", "playing", 2]);
      expect(timers().at(-1)).toEqual({ mode: "duration", seconds: 590 });
    });

    test.each([
      ["another queue waits", 1],
      ["two queues tapped in a row wait", 2],
    ])(
      "the track before counts until the load goes out: %s",
      async (_name, taps) => {
        const session = await musicOnTv({ sleepTimer: {} });
        await set(session, 600);
        wait(8);
        let send = () => {};
        beforeSending = new Promise((resolve) => {
          send = resolve;
        });
        for (let tap = 0; tap < taps; tap++) {
          void session.playEntries("music", [track("d")], { index: 0 });
          await flush();
          wait(10);
        }
        send();
        await flush();
        wait(4);
        await receiverStatus("d", "ps-9", "playing", 0);
        await back(undefined, ["d", "ps-9", "playing", 2]);
        expect(timers().at(-1)).toEqual({
          mode: "duration",
          seconds: 590 - 10 * taps,
        });
      },
    );

    describe("another timer set before the TV answered about the first", () => {
      const answers = async (count: number) => {
        for (let answer = 0; answer < count; answer++) {
          announce({ sleepTimer: {} });
          await flush();
        }
      };
      const replaced = async () => {
        const session = await musicOnTv({ sleepTimer: {} });
        await set(session, 600);
        await receiverStatus("a", "ps-1", "playing", 10);
        await set(session, 300);
        wait(1);
        await receiverStatus("a", "ps-1", "playing", 11);
        return session;
      };

      test("the first one's answers do not count for it", async () => {
        await replaced();
        await answers(2);
        expect(timers()).toHaveLength(2);
        await answers(2);
        expect(timers().slice(2)).toEqual([{ mode: "duration", seconds: 299 }]);
      });

      test("answers that never come do not keep it from going again", async () => {
        await replaced();
        await answers(2);
        await back();
        expect(timers().slice(2)).toEqual([{ mode: "duration", seconds: 297 }]);
      });
    });

    test("the time played over several statuses is counted once", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 600);
      wait(3);
      await receiverStatus("a", "ps-1", "playing", 38);
      await back();
      expect(timers().at(-1)).toEqual({ mode: "duration", seconds: 595 });
    });

    test("one the TV has neither blinks nor goes again", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      const modes: string[] = [];
      await set(session, 600);
      session.subscribe(() => modes.push(shown(session)));
      await back(["duration", 598]);
      expect(timers()).toHaveLength(1);
      expect(new Set(modes)).toEqual(new Set(["duration"]));
      expect(session.getSnapshot().sleepTimer.remainingMs).toBe(598_000);
    });

    test("one another phone set meanwhile is shown, and stays", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 600);
      await back(["endOfItem"]);
      expect(shown(session)).toBe("endOfTrack");
      await back(["endOfItem"]);
      expect(shown(session)).toBe("endOfTrack");
      expect(timers()).toHaveLength(1);
    });

    test("the end of the track goes again", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await session.setSleepTimer("endOfTrack");
      await back();
      expect(timers()).toEqual([{ mode: "endOfItem" }, { mode: "endOfItem" }]);
      expect(shown(session)).toBe("endOfTrack");
    });

    test("the end of the chapter goes again while it is ahead", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await session.setStopAt(95);
      await back();
      expect(timers()).toEqual([
        { mode: "position", positionSeconds: 95 },
        { mode: "position", positionSeconds: 95 },
      ]);
      expect(shown(session)).toBe("stopAt");
    });

    test("the end of a chapter already over is no longer shown", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await session.setStopAt(95);
      await back(undefined, ["a", "ps-1", "playing", 96]);
      expect(timers()).toHaveLength(1);
      expect(shown(session)).toBe("off");
    });

    test("the end of a chapter of the track before is no longer shown", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await session.setStopAt(95);
      await back(undefined, ["b", "ps-2", "playing", 1]);
      expect(timers()).toHaveLength(1);
      expect(shown(session)).toBe("off");
    });

    test("the end of a track already over does not stop the next one", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await session.setSleepTimer("endOfTrack");
      await back(undefined, ["b", "ps-2", "playing", 1]);
      expect(timers()).toEqual([{ mode: "endOfItem" }]);
      expect(shown(session)).toBe("off");
    });

    // As on the phone, where Next keeps "end of track" for the track it goes to.
    test("the end of the track goes again on the track a Next goes to", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await session.setSleepTimer("endOfTrack");
      await session.next();
      await back(undefined, ["b", "ps-2", "playing", 1]);
      expect(timers()).toEqual([{ mode: "endOfItem" }, { mode: "endOfItem" }]);
      expect(shown(session)).toBe("endOfTrack");
    });

    // Sent as a new queue, not as a Next.
    test("the end of the track goes again on a track tapped further on", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await session.setSleepTimer("endOfTrack");
      await session.jumpToIndex(2);
      await back(undefined, ["c", "ps-2", "playing", 1]);
      expect(timers()).toEqual([{ mode: "endOfItem" }, { mode: "endOfItem" }]);
      expect(shown(session)).toBe("endOfTrack");
    });

    test("the end of the track goes again after a Next with repeat one", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      session.setRepeat("one");
      await flush();
      await session.setSleepTimer("endOfTrack");
      await session.next();
      await back(undefined, ["b", "ps-2", "playing", 1]);
      // Kept in storage, for every session after this one.
      session.setRepeat("off");
      expect(timers()).toEqual([{ mode: "endOfItem" }, { mode: "endOfItem" }]);
      expect(shown(session)).toBe("endOfTrack");
    });

    // Nothing goes to the TV for that Next: it is on its way there already.
    test("the end of the track goes again on the track a Next goes to while the TV goes on to it", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await session.setSleepTimer("endOfTrack");
      await receiverStatus("a", "ps-1", "idle", 0, "finished");
      await session.next();
      await back(undefined, ["b", "ps-2", "playing", 1]);
      expect(timers()).toEqual([{ mode: "endOfItem" }, { mode: "endOfItem" }]);
      expect(shown(session)).toBe("endOfTrack");
    });

    test("that Next keeps it for its own track only", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await session.setSleepTimer("endOfTrack");
      await receiverStatus("a", "ps-1", "idle", 0, "finished");
      await session.next();
      await receiverStatus("b", "ps-2", "playing", 1);
      await receiverStatus("b", "ps-2", "idle", 0, "finished");
      await back(undefined, ["c", "ps-3", "playing", 1]);
      expect(timers()).toEqual([{ mode: "endOfItem" }]);
      expect(shown(session)).toBe("off");
    });

    test("the end of the track goes again on a track tapped while the TV went on", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await session.setSleepTimer("endOfTrack");
      await receiverStatus("a", "ps-1", "idle", 0, "finished");
      await session.jumpToIndex(2);
      await receiverStatus("b", "ps-2", "playing", 0);
      await flush();
      await back(undefined, ["c", "ps-3", "playing", 1]);
      expect(timers()).toEqual([{ mode: "endOfItem" }, { mode: "endOfItem" }]);
      expect(shown(session)).toBe("endOfTrack");
    });

    test("one that ended with the TV does not stop what is played next", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 5);
      await receiverStatus("a", "ps-1", "idle", 0, "cancelled");
      await session.play();
      await flush();
      await back(undefined, ["a", "ps-2", "playing", 1]);
      expect(timers()).toHaveLength(1);
      expect(shown(session)).toBe("off");
    });

    test("one that waited for our queue goes again too", async () => {
      const session = createAudioSession({
        output: makeOutput(),
        send: async () => {},
      });
      session.configure({ api: apiA, userId: "user-a" });
      await session.playEntries("music", [track("a"), track("b")], {
        index: 0,
      });
      await flush();
      announce({ sleepTimer: {} });
      await set(session, 600);
      expect(timers()).toEqual([]);
      await receiverStatus("a", "ps-1", "playing", 0);
      await back(undefined, ["a", "ps-1", "playing", 2]);
      expect(timers()).toEqual([
        { mode: "duration", seconds: 600 },
        { mode: "duration", seconds: 598 },
      ]);
    });

    test("only the account that set it asks and sends it again", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 600);
      const sent = allSent().length;
      castAccount = { api: apiB, userId: "user-b" };
      await back();
      expect(allSent()).toHaveLength(sent);
    });

    test("another account signed in before the TV answered sends nothing", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 600);
      await receiverStatus("a", "ps-1", "playing", 40);
      castAccount = { api: apiB, userId: "user-b" };
      announce({ sleepTimer: {} });
      announce({ sleepTimer: {} });
      await flush();
      expect(timers()).toHaveLength(1);
      expect(shown(session)).toBe("duration");
    });

    test("a burst of statuses asks the TV once", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 600);
      const before = questions();
      await receiverStatus("a", "ps-1", "playing", 40);
      const once = questions();
      await receiverStatus("a", "ps-1", "playing", 40);
      await receiverStatus("a", "ps-1", "playing", 40);
      expect(once).toBeGreaterThan(before);
      expect(questions()).toBe(once);
    });

    test("one sent again that the SDK refuses is no longer shown", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 600);
      castNative().sendMessage.mockClear();
      await receiverStatus("a", "ps-1", "playing", 40);
      castNative().sendMessage.mockRejectedValueOnce(new Error("not sent"));
      announce({ sleepTimer: {} });
      announce({ sleepTimer: {} });
      await flush();
      announce({ sleepTimer: {} });
      await flush();
      expect(shown(session)).toBe("off");
      expect(timers()).toHaveLength(1);
    });

    test("what the TV says unasked is no answer", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 600);
      announce({ sleepTimer: {} });
      announce({ sleepTimer: {} });
      await flush();
      expect(timers()).toHaveLength(1);
    });

    test("one turned off is not asked about once the TV answered", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 600);
      await timerOnTv("duration", 600);
      await session.setSleepTimer(null);
      await back();
      const sent = allSent().length;
      await back();
      expect(allSent()).toHaveLength(sent);
    });

    test("the TV stopped before it answered: it gets no timer", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 600);
      await receiverStatus("a", "ps-1", "playing", 40);
      await receiverStatus("a", "ps-1", "idle", 0, "cancelled");
      announce({ sleepTimer: {} });
      announce({ sleepTimer: {} });
      await flush();
      expect(timers()).toHaveLength(1);
      expect(shown(session)).toBe("off");
    });

    test("one that ended with the TV does not stop another phone's Next", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 5);
      await receiverStatus("a", "ps-1", "idle", 0, "cancelled");
      await back(undefined, ["b", "ps-2", "playing", 1]);
      expect(timers()).toHaveLength(1);
      expect(shown(session)).toBe("off");
    });

    test("the end of the chapter goes again on a track the TV loaded again", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await session.setStopAt(95);
      await back(undefined, ["a", "ps-2", "playing", 40]);
      expect(timers()).toHaveLength(2);
    });

    test("another set while a queue loads replaces the lost one", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 600);
      await receiverStatus("a", "ps-1", "playing", 40);
      await session.jumpToIndex(2);
      await set(session, 1_200);
      announce({ sleepTimer: {} });
      announce({ sleepTimer: {} });
      await flush();
      await receiverStatus("c", "ps-2", "playing", 0);
      expect(timers()).toEqual([
        { mode: "duration", seconds: 600 },
        { mode: "duration", seconds: 1_200 },
      ]);
    });

    test("one lost, then another the SDK refused: the first is still asked about", async () => {
      const session = await musicOnTv({ sleepTimer: {} });
      await set(session, 600);
      castNative().sendMessage.mockRejectedValueOnce(new Error("not sent"));
      await set(session, 1_200);
      await back();
      expect(timers().at(-1)).toEqual({ mode: "duration", seconds: 598 });
    });
  });

  test("an edit of the queue the TV never got goes again on the TV's answer", async () => {
    const session = await musicOnTv({ queueEdit: {} });
    await publish(5, 0, ["a", "b", "c"]);
    session.removeAt(1);
    await flush();
    expect(commands("QueueRemove")).toHaveLength(1);
    const asked = commands("GetQueue").length;
    // The network is back: the TV's status, then the queue it holds.
    await receiverStatus("a", "ps-1", "playing", 40);
    expect(commands("GetQueue")).toHaveLength(asked + 1);
    await publish(5, 0, ["a", "b", "c"]);
    expect(commands("QueueRemove").map((sent) => sent.options)).toEqual([
      { index: 1, id: "b", baseVersion: 5 },
      { index: 1, id: "b", baseVersion: 5 },
    ]);
    await publish(6, 0, ["a", "c"]);
    expect(titles(session)).toEqual(["a", "c"]);
  });

  test("an edit the TV refused is not sent again: its queue is shown", async () => {
    const session = await musicOnTv({ queueEdit: {} });
    await publish(5, 0, ["a", "b", "c"]);
    session.removeAt(1);
    await flush();
    await receiverStatus("a", "ps-1", "playing", 40);
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      data: { version: 5, reason: "range" },
      type: "queueRejected",
    });
    await publish(5, 0, ["a", "b", "c"]);
    expect(commands("QueueRemove")).toHaveLength(1);
    expect(titles(session)).toEqual(["a", "b", "c"]);
  });

  test("another edit after a lost one asks the TV for its queue, and both go", async () => {
    const session = await musicOnTv({ queueEdit: {} });
    await publish(5, 0, ["a", "b", "c"]);
    session.append([track("n")]);
    await flush();
    expect(commands("PlayLast")).toHaveLength(1);
    const asked = commands("GetQueue").length;
    session.removeAt(1);
    await flush();
    expect(commands("GetQueue")).toHaveLength(asked + 1);
    await publish(5, 0, ["a", "b", "c"]);
    expect(commands("QueueRemove")).toHaveLength(1);
    await publish(6, 0, ["a", "c"]);
    expect(commands("PlayLast")).toHaveLength(2);
    await publish(7, 0, ["a", "c", "n"]);
    expect(titles(session)).toEqual(["a", "c", "n"]);
  });

  test("a lost edit goes again on the track the TV went on to", async () => {
    const session = await musicOnTv({ queueEdit: {} });
    await publish(5, 0, ["a", "b", "c"]);
    session.removeAt(2);
    await flush();
    await publish(5, 1, ["a", "b", "c"]);
    await receiverStatus("b", "ps-2");
    await publish(5, 1, ["a", "b", "c"]);
    expect(commands("QueueRemove")).toHaveLength(2);
    await publish(6, 1, ["a", "b"]);
    expect(titles(session)).toEqual(["a", "b"]);
    expect(session.getSnapshot().index).toBe(1);
  });

  // Seen on a TV from Android (#2751): the app stayed on the track before for as long as the TV played the next one,
  // Pause did nothing, and that track's end had the app send the TV back to its start.
  describe("the TV on its next track since a network cut", () => {
    beforeEach(() => stubReactNative({ OS: "android" }));
    afterEach(() => stubReactNative());

    /** The network is back, the TV on `itemId`: the status is asked for again as the reporter does on a resume. */
    const back = async (itemId: string, playSessionId: string) => {
      mockCast.missedMediaStatus = {
        ...mockCast.mediaStatus!,
        streamPosition: 9,
        mediaInfo: {
          contentId: null,
          customData: { itemId, playSessionId },
          metadata: null,
        },
      };
      emitCastSessionEvent(mockCast, "suspended");
      emitCastSessionEvent(mockCast, "resumed");
      await castClientFor(currentCastSession()!).requestMediaStatus(
        RECEIVER_STATUS_TIMEOUT_MS,
      );
      await flush();
    };

    test("the app shows that track where it is, and Pause and Next act on it", async () => {
      const session = await musicOnTv();
      await back("b", "ps-2");

      const { index, state } = session.getSnapshot();
      expect([index, state]).toEqual([1, "playing"]);
      expect(session.getPosition()).toBeCloseTo(9, 0);
      expect(sentCommands()).toEqual([]);
      await session.pause();
      expect(castNative().pause).toHaveBeenCalledTimes(1);
      await session.next();
      await flush();
      expect(sentCommands().map((sent) => sent.command)).toEqual(["NextTrack"]);
      expect(loads).toHaveLength(1);
    });

    test("the end of that track goes on to the one after, with nothing sent", async () => {
      const session = await musicOnTv();
      await back("b", "ps-2");
      await receiverStatus("c", "ps-3", "playing", 1);

      expect(session.getSnapshot().index).toBe(2);
      expect(sentCommands()).toEqual([]);
    });

    test("a queue another phone started meanwhile is left to it", async () => {
      const session = await musicOnTv();
      await back("x", "ps-x");

      expect(session.getSnapshot().state).not.toBe("playing");
      expect(sentCommands()).toEqual([]);
      expect(castNative().pause).not.toHaveBeenCalled();
      expect(castNative().stop).not.toHaveBeenCalled();
      expect(loads).toHaveLength(1);
    });

    test("an edit lost in the cut goes again", async () => {
      const session = await musicOnTv({ queueEdit: {} });
      await publish(5, 0, ["a", "b", "c"]);
      session.removeAt(2);
      await flush();
      jest.useFakeTimers({ now: Date.now() + RECEIVER_STATUS_TIMEOUT_MS });
      await back("b", "ps-2");
      await publish(5, 1, ["a", "b", "c"]);

      expect(commands("QueueRemove")).toHaveLength(2);
      expect(session.getSnapshot().index).toBe(1);
    });

    test("a timer lost in the cut goes again", async () => {
      jest.useFakeTimers();
      const session = await musicOnTv({ sleepTimer: {} });
      await session.setSleepTimer({ durationMs: 600_000, fadeMs: 0 });
      jest.advanceTimersByTime(10_000);
      await back("b", "ps-2");
      // The TV's two answers, with no timer.
      for (let answer = 0; answer < 2; answer++) announce({ sleepTimer: {} });
      await flush();

      expect(
        commands("SetSleepTimer").map((sent) => sent.options.seconds),
      ).toEqual([600, 590]);
    });
  });

  test("a queue published before the edit reached the TV leaves the edit alone", async () => {
    const session = await musicOnTv({ queueEdit: {} });
    await publish(5, 0, ["a", "b", "c"]);
    session.removeAt(1);
    await flush();
    await publish(5, 0, ["a", "b", "c"]);
    await publish(6, 0, ["a", "c"]);
    expect(commands("QueueRemove")).toHaveLength(1);
    expect(titles(session)).toEqual(["a", "c"]);
  });

  test("an edit sent again is not taken for lost by a queue asked for before it", async () => {
    const session = await musicOnTv({ queueEdit: {} });
    await publish(5, 0, ["a", "b", "c"]);
    session.removeAt(1);
    await flush();
    const asked = commands("GetQueue").length;
    await receiverStatus("a", "ps-1", "playing", 40);
    await receiverStatus("a", "ps-1", "playing", 40);
    expect(commands("GetQueue")).toHaveLength(asked + 1);
    await publish(5, 0, ["a", "b", "c"]);
    await receiverStatus("a", "ps-1", "playing", 40);
    // Another phone asked too: the TV answers every sender.
    await publish(5, 0, ["a", "b", "c"]);
    expect(commands("QueueRemove")).toHaveLength(2);
    expect(titles(session)).toEqual(["a", "c"]);
  });

  test("another account signed in since sends the TV no question with its token", async () => {
    const session = await musicOnTv({ queueEdit: {}, sleepTimer: {} });
    await publish(5, 0, ["a", "b", "c"]);
    session.removeAt(1);
    await session.setSleepTimer({ durationMs: 600_000, fadeMs: 0 });
    await session.setSleepTimer(null);
    await flush();
    castAccount = { api: apiB, userId: "user-b" };
    await receiverStatus("a", "ps-1", "playing", 40);
    expect(allSent().filter((sent) => sent.accessToken === "token-b")).toEqual(
      [],
    );
  });

  test("the TV's queue is not asked for by the account signed in while the channel opens", async () => {
    const session = await musicOnTv({ queueEdit: {} });
    await publish(5, 0, ["a", "b", "c"]);
    session.removeAt(1);
    await flush();
    for (const double of doubles) emitCastSessionEvent(double, "suspended");
    let opened = () => {};
    mockCast.holdAdd = new Promise<void>((resolve) => {
      opened = resolve;
    });
    await receiverStatus("a", "ps-1", "playing", 40);
    const before = allSent().length;
    castAccount = { api: apiB, userId: "user-b" };
    mockCast.holdAdd = null;
    opened();
    await flush();
    expect(allSent()).toHaveLength(before);
  });

  test("the TV's queue asked for in vain is asked for again", async () => {
    jest.useFakeTimers();
    const session = await musicOnTv({ queueEdit: {} });
    session.removeAt(1);
    await flush();
    const asked = commands("GetQueue").length;
    expect(asked).toBeGreaterThan(0);
    jest.advanceTimersByTime(RECEIVER_STATUS_TIMEOUT_MS);
    await receiverStatus("a", "ps-1", "playing", 40);
    expect(commands("GetQueue")).toHaveLength(asked + 1);
    await publish(5, 0, ["a", "b", "c"]);
    expect(commands("QueueRemove")).toHaveLength(1);
  });
});

// Seen on a TV (#2751): the receiver names a load it was sent only once it
// takes it, after the user picked something else. The real sender runs here:
// it holds the second queue back until the TV took the first one.
describe("a queue sent while the TV still loads the one before", () => {
  const ALBUM = ["a", "b", "c", "d"];
  const onTv = () => {
    const output = createCastOutput({ session: () => castAccount });
    made.push(output);
    const events = recordEvents(output);
    const session = createAudioSession({ output, send: async () => {} });
    session.configure({ api: apiA, userId: "user-a" });
    const pick = async (
      list: string[],
      index: number,
      kind: "music" | "book" = "music",
      rate?: number,
    ) => {
      void session.playEntries(
        kind,
        list.map((id) => track(id)),
        { index, rate },
      );
      await flush();
    };
    const playing = () => {
      const { entries: held, index, state } = session.getSnapshot();
      return [held[index]?.item.Id, state];
    };
    return { output, events, session, pick, playing };
  };
  /** The item each PlayNow asked the TV to start with. */
  const asked = () =>
    sentCommands()
      .filter((sent) => sent.command === "PlayNow")
      .map(({ options }) => {
        const { items, startIndex } = options as {
          items: { Id: string }[];
          startIndex?: number;
        };
        return items[startIndex ?? 0].Id;
      });
  /** The states of a load the next one replaces, as the TV sent them at 17:43:49. */
  const replacedLoad = async (itemId: string, playSessionId: string) => {
    await receiverStatus(itemId, playSessionId, "loading");
    await receiverStatus(itemId, playSessionId, "buffering");
    await receiverStatus(itemId, playSessionId, "playing");
    await receiverStatus(itemId, playSessionId, "idle", 0, "cancelled");
  };
  const taken = async (itemId: string, playSessionId: string) => {
    await receiverStatus(itemId, playSessionId, "loading", 0, "cancelled");
    await receiverStatus(itemId, playSessionId, "buffering", 0, "cancelled");
    await receiverStatus(itemId, playSessionId, "playing", 0, "cancelled");
  };

  beforeEach(() => {
    jest.useFakeTimers();
  });
  // A load left waiting would keep the shared status listener on this double.
  afterEach(async () => {
    jest.advanceTimersByTime(RECEIVER_LOAD_TIMEOUT_MS);
    await flush();
  });

  // A TV unplugged as it loads (27/12): the load is given up while the SDK still tries to reach it. A Change goes on
  // from what was asked of it (outputSwitch).
  test.each([
    ["reconnecting, says it was to play", true, true],
    ["connected, waits for a play", false, false],
  ])("a load given up with the TV %s", async (_name, reconnecting, playing) => {
    const { events, pick } = onTv();
    await pick(ALBUM, 0);
    emitRemoteTarget(mockCast, { ...mockCast.remoteTarget, reconnecting });
    await jest.advanceTimersByTimeAsync(RECEIVER_LOAD_TIMEOUT_MS);
    await flush();
    expect(events.filter((event) => event.type === "lost")).toEqual([
      expect.objectContaining({ playing }),
    ]);
  });

  test("two tracks of an album tapped in turn: the second one plays, not the third", async () => {
    const { pick, playing } = onTv();
    await pick(ALBUM, 0);
    await pick(ALBUM, 1);
    await replacedLoad("a", "ps-1");
    expect(playing()).toEqual(["b", "loading"]);
    await taken("b", "ps-2");
    expect(playing()).toEqual(["b", "playing"]);
    expect(asked()).toEqual(["a", "b"]);
  });

  test("the same with a Stop between the two, the TV without media for a moment", async () => {
    const { session, pick, playing } = onTv();
    await pick(ALBUM, 0);
    await session.stop();
    await pick(ALBUM, 1);
    await receiverStatus("a", "ps-1", "loading");
    await receiverStatus("a", "ps-1", "playing");
    await rawStatus(null);
    await rawStatus({ playerState: "idle", idleReason: "cancelled" });
    await taken("b", "ps-2");
    expect(playing()).toEqual(["b", "playing"]);
    expect(asked()).toEqual(["a", "b"]);
    expect(castNative().stop).not.toHaveBeenCalled();
  });

  test.each([
    ["a track of another album", ["x", "y"], "music", ALBUM, "music"],
    ["a book, then a track", ["p1", "p2"], "book", ALBUM, "music"],
    ["a track, then a book", ALBUM, "music", ["p1", "p2"], "book"],
    ["a book, then another", ["q1", "q2"], "book", ["p1", "p2"], "book"],
  ] as const)(
    "%s: the app keeps the TV",
    async (_name, first, firstKind, second, secondKind) => {
      const { events, pick, playing } = onTv();
      await pick([...first], 0, firstKind);
      await pick([...second], 0, secondKind);
      await replacedLoad(first[0], "ps-1");
      await taken(second[0], "ps-2");
      expect(events.filter((event) => event.type === "lost")).toEqual([]);
      expect(playing()).toEqual([second[0], "playing"]);
      expect(asked()).toEqual([first[0], second[0]]);
    },
  );

  test("Next, then a jump, pressed while the first track loads", async () => {
    const { session, pick, playing } = onTv();
    await pick(ALBUM, 0);
    void session.next();
    await flush();
    void session.jumpToIndex(3);
    await flush();
    await replacedLoad("a", "ps-1");
    await taken("d", "ps-2");
    expect(playing()).toEqual(["d", "playing"]);
    // The one in between never went out: the TV had not taken the first yet.
    expect(asked()).toEqual(["a", "d"]);
  });

  test("a first load the TV names only after the second went out", async () => {
    const { pick, playing } = onTv();
    await pick(ALBUM, 0);
    await pick(ALBUM, 1);
    // A slow server: past its wait, the second goes without a word on the first.
    jest.advanceTimersByTime(RECEIVER_EARLIER_PLAY_WAIT_MS);
    await flush();
    expect(asked()).toEqual(["a", "b"]);
    await replacedLoad("a", "ps-1");
    await taken("b", "ps-2");
    expect(playing()).toEqual(["b", "playing"]);
    expect(asked()).toEqual(["a", "b"]);
  });

  test("the TV going on to its next track as another one is picked", async () => {
    const { session, pick, playing } = onTv();
    await pick(ALBUM, 0);
    await taken("a", "ps-1");
    void session.jumpToIndex(3);
    await flush();
    await taken("b", "ps-2");
    await taken("d", "ps-3");
    expect(playing()).toEqual(["d", "playing"]);
    expect(asked()).toEqual(["a", "d"]);
  });

  test("the same book tapped twice keeps its speed", async () => {
    const asking = requestReceiverCapabilities({ api: apiA, userId: "user-a" });
    await flush();
    receiveOnChannel(mockCast, lastCastChannel(mockCast), {
      data: {
        features: { playbackRate: { max: 2, min: 0.5 } },
        protocol: 1,
        version: "1a2b3c4",
      },
      type: "capabilities",
    });
    await asking;
    const { session, pick, playing } = onTv();
    await pick(["p1", "p2"], 0, "book", 1.5);
    await pick(["p1", "p2"], 0, "book", 1.5);
    await replacedLoad("p1", "ps-1");
    expect(playing()).toEqual(["p1", "loading"]);
    // At 1 as it starts, the TV asked after the speed went answers with it.
    mockCast.freshMediaStatus = {
      playerState: "playing",
      currentItemId: 1,
      streamPosition: 0,
      playbackRate: 1.5,
      volume: 1,
      isMuted: false,
      mediaInfo: { customData: { itemId: "p1", playSessionId: "ps-2" } },
      customData: null,
    } as never;
    await taken("p1", "ps-2");
    expect(playing()).toEqual(["p1", "playing"]);
    expect(session.getSnapshot().rate).toBe(1.5);
    // The TV starts each queue at 1: the speed goes after the last one.
    const sent = sentCommands().map((command) => command.command);
    expect(sent.lastIndexOf("SetPlaybackRate")).toBeGreaterThan(
      sent.lastIndexOf("PlayNow"),
    );
  });

  test("a track that fails on the TV, which goes on to the next: the app follows", async () => {
    const { pick, playing } = onTv();
    await pick(ALBUM, 0);
    await pick(ALBUM, 1);
    await replacedLoad("a", "ps-1");
    await receiverStatus("b", "ps-2", "loading");
    await receiverStatus("b", "ps-2", "idle", 0, "finished");
    await taken("c", "ps-3");
    expect(playing()).toEqual(["c", "playing"]);
    expect(asked()).toEqual(["a", "b"]);
  });

  test.each([
    ["before our load is on the TV", false],
    ["while the TV has not taken the load before", true],
  ])("another phone that takes the TV %s gets it", async (_name, twoLoads) => {
    const { events, pick, playing } = onTv();
    await pick(ALBUM, 0);
    if (twoLoads) await pick(ALBUM, 1);
    await receiverStatus("film", "ps-film", "loading");
    expect(events.filter((event) => event.type === "lost")).toHaveLength(1);
    expect(playing()).toEqual([twoLoads ? "b" : "a", "idle"]);
    jest.advanceTimersByTime(RECEIVER_EARLIER_PLAY_WAIT_MS);
    await flush();
    expect(asked()).toEqual(["a"]);
  });

  test("another phone that plays a track of a queue long gone gets the TV", async () => {
    const { events, pick } = onTv();
    await pick(ALBUM, 0);
    await taken("a", "ps-1");
    await pick(["x", "y"], 0);
    await taken("x", "ps-2");
    await pick(["z"], 0);
    await receiverStatus("b", "ps-other", "loading");
    expect(events.filter((event) => event.type === "lost")).toHaveLength(1);
  });

  test("another phone that plays a track of the queue just replaced gets the TV", async () => {
    const { events, pick } = onTv();
    await pick(ALBUM, 0);
    await taken("a", "ps-1");
    await pick(["z"], 0);
    // The TV itself would go on to "b".
    await receiverStatus("d", "ps-other", "loading");
    expect(events.filter((event) => event.type === "lost")).toHaveLength(1);
  });

  test("another phone that plays the next track of a queue stopped on the TV gets the TV", async () => {
    const { events, pick } = onTv();
    await pick(ALBUM, 0);
    await taken("a", "ps-1");
    await receiverStatus("a", "ps-1", "idle", 0, "cancelled");
    await pick(["z"], 0);
    await receiverStatus("b", "ps-other", "loading");
    expect(events.filter((event) => event.type === "lost")).toHaveLength(1);
  });

  test("another phone that plays the next track of a queue left on another TV gets the TV", async () => {
    const { events, pick } = onTv();
    await pick(ALBUM, 0);
    await taken("a", "ps-1");
    const target = mockCast.remoteTarget;
    emitRemoteTarget(mockCast, { ...target, state: "none" });
    await flush();
    sessions += 1;
    setCastSession(mockCast, `session-${sessions}`);
    mockCast.mediaStatus = null;
    emitRemoteTarget(mockCast, target);
    await pick(["z"], 0);
    await receiverStatus("b", "ps-other", "loading");
    expect(events.filter((event) => event.type === "lost")).toHaveLength(2);
  });

  test("a film that takes the turn of a track not sent yet gives the queue back", async () => {
    const { events, session, pick, playing } = onTv();
    await pick(ALBUM, 0);
    await pick(ALBUM, 1);
    void takeReceiverTurn(`session-${sessions}`);
    await flush();
    // The film may never start: the TV plays the first track on.
    await receiverStatus("a", "ps-1", "playing");
    expect(playing()).toEqual(["b", "idle"]);
    expect(events.filter((event) => event.type === "lost")).toHaveLength(1);
    void session.play();
    await flush();
    expect(asked()).toEqual(["a", "b"]);
  });

  test("the TV lost before a second track went out: the queue goes on on the phone", async () => {
    const { events, pick } = onTv();
    await pick(ALBUM, 0);
    await pick(ALBUM, 1);
    setCastSession(mockCast, null);
    // Android names no session as one ends.
    for (const double of doubles) {
      emitCastEvent(double, "onSessionEvent", {
        event: "ended",
        sessionId: null,
        error: null,
      });
    }
    await flush();
    emitRemoteTarget(mockCast, { ...mockCast.remoteTarget, state: "none" });
    await flush();
    expect(events.filter((event) => event.type === "lost")).toEqual([
      expect.objectContaining({ playing: true }),
    ]);
  });

  test("Previous, then a jump before the TV went back", async () => {
    const { session, pick, playing } = onTv();
    await pick(ALBUM, 2);
    await taken("c", "ps-1");
    void session.previous();
    await flush();
    void session.jumpToIndex(3);
    await flush();
    await taken("b", "ps-2");
    await taken("d", "ps-3");
    expect(playing()).toEqual(["d", "playing"]);
  });

  test("a track on repeat that starts again as another one is picked", async () => {
    const { session, pick, playing } = onTv();
    await pick(ALBUM, 0);
    await taken("a", "ps-1");
    session.setRepeat("one");
    await flush();
    void session.jumpToIndex(3);
    await flush();
    await taken("a", "ps-2");
    expect(playing()).toEqual(["d", "loading"]);
    await taken("d", "ps-3");
    expect(playing()).toEqual(["d", "playing"]);
    // Sent once: the replay is no move of the queue just sent.
    expect(asked()).toEqual(["a", "d"]);
    // Kept in storage, for every session after this one.
    session.setRepeat("off");
  });

  test("an idle status without its media, as on iOS, is not about the second track", async () => {
    const { pick, playing } = onTv();
    await pick(ALBUM, 0);
    await pick(ALBUM, 1);
    await receiverStatus("a", "ps-1", "loading");
    await rawStatus({ playerState: "idle", idleReason: "cancelled" });
    expect(playing()).toEqual(["b", "loading"]);
    await taken("b", "ps-2");
    await rawStatus({ playerState: "idle", idleReason: "finished" });
    await taken("c", "ps-3");
    expect(playing()).toEqual(["c", "playing"]);
    expect(asked()).toEqual(["a", "b"]);
  });
});
