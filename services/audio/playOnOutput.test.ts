import type { SessionInfoDto } from "@jellyfin/sdk/lib/generated-client/models";
import { PLAY_ON_QUEUE_EDIT_WAIT_MS } from "@/constants/PlayOn";
import type {
  PlayOnPlaybackRecord,
  ReceiverPlayRequest,
  RemoteLoadResult,
} from "@/modules/mpv-player/src/cast/Cast.types";
import type { PlayOnPress, PlayOnState } from "@/services/playOn/controller";
import { playOnCapabilities } from "@/services/playOn/session";
import type { OutputEvent, OutputStart, SessionEntry } from "./output";
import { createPlayOnOutput } from "./playOnOutput";

const TICKS = 10_000_000;
const TABLET = "playon:tablet";

const entry = (id: string): SessionEntry => ({
  key: `k-${id}`,
  item: { Id: id, Name: id, RunTimeTicks: 200 * TICKS },
});
const [a, b, c, d] = ["a", "b", "c", "d"].map(entry);

/** The controller's part: the device takes each load once the test says so. */
const setUp = () => {
  let listener: (state: PlayOnState | null) => void = () => {};
  let state: PlayOnState | null = null;
  let target: string | null = TABLET;
  let settle: (result: RemoteLoadResult) => void = () => {};
  const session: SessionInfoDto = { SupportedCommands: ["SetRepeatMode"] };
  const loads: ReceiverPlayRequest[] = [];
  const actions: PlayOnPress[] = [];
  const repeats: string[] = [];
  const stops: string[] = [];
  const appended: string[][] = [];
  /** The server takes its time over a press. */
  const pressed: { wait?: Promise<void> } = {};
  /** What the server does not take. */
  const refused: { repeat?: true; append?: Promise<void> } = {};
  const onNotStarted = jest.fn();
  const onRevealed = jest.fn();
  const output = createPlayOnOutput({
    controller: {
      followTarget: () => {},
      press: (action) => {
        actions.push(action);
        return pressed.wait ?? Promise.resolve();
      },
      setRepeat: async (mode) => {
        repeats.push(mode);
        return !refused.repeat;
      },
      stop: async (deviceId) => {
        stops.push(deviceId);
        return true;
      },
      load: (request) => {
        loads.push(request);
        return new Promise((resolve) => {
          settle = resolve;
        });
      },
      playLast: (ids) => {
        appended.push(ids);
        return refused.append ?? Promise.resolve();
      },
      state: () => state,
      subscribe: (next) => {
        listener = next;
        return () => {
          listener = () => {};
        };
      },
      target: () => target,
    },
    onNotStarted,
    onRevealed,
  });
  const events: OutputEvent[] = [];
  output.subscribe((event) => events.push(event));
  /** The device says what it plays. */
  const says = (
    phase: PlayOnPlaybackRecord["phase"],
    itemId: string | null,
    positionSec = 0,
  ) => {
    state = {
      session,
      played: null,
      record: {
        deviceId: TABLET,
        phase,
        reconnecting: false,
        stopRequested: false,
        itemId,
        title: itemId,
        imageUrl: null,
        playMethod: null,
        positionSec,
        durationSec: 200,
        audioIndex: -1,
        subtitleIndex: -1,
        queueItemIds: [],
        playingIndex: -1,
        volume: null,
        muted: false,
        goesOnHere: false,
        capabilities: playOnCapabilities(session),
      },
    };
    listener(state);
  };
  return {
    output,
    events,
    loads,
    actions,
    repeats,
    stops,
    appended,
    onNotStarted,
    onRevealed,
    pressed,
    refused,
    session,
    says,
    /** The device takes the load on its way and plays its item. */
    takes: async (positionSec = 0) => {
      const { items, startIndex = 0 } = loads[loads.length - 1];
      says("playing", items[startIndex].id, positionSec);
      settle({ outcome: "loaded" });
      await jest.advanceTimersByTimeAsync(0);
    },
    refuses: async (result: RemoteLoadResult) => {
      settle(result);
      await jest.advanceTimersByTimeAsync(0);
    },
    leaves: (next: string | null = null) => {
      target = next;
      state = null;
      listener(null);
    },
  };
};

const start = (more: Partial<OutputStart> = {}): OutputStart => ({
  kind: "music",
  previous: [a],
  current: b,
  upcoming: [c],
  startSeconds: 0,
  play: true,
  rate: 1,
  ...more,
});

/** The queue a, b, c playing at b on the device. */
const playingB = async (more: Partial<OutputStart> = {}) => {
  const context = setUp();
  void context.output.start(start(more));
  await context.takes();
  context.events.length = 0;
  return context;
};
const idsOf = (request: ReceiverPlayRequest) =>
  request.items.map(({ id }) => id);

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

test("sends the whole list, at the track and the position asked", async () => {
  const { output, loads, events, takes, onRevealed } = setUp();
  void output.start(start({ startSeconds: 12, reveal: true }));
  expect(loads[0]).toMatchObject({
    startIndex: 1,
    startPositionTicks: 12 * TICKS,
  });
  expect(idsOf(loads[0])).toEqual(["a", "b", "c"]);
  expect(onRevealed).not.toHaveBeenCalled();
  await takes(12);
  expect(onRevealed).toHaveBeenCalledTimes(1);
  expect(events.at(-1)).toMatchObject({
    type: "state",
    key: "k-b",
    state: "playing",
    playWhenReady: true,
    positionSeconds: 12,
  });
});

test("a device that does not start gives the queue back, and says why", async () => {
  const { output, events, refuses, onNotStarted } = setUp();
  void output.start(start({ startSeconds: 12 }));
  await refuses({ outcome: "timedOut" });
  expect(onNotStarted).toHaveBeenCalledWith({ outcome: "timedOut" });
  expect(events).toEqual([
    { type: "lost", key: "k-b", positionSeconds: 12, playing: false },
  ]);
});

test("a pause and a seek made while it loads go once it plays", async () => {
  const { output, actions, takes } = setUp();
  void output.start(start());
  await output.pause();
  await output.seekTo(40);
  expect(actions).toEqual([]);
  await takes();
  expect(actions).toEqual([
    { type: "seek", positionSec: 40 },
    { type: "pause" },
  ]);
});

test("a play pressed as it starts comes after the pause made while it loaded", async () => {
  const { output, actions, takes, pressed } = setUp();
  void output.start(start());
  await output.pause();
  await output.seekTo(40);
  pressed.wait = new Promise(() => {});
  await takes();
  void output.play();
  expect(actions).toEqual([
    { type: "seek", positionSec: 40 },
    { type: "pause" },
    { type: "play" },
  ]);
});

// The device names the track, not its place: only the start over says that the next copy plays.
describe("a track twice in a row", () => {
  const again = { ...b, key: "k-again" };
  const twice = async () => {
    const context = await playingB({ upcoming: [again, c] });
    context.says("playing", "b", 100);
    context.events.length = 0;
    const advances = () =>
      context.events.flatMap((event) =>
        event.type === "advanced" ? [event.toKey] : [],
      );
    return { ...context, advances };
  };

  test("moves on as the device starts it over from its end", async () => {
    const { says, advances } = await twice();
    for (const position of [198, 199, 1, 2]) says("playing", "b", position);
    says("playing", "c", 1);
    expect(advances()).toEqual(["k-again", "k-c"]);
  });

  test("stays where it is when someone goes back in the middle of it", async () => {
    const { says, advances } = await twice();
    says("playing", "b", 1);
    expect(advances()).toEqual([]);
  });

  test("stays where it is as the device repeats it", async () => {
    const { output, says, advances } = await twice();
    await output.setUpcoming([b, b], [a]);
    for (const position of [199, 1]) says("playing", "b", position);
    expect(advances()).toEqual([]);
  });
});

test("a pause made while it loads does not reach the device chosen since", async () => {
  const { output, takes, leaves, actions, pressed } = setUp();
  void output.start(start());
  void output.pause();
  void output.seekTo(50);
  let sent = () => {};
  pressed.wait = new Promise((resolve) => {
    sent = resolve;
  });
  await takes();
  const sentBefore = [...actions];
  leaves("playon:other");
  sent();
  await jest.advanceTimersByTimeAsync(0);
  // Both went to the first device, before the other was chosen.
  expect(sentBefore).toHaveLength(2);
  expect(actions).toEqual(sentBefore);
});

// Only the end of a long queue is there: what the device starts over with is not what comes next.
test("the device going round in a part of the queue is not followed", async () => {
  const { output, events, takes, says } = setUp();
  const album = Array.from({ length: 150 }, (_, index) => entry(`t${index}`));
  void output.start(
    start({
      previous: album.slice(0, 149),
      current: album[149],
      upcoming: album,
    }),
  );
  await takes();
  events.length = 0;
  says("playing", "t50", 1);
  const [advanced] = events;
  expect(advanced).toMatchObject({ type: "advanced", toKey: "k-t50" });
  expect(advanced).not.toHaveProperty("jumped");
});

test("follows the position, a pause, and the device moving on through the list", async () => {
  const { says, events } = await playingB();
  says("playing", "b", 5);
  says("paused", "b", 6);
  says("playing", "c", 0);
  expect(events).toMatchObject([
    { type: "progress", key: "k-b", positionSeconds: 5 },
    { type: "state", key: "k-b", state: "paused", playWhenReady: false },
    {
      type: "advanced",
      fromKey: "k-b",
      fromPositionSeconds: 6,
      toKey: "k-c",
    },
    { type: "state", key: "k-c", state: "playing" },
  ]);
});

// The session answers an advance at once: the device has to count as playing by then, not as at the end still.
describe("the device going back into a queue that ended", () => {
  const goesBack = async (upcoming: SessionEntry[]) => {
    const context = await playingB({ upcoming: [c, d] });
    context.says("playing", "d", 1);
    context.says("ended", "d", 199);
    context.output.subscribe((event) => {
      if (event.type === "advanced")
        void context.output.setUpcoming(upcoming, [a]);
    });
    context.says("playing", "b", 1);
    await jest.advanceTimersByTimeAsync(PLAY_ON_QUEUE_EDIT_WAIT_MS);
    return context;
  };

  test("is told the repeat set since", async () => {
    const { repeats } = await goesBack([b, b]);
    expect(repeats).toEqual(["RepeatOne"]);
  });

  test("gets the order set since", async () => {
    const { loads } = await goesBack([d, c]);
    expect(loads).toHaveLength(2);
    expect(idsOf(loads[1])).toEqual(["a", "b", "d", "c"]);
  });
});

// The phone asleep hears nothing for some tracks, and someone at the device can choose any of them.
test.each([
  ["several tracks on", "d"],
  ["back", "a"],
])("a device found %s is followed there", async (_name, itemId) => {
  const { says, events } = await playingB({ upcoming: [c, d] });
  says("playing", itemId, 20);
  expect(events[0]).toMatchObject({
    type: "advanced",
    toKey: `k-${itemId}`,
    jumped: true,
  });
});

test("the end of the list ends once", async () => {
  const { says, events } = await playingB();
  says("ended", "c", 199);
  says("ended", "c", 199);
  expect(events.filter(({ type }) => type === "ended")).toEqual([
    { type: "ended", key: "k-c", positionSeconds: 200 },
  ]);
});

test("a play after a stop on the device sends the list again from there", async () => {
  const { output, says, loads, actions } = await playingB();
  says("playing", "b", 30);
  says("stopped", "b", 30);
  void output.play();
  expect(actions).toEqual([]);
  expect(loads[1]).toMatchObject({ startPositionTicks: 30 * TICKS });
  expect(idsOf(loads[1])).toEqual(["a", "b", "c"]);
});

test("something else played there gives the queue back", async () => {
  const { says, events } = await playingB();
  says("playing", "b", 30);
  says("playing", "film", 0);
  expect(events.at(-1)).toEqual({
    type: "lost",
    key: "k-b",
    positionSeconds: 30,
    playing: false,
  });
});

test("another device chosen gives the queue back as it was playing", async () => {
  const { says, events, leaves, stops, output } = await playingB();
  says("playing", "b", 30);
  leaves("playon:other");
  expect(events.at(-1)).toMatchObject({ type: "lost", playing: true });
  // It no longer holds the device: a stop now would be the next one's.
  await output.stop();
  expect(stops).toEqual([]);
});

test("without a device, the queue comes back at once", async () => {
  const { output, events, leaves } = setUp();
  leaves();
  await output.start(start({ startSeconds: 3 }));
  expect(events).toEqual([
    { type: "lost", key: "k-b", positionSeconds: 3, playing: true },
  ]);
});

describe("editing the queue", () => {
  const settled = () =>
    jest.advanceTimersByTimeAsync(PLAY_ON_QUEUE_EDIT_WAIT_MS);

  test("what is added at the end goes there, and the track plays on", async () => {
    const { output, appended, loads } = await playingB();
    await output.setUpcoming([c, d], [a]);
    await settled();
    expect(appended).toEqual([["d"]]);
    expect(loads).toHaveLength(1);
  });

  test("a new order is sent once, from where the track plays", async () => {
    const { output, appended, loads, says } = await playingB({
      upcoming: [c, d],
    });
    says("playing", "b", 30);
    // Shuffle, then a track moved.
    await output.setUpcoming([d, c, a], []);
    await output.setUpcoming([d, a, c], []);
    await settled();
    expect(appended).toEqual([]);
    expect(loads).toHaveLength(2);
    expect(idsOf(loads[1])).toEqual(["b", "d", "a", "c"]);
    expect(loads[1]).toMatchObject({
      startIndex: 0,
      startPositionTicks: 30 * TICKS,
    });
  });

  // Sent at once, the queue would start playing.
  test("one made while it is paused goes with the next play", async () => {
    const { output, loads, says, actions } = await playingB({
      upcoming: [c, d],
    });
    says("paused", "b", 30);
    await output.setUpcoming([d, c], [a]);
    await settled();
    expect(loads).toHaveLength(1);
    void output.play();
    expect(actions).toEqual([]);
    expect(idsOf(loads[1])).toEqual(["a", "b", "d", "c"]);
  });

  test("a seek made after it moves the paused device, and the play goes on there", async () => {
    const { output, loads, says, actions } = await playingB({
      upcoming: [c, d],
    });
    says("paused", "b", 30);
    await output.setUpcoming([d, c], [a]);
    await output.seekTo(50);
    expect(actions).toEqual([{ type: "seek", positionSec: 50 }]);
    // Any news of the device, its volume say, tells where it is.
    says("paused", "b", 50);
    void output.play();
    expect(loads[1]).toMatchObject({ startPositionTicks: 50 * TICKS });
  });

  test.each(["paused", "stopped"] as const)(
    "one made just before it is %s waits for the next play too",
    async (phase) => {
      const { output, loads, says } = await playingB({ upcoming: [c, d] });
      await output.setUpcoming([d, c], [a]);
      says(phase, "b", 30);
      await settled();
      expect(loads).toHaveLength(1);
      void output.play();
      expect(idsOf(loads[1])).toEqual(["a", "b", "d", "c"]);
    },
  );

  /** The server does not take the next additions, once `refuse` is called. */
  const refusing = (refused: { append?: Promise<void> }) => {
    let refuse = () => {};
    refused.append = new Promise((_, reject) => {
      refuse = () => reject(new Error("503"));
    });
    return async () => {
      refused.append = undefined;
      refuse();
      await jest.advanceTimersByTimeAsync(0);
    };
  };

  test("an addition the server refused goes with the next change", async () => {
    const { output, appended, refused } = await playingB();
    const refuse = refusing(refused);
    void output.setUpcoming([c, d], [a]);
    await jest.advanceTimersByTimeAsync(0);
    await refuse();
    await output.setUpcoming([c, d], [a, b]);
    expect(appended).toEqual([["d"], ["d"]]);
  });

  // No change comes after the last track: the device ends without what it never got.
  test("one after the last track is played once the device is through", async () => {
    const { output, events, loads, refused, says, takes } = await playingB({
      upcoming: [],
    });
    const refuse = refusing(refused);
    void output.setUpcoming([c, d], [a]);
    await jest.advanceTimersByTimeAsync(0);
    await refuse();
    says("playing", "b", 199);
    events.length = 0;
    says("ended", "b", 199);
    // The session answers an advance with what comes after.
    void output.setUpcoming([d], [a, b]);
    expect(idsOf(loads[1])).toEqual(["a", "b", "c", "d"]);
    expect(loads[1]).toMatchObject({ startIndex: 2, startPositionTicks: 0 });
    expect(events).toEqual([
      expect.objectContaining({ type: "advanced", toKey: "k-c" }),
    ]);
    await takes();
    expect(events.at(-1)).toMatchObject({ type: "state", key: "k-c" });
  });

  // The device has the second one only: what it plays then is not what comes next.
  test("one refused while the next was added is not taken for there", async () => {
    const { output, appended, events, refused, says } = await playingB({
      upcoming: [],
    });
    const refuse = refusing(refused);
    void output.setUpcoming([c], [a]);
    await jest.advanceTimersByTimeAsync(0);
    refused.append = undefined;
    await output.setUpcoming([c, d], [a]);
    expect(appended).toEqual([["c"], ["d"]]);
    await refuse();
    events.length = 0;
    says("playing", "d", 1);
    expect(events[0]).toMatchObject({ type: "advanced", toKey: "k-d" });
    expect(events[0]).not.toHaveProperty("jumped");
  });

  // The rollback of what the old queue was to get.
  test("an addition the server refuses late leaves the queue sent since alone", async () => {
    const { output, appended, events, refused, says, takes } = await playingB();
    let refuse = () => {};
    refused.append = new Promise((_, reject) => {
      refuse = () => reject(new Error("503"));
    });
    void output.setUpcoming([c, d], [a]);
    await jest.advanceTimersByTimeAsync(0);
    expect(appended).toEqual([["d"]]);
    // As long as the list held and what was added to it.
    const others = ["w", "x", "y", "z"].map(entry);
    void output.start(
      start({ previous: [], current: others[0], upcoming: others.slice(1) }),
    );
    refuse();
    await jest.advanceTimersByTimeAsync(0);
    await takes();
    says("playing", "w", 5);
    expect(events.filter(({ type }) => type === "lost")).toEqual([]);
  });
});

describe("repeat", () => {
  test("goes as the device's own mode, without sending the queue again", async () => {
    const { output, repeats, loads } = await playingB();
    await output.setUpcoming([c, a, b], [a]);
    await output.setUpcoming([b, b], [a]);
    await output.setUpcoming([c], [a]);
    expect(repeats).toEqual(["RepeatAll", "RepeatOne", "RepeatNone"]);
    expect(loads).toHaveLength(1);
  });

  test("one the server did not take is asked for again with the next change", async () => {
    const { output, repeats, refused } = await playingB();
    refused.repeat = true;
    await output.setUpcoming([c, a, b], [a]);
    refused.repeat = undefined;
    await output.setUpcoming([c, a, b], [a]);
    await output.setUpcoming([c, a, b], [a]);
    expect(repeats).toEqual(["RepeatAll", "RepeatAll"]);
  });

  test("one the device kept from before is turned off", async () => {
    const { output, session, repeats, takes } = setUp();
    session.PlayState = { RepeatMode: "RepeatAll" };
    void output.start(start());
    await takes();
    expect(repeats).toEqual(["RepeatNone"]);
  });

  test("is not offered on a device that has none", async () => {
    const { output, session, events, takes, repeats } = setUp();
    session.SupportedCommands = [];
    void output.start(start({ upcoming: [c, a, b] }));
    await takes();
    expect(events).toContainEqual({ type: "features" });
    expect(output.features().repeat).toBe(false);
    expect(repeats).toEqual([]);
  });
});

test("a stop stops the device", async () => {
  const { output, stops } = await playingB();
  await output.stop();
  expect(stops).toEqual([TABLET]);
});
