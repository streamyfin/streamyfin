import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type { AudioEngineTrack } from "@/modules/mpv-player/src/audio/Audio.types";
import {
  type AudioDoubleState,
  createAudioDoubleState,
  emitAudioEvent,
} from "@/test-utils/audioEngine";
import type { OutputEvent, SessionEntry } from "./output";
import { createPhoneOutput, type ResolvedTrack } from "./phoneOutput";

let mockAudio: AudioDoubleState = createAudioDoubleState();
jest.mock("@/modules/mpv-player/src/audio/AudioModule", () => ({
  __esModule: true,
  // The factory runs before this file's body, so the state is read lazily.
  AudioNative: require("@/test-utils/audioEngine").audioDoubleModule(
    () => mockAudio,
  ),
}));

const entry = (key: string, id = key): SessionEntry => ({
  key,
  item: { Id: id, Name: `Track ${id}` } as BaseItemDto,
});

const resolvedFor = (target: SessionEntry): ResolvedTrack => ({
  track: {
    id: target.item.Id ?? "",
    url: `stream:${target.item.Id}`,
    title: target.item.Name ?? "",
  },
  playSessionId: `ps-${target.key}`,
  mediaSource: { Id: `source-${target.item.Id}` },
  isTranscoding: false,
});

const flush = async () => {
  for (let tick = 0; tick < 10; tick++) await Promise.resolve();
};

const setup = (
  resolve = async (target: SessionEntry) => resolvedFor(target),
) => {
  const output = createPhoneOutput({ resolve });
  const events: OutputEvent[] = [];
  const unsubscribe = output.subscribe((event) => events.push(event));
  const calls = () => mockAudio.calls.map((call) => call.name);
  const loaded = (name: "load" | "setNext") =>
    mockAudio.calls
      .filter((call) => call.name === name)
      .map((call) => call.args[0] as AudioEngineTrack | null);
  return { output, events, calls, loaded, unsubscribe };
};

beforeEach(() => {
  mockAudio = createAudioDoubleState();
});

describe("the phone output", () => {
  it("start loads the current track and arms the first upcoming one", async () => {
    const { output, calls, loaded } = setup();
    await output.start({
      current: entry("k0", "a"),
      upcoming: [entry("k1", "b"), entry("k2", "c")],
      startSeconds: 12,
      play: true,
      rate: 1.5,
    });
    await flush();

    expect(calls()).toEqual(["load", "setNext"]);
    expect(loaded("load")[0]?.url).toBe("stream:a");
    expect(mockAudio.calls[0].args[1]).toEqual({
      startSeconds: 12,
      play: true,
      rate: 1.5,
    });
    expect(loaded("setNext")[0]?.url).toBe("stream:b");
  });

  it("setUpcoming arms only the first entry, and an empty list clears the slot", async () => {
    const { output, loaded } = setup();
    await output.setUpcoming([entry("k1", "b"), entry("k2", "c")]);
    await output.setUpcoming([]);
    expect(loaded("setNext").map((track) => track?.url ?? null)).toEqual([
      "stream:b",
      null,
    ]);
  });

  it("arms only the latest upcoming list when an earlier one resolves late", async () => {
    const gates: Record<string, () => void> = {};
    const { output, loaded } = setup(
      (target) =>
        new Promise((resolve) => {
          gates[target.key] = () => resolve(resolvedFor(target));
        }),
    );
    const first = output.setUpcoming([entry("k1", "b")]);
    const second = output.setUpcoming([entry("k2", "c")]);
    gates.k2();
    gates.k1();
    await Promise.all([first, second]);
    expect(loaded("setNext").map((track) => track?.url)).toEqual(["stream:c"]);
  });

  // Left in the slot, the track removed played while the new one resolved.
  it("a track no longer next leaves the slot before the new one resolves", async () => {
    let open = () => {};
    const { output, loaded } = setup((target) =>
      target.key === "k1"
        ? Promise.resolve(resolvedFor(target))
        : new Promise((resolve) => {
            open = () => resolve(resolvedFor(target));
          }),
    );
    const slot = () => loaded("setNext").map((track) => track?.url ?? null);
    await output.setUpcoming([entry("k1", "b")]);

    const replacing = output.setUpcoming([entry("k2", "c")]);
    await flush();
    expect(slot()).toEqual(["stream:b", null]);
    open();
    await replacing;
    expect(slot()).toEqual(["stream:b", null, "stream:c"]);

    // The same entry opened again (another address) stays until it is ready.
    const again = output.setUpcoming([entry("k2", "c")]);
    await flush();
    expect(slot()).toHaveLength(3);
    open();
    await again;
    expect(slot()).toEqual(["stream:b", null, "stream:c", "stream:c"]);
  });

  it("a start is over once its track is loaded, the next one still on its way", async () => {
    const { output, calls } = setup((target) =>
      target.key === "k1"
        ? new Promise(() => {})
        : Promise.resolve(resolvedFor(target)),
    );
    await output.start({
      current: entry("k0", "a"),
      upcoming: [entry("k1", "b")],
      startSeconds: 0,
      play: true,
      rate: 1,
    });
    expect(calls()).toEqual(["load"]);
  });

  it("a resolved track is announced before it plays", async () => {
    const { output, events, calls } = setup();
    let callsAtResolved: string[] = [];
    output.subscribe((event) => {
      if (event.type === "resolved" && event.key === "k0") {
        callsAtResolved = calls();
      }
    });
    await output.start({
      current: entry("k0", "a"),
      upcoming: [],
      startSeconds: 0,
      play: true,
      rate: 1,
    });

    expect(callsAtResolved).toEqual([]);
    expect(events[0]).toEqual({
      type: "resolved",
      key: "k0",
      playSessionId: "ps-k0",
      mediaSource: { Id: "source-a" },
      isTranscoding: false,
      url: "stream:a",
    });
  });

  it("a stop asked as a track is announced keeps it off the engine", async () => {
    const { output, calls } = setup();
    let stopOn = "k0";
    output.subscribe((event) => {
      if (event.type === "resolved" && event.key === stopOn) void output.stop();
    });
    const start = () =>
      output.start({
        current: entry("k0", "a"),
        upcoming: [entry("k1", "b")],
        startSeconds: 0,
        play: true,
        rate: 1,
      });
    await start();
    expect(calls()).toEqual(["stop"]);

    stopOn = "k1";
    await start();
    expect(calls()).toEqual(["stop", "load", "stop"]);
  });

  it("a track that cannot be resolved is an error of its entry", async () => {
    const { output, events, calls } = setup(async () => {
      throw new Error("offline");
    });
    await output.start({
      current: entry("k0", "a"),
      upcoming: [],
      startSeconds: 0,
      play: true,
      rate: 1,
    });
    expect(calls()).toEqual([]);
    expect(events).toEqual([
      { type: "error", key: "k0", slot: "current", message: "offline" },
    ]);
  });

  // The same track twice is two entries; the engine gets an id per arming,
  // so the entry it reached is never in doubt.
  it("maps onAudioAdvanced track ids back to entry keys", async () => {
    const { output, events, loaded } = setup();
    await output.start({
      current: entry("k0", "a"),
      upcoming: [entry("k1", "a")],
      startSeconds: 0,
      play: true,
      rate: 1,
    });
    await flush();
    const [current] = loaded("load");
    const [next] = loaded("setNext");
    expect(current?.id).not.toBe(next?.id);

    emitAudioEvent(mockAudio, "onAudioAdvanced", {
      fromTrackId: current?.id ?? "",
      fromPositionSeconds: 180,
      toTrackId: next?.id ?? "",
    });
    emitAudioEvent(mockAudio, "onAudioProgress", {
      trackId: next?.id ?? "",
      positionSeconds: 1,
      durationSeconds: 180,
    });
    emitAudioEvent(mockAudio, "onAudioProgress", {
      trackId: "unknown",
      positionSeconds: 1,
      durationSeconds: 180,
    });

    expect(events.filter((event) => event.type !== "resolved")).toEqual([
      {
        type: "advanced",
        fromKey: "k0",
        fromPositionSeconds: 180,
        toKey: "k1",
      },
      { type: "progress", key: "k1", positionSeconds: 1, durationSeconds: 180 },
    ]);
  });

  it("passes the engine's other events on with their positions", async () => {
    const { output, events, loaded } = setup();
    await output.start({
      current: entry("k0", "a"),
      upcoming: [],
      startSeconds: 0,
      play: false,
      rate: 1,
    });
    const id = loaded("load")[0]?.id ?? "";
    emitAudioEvent(mockAudio, "onAudioState", {
      trackId: id,
      state: "paused",
      playWhenReady: false,
      positionSeconds: 4,
      durationSeconds: 180,
      cause: "remote",
    });
    emitAudioEvent(mockAudio, "onAudioSeeked", {
      trackId: id,
      positionSeconds: 30,
      cause: "app",
    });
    emitAudioEvent(mockAudio, "onAudioEnded", {
      trackId: id,
      positionSeconds: 179.9,
    });
    emitAudioEvent(mockAudio, "onAudioRemoteRequest", {
      request: "next",
      positionSeconds: 5,
    });
    emitAudioEvent(mockAudio, "onAudioSleepTimer", {
      reason: "stopAt",
      positionSeconds: 60,
    });
    emitAudioEvent(mockAudio, "onAudioError", {
      trackId: null,
      message: "loading failed",
      positionSeconds: 0,
    });

    expect(events.filter((event) => event.type !== "resolved")).toEqual([
      {
        type: "state",
        key: "k0",
        state: "paused",
        playWhenReady: false,
        positionSeconds: 4,
        durationSeconds: 180,
        cause: "remote",
      },
      { type: "seeked", key: "k0", positionSeconds: 30 },
      { type: "ended", key: "k0", positionSeconds: 179.9 },
      { type: "remoteRequest", request: "next" },
      { type: "sleepTimer", reason: "stopAt", positionSeconds: 60 },
      { type: "error", key: null, slot: "current", message: "loading failed" },
    ]);
  });

  it("listens to the engine only while someone listens to it", () => {
    const { unsubscribe } = setup();
    expect(mockAudio.listeners.onAudioAdvanced).toHaveLength(1);
    unsubscribe();
    expect(mockAudio.listeners.onAudioAdvanced).toHaveLength(0);
  });

  it("features says rate 0.5 to 3, queue edits and sleep timer", () => {
    expect(setup().output.features()).toEqual({
      rate: { min: 0.5, max: 3 },
      queueEdit: true,
      sleepTimer: true,
    });
  });

  // With repeat one the next slot holds the same entry as the current one:
  // only the slot tells the session which of the two failed.
  it("an error of the armed next track names its slot", async () => {
    const { output, events, loaded } = setup((target) =>
      target.key === "k1"
        ? Promise.reject(new Error("offline"))
        : Promise.resolve(resolvedFor(target)),
    );
    await output.start({
      current: entry("k0", "a"),
      upcoming: [entry("k0", "a")],
      startSeconds: 0,
      play: true,
      rate: 1,
    });
    await flush();
    const [next] = loaded("setNext");
    emitAudioEvent(mockAudio, "onAudioError", {
      trackId: next?.id ?? "",
      message: "the next track did not start",
      positionSeconds: 0,
    });
    await output.setUpcoming([entry("k1", "b")]);

    expect(events.filter((event) => event.type === "error")).toEqual([
      {
        type: "error",
        key: "k0",
        slot: "next",
        message: "the next track did not start",
      },
      { type: "error", key: "k1", slot: "next", message: "offline" },
    ]);
  });

  it("an upcoming list given while the current track loads is the one armed after it", async () => {
    let openCurrent = () => {};
    const { output, calls, loaded } = setup((target) =>
      target.key === "k0"
        ? new Promise((resolve) => {
            openCurrent = () => resolve(resolvedFor(target));
          })
        : Promise.resolve(resolvedFor(target)),
    );
    const starting = output.start({
      current: entry("k0", "a"),
      upcoming: [entry("k1", "b")],
      startSeconds: 0,
      play: true,
      rate: 1,
    });
    await output.setUpcoming([entry("k2", "c")]);
    openCurrent();
    await starting;
    await flush();

    expect(calls()).toEqual(["load", "setNext"]);
    expect(loaded("setNext").map((track) => track?.url)).toEqual(["stream:c"]);
  });

  // Play then Pause at once after the end: the pause lands while the track
  // resolves, before the engine has it, and the load must not undo it.
  it.each([
    { gesture: "pause", play: true, expected: false },
    { gesture: "play", play: false, expected: true },
  ] as const)(
    "a $gesture asked while the current track resolves is the one the load keeps",
    async ({ gesture, play, expected }) => {
      let openCurrent = () => {};
      const { output } = setup(
        (target) =>
          new Promise((resolve) => {
            openCurrent = () => resolve(resolvedFor(target));
          }),
      );
      const starting = output.start({
        current: entry("k0", "a"),
        upcoming: [],
        startSeconds: 0,
        play,
        rate: 1,
      });
      await output[gesture]();
      openCurrent();
      await starting;

      const load = mockAudio.calls.find((call) => call.name === "load");
      expect(load?.args[1]).toMatchObject({ play: expected });
    },
  );

  // The engine still holds the track before: a play would make it heard
  // until the load replaces it. A pause still silences it.
  it("a play asked while the current track resolves leaves the engine's previous track alone", async () => {
    let openCurrent = () => {};
    const { output, calls } = setup(
      (target) =>
        new Promise((resolve) => {
          openCurrent = () => resolve(resolvedFor(target));
        }),
    );
    const starting = output.start({
      current: entry("k0", "a"),
      upcoming: [],
      startSeconds: 0,
      play: false,
      rate: 1,
    });
    await output.pause();
    await output.play();
    openCurrent();
    await starting;

    expect(calls().slice(0, 2)).toEqual(["pause", "load"]);
    expect(calls()).not.toContain("play");
    const load = mockAudio.calls.find((call) => call.name === "load");
    expect(load?.args[1]).toMatchObject({ play: true });
  });

  const gated = () => {
    let open = () => {};
    const context = setup(
      (target) =>
        new Promise((resolve) => {
          open = () => {
            const resolved = resolvedFor(target);
            resolve({ ...resolved, track: { ...resolved.track, volume: 0.9 } });
          };
        }),
    );
    const start = (play: boolean) =>
      context.output.start({
        current: entry("k0", "a"),
        upcoming: [],
        startSeconds: 5,
        play,
        rate: 1,
      });
    return { ...context, start, open: () => open() };
  };

  // The engine still holds the track before: the seek would move that one.
  it("a seek asked while the current track resolves is where the load starts", async () => {
    const { output, calls, start, open } = gated();
    const starting = start(true);
    await output.seekTo(30);
    await output.seekTo(60);
    open();
    await starting;
    expect(calls()).toEqual(["load", "setNext"]);
    expect(mockAudio.calls[0].args[1]).toMatchObject({ startSeconds: 60 });

    await output.seekTo(90);
    expect(mockAudio.calls.at(-1)).toEqual({ name: "seekTo", args: [90] });
  });

  it("a speed picked while the current track resolves is the one the load plays at", async () => {
    const { output, start, open } = gated();
    const loadedRate = () =>
      mockAudio.calls.findLast((call) => call.name === "load")?.args[1];
    let starting = start(true);
    await output.setRate(1.5);
    open();
    await starting;
    expect(loadedRate()).toMatchObject({ rate: 1.5 });

    // The next start comes with its own.
    starting = start(true);
    open();
    await starting;
    expect(loadedRate()).toMatchObject({ rate: 1 });
  });

  // Read before the address was asked, the track's own volume is the one from before the change.
  it("a volume set while the current track resolves is the one the load plays at", async () => {
    const { output, calls, loaded, start, open } = gated();
    const loadedVolume = () => loaded("load").at(-1)?.volume;
    let starting = start(true);
    await output.setVolume(0.5);
    await output.setVolume(0.7);
    open();
    await starting;
    expect(loadedVolume()).toBe(0.7);
    // The track before, still heard, keeps its own.
    expect(calls()).toEqual(["load", "setNext"]);

    await output.setVolume(0.4);
    expect(mockAudio.calls.at(-1)).toEqual({ name: "setVolume", args: [0.4] });

    // The next start comes with its own.
    starting = start(true);
    open();
    await starting;
    expect(loadedVolume()).toBe(0.9);
  });

  it("a seek kept for a start does not move the next one", async () => {
    const { output, start, open } = gated();
    void start(true);
    await output.seekTo(60);
    const starting = start(true);
    open();
    await starting;
    const load = mockAudio.calls.find((call) => call.name === "load");
    expect(load?.args[1]).toMatchObject({ startSeconds: 5 });
  });

  /** Holds the engine's answer to a load. */
  const holdLoad = () => {
    let settle = () => {};
    const { AudioNative } = jest.requireMock(
      "@/modules/mpv-player/src/audio/AudioModule",
    ) as { AudioNative: { load: jest.Mock } };
    AudioNative.load.mockImplementationOnce((...args: unknown[]) => {
      mockAudio.calls.push({ name: "load", args });
      return new Promise<void>((resolve) => {
        settle = resolve;
      });
    });
    return () => settle();
  };

  it.each([
    { name: "a play", play: false, ask: ["play"], after: ["play"] },
    {
      name: "a pause then a play",
      play: true,
      ask: ["pause", "play"],
      after: ["pause", "play"],
    },
    {
      name: "a play then a pause",
      play: false,
      ask: ["play", "pause"],
      after: ["play", "pause"],
    },
  ] as const)(
    "$name asked while the engine takes the load is the one it keeps",
    async ({ play, ask, after }) => {
      const settle = holdLoad();
      const { output, calls, start, open } = gated();
      const starting = start(play);
      open();
      await flush();
      expect(calls()).toEqual(["load"]);
      for (const gesture of ask) await output[gesture]();
      settle();
      await starting;
      expect(calls()).toEqual(["load", ...after, "setNext"]);
    },
  );

  it("a seek asked while the engine takes the load reaches the track loaded", async () => {
    const settle = holdLoad();
    const { output, start, open } = gated();
    const starting = start(true);
    open();
    await flush();
    await output.seekTo(60);
    settle();
    await starting;
    expect(mockAudio.calls.map(({ name, args }) => [name, args[0]])).toEqual([
      ["load", expect.objectContaining({ url: "stream:a" })],
      ["seekTo", 60],
      ["setNext", null],
    ]);
  });
});
