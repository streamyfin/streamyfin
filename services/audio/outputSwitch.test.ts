import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { NO_REMOTE_TARGET } from "@/modules/mpv-player/src/cast/Cast.types";
import {
  type CastDoubleState,
  castDoubleDevice,
  castDoubleTarget,
  createCastDoubleState,
  emitCastEvent,
  emitRemoteTarget,
  playOnDoubleTarget,
} from "@/test-utils/cast";
import {
  type FakeAudioOutput,
  fakeAudioOutput,
} from "@/test-utils/fakeAudioOutput";
import { clearMmkv } from "@/test-utils/mmkv";
import { settingsAtom } from "@/utils/atoms/settings";
import { holdForTarget } from "@/utils/cast/playTarget";
import { watchSwitchBack } from "@/utils/cast/switchBack";
import { store } from "@/utils/store";
import { createAudioSession } from "./AudioSession";
import { createBookContent } from "./bookContent";
import type { OutputEvent, OutputStart } from "./output";
import { watchAudioOutput } from "./outputSwitch";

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

const TICKS = 10_000_000;
const track = (id: string): BaseItemDto => ({
  Id: id,
  Name: id,
  RunTimeTicks: 200 * TICKS,
});
const tracks = (...ids: string[]) => ids.map(track);

const flush = async () => {
  for (let tick = 0; tick < 40; tick++) await Promise.resolve();
};

const otherDevice = {
  ...castDoubleDevice(),
  deviceId: "0a1b2c3d4e5f60718293a4b5c6d7e8f9",
  friendlyName: "Bedroom TV",
};

const state = (
  key: string,
  playbackState: "playing" | "paused",
  positionSeconds: number,
): OutputEvent => ({
  type: "state",
  key,
  state: playbackState,
  playWhenReady: playbackState === "playing",
  positionSeconds,
  durationSeconds: 200,
  cause: "app",
});

const startsOf = (output: FakeAudioOutput) =>
  output.argsOf("start") as OutputStart[];

let unwatch = () => {};

const setup = (rate: { min: number; max: number } | null = null) => {
  const phone = fakeAudioOutput({ id: "phone" });
  const cast = fakeAudioOutput({
    id: "cast",
    reportsItself: true,
    features: { rate, queueEdit: false, sleepTimer: false },
  });
  const playon = fakeAudioOutput({ id: "playon", reportsItself: true });
  let keyCount = 0;
  const session = createAudioSession({
    output: phone,
    send: async () => {},
    nextKey: () => `k${keyCount++}`,
  });
  session.configure({
    api: { basePath: "https://a.example" } as Api,
    userId: "user-a",
  });
  unwatch = watchAudioOutput(session, { phone, cast, playon });
  return { phone, cast, playon, session };
};

/** The session playing on the phone, at `seconds` into its first track. */
const playingOnPhone = async (seconds = 30) => {
  const context = setup();
  await context.session.playEntries("music", tracks("a", "b"), { index: 0 });
  context.phone.emit(state("k0", "playing", seconds));
  await flush();
  return context;
};

/** The session playing on the TV, which reported `seconds` into its first track. */
const playingOnTv = async (seconds = 30) => {
  const context = await playingOnPhone(5);
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  await flush();
  context.cast.emit(state("k0", "playing", seconds));
  await flush();
  return context;
};

beforeEach(() => {
  // The session restores the queue it saved: each test starts from none.
  clearMmkv();
  mockCast = createCastDoubleState();
});

afterEach(() => {
  unwatch();
  unwatch = () => {};
});

test("moves a playing queue to the TV once the target is connected", async () => {
  const { phone, cast, session } = await playingOnPhone(30);
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  await flush();
  expect(phone.callNames()).toContain("stop");
  expect(session.getSnapshot().output).toBe("cast");
  expect(startsOf(cast)).toEqual([
    expect.objectContaining({ startSeconds: 30, play: true }),
  ]);
});

test("a paused queue is not sent to the TV at the connection, and plays there from its position", async () => {
  const { phone, cast, session } = setup();
  await session.playEntries("music", tracks("a", "b"), { index: 0 });
  phone.emit(state("k0", "paused", 42));
  await flush();
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  await flush();
  expect(startsOf(cast)).toEqual([]);
  expect(session.getSnapshot().output).toBe("cast");

  await session.play();
  await flush();
  expect(startsOf(cast)).toEqual([
    expect.objectContaining({ startSeconds: 42, play: true }),
  ]);
});

test("music started while a TV is connected plays on the TV", async () => {
  const { phone, cast, session } = setup();
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  await flush();
  await session.playEntries("music", tracks("a", "b"), { index: 1 });
  await flush();
  expect(startsOf(phone)).toEqual([]);
  expect(startsOf(cast)).toEqual([
    expect.objectContaining({ startSeconds: 0, play: true }),
  ]);
});

test("losing the TV brings the queue back to the phone, paused at the position", async () => {
  const { phone, cast, session } = await playingOnTv(30);
  phone.calls.length = 0;
  emitRemoteTarget(mockCast, NO_REMOTE_TARGET);
  cast.emit({ type: "lost", key: "k1", positionSeconds: 12, playing: true });
  await flush();
  const snapshot = session.getSnapshot();
  expect(snapshot).toEqual(
    expect.objectContaining({
      output: "phone",
      index: 1,
      playWhenReady: false,
      live: false,
    }),
  );
  expect(session.getPosition()).toBe(12);
  expect(startsOf(phone)).toEqual([]);
});

test("a playing queue goes to a Play On device as to a receiver, on its own output", async () => {
  const { cast, playon, session } = await playingOnPhone(30);
  emitRemoteTarget(mockCast, playOnDoubleTarget());
  await flush();
  expect(session.getSnapshot().output).toBe("playon");
  expect(startsOf(playon)).toEqual([
    expect.objectContaining({ startSeconds: 30, play: true }),
  ]);
  expect(startsOf(cast)).toEqual([]);
});

// A Play On device connects at once: nothing tells of a connection between the two.
test.each(["before", "after"])(
  "a queue goes on from a receiver to a Play On device, the loss said %s the move is seen",
  async (order) => {
    const { cast, playon, session } = await playingOnTv(30);
    const lose = () =>
      cast.emit({
        type: "lost",
        key: "k0",
        positionSeconds: 31,
        playing: true,
      });
    if (order === "before") lose();
    emitRemoteTarget(mockCast, playOnDoubleTarget());
    if (order === "after") lose();
    await flush();
    expect(session.getSnapshot().output).toBe("playon");
    expect(startsOf(playon)).toEqual([
      expect.objectContaining({ startSeconds: 31, play: true }),
    ]);
  },
);

test("a queue that waits on a receiver waits on the Play On device chosen after it", async () => {
  const { phone, playon, session } = setup();
  await session.playEntries("music", tracks("a", "b"), { index: 0 });
  phone.emit(state("k0", "paused", 42));
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  await flush();
  emitRemoteTarget(mockCast, playOnDoubleTarget());
  await flush();
  expect(session.getSnapshot().output).toBe("playon");
  expect(startsOf(playon)).toEqual([]);
});

test("a Change to another TV carries a playing queue there", async () => {
  const { cast, session } = await playingOnTv(30);
  emitRemoteTarget(mockCast, castDoubleTarget("connecting", otherDevice));
  cast.emit({ type: "lost", key: "k0", positionSeconds: 31, playing: true });
  await flush();
  expect(session.getSnapshot().output).toBe("phone");
  cast.calls.length = 0;

  emitRemoteTarget(mockCast, castDoubleTarget("connected", otherDevice));
  await flush();
  expect(session.getSnapshot().output).toBe("cast");
  expect(startsOf(cast)).toEqual([
    expect.objectContaining({ startSeconds: 31, play: true }),
  ]);
});

// #2531: a queue moved to the TV that connects opens the music player once the TV takes it, as the press on the
// output sheet asked; one a Change carries on goes on where the user already is.
test("a queue moved to a TV that connects is shown there, one carried by a Change is not", async () => {
  const { cast } = await playingOnTv(30);
  expect(startsOf(cast)).toEqual([expect.objectContaining({ reveal: true })]);
  emitRemoteTarget(mockCast, castDoubleTarget("connecting", otherDevice));
  cast.emit({ type: "lost", key: "k0", positionSeconds: 31, playing: true });
  await flush();
  cast.calls.length = 0;

  emitRemoteTarget(mockCast, castDoubleTarget("connected", otherDevice));
  await flush();
  expect(startsOf(cast)).toEqual([
    expect.not.objectContaining({ reveal: true }),
  ]);
});

test("a TV that stays connected keeps the queue it gave back, paused where it was", async () => {
  const { phone, cast, session } = await playingOnTv(30);
  phone.calls.length = 0;
  cast.emit({ type: "lost", key: "k0", positionSeconds: 33, playing: false });
  await flush();
  expect(session.getSnapshot()).toEqual(
    expect.objectContaining({
      output: "cast",
      live: false,
      playWhenReady: false,
    }),
  );
  expect(session.getPosition()).toBe(33);
  expect(startsOf(phone)).toEqual([]);
});

test("a book the TV hands back plays on the phone, and stays there while the TV is connected", async () => {
  const { phone, cast, session } = setup();
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  await flush();
  await session.playEntries("book", tracks("chapter"), {
    index: 0,
    startSeconds: 12,
  });
  cast.emit({
    type: "lost",
    key: "k0",
    positionSeconds: 12,
    playing: true,
    handedBack: true,
  });
  await flush();
  phone.emit(state("k0", "playing", 13));
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  await flush();
  expect(session.getSnapshot().output).toBe("phone");
  expect(startsOf(phone)).toEqual([
    expect.objectContaining({ startSeconds: 12, play: true }),
  ]);
  expect(startsOf(cast)).toHaveLength(1);
});

// Review: started again from its page, the book is a new queue; the TV that handed it back keeps it handed back.
test("a book the TV handed back and started again stays on the phone", async () => {
  const { phone, cast, session } = setup();
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  await flush();
  await session.playEntries("book", tracks("p1", "p2"), { index: 0 });
  cast.emit({
    type: "lost",
    key: "k0",
    positionSeconds: 0,
    playing: true,
    handedBack: true,
  });
  await flush();
  await session.playEntries("book", tracks("p1", "p2"), { index: 1 });
  phone.emit(state("k3", "playing", 1));
  await flush();
  expect(session.getSnapshot().output).toBe("phone");
  expect(startsOf(cast)).toHaveLength(1);
});

// Task 24: a book goes to the TV as music does, and opens no music player there.
test("a book that plays moves to the TV that connects", async () => {
  const { phone, cast, session } = setup();
  await session.playEntries("book", tracks("p1", "p2"), {
    index: 1,
    startSeconds: 40,
  });
  phone.emit(state("k1", "playing", 42));
  await flush();
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  await flush();
  expect(session.getSnapshot().output).toBe("cast");
  expect(startsOf(cast)).toEqual([
    expect.objectContaining({ kind: "book", startSeconds: 42, play: true }),
  ]);
  expect(startsOf(cast)[0]).not.toHaveProperty("reveal");
});

test("losing the TV brings the book back paused", async () => {
  const { phone, cast, session } = setup();
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  await flush();
  await session.playEntries("book", tracks("p1", "p2"), { index: 0 });
  cast.emit(state("k0", "playing", 70));
  await flush();
  emitRemoteTarget(mockCast, NO_REMOTE_TARGET);
  cast.emit({ type: "lost", key: "k0", positionSeconds: 71, playing: true });
  await flush();
  expect(session.getSnapshot()).toEqual(
    expect.objectContaining({
      output: "phone",
      kind: "book",
      playWhenReady: false,
      live: false,
    }),
  );
  expect(session.getPosition()).toBe(71);
  expect(startsOf(phone)).toEqual([]);
});

test("Stop playback on the TV leaves the book on the phone, at its place and its own speed", async () => {
  store.set(settingsAtom, { audiobookPlaybackRate: 3 } as never);
  const { phone, cast, session } = setup({ min: 0.5, max: 2 });
  const content = createBookContent({
    session,
    readBook: async () => null,
    account: () => "server:user-a",
    now: () => 1_000_000,
    isOffline: () => false,
  });
  const detach = content.attach();
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  await flush();
  await content.resumeBook({
    id: "p1",
    title: "The book",
    authors: [],
    narrators: [],
    imageItemId: null,
    folderId: null,
    parts: tracks("p1", "p2"),
  });
  cast.emit(state("k0", "playing", 70));
  cast.emit({ type: "rate", rate: 2 } as OutputEvent);
  await flush();

  emitRemoteTarget(mockCast, NO_REMOTE_TARGET);
  cast.emit({ type: "lost", key: "k0", positionSeconds: 71, playing: true });
  await flush();
  expect(content.getState().book?.id).toBe("p1");
  expect(session.getSnapshot()).toMatchObject({
    output: "phone",
    kind: "book",
    playWhenReady: false,
  });
  expect(startsOf(phone)).toEqual([]);

  await content.play();
  await flush();
  expect(startsOf(phone)).toMatchObject([
    { current: { item: { Id: "p1" } }, startSeconds: 71, play: true, rate: 3 },
  ]);
  detach();
});

test("a target that goes away while the TV holds nothing gives the phone back", async () => {
  const { session } = setup();
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  await flush();
  expect(session.getSnapshot().output).toBe("cast");
  emitRemoteTarget(mockCast, NO_REMOTE_TARGET);
  await flush();
  expect(session.getSnapshot().output).toBe("phone");
});

// Without a Change, a load given up while the TV is out of reach waits for a play, as before.
test("a queue given up while its TV reconnects waits for a play once it is back", async () => {
  const { cast } = await playingOnTv(30);
  emitRemoteTarget(mockCast, {
    ...castDoubleTarget("connecting"),
    reconnecting: true,
  });
  await flush();
  cast.emit({ type: "lost", key: "k0", positionSeconds: 31, playing: true });
  await flush();
  cast.calls.length = 0;
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  await flush();
  expect(startsOf(cast)).toEqual([]);
});

test("a target reconnecting keeps the queue where it is", async () => {
  const { session } = await playingOnTv(30);
  emitRemoteTarget(mockCast, {
    ...castDoubleTarget("connecting"),
    reconnecting: true,
  });
  await flush();
  expect(session.getSnapshot().output).toBe("cast");
});

// The TV the queue was on, still there, could not take it: playing it again would only lose it again.
test("a loss that leaves the same TV connected does not start the queue again", async () => {
  const { cast, session } = await playingOnTv(30);
  cast.calls.length = 0;
  cast.emit({ type: "lost", key: "k0", positionSeconds: 33, playing: true });
  await flush();
  expect(startsOf(cast)).toEqual([]);
  expect(session.getSnapshot().live).toBe(false);
});

test("a TV taken straight over by another one carries the queue there, once", async () => {
  const { cast, session } = await playingOnTv(30);
  cast.calls.length = 0;
  emitRemoteTarget(mockCast, castDoubleTarget("connected", otherDevice));
  cast.emit({ type: "lost", key: "k0", positionSeconds: 31, playing: true });
  await flush();
  expect(session.getSnapshot().output).toBe("cast");
  expect(startsOf(cast)).toEqual([
    expect.objectContaining({ startSeconds: 31, play: true }),
  ]);
});

test("a Change that never connects leaves the next TV to wait for a play", async () => {
  const { cast, session } = await playingOnTv(30);
  emitRemoteTarget(mockCast, castDoubleTarget("connecting", otherDevice));
  cast.emit({ type: "lost", key: "k0", positionSeconds: 31, playing: true });
  await flush();
  emitRemoteTarget(mockCast, NO_REMOTE_TARGET);
  await flush();
  cast.calls.length = 0;
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  await flush();
  expect(session.getSnapshot().output).toBe("cast");
  expect(startsOf(cast)).toEqual([]);
});

// The app connects the TV left again when the next one does not answer
// (utils/cast/switchBack): the queue played there, it goes on there.
describe("a Change the next TV never takes", () => {
  const failed = {
    ...NO_REMOTE_TARGET,
    error: "timeout",
    failedTarget: castDoubleTarget("connecting", otherDevice).target,
  };
  const failedChange = async () => {
    const context = await playingOnTv(30);
    emitRemoteTarget(mockCast, castDoubleTarget("connecting", otherDevice));
    context.cast.emit({
      type: "lost",
      key: "k0",
      positionSeconds: 31,
      playing: true,
    });
    await flush();
    context.cast.calls.length = 0;
    emitRemoteTarget(mockCast, failed);
    await flush();
    return context;
  };
  let stopWatching = () => {};
  const connect = jest.fn(async () => true);
  beforeEach(() => {
    connect.mockClear();
    stopWatching = watchSwitchBack({ tell: () => {}, connect });
  });
  afterEach(() => stopWatching());

  test("goes on playing on the TV left", async () => {
    const { cast } = await failedChange();
    emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
    await flush();
    emitRemoteTarget(mockCast, castDoubleTarget("connected"));
    await flush();
    expect(startsOf(cast)).toEqual([
      expect.objectContaining({ startSeconds: 31, play: true }),
    ]);
  });

  // The next TV connected, then went before it played (its plug pulled).
  const lostNextTv = async (played: boolean) => {
    const { cast } = await playingOnTv(30);
    const lose = (positionSeconds: number) =>
      cast.emit({ type: "lost", key: "k0", positionSeconds, playing: true });
    emitRemoteTarget(mockCast, castDoubleTarget("connecting", otherDevice));
    lose(31);
    await flush();
    emitRemoteTarget(mockCast, castDoubleTarget("connected", otherDevice));
    await flush();
    if (played) {
      emitCastEvent(mockCast, "onMediaStatusChanged", {
        status: {
          playerState: "playing",
          mediaInfo: { customData: { itemId: "a", playSessionId: "ps-2" } },
        } as never,
      });
    }
    cast.calls.length = 0;
    emitRemoteTarget(mockCast, failed);
    lose(31);
    await flush();
    return cast;
  };

  test("lost while it loads the music, it gives it back to the TV left", async () => {
    const cast = await lostNextTv(false);
    expect(connect).toHaveBeenCalledTimes(1);
    emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
    await flush();
    emitRemoteTarget(mockCast, castDoubleTarget("connected"));
    await flush();
    expect(startsOf(cast)).toEqual([
      expect.objectContaining({ startSeconds: 31, play: true }),
    ]);
  });

  // The next TV unplugged as it loads (27/12): its load is given up while the SDK still tries to reach it.
  const cutNextTv = async (playing = true) => {
    const context = await playingOnTv(30);
    const { cast } = context;
    const lose = (wasPlaying: boolean) =>
      cast.emit({
        type: "lost",
        key: "k0",
        positionSeconds: 31,
        playing: wasPlaying,
      });
    emitRemoteTarget(mockCast, castDoubleTarget("connecting", otherDevice));
    lose(true);
    await flush();
    emitRemoteTarget(mockCast, castDoubleTarget("connected", otherDevice));
    await flush();
    emitRemoteTarget(mockCast, {
      ...castDoubleTarget("connecting", otherDevice),
      reconnecting: true,
    });
    await flush();
    lose(playing);
    await flush();
    cast.calls.length = 0;
    return context;
  };
  const comeBack = async () => {
    emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
    await flush();
    emitRemoteTarget(mockCast, castDoubleTarget("connected"));
    await flush();
  };

  test("cut while it loads the music, then lost, it gives it back to the TV left", async () => {
    const { cast } = await cutNextTv();
    emitRemoteTarget(mockCast, failed);
    await flush();
    expect(connect).toHaveBeenCalledTimes(1);
    await comeBack();
    expect(startsOf(cast)).toEqual([
      expect.objectContaining({ startSeconds: 31, play: true }),
    ]);
  });

  test("cut while it loads the music, then back, it plays it", async () => {
    const { cast } = await cutNextTv();
    emitRemoteTarget(mockCast, castDoubleTarget("connected", otherDevice));
    await flush();
    expect(startsOf(cast)).toEqual([
      expect.objectContaining({ startSeconds: 31, play: true }),
    ]);
    expect(connect).not.toHaveBeenCalled();
  });

  test("music paused while the next TV was cut comes back paused", async () => {
    const { cast } = await cutNextTv(false);
    emitRemoteTarget(mockCast, failed);
    await flush();
    await comeBack();
    expect(startsOf(cast)).toEqual([]);
  });

  test("music played on the phone once the load is given up stays there", async () => {
    const { phone, cast, session } = await cutNextTv();
    await session.play();
    phone.emit(state("k0", "playing", 32));
    await flush();
    emitRemoteTarget(mockCast, failed);
    await flush();
    expect(connect).not.toHaveBeenCalled();
    expect(startsOf(cast)).toEqual([]);
    expect(session.getSnapshot().output).toBe("phone");
  });

  test("lost once it played, it is a TV lost: nothing goes back", async () => {
    await lostNextTv(true);
    expect(connect).not.toHaveBeenCalled();
  });

  test("waits for a play once the way back failed too", async () => {
    const { cast } = await failedChange();
    emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
    await flush();
    emitRemoteTarget(mockCast, NO_REMOTE_TARGET);
    await flush();
    emitRemoteTarget(mockCast, castDoubleTarget("connected"));
    await flush();
    expect(startsOf(cast)).toEqual([]);
  });
});

// The iPhone says the TV left is ending before the next one connects.
test("a Change carries the queue through the end of the TV left; a stop there does not", async () => {
  const { cast } = await playingOnTv(30);
  const end = async () => {
    emitRemoteTarget(mockCast, castDoubleTarget("ending"));
    cast.emit({ type: "lost", key: "k0", positionSeconds: 31, playing: true });
    await flush();
    cast.calls.length = 0;
  };
  await end();
  emitRemoteTarget(mockCast, castDoubleTarget("connecting", otherDevice));
  await flush();
  emitRemoteTarget(mockCast, castDoubleTarget("connected", otherDevice));
  await flush();
  expect(startsOf(cast)).toEqual([
    expect.objectContaining({ startSeconds: 31, play: true }),
  ]);

  cast.emit(state("k0", "playing", 31));
  await flush();
  await end();
  emitRemoteTarget(mockCast, NO_REMOTE_TARGET);
  await flush();
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  await flush();
  expect(startsOf(cast)).toEqual([]);
});

test("a film pressed while the TV connects gets it: the music pauses on the phone", async () => {
  const { phone, cast, session } = await playingOnPhone(30);
  emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
  const release = holdForTarget();
  emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  await flush();
  phone.emit(state("k0", "paused", 30));
  await flush();
  expect(startsOf(cast)).toEqual([]);
  expect(phone.callNames()).toContain("pause");
  expect(session.getSnapshot()).toEqual(
    expect.objectContaining({ output: "phone", playWhenReady: false }),
  );

  // The film sent, music played again goes to the TV as any other.
  release();
  await session.play();
  await flush();
  expect(startsOf(cast)).toEqual([
    expect.objectContaining({ startSeconds: 30, play: true }),
  ]);
});

// CodeRabbit on #2695: the next TV started what the user had paused on the phone.
test("a queue started then paused on the phone during a Change waits for a play on the next TV", async () => {
  const { phone, cast, session } = await playingOnTv(30);
  emitRemoteTarget(mockCast, castDoubleTarget("connecting", otherDevice));
  cast.emit({ type: "lost", key: "k0", positionSeconds: 31, playing: true });
  await flush();
  await session.playEntries("music", tracks("x", "y"), { index: 0 });
  phone.emit(state("k2", "playing", 4));
  await session.pause();
  phone.emit(state("k2", "paused", 5));
  await flush();
  cast.calls.length = 0;

  emitRemoteTarget(mockCast, castDoubleTarget("connected", otherDevice));
  await flush();
  expect(session.getSnapshot().output).toBe("cast");
  expect(startsOf(cast)).toEqual([]);
});

test("a Change does not start another account's queue on the next TV", async () => {
  const { cast, session } = await playingOnTv(30);
  emitRemoteTarget(mockCast, castDoubleTarget("connecting", otherDevice));
  cast.emit({ type: "lost", key: "k0", positionSeconds: 31, playing: true });
  await flush();
  session.configure({
    api: { basePath: "https://a.example" } as Api,
    userId: "user-b",
  });
  session.append(tracks("z"));
  await flush();
  cast.calls.length = 0;

  emitRemoteTarget(mockCast, castDoubleTarget("connected", otherDevice));
  await flush();
  expect(startsOf(cast)).toEqual([]);
});
