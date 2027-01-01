import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  AUDIO_ENGINE_BUSY,
  AUDIO_REPORT_INTERVAL_SECONDS,
  AUDIO_SESSION_STORAGE_KEY,
} from "@/constants/Audio";
import {
  type FakeAudioOutput,
  fakeAudioOutput,
} from "@/test-utils/fakeAudioOutput";
import { clearMmkv } from "@/test-utils/mmkv";
import { settingsAtom } from "@/utils/atoms/settings";
import type { PlaybackReport } from "@/utils/audio/reportQueue";
import { storage } from "@/utils/mmkv";
import { store } from "@/utils/store";
import { enterVideoSession } from "@/utils/videoSession";
import {
  type AudioAccount,
  type AudioSession,
  type AudioSessionSnapshot,
  createAudioSession,
  isPlayingOf,
  localCopyOf,
} from "./AudioSession";

jest.mock("@/providers/AudioStorage", () => ({
  getLocalPath: (itemId: string) => `file:///cache/${itemId}`,
}));

import type { OutputEvent, OutputStart, SessionEntry } from "./output";

const apiA = { basePath: "https://a.example" } as Api;
const apiB = { basePath: "https://b.example" } as Api;
const accountA: AudioAccount = { api: apiA, userId: "user-a" };
// One server at two addresses, as when the phone leaves the home Wi-Fi.
const atHome: AudioAccount = { ...accountA, serverId: "server-1" };
const away: AudioAccount = { ...atHome, api: apiB };

const item = (id: string): BaseItemDto => ({
  Id: id,
  Name: `Track ${id}`,
  RunTimeTicks: 2_000_000_000,
});
const items = (...ids: string[]) => ids.map(item);
const keysOf = (entries: unknown) =>
  (entries as SessionEntry[]).map((entry) => entry.key);

/** One line per report: kind, key, ticks, and whether it says paused. */
const describeReport = (report: PlaybackReport) =>
  `${report.kind} ${report.key} ${report.positionTicks}${
    report.kind !== "stop" && report.isPaused ? " paused" : ""
  }`;

const flush = async () => {
  for (let tick = 0; tick < 20; tick++) await Promise.resolve();
};

const setup = (
  outputOptions: Parameters<typeof fakeAudioOutput>[0] = {},
  account: AudioAccount | null = accountA,
) => {
  const output = fakeAudioOutput(outputOptions);
  const sent: { api: Api; report: PlaybackReport }[] = [];
  let leases = 0;
  let keyCount = 0;
  const session = createAudioSession({
    output,
    send: async (api, report) => {
      sent.push({ api, report });
    },
    retainInBackground: () => {
      leases += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        leases -= 1;
      };
    },
    nextKey: () => `k${keyCount++}`,
  });
  if (account) session.configure(account);
  const events: OutputEvent[] = [];
  session.subscribeEvents((event) => events.push(event));
  return {
    output,
    session,
    sent,
    events,
    reports: () => sent.map(({ report }) => describeReport(report)),
    /** Forgets what was sent and called so far. */
    reset: () => {
      sent.length = 0;
      output.calls.length = 0;
    },
    leases: () => leases,
  };
};

const state = (
  key: string,
  playbackState: AudioSessionSnapshot["state"],
  positionSeconds: number,
  playWhenReady = playbackState !== "paused",
  cause: "app" | "remote" | "interruption" = "app",
): OutputEvent => ({
  type: "state",
  key,
  state: playbackState,
  playWhenReady,
  positionSeconds,
  durationSeconds: 200,
  cause,
});

const startsOf = (output: FakeAudioOutput) =>
  output.argsOf("start") as OutputStart[];

beforeEach(() => {
  clearMmkv();
});

afterEach(() => {
  jest.useRealTimers();
});

describe("the audio session", () => {
  it("an advance reports the stop of the track left at its final position, then the start of the next", async () => {
    const { session, output, reports, reset } = setup();
    await session.playEntries("music", items("a", "b", "c"), { index: 0 });
    await flush();
    reset();

    output.emit({
      type: "advanced",
      fromKey: "k0",
      fromPositionSeconds: 90,
      toKey: "k1",
    });
    await flush();

    expect(reports()).toEqual(["stop k0 900000000", "start k1 0"]);
    expect(session.getSnapshot().index).toBe(1);
    expect(keysOf(output.argsOf("setUpcoming").at(-1))).toEqual(["k2"]);
  });

  it("buffering is never reported as a pause", async () => {
    const { session, output, reports, reset } = setup();
    await session.playEntries("music", items("a"), { index: 0 });
    await flush();
    reset();

    output.emit(state("k0", "playing", 5));
    output.emit(state("k0", "buffering", 6));
    output.emit(state("k0", "playing", 6));
    await flush();

    expect(reports()).toEqual([]);
    expect(isPlayingOf(session.getSnapshot())).toBe(true);
  });

  // E1 on Android: a lock screen pause came as several states in a row.
  it("a pause is reported once, at the position of the event", async () => {
    const { session, output, reports, reset } = setup();
    await session.playEntries("music", items("a"), { index: 0 });
    output.emit(state("k0", "playing", 40));
    await flush();
    reset();

    output.emit(state("k0", "paused", 42, false, "remote"));
    output.emit(state("k0", "paused", 42.3));
    await flush();

    expect(reports()).toEqual(["progress k0 420000000 paused"]);
    expect(session.getPosition()).toBe(42.3);
  });

  // Books, case 4, and E5 on the iPhone: the server showed a book paused
  // until the next heartbeat.
  it("a play after a pause sends one progress report, at once", async () => {
    const { session, output, reports, reset } = setup();
    await session.playEntries("music", items("a"), { index: 0 });
    output.emit(state("k0", "paused", 42));
    await flush();
    reset();

    await session.play();
    await flush();
    expect(reports()).toEqual(["progress k0 420000000"]);
    expect(output.callNames()).toEqual(["play"]);

    output.emit(state("k0", "playing", 42));
    await flush();
    expect(reports()).toEqual(["progress k0 420000000"]);
  });

  it("a play the output refuses leaves the session paused, and the server told so", async () => {
    const { session, output, reports, reset, leases } = setup();
    await session.playEntries("music", items("a"), { index: 0 });
    output.emit(state("k0", "paused", 42));
    await flush();
    reset();
    output.play = async () => {
      throw new Error("the engine is gone");
    };

    await expect(session.play()).rejects.toThrow("the engine is gone");
    await flush();

    expect(session.getSnapshot().playWhenReady).toBe(false);
    expect(isPlayingOf(session.getSnapshot())).toBe(false);
    expect(leases()).toBe(0);
    expect(reports().at(-1)).toBe("progress k0 420000000 paused");
  });

  it("a refusal that comes after another track started leaves that track playing", async () => {
    const { session, output, reports, reset, leases } = setup();
    await session.playEntries("music", items("a", "b"), { index: 0 });
    output.emit(state("k0", "paused", 42));
    await flush();
    let refuse: (error: Error) => void = () => {};
    output.play = () =>
      new Promise<void>((_resolve, reject) => {
        refuse = reject;
      });
    const asked = session.play();
    await flush();

    // The lock screen's next starts the next track while that play waits.
    await session.next();
    output.emit(state("k1", "playing", 0));
    await flush();
    reset();
    refuse(new Error("the engine is gone"));
    await expect(asked).rejects.toThrow("the engine is gone");
    await flush();

    expect(session.getSnapshot().playWhenReady).toBe(true);
    expect(leases()).toBe(1);
    expect(reports()).toEqual([]);
  });

  it("a start report carries the play session id of the resolved track, a replay included", async () => {
    const { session, output, sent } = setup();
    await session.playEntries("music", items("a"), { index: 0 });
    await flush();
    output.emit({ type: "ended", key: "k0", positionSeconds: 199.9 });
    await flush();
    await session.play();
    await flush();

    expect(
      sent.map(({ report }) => `${report.kind} ${report.playSessionId}`),
    ).toEqual(["start ps-k0-1", "stop ps-k0-1", "start ps-k0-2"]);
    expect(sent[0].report.mediaSourceId).toBe("source-a");
  });

  // After the end the engine starts the track again by itself when the lock
  // screen, the notification or a headset asks for play (the core's rule 2).
  it("a play the engine starts on its own after the end is taken up with a start report", async () => {
    const { session, output, reports, reset } = setup();
    await session.playEntries("music", items("a"), { index: 0 });
    await flush();
    output.emit({ type: "ended", key: "k0", positionSeconds: 199.9 });
    await flush();
    reset();

    output.emit(state("k0", "playing", 0, true, "remote"));
    await flush();
    expect(reports()).toEqual(["start k0 0"]);
    expect(isPlayingOf(session.getSnapshot())).toBe(true);
    expect(output.callNames()).toEqual([]);

    // A pause that follows is reported as usual.
    output.emit(state("k0", "paused", 3, false, "remote"));
    await flush();
    expect(reports()).toEqual(["start k0 0", "progress k0 30000000 paused"]);
  });

  // The engine opens the track again by itself there too: the session did not
  // follow, and no button of the app reached the sound.
  it("a headset's play after the last track failed is taken up", async () => {
    const { session, output, reports, reset } = setup();
    await session.playEntries("music", items("a"), { index: 0 });
    await flush();
    output.emit({ type: "error", key: "k0", slot: "current", message: "404" });
    await flush();
    reset();
    // The engine's own words about the failure change nothing.
    output.emit(state("k0", "error", 0, true, "app"));
    expect(session.getSnapshot().state).toBe("error");

    output.emit(state("k0", "playing", 1, true, "remote"));
    await flush();
    expect(isPlayingOf(session.getSnapshot())).toBe(true);
    expect(reports()).toEqual(["start k0 10000000"]);
    expect(output.callNames()).toEqual([]);
  });

  describe("once the queue is finished", () => {
    const finished = async () => {
      const context = setup();
      await context.session.playEntries("music", items("a", "b"), { index: 1 });
      await flush();
      context.output.emit({ type: "ended", key: "k1", positionSeconds: 199.9 });
      await flush();
      context.reset();
      return context;
    };
    const started = (output: FakeAudioOutput) =>
      startsOf(output).map((start) => [start.current.key, start.startSeconds]);

    it("play starts at the place picked since", async () => {
      const { session, output } = await finished();
      await session.seekTo(120);
      expect(session.getPosition()).toBe(120);
      expect(output.callNames()).toEqual([]);
      await session.play();
      await flush();
      expect(started(output)).toEqual([["k1", 120]]);
    });

    it("a headset's play starts there too, not where the engine starts again", async () => {
      const { session, output } = await finished();
      await session.seekTo(120);
      output.emit(state("k1", "playing", 0, true, "remote"));
      await flush();
      expect(started(output)).toEqual([["k1", 120]]);
    });

    it("previous plays the last track again", async () => {
      const { session, output } = await finished();
      await session.previous();
      await flush();
      expect(started(output)).toEqual([["k1", 0]]);
    });
  });

  it("an engine restart after the end arms the entries added while it sat ended", async () => {
    const { session, output, reset } = setup();
    await session.playEntries("music", items("a"), { index: 0 });
    await flush();
    output.emit({ type: "ended", key: "k0", positionSeconds: 199.9 });
    await flush();
    session.append(items("b"));
    reset();

    output.emit(state("k0", "playing", 0, true, "remote"));
    await flush();
    const armed = output.argsOf("setUpcoming") as SessionEntry[][];
    expect(armed.map((list) => keysOf(list))).toEqual([["k1"]]);
  });

  it("an engine play after the sleep timer's end of the track starts the entry the queue moved to", async () => {
    const { session, output, reports, reset } = setup();
    await session.playEntries("music", items("a", "b"), { index: 0 });
    await flush();
    await session.setSleepTimer("endOfTrack");
    output.emit({ type: "ended", key: "k0", positionSeconds: 199.9 });
    await flush();
    reset();

    // The engine still holds the track that ended and starts it again: it
    // is silenced before the entry the queue moved to starts.
    output.emit(state("k0", "playing", 0, true, "remote"));
    await flush();
    expect(output.callNames().slice(0, 2)).toEqual(["pause", "start"]);
    expect(startsOf(output).map((start) => start.current.key)).toEqual(["k1"]);
    expect(reports()).not.toContain("start k0 0");
  });

  it("holds the socket lease while play is asked and returns it on stop", async () => {
    const { session, output, leases } = setup();
    expect(leases()).toBe(0);
    await session.playEntries("music", items("a"), { index: 0 });
    expect(leases()).toBe(1);
    await session.play();
    output.emit(state("k0", "playing", 1));
    expect(leases()).toBe(1);

    await session.pause();
    expect(leases()).toBe(0);
    await session.play();
    expect(leases()).toBe(1);

    await session.stop();
    expect(leases()).toBe(0);
  });

  it("a seek reports the position reached", async () => {
    const { session, output, reports, reset } = setup();
    await session.playEntries("music", items("a"), { index: 0 });
    await flush();
    reset();

    await session.seekTo(30);
    await flush();
    expect(reports()).toEqual([]);
    expect(output.argsOf("seekTo")).toEqual([30]);

    output.emit({ type: "seeked", key: "k0", positionSeconds: 30.4 });
    await flush();
    expect(reports()).toEqual(["progress k0 304000000"]);
  });

  it("reports progress every AUDIO_REPORT_INTERVAL_SECONDS progress events, with no timer", async () => {
    jest.useFakeTimers();
    const { session, output, reports, reset } = setup();
    await session.playEntries("music", items("a"), { index: 0 });
    await flush();
    reset();

    const tick = (second: number) =>
      output.emit({
        type: "progress",
        key: "k0",
        positionSeconds: second,
        durationSeconds: 200,
      });
    for (let second = 1; second < AUDIO_REPORT_INTERVAL_SECONDS; second++) {
      tick(second);
    }
    await flush();
    expect(reports()).toEqual([]);

    tick(AUDIO_REPORT_INTERVAL_SECONDS);
    await flush();
    expect(reports()).toEqual([
      `progress k0 ${AUDIO_REPORT_INTERVAL_SECONDS * 10_000_000}`,
    ]);
    expect(session.getPosition()).toBe(AUDIO_REPORT_INTERVAL_SECONDS);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("editing later entries does not touch the output; editing what comes next rearms it", async () => {
    const { session, output, reset } = setup();
    await session.playEntries("music", items("a", "b", "c", "d", "e"), {
      index: 0,
    });
    await flush();
    reset();

    session.removeAt(3);
    session.move(3, 2);
    session.append(items("f"));
    expect(output.callNames()).toEqual([]);

    // k0 plays, then k1, k4 (moved before k2), k2, k5.
    session.removeAt(1);
    expect(output.callNames()).toEqual(["setUpcoming"]);
    expect(keysOf(output.argsOf("setUpcoming")[0])).toEqual(["k4", "k2", "k5"]);

    session.insertNext(items("x"));
    expect(keysOf(output.argsOf("setUpcoming")[1])[0]).toBe("k6");
  });

  it("an advance onto an entry that is no longer next is corrected at once", async () => {
    const { session, output, reset } = setup();
    await session.playEntries("music", items("a", "b", "c"), { index: 0 });
    await flush();
    session.removeAt(1);
    reset();

    output.emit({
      type: "advanced",
      fromKey: "k0",
      fromPositionSeconds: 199.5,
      toKey: "k1",
    });
    await flush();

    expect(startsOf(output).map((start) => start.current.key)).toEqual(["k2"]);
    expect(startsOf(output)[0].startSeconds).toBe(0);
    expect(session.getSnapshot().index).toBe(1);
  });

  // A device that holds the queue went on with the phone asleep: answered with the next track, it would go back to it.
  it("a jump to another entry of the queue is followed, one off it is corrected", async () => {
    const { session, output, reset } = setup();
    await session.playEntries("music", items("a", "b", "c", "d"), {
      index: 0,
    });
    await flush();
    reset();
    const jumpTo = async (fromKey: string, toKey: string) => {
      output.emit({
        type: "advanced",
        fromKey,
        fromPositionSeconds: 10,
        toKey,
        jumped: true,
      });
      await flush();
    };

    await jumpTo("k0", "k2");
    expect(session.getSnapshot().index).toBe(2);
    expect(startsOf(output)).toEqual([]);

    session.removeAt(1);
    await jumpTo("k2", "k1");
    expect(startsOf(output).map((start) => start.current.key)).toEqual(["k3"]);
  });

  // D-M9: after the end, play started nothing or the first track.
  // The engine has no next track while it opens: it ends instead of advancing.
  it("a track that ends while the next one still opens goes on with it", async () => {
    const { session, output, reports, reset } = setup();
    await session.playEntries("music", items("a", "b", "c"), { index: 0 });
    session.removeAt(1);
    await flush();
    reset();

    output.emit({ type: "ended", key: "k0", positionSeconds: 199.9 });
    await flush();
    expect(startsOf(output).map((start) => start.current.key)).toEqual(["k2"]);
    expect(reports()).toEqual(["stop k0 1999000000", "start k2 0"]);
    expect(isPlayingOf(session.getSnapshot())).toBe(true);
  });

  // Its own timer stops it at the end of a track, the queue still in hand.
  it("a TV that ends with a next track in hand stays there", async () => {
    const { session, output } = setup({ id: "cast", reportsItself: true });
    await session.playEntries("music", items("a", "b"), { index: 0 });
    output.emit({ type: "ended", key: "k0", positionSeconds: 199.9 });
    await flush();
    expect(startsOf(output)).toHaveLength(1);
    expect(session.getSnapshot().state).toBe("ended");
  });

  it("the end of the queue reports a stop, and play starts the last track again", async () => {
    const { session, output, reports, reset } = setup();
    await session.playEntries("music", items("a", "b"), { index: 1 });
    await flush();
    reset();

    output.emit({ type: "ended", key: "k1", positionSeconds: 199.8 });
    await flush();
    expect(reports()).toEqual(["stop k1 1998000000"]);
    expect(session.getSnapshot().state).toBe("ended");

    await session.play();
    await flush();
    const [start] = startsOf(output);
    expect(start.current.key).toBe("k1");
    expect(start.startSeconds).toBe(0);
    expect(start.play).toBe(true);
    expect(reports()).toEqual(["stop k1 1998000000", "start k1 0"]);
  });

  // Review focus 1: the next track does not open (network gone, token
  // expired, file deleted).
  it("a failing next track is skipped for music and stops a book", async () => {
    const music = setup();
    await music.session.playEntries("music", items("a", "b", "c"), {
      index: 0,
    });
    await flush();
    music.reset();
    music.output.emit({
      type: "error",
      key: "k1",
      slot: "next",
      message: "not found",
    });
    await flush();
    expect(keysOf(music.output.argsOf("setUpcoming")[0])).toEqual(["k2"]);
    expect(music.reports()).toEqual([]);

    const book = setup();
    await book.session.playEntries("book", items("p1", "p2"), { index: 0 });
    await flush();
    book.reset();
    book.output.emit({
      type: "error",
      key: "k1",
      slot: "next",
      message: "not found",
    });
    await flush();
    expect(book.output.argsOf("setUpcoming")).toEqual([[]]);
    expect(book.events).toContainEqual({
      type: "error",
      key: "k1",
      slot: "next",
      message: "not found",
    });

    // The part that plays finishes, then the book stops there.
    book.output.emit({ type: "ended", key: "k0", positionSeconds: 199.9 });
    await flush();
    expect(book.reports()).toEqual(["stop k0 1999000000"]);
    expect(book.output.callNames()).not.toContain("start");
    expect(isPlayingOf(book.session.getSnapshot())).toBe(false);
  });

  it("the next track is armed again once its copy is on its way, another one is left alone", async () => {
    const { session, output, reset } = setup();
    await session.playEntries("music", items("a", "b", "c"), { index: 0 });
    await flush();
    reset();

    session.rearmNext("c");
    await flush();
    expect(output.callNames()).toEqual([]);

    session.rearmNext("b");
    await flush();
    // Off the engine first: it would go on fetching the stream.
    expect(output.argsOf("setUpcoming").map(keysOf)).toEqual([
      [],
      ["k1", "k2"],
    ]);
  });

  it("a copy that starts as the queue goes to a TV leaves the TV's queue alone", async () => {
    const { session, output, reset } = setup({
      id: "cast",
      reportsItself: true,
    });
    await session.playEntries("music", items("a", "b"), { index: 0 });
    await flush();
    reset();
    session.rearmNext("b");
    await flush();
    expect(output.callNames()).toEqual([]);
  });

  describe("a short network cut while a track plays", () => {
    const failNext = (output: FakeAudioOutput, key: string) =>
      output.emit({ type: "error", key, slot: "next", message: "offline" });
    const tick = (output: FakeAudioOutput, times: number) => {
      for (let second = 1; second <= times; second++)
        output.emit({
          type: "progress",
          key: "k0",
          positionSeconds: second,
          durationSeconds: 200,
        });
    };
    const cutWith = async (...ids: string[]) => {
      const context = setup({ autoResolve: false });
      await context.session.playEntries("music", items(...ids), { index: 0 });
      context.output.emit(state("k0", "playing", 2));
      // Every track asked for fails, at once.
      failNext(context.output, "k1");
      if (ids.length > 2) failNext(context.output, "k2");
      await flush();
      return context;
    };

    it("takes no track out of the queue: the next one is armed again", async () => {
      const { session, output, reset } = await cutWith("a", "b", "c", "d");
      expect(keysOf(output.argsOf("setUpcoming").at(-1))).toEqual(["k2", "k3"]);
      reset();

      tick(output, AUDIO_REPORT_INTERVAL_SECONDS - 1);
      expect(output.argsOf("setUpcoming")).toEqual([]);
      tick(output, 1);
      expect(output.argsOf("setUpcoming").map(keysOf)).toEqual([
        ["k1", "k2", "k3"],
      ]);

      await session.next();
      expect(session.getSnapshot().index).toBe(1);
    });

    it("still there at the end of the track, the next one is tried then", async () => {
      const { session, output, reset } = await cutWith("a", "b", "c");
      reset();
      output.emit({ type: "ended", key: "k0", positionSeconds: 200 });
      await flush();
      expect(startsOf(output).map((start) => start.current.key)).toEqual([
        "k1",
      ]);
      expect(session.getSnapshot().state).toBe("loading");
    });

    it("still there after the end too, the queue waits on that next one", async () => {
      const { session, output, reset } = await cutWith("a", "b", "c", "d");
      reset();
      output.emit({ type: "ended", key: "k0", positionSeconds: 200 });
      output.emit({
        type: "error",
        key: "k1",
        slot: "current",
        message: "offline",
      });
      await flush();
      expect(startsOf(output).map((start) => start.current.key)).toEqual([
        "k1",
      ]);
      expect(session.getSnapshot()).toMatchObject({ index: 1, state: "error" });
    });

    it("does not end the queue one track early", async () => {
      const { output, reset } = await cutWith("a", "b");
      reset();
      tick(output, AUDIO_REPORT_INTERVAL_SECONDS);
      expect(output.argsOf("setUpcoming").map(keysOf)).toEqual([["k1"]]);
    });
  });

  // The engine's own order when the next track does not open at the end of
  // the one playing (core vector "going idle while a next track was
  // expected"): the advance, its error state with play no longer asked, then
  // the error of the track it advanced to.
  it("music goes on with the track after one that did not open at the advance", async () => {
    const { session, output, reset } = setup();
    await session.playEntries("music", items("a", "b", "c"), { index: 0 });
    await flush();
    output.emit(state("k0", "playing", 10));
    reset();

    output.emit({
      type: "advanced",
      fromKey: "k0",
      fromPositionSeconds: 199.9,
      toKey: "k1",
    });
    output.emit(state("k1", "error", 0, false));
    output.emit({
      type: "error",
      key: "k1",
      slot: "current",
      message: "the next track did not start",
    });
    await flush();

    const [start] = startsOf(output);
    expect(start.current.key).toBe("k2");
    expect(start.startSeconds).toBe(0);
    expect(start.play).toBe(true);
    expect(session.getSnapshot().index).toBe(2);
  });

  // A copy on the phone can go between its arming and its opening: the music
  // cache cleared, an eviction past its limit, the system purging its caches.
  it("a track that did not open from the phone's own copy is tried once more, then skipped", async () => {
    const { session, output, reset } = setup({ autoResolve: false });
    const resolved = (key: string, url: string): OutputEvent => ({
      type: "resolved",
      key,
      playSessionId: null,
      mediaSource: null,
      isTranscoding: false,
      url,
    });
    const failed = (key: string) => {
      output.emit(state(key, "error", 0, false));
      output.emit({
        type: "error",
        key,
        slot: "current",
        message: "the next track did not start",
      });
    };
    await session.playEntries("music", items("a", "b", "c"), { index: 0 });
    await flush();
    output.emit(resolved("k0", "stream:a"));
    output.emit(resolved("k1", "file:///cache/streamyfin-audio-cache/b.mp3"));
    output.emit(state("k0", "playing", 10));
    reset();

    output.emit({
      type: "advanced",
      fromKey: "k0",
      fromPositionSeconds: 199.9,
      toKey: "k1",
    });
    failed("k1");
    await flush();
    expect(startsOf(output).map((start) => start.current.key)).toEqual(["k1"]);
    expect(startsOf(output)[0].play).toBe(true);
    // The copy may still be there, damaged: the second try is the server's.
    expect(startsOf(output)[0].skipLocalCopy).toBe(true);
    expect(session.getSnapshot().index).toBe(1);

    // Once only: the same entry failing again is skipped, wherever it came from.
    output.emit(resolved("k1", "file:///cache/streamyfin-audio-cache/b.mp3"));
    failed("k1");
    await flush();
    expect(startsOf(output).map((start) => start.current.key)).toEqual([
      "k1",
      "k2",
    ]);
    expect(startsOf(output)[1].skipLocalCopy).toBeFalsy();
  });

  it("a copy heard, then cut, keeps its place when the server cannot be reached either", async () => {
    const { session, output } = setup({ autoResolve: false });
    const fromUrl = (url: string) =>
      output.emit({
        type: "resolved",
        key: "k0",
        playSessionId: "ps-k0",
        mediaSource: null,
        isTranscoding: false,
        url,
      });
    await session.playEntries("music", items("a", "b"), { index: 0 });
    await flush();
    fromUrl("file:///cache/a.mp3");
    output.emit(state("k0", "playing", 119));
    failCurrent(output, "k0");
    await flush();
    expect(startsOf(output).at(-1)?.skipLocalCopy).toBe(true);
    fromUrl("stream:a");
    failCurrent(output, "k0");
    await flush();

    const { index, state: shown } = session.getSnapshot();
    expect({ index, shown, at: session.getPosition() }).toEqual({
      index: 0,
      shown: "error",
      at: 119,
    });
  });

  it.each(["music", "book"] as const)(
    "Play after the copy and the server failed asks the server, at the same place: %s",
    async (kind) => {
      const { session, output } = setup({ autoResolve: false });
      const last = () => startsOf(output).at(-1);
      await session.playEntries(kind, items("a", "b"), { index: 0 });
      await flush();
      output.emit({
        type: "resolved",
        key: "k0",
        playSessionId: "ps-k0",
        mediaSource: null,
        isTranscoding: false,
        url: "file:///cache/a.mp3",
      });
      output.emit(state("k0", "playing", 119));
      failCurrent(output, "k0");
      failCurrent(output, "k0");

      // The server is still gone at the first Play, back at the second.
      for (let press = 0; press < 2; press++) {
        await session.play();
        expect(last()).toMatchObject({
          current: { key: "k0" },
          startSeconds: 119,
          skipLocalCopy: true,
        });
        if (press === 0) failCurrent(output, "k0");
        expect(session.getSnapshot().index).toBe(0);
      }
    },
  );

  it("Play after the copy and the server failed leaves the other tracks their copies", async () => {
    const { session, output } = setup({ autoResolve: false });
    const from = (key: string, url: string) =>
      output.emit({
        type: "resolved",
        key,
        playSessionId: null,
        mediaSource: null,
        isTranscoding: false,
        url,
      });
    const last = () => startsOf(output).at(-1);
    await session.playEntries("music", items("a", "b"), { index: 0 });
    from("k0", "file:///cache/a.mp3");
    output.emit(state("k0", "playing", 119));
    failCurrent(output, "k0");
    failCurrent(output, "k0");
    await session.play();
    // The server is back: heard from there, the track may use its copy the next time.
    from("k0", "stream:a");
    output.emit(state("k0", "playing", 120));

    await session.jumpToIndex(1);
    expect(last()).toMatchObject({ current: { key: "k1" } });
    expect(last()?.skipLocalCopy).toBeFalsy();
    await session.jumpToIndex(0);
    expect(last()?.skipLocalCopy).toBeFalsy();
    from("k0", "file:///cache/a.mp3");
    failCurrent(output, "k0");
    expect(last()).toMatchObject({
      current: { key: "k0" },
      skipLocalCopy: true,
    });
  });

  const failCurrent = (output: FakeAudioOutput, key: string) =>
    output.emit({ type: "error", key, slot: "current", message: "offline" });

  it("two tracks in a row that do not open: the queue goes back to the first, and waits there", async () => {
    const { session, output, reset } = setup();
    await session.playEntries("music", items("a", "b", "c", "d"), {
      index: 1,
      startSeconds: 40,
    });
    failCurrent(output, "k1");
    failCurrent(output, "k2");
    await flush();
    expect(startsOf(output).map((start) => start.current.key)).toEqual([
      "k1",
      "k2",
    ]);
    expect(session.getSnapshot()).toMatchObject({ index: 1, state: "error" });
    expect(session.getPosition()).toBe(40);
    // The engine may still hold the second one: a headset would play that.
    expect(output.callNames().at(-1)).toBe("stop");

    reset();
    await session.play();
    expect(startsOf(output)).toEqual([
      expect.objectContaining({
        current: expect.objectContaining({ key: "k1" }),
        startSeconds: 40,
      }),
    ]);
    expect(keysOf(startsOf(output)[0].upcoming)).toEqual(["k2", "k3"]);
  });

  it("tracks that do not open are skipped one by one while others play", async () => {
    const { session, output } = setup();
    await session.playEntries("music", items("a", "b", "c", "d"), { index: 0 });
    failCurrent(output, "k0");
    output.emit(state("k1", "playing", 1));
    output.emit({
      type: "advanced",
      fromKey: "k1",
      fromPositionSeconds: 200,
      toKey: "k2",
    });
    failCurrent(output, "k2");
    await flush();
    expect(session.getSnapshot()).toMatchObject({ index: 3, state: "loading" });
  });

  // After an outage, the tracks that failed stayed out for the whole session.
  it("a play after an error gives every failed track another try", async () => {
    const { session, output, reset } = setup();
    await session.playEntries("music", items("a", "b", "c"), { index: 0 });
    session.setRepeat("all");
    for (const key of ["k0", "k1"]) failCurrent(output, key);
    expect(session.getSnapshot().state).toBe("error");
    reset();

    await session.play();
    await session.next();
    expect(startsOf(output).map((start) => start.current.key)).toEqual([
      "k0",
      "k1",
    ]);

    // Still offline: the skips come to an end again.
    reset();
    for (const key of ["k1", "k2"]) failCurrent(output, key);
    expect(startsOf(output).map((start) => start.current.key)).toEqual(["k2"]);
    expect(session.getSnapshot()).toMatchObject({ index: 1, state: "error" });
  });

  it("a failed track picked by hand comes next again", async () => {
    const { session, output } = setup();
    await session.playEntries("music", items("a", "b", "c"), { index: 1 });
    failCurrent(output, "k1");
    await session.jumpToIndex(0);
    expect(keysOf(startsOf(output).at(-1)?.upcoming)).toEqual(["k2"]);

    await session.jumpToIndex(1);
    await session.jumpToIndex(0);
    expect(keysOf(startsOf(output).at(-1)?.upcoming)).toEqual(["k1", "k2"]);
  });

  it("a paused queue whose track fails to open stays paused on the track after it", async () => {
    const { session, output, reset } = setup();
    await session.playEntries("music", items("a", "b", "c"), { index: 0 });
    await flush();
    await session.pause();
    output.emit(state("k0", "paused", 10));
    reset();

    output.emit(state("k0", "error", 10, false));
    output.emit({
      type: "error",
      key: "k0",
      slot: "current",
      message: "not found",
    });
    await flush();

    const [start] = startsOf(output);
    expect(start.current.key).toBe("k1");
    expect(start.play).toBe(false);
  });

  // #1727: the music went on under a video.
  // The engine plays the track before until the new one loads: when that never
  // happens, it went on with nothing left to pause or stop it.
  it("a track that never opens takes the one still playing off the engine", async () => {
    const { session, output, reset } = setup({ autoResolve: false });
    await session.playEntries("book", items("a", "b"), { index: 0 });
    await session.setSleepTimer({ durationMs: 600_000, fadeMs: 0 });
    reset();

    await session.jumpToIndex(1);
    output.emit({
      type: "error",
      key: "k1",
      slot: "current",
      message: "offline",
    });
    await flush();
    expect(output.callNames()).toEqual(["start", "setSleepTimer", "stop"]);
    const snapshot = session.getSnapshot();
    expect(snapshot.state).toBe("error");
    expect(isPlayingOf(snapshot)).toBe(false);
    // The stop took the engine's timer.
    expect(snapshot.sleepTimer.mode).toBe("off");

    reset();
    await session.play();
    expect(startsOf(output)[0].current.key).toBe("k1");
  });

  // Android: a video holds the player, and every load is refused.
  it("a track refused while a video holds the player waits, and the queue with it", async () => {
    const { session, output } = setup({ autoResolve: false });
    await session.playEntries("music", items("a", "b", "c"), {
      index: 0,
      startSeconds: 40,
    });
    output.emit({
      type: "resolved",
      key: "k0",
      playSessionId: null,
      mediaSource: null,
      isTranscoding: false,
      url: "file:///cache/a",
    });
    output.emit({
      type: "error",
      key: "k0",
      slot: "current",
      message: AUDIO_ENGINE_BUSY,
    });
    await flush();

    expect(startsOf(output)).toHaveLength(1);
    expect(session.getSnapshot()).toMatchObject({ index: 0, state: "error" });
    expect(session.getPosition()).toBe(40);
  });

  it("a track cut while it plays keeps its place, and the queue waits there", async () => {
    const { session, output } = setup();
    await session.playEntries("music", items("a", "b"), { index: 0 });
    await flush();
    output.emit(state("k0", "playing", 119));
    // The engine opens the file again where it was cut, and the server is gone.
    output.emit(state("k0", "loading", 118));
    output.emit(state("k0", "error", 118, false));
    output.emit({
      type: "error",
      key: "k0",
      slot: "current",
      message: "loading failed",
    });
    await flush();

    const { index, state: shown } = session.getSnapshot();
    expect({ index, shown, at: session.getPosition() }).toEqual({
      index: 0,
      shown: "error",
      at: 118,
    });

    await session.play();
    expect(startsOf(output).at(-1)).toMatchObject({
      current: { key: "k0" },
      startSeconds: 118,
      play: true,
    });
  });

  it("a track that opened, then failed, needs no stop, and neither does a TV", async () => {
    const opened = setup();
    await opened.session.playEntries("book", items("a"), { index: 0 });
    const tv = setup({ id: "cast", reportsItself: true, autoResolve: false });
    await tv.session.playEntries("book", items("a"), { index: 0 });
    for (const { session, output } of [opened, tv]) {
      output.emit({
        type: "error",
        key: "k0",
        slot: "current",
        message: "offline",
      });
      expect(session.getSnapshot().state).toBe("error");
      expect(output.callNames()).toEqual(["start"]);
    }
  });

  it("a video opening stops the audio with its stop report", async () => {
    const { session, output, reports, reset } = setup();
    await session.playEntries("music", items("a", "b"), { index: 0 });
    output.emit(state("k0", "playing", 12));
    await flush();
    reset();

    const leave = enterVideoSession();
    await flush();
    leave();

    expect(output.callNames()).toEqual(["stop"]);
    expect(reports()).toEqual(["stop k0 120000000"]);
    expect(isPlayingOf(session.getSnapshot())).toBe(false);
    // The queue stays, so play takes it up again where it was.
    await session.play();
    expect(startsOf(output)[0].startSeconds).toBe(12);
  });

  // Review focus 3: another account or server signs in while it plays.
  it("another account stops the session and sends nothing with the new token", async () => {
    const { session, output, sent, reset } = setup();
    await session.playEntries("music", items("a", "b"), { index: 0 });
    output.emit(state("k0", "playing", 12));
    await flush();
    reset();

    session.configure({ api: apiB, userId: "user-b" });
    output.emit(state("k0", "paused", 12.5));
    output.emit({
      type: "progress",
      key: "k0",
      positionSeconds: 13,
      durationSeconds: 200,
    });
    await session.play();
    await flush();

    expect(sent.map(({ api, report }) => [api, report.kind])).toEqual([
      [apiA, "stop"],
    ]);
    expect(output.callNames()).toEqual(["stop"]);
    expect(session.getSnapshot().entries).toEqual([]);
    expect(storage.getString(AUDIO_SESSION_STORAGE_KEY)).toBeUndefined();
  });

  // Bench, 22/12: leaving the home Wi-Fi stopped the music and emptied the queue.
  it("the same server at another address plays on, and reports there", async () => {
    const { session, output, sent, reset } = setup({}, atHome);
    await session.playEntries("music", items("a", "b"), { index: 0 });
    output.emit(state("k0", "playing", 12));
    await flush();
    reset();

    session.configure(away);
    output.emit(state("k0", "paused", 13));
    await flush();

    expect(output.callNames()).not.toContain("stop");
    expect(keysOf(session.getSnapshot().entries)).toEqual(["k0", "k1"]);
    expect(sent.map(({ api, report }) => [api, report.kind])).toEqual([
      [apiB, "progress"],
    ]);
  });

  it("the next track, armed at the old address, is armed again at the new one", async () => {
    const { session, output, reset } = setup({}, atHome);
    await session.playEntries("music", items("a", "b", "c"), { index: 0 });
    await flush();
    reset();

    session.configure(away);
    expect(output.argsOf("setUpcoming").map(keysOf)).toEqual([["k1", "k2"]]);
    // The same address again, a refreshed token say, leaves it alone.
    session.configure({ ...away, api: { ...apiB } as Api });
    expect(output.argsOf("setUpcoming")).toHaveLength(1);
  });

  it.each(["music", "book"] as const)(
    "what failed to open at the old address is tried again at the new one (%s)",
    async (kind) => {
      const { session, output, reset } = setup({}, atHome);
      await session.playEntries(kind, items("a", "b", "c"), { index: 0 });
      for (const key of ["k1", "k2"]) {
        output.emit({ type: "error", key, slot: "next", message: "offline" });
      }
      await flush();
      reset();

      session.configure(away);
      expect(output.argsOf("setUpcoming").map(keysOf)).toEqual([["k1", "k2"]]);
    },
  );

  it.each([
    ["another user", { ...atHome, userId: "user-b" }],
    ["another server", { ...atHome, serverId: "server-2" }],
  ])("%s stops what plays and empties the queue", async (_, next) => {
    const { session, output, reset } = setup({}, atHome);
    await session.playEntries("music", items("a", "b"), { index: 0 });
    await flush();
    reset();

    session.configure(next);
    expect(output.callNames()).toEqual(["stop"]);
    expect(session.getSnapshot().entries).toEqual([]);
    expect(storage.getString(AUDIO_SESSION_STORAGE_KEY)).toBeUndefined();
  });

  it.each([
    ["the same server at another address", away, ["k0", "k1"]],
    ["another server", { ...atHome, serverId: "server-2" }, []],
    ["another user", { ...atHome, userId: "user-b" }, []],
  ])("a restored queue, signed in to %s", async (_, account, kept) => {
    const first = setup({}, atHome);
    await first.session.playEntries("music", items("a", "b"), { index: 1 });
    await flush();

    const second = setup({}, account);
    expect(keysOf(second.session.getSnapshot().entries)).toEqual(kept);
  });

  it("sleep at the end of the track clears the next slot and stops at the end instead of advancing", async () => {
    const { session, output, reports, reset } = setup();
    await session.playEntries("music", items("a", "b", "c"), { index: 0 });
    await flush();
    reset();

    await session.setSleepTimer("endOfTrack");
    expect(output.argsOf("setUpcoming")).toEqual([[]]);
    expect(session.getSnapshot().sleepTimer.mode).toBe("endOfTrack");
    // A queue edit meanwhile keeps the slot empty.
    session.append(items("d"));
    expect(output.argsOf("setUpcoming")).toEqual([[]]);

    output.emit({ type: "ended", key: "k0", positionSeconds: 199.9 });
    await flush();
    expect(reports()).toEqual(["stop k0 1999000000"]);
    expect(output.callNames()).not.toContain("start");
    const snapshot = session.getSnapshot();
    expect(snapshot.sleepTimer.mode).toBe("off");
    expect(snapshot.index).toBe(1);
    expect(isPlayingOf(snapshot)).toBe(false);

    // The next play takes up the track after the one that ended.
    await session.play();
    expect(startsOf(output)[0].current.key).toBe("k1");
  });

  // The engine drops its stop point on a load, an advance and a stop.
  it("a stop point goes with the track it was set on", async () => {
    const { session, output } = setup();
    const mode = () => session.getSnapshot().sleepTimer.mode;
    await session.playEntries("book", items("a", "b", "c"), { index: 0 });

    await session.setStopAt(60);
    expect(mode()).toBe("stopAt");
    output.emit({
      type: "advanced",
      fromKey: "k0",
      fromPositionSeconds: 200,
      toKey: "k1",
    });
    expect(mode()).toBe("off");

    await session.setStopAt(60);
    await session.jumpToIndex(2);
    expect(mode()).toBe("off");

    await session.setStopAt(60);
    enterVideoSession()();
    expect(mode()).toBe("off");
  });

  it("a duration timer outlives a track change, and goes with a stop", async () => {
    const { session, output, reset } = setup();
    const mode = () => session.getSnapshot().sleepTimer.mode;
    await session.playEntries("music", items("a", "b", "c"), { index: 0 });
    await session.setSleepTimer({ durationMs: 600_000, fadeMs: 0 });
    output.emit({
      type: "advanced",
      fromKey: "k0",
      fromPositionSeconds: 200,
      toKey: "k1",
    });
    await session.next();
    expect(mode()).toBe("duration");
    reset();

    enterVideoSession()();
    expect(mode()).toBe("off");
    expect(output.callNames()).toEqual(["setSleepTimer", "stop"]);
    expect(output.argsOf("setSleepTimer")).toEqual([null]);

    // Set while nothing plays, the engine keeps it through a stop it ignores.
    await session.setSleepTimer({ durationMs: 600_000, fadeMs: 0 });
    reset();
    await session.stop();
    expect(mode()).toBe("off");
    expect(output.argsOf("setSleepTimer")).toEqual([null]);
  });

  it("a sleep at the end of the track outlives a video, not its queue", async () => {
    const { session, output } = setup();
    const mode = () => session.getSnapshot().sleepTimer.mode;
    await session.playEntries("music", items("a", "b"), { index: 0 });
    await session.setSleepTimer("endOfTrack");
    enterVideoSession()();
    expect(mode()).toBe("endOfTrack");
    await session.play();
    expect(startsOf(output).at(-1)?.upcoming).toEqual([]);

    await session.stop();
    expect(mode()).toBe("off");
    await session.playEntries("music", items("c", "d"), { index: 0 });
    expect(keysOf(startsOf(output).at(-1)?.upcoming)).toEqual(["k3"]);
  });

  // D-M5: a track loading looked paused.
  it.each([
    ["loading", true, true],
    ["buffering", true, true],
    ["playing", true, true],
    ["paused", false, false],
    ["ended", true, false],
    ["error", true, false],
    ["idle", true, false],
  ] as const)(
    "isPlayingOf is %s with play asked %s: %s",
    (playbackState, playWhenReady, expected) => {
      const { session } = setup();
      expect(
        isPlayingOf({
          ...session.getSnapshot(),
          state: playbackState,
          playWhenReady,
        }),
      ).toBe(expected);
    },
  );

  it("restores the entries and the position paused at launch, without starting the output", async () => {
    const first = setup();
    await first.session.playEntries("music", items("a", "b", "c"), {
      index: 1,
    });
    first.output.emit(state("k1", "paused", 42));
    await flush();

    const second = setup();
    second.session.configure(accountA);
    const snapshot = second.session.getSnapshot();
    expect(keysOf(snapshot.entries)).toEqual(["k0", "k1", "k2"]);
    expect(snapshot.index).toBe(1);
    expect(snapshot.kind).toBe("music");
    expect(isPlayingOf(snapshot)).toBe(false);
    expect(second.session.getPosition()).toBe(42);
    expect(second.output.calls).toEqual([]);
    expect(second.sent).toEqual([]);

    await second.session.play();
    await flush();
    const [start] = startsOf(second.output);
    expect(start.current.key).toBe("k1");
    expect(start.startSeconds).toBe(42);
    expect(second.reports()).toEqual(["start k1 420000000"]);
  });

  // Nothing plays yet to say it: the screen read a remaining time of zero until the first play.
  it("a restored track has its length before anything plays", async () => {
    const first = setup();
    await first.session.playEntries("music", items("a", "b"), { index: 1 });
    first.output.emit(state("k1", "paused", 42));
    await flush();

    const second = setup();
    second.session.configure(accountA);
    expect(second.session.getSnapshot().durationSeconds).toBe(200);
  });

  // A queue saved when its last track ended comes back paused at the end:
  // played from there it would end at once, with nothing heard.
  it("a queue restored at the end of its track plays that track from 0", async () => {
    const first = setup();
    await first.session.playEntries("music", items("a"), { index: 0 });
    await flush();
    first.output.emit({ type: "ended", key: "k0", positionSeconds: 199.9 });
    await flush();

    const second = setup();
    second.session.configure(accountA);
    await second.session.play();
    await flush();
    expect(startsOf(second.output)[0].startSeconds).toBe(0);
    expect(second.reports()).toEqual(["start k0 0"]);
  });

  // The app killed right after a jump reopened the new track at the old one's place.
  it("a track that starts is stored at its own position, not at the one before it", async () => {
    const { session, output } = setup();
    await session.playEntries("book", items("a", "b"), { index: 0 });
    output.emit(state("k0", "paused", 42));

    await session.jumpToIndex(1);
    const jumped = setup().session;
    expect(jumped.getSnapshot().index).toBe(1);
    expect(jumped.getPosition()).toBe(0);

    await session.playEntries("book", items("c"), {
      index: 0,
      startSeconds: 30,
    });
    expect(setup().session.getPosition()).toBe(30);
  });

  it("a new output takes over at the position, and the old one stops", async () => {
    const { session, output, reset } = setup();
    await session.playEntries("music", items("a", "b"), { index: 0 });
    output.emit(state("k0", "playing", 30));
    await flush();
    reset();

    const tv = fakeAudioOutput({ id: "cast", reportsItself: true });
    await session.setOutput(tv);
    await flush();

    expect(output.callNames()).toEqual(["stop"]);
    expect(output.listenerCount()).toBe(0);
    const [start] = startsOf(tv);
    expect(start.current.key).toBe("k0");
    expect(start.startSeconds).toBe(30);
    expect(session.getSnapshot().output).toBe("cast");
  });

  // A press that sends the queue to the TV opens the music player once the TV takes it (#2531): the output hears it
  // with the start. A move asks for it, a queue carried to the next TV does not.
  it("a start the user pressed for tells the output, a move only when asked", async () => {
    const { session, output } = setup();
    await session.playEntries("music", items("a", "b"), {
      index: 0,
      reveal: true,
    });
    output.emit(state("k0", "playing", 30));
    await flush();
    const tv = fakeAudioOutput({ id: "cast", reportsItself: true });
    await session.setOutput(tv, { reveal: true });
    await flush();
    const other = fakeAudioOutput({ id: "cast", reportsItself: true });
    await session.setOutput(other, { play: true });
    await flush();

    expect(startsOf(output).map((start) => start.reveal)).toEqual([true]);
    expect(startsOf(tv).map((start) => start.reveal)).toEqual([true]);
    expect(startsOf(other).map((start) => start.reveal)).toEqual([undefined]);
  });

  // A TV plays what it loads: a paused queue sent there would start on its own.
  it("a paused queue moves to a new output without starting there, and a play starts it at the position", async () => {
    const { session, output, reset } = setup();
    await session.playEntries("music", items("a", "b"), { index: 0 });
    output.emit(state("k0", "paused", 30));
    await flush();
    reset();

    const tv = fakeAudioOutput({ id: "cast", reportsItself: true });
    await session.setOutput(tv);
    await flush();

    expect(output.callNames()).toEqual(["stop"]);
    expect(startsOf(tv)).toEqual([]);
    expect(session.getSnapshot()).toEqual(
      expect.objectContaining({ output: "cast", live: false, index: 0 }),
    );
    expect(session.getPosition()).toBe(30);

    await session.play();
    await flush();
    const [start] = startsOf(tv);
    expect(start).toEqual(
      expect.objectContaining({ startSeconds: 30, play: true }),
    );
  });

  it("a lost output leaves nothing loading, and tells the position", async () => {
    const { session, output } = setup({ autoResolve: false });
    await session.playEntries("music", items("a", "b"), { index: 0 });
    const positions: number[] = [];
    session.subscribePosition((seconds) => positions.push(seconds));
    output.emit({
      type: "lost",
      key: "k0",
      positionSeconds: 12,
      playing: false,
    });
    await flush();
    expect(session.getSnapshot().loadingKey).toBeNull();
    expect(positions.at(-1)).toBe(12);
  });

  it("an output that holds the queue gets every upcoming entry it can take, and every change to them", async () => {
    const { session, output } = setup({ upcomingLimit: 100 });
    const ids = Array.from({ length: 30 }, (_, index) => `t${index}`);
    await session.playEntries("music", items(...ids), { index: 0 });
    await flush();
    expect(startsOf(output)[0].upcoming).toHaveLength(29);
    session.append(items("x"));
    await flush();
    const armed = output.argsOf("setUpcoming") as SessionEntry[][];
    expect(armed.at(-1)?.at(-1)?.item.Id).toBe("x");
  });

  it("a queue still loading when it moves paused shows nothing loading", async () => {
    const { session } = setup({ autoResolve: false });
    await session.playEntries("music", items("a", "b"), {
      index: 0,
      play: false,
    });
    const tv = fakeAudioOutput({ id: "cast", reportsItself: true });
    await session.setOutput(tv);
    await flush();
    expect(session.getSnapshot()).toEqual(
      expect.objectContaining({ loadingKey: null, state: "paused" }),
    );
  });

  // The rule of one mpv at a time is the phone's: the TV plays on.
  it("a video opened on the phone leaves the TV playing", async () => {
    const { session, output, reset } = setup({
      id: "cast",
      reportsItself: true,
    });
    await session.playEntries("music", items("a"), { index: 0 });
    output.emit(state("k0", "playing", 3));
    await flush();
    reset();
    const leave = enterVideoSession();
    await flush();
    leave();
    expect(output.callNames()).not.toContain("stop");
  });

  it("moving to an output without timers drops the one set", async () => {
    const { session, output } = setup();
    await session.playEntries("music", items("a", "b"), { index: 0 });
    output.emit(state("k0", "playing", 3));
    await session.setSleepTimer({ durationMs: 60_000, fadeMs: 1_000 });
    await flush();
    const tv = fakeAudioOutput({
      id: "cast",
      reportsItself: true,
      features: { rate: null, queueEdit: false, sleepTimer: false },
    });
    await session.setOutput(tv);
    await flush();
    expect(session.getSnapshot().sleepTimer.mode).toBe("off");
  });

  it("moving to an output that keeps timers drops the one set too", async () => {
    const { session, output } = setup();
    await session.playEntries("music", items("a", "b"), { index: 0 });
    output.emit(state("k0", "playing", 3));
    await session.setSleepTimer({ durationMs: 60_000, fadeMs: 1_000 });
    await flush();
    // The phone's engine keeps the time left: the TV would start it over, or
    // never run it, while the screen showed it.
    const tv = fakeAudioOutput({
      id: "cast",
      reportsItself: true,
      keepsSleepTimer: true,
    });
    await session.setOutput(tv);
    await flush();
    expect(session.getSnapshot().sleepTimer.mode).toBe("off");
    expect(tv.callNames()).not.toContain("setSleepTimer");
  });

  describe("on an output that keeps the sleep timer itself", () => {
    const onTv = async () => {
      const tv = setup({
        id: "cast",
        reportsItself: true,
        keepsSleepTimer: true,
      });
      await tv.session.playEntries("music", items("a", "b", "c"), { index: 0 });
      await flush();
      tv.reset();
      return tv;
    };

    it("the end of the track is the output's to keep: what follows stays armed", async () => {
      const { session, output } = await onTv();
      await session.setSleepTimer("endOfTrack");
      session.append(items("d"));
      await flush();
      expect(output.callNames()).toContain("setSleepAtEnd");
      expect(
        output
          .argsOf("setUpcoming")
          .every((upcoming) => (upcoming as unknown[]).length > 0),
      ).toBe(true);
      expect(session.getSnapshot().sleepTimer.mode).toBe("endOfTrack");
    });

    // Unlike the phone's engine, which drops it with the track.
    it("a stop point stays through a track change until the output says otherwise", async () => {
      const { session, output } = await onTv();
      const mode = () => session.getSnapshot().sleepTimer.mode;
      await session.setStopAt(100);
      output.emit({
        type: "advanced",
        fromKey: "k0",
        fromPositionSeconds: 199.9,
        toKey: "k1",
      });
      await session.next();
      expect(mode()).toBe("stopAt");
      output.emit({
        type: "sleepTimerState",
        timer: { mode: "off", remainingMs: null },
      });
      expect(mode()).toBe("off");
    });

    it("a TV let go takes its timer along, the end of the track included", async () => {
      const { session, output } = await onTv();
      await session.setSleepTimer("endOfTrack");
      output.calls.length = 0;
      // It moved to a track no longer in the queue, with nothing after it.
      session.clearUpcoming();
      output.emit({
        type: "advanced",
        fromKey: "k0",
        fromPositionSeconds: 199.9,
        toKey: "k1",
      });
      expect(output.callNames()).toEqual(["setUpcoming", "stop"]);
      expect(session.getSnapshot().sleepTimer.mode).toBe("off");
    });

    // The next timer replaces the one the output runs: only off clears it.
    it("a timer replaced is not cleared first, a timer turned off is", async () => {
      const { session, output } = await onTv();
      await session.setSleepTimer({ durationMs: 60_000, fadeMs: 5_000 });
      await session.setSleepTimer("endOfTrack");
      await session.setStopAt(100);
      await session.setSleepTimer(null);
      expect(output.callNames()).toEqual([
        "setSleepTimer",
        "setSleepAtEnd",
        "setStopAt",
        "setSleepTimer",
      ]);
      expect(output.argsOf("setSleepTimer")).toEqual([
        { durationMs: 60_000, fadeMs: 5_000 },
        null,
      ]);
    });

    it("the timer the output says it runs is the one the session shows", async () => {
      const { session, output } = await onTv();
      output.emit({
        type: "sleepTimerState",
        timer: { mode: "duration", remainingMs: 1_200_000 },
      });
      expect(session.getSnapshot().sleepTimer).toEqual({
        mode: "duration",
        remainingMs: 1_200_000,
      });
      output.emit({
        type: "sleepTimerState",
        timer: { mode: "off", remainingMs: null },
      });
      expect(session.getSnapshot().sleepTimer.mode).toBe("off");
    });
  });

  it("an output that keeps its own order is not shuffled", async () => {
    const { session } = setup({
      features: { rate: null, queueEdit: false, sleepTimer: false },
    });
    await session.playEntries("music", items("a", "b", "c", "d"), {
      index: 0,
    });
    session.setShuffled(true);
    await flush();
    const snapshot = session.getSnapshot();
    expect(snapshot.shuffled).toBe(false);
    expect(snapshot.entries.map((entry) => entry.item.Id)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });

  it("sends nothing while the output reports itself", async () => {
    const { session, output, sent } = setup({ reportsItself: true });
    await session.playEntries("music", items("a", "b"), { index: 0 });
    output.emit(state("k0", "paused", 3));
    output.emit({
      type: "advanced",
      fromKey: "k0",
      fromPositionSeconds: 9,
      toKey: "k1",
    });
    await flush();
    expect(sent).toEqual([]);
  });

  // Review: with repeat one the armed next entry is the current one; its
  // failure must not cut off the track that plays.
  it("a next slot that fails on repeat one leaves the track playing, and plays it again at its end", async () => {
    const { session, output, reports, reset } = setup();
    await session.playEntries("music", items("a", "b"), { index: 0 });
    session.setRepeat("one");
    await flush();
    reset();

    output.emit({ type: "error", key: "k0", slot: "next", message: "offline" });
    await flush();
    expect(reports()).toEqual([]);
    expect(output.callNames()).not.toContain("start");
    expect(isPlayingOf(session.getSnapshot())).toBe(true);

    output.emit({ type: "ended", key: "k0", positionSeconds: 199.9 });
    await flush();
    expect(startsOf(output).map((start) => start.current.key)).toEqual(["k0"]);
    expect(reports()).toEqual(["stop k0 1999000000", "start k0 0"]);
  });

  // The replay stands in for the slot that failed: it goes with what asked for it.
  it.each([
    [
      "a sleep at the end of the track",
      (session: AudioSession) => session.setSleepTimer("endOfTrack"),
    ],
    [
      "repeat turned off",
      async (session: AudioSession) => session.setRepeat("off"),
    ],
  ])(
    "a repeat one that failed does not replay the track after %s",
    async (_name, change) => {
      const { session, output, reset } = setup();
      await session.playEntries("music", items("a"), { index: 0 });
      session.setRepeat("one");
      output.emit({
        type: "error",
        key: "k0",
        slot: "next",
        message: "offline",
      });
      await change(session);
      await flush();
      reset();

      output.emit({ type: "ended", key: "k0", positionSeconds: 199.9 });
      await flush();
      expect(output.callNames()).not.toContain("start");
      expect(isPlayingOf(session.getSnapshot())).toBe(false);
      expect(session.getSnapshot().sleepTimer.mode).toBe("off");
    },
  );

  it("a replay left behind by an advance does not repeat a later track", async () => {
    const { session, output, reset } = setup();
    await session.playEntries("music", items("a", "b"), { index: 0 });
    session.setRepeat("one");
    output.emit({ type: "error", key: "k0", slot: "next", message: "offline" });
    session.setRepeat("off");
    output.emit({
      type: "advanced",
      fromKey: "k0",
      fromPositionSeconds: 199.9,
      toKey: "k1",
    });
    await flush();
    reset();

    output.emit({ type: "ended", key: "k1", positionSeconds: 199.9 });
    await flush();
    expect(output.callNames()).not.toContain("start");
    expect(session.getSnapshot().state).toBe("ended");
  });

  it("the track a sleep at the end stops on shows its own length", async () => {
    const { session, output } = setup();
    const [a, b] = items("a", "b");
    await session.playEntries(
      "music",
      [a, { ...b, RunTimeTicks: 1_000_000_000 }],
      { index: 0 },
    );
    await session.setSleepTimer("endOfTrack");
    output.emit({ type: "ended", key: "k0", positionSeconds: 199.9 });
    await flush();
    expect(session.getSnapshot()).toMatchObject({
      index: 1,
      state: "paused",
      durationSeconds: 100,
    });
  });

  it("a place chosen while the track resolves is the one its start report gives", async () => {
    const { session, output, reports } = setup({ autoResolve: false });
    await session.playEntries("music", items("a"), { index: 0 });
    await session.seekTo(60);
    output.emit({
      type: "resolved",
      key: "k0",
      playSessionId: null,
      mediaSource: null,
      isTranscoding: false,
      url: "stream:a",
    });
    await flush();
    expect(reports()).toEqual(["start k0 600000000"]);
  });

  it("a shuffled queue edited on the TV comes back to the album's order", async () => {
    const { session, output } = setup();
    // k0, k2, k3, k1: what is left of it is not in the album's order either.
    const random = jest.spyOn(Math, "random").mockReturnValue(0);
    await session.playEntries("music", items("a", "b", "c", "d"), {
      index: 0,
      shuffled: true,
    });
    random.mockRestore();
    await flush();
    const { entries } = session.getSnapshot();
    const removed = entries[1];
    // Another phone removes a track, plays one next and adds one at the end.
    const next = { key: "tv-1", item: item("n") };
    const last = { key: "tv-2", item: item("z") };
    const held = [entries[0], next, ...entries.slice(2), last];
    output.emit({
      type: "queue",
      entries: held,
      index: 0,
      replaced: keysOf(entries),
    });
    expect(session.getSnapshot().entries).toEqual(held);

    session.setShuffled(false);
    expect(keysOf(session.getSnapshot().entries)).toEqual(
      ["k0", "tv-1", "k1", "k2", "k3", "tv-2"].filter(
        (key) => key !== removed.key,
      ),
    );
  });

  it("a music start with its modes gives the output the shuffled order and reports no mode change", async () => {
    const { session, output, reports } = setup();
    await session.playEntries("music", items("a", "b", "c", "d"), {
      index: 1,
      repeat: "all",
      shuffled: true,
    });
    await flush();
    const snapshot = session.getSnapshot();
    expect(snapshot.shuffled).toBe(true);
    expect(snapshot.repeat).toBe("all");
    // The tapped track plays first, the rest follow shuffled.
    expect(startsOf(output)[0].current.item.Id).toBe("b");
    // Repeat all: the upcoming list wraps, the first lap is the shuffled rest.
    expect(keysOf(startsOf(output)[0].upcoming.slice(0, 3))).toEqual(
      keysOf(snapshot.entries.slice(1)),
    );
    expect(reports()).toEqual(["start k1 0"]);
  });

  it("a stop ends the sleep timer, so a new queue neither shows it nor stops after its first track", async () => {
    const { session, output } = setup();
    await session.playEntries("music", items("a", "b"), { index: 0 });
    await session.setSleepTimer("endOfTrack");
    await session.stop();
    expect(session.getSnapshot().sleepTimer.mode).toBe("off");
    output.calls.length = 0;
    await session.playEntries("music", items("c", "d"), { index: 0 });
    await flush();
    expect(startsOf(output)[0].upcoming.map((entry) => entry.item.Id)).toEqual([
      "d",
    ]);
    await session.setSleepTimer({ durationMs: 60_000, fadeMs: 1_000 });
    await session.stop();
    expect(session.getSnapshot().sleepTimer.mode).toBe("off");
  });

  it.each([
    ["book", "music"],
    ["music", "book"],
  ] as const)(
    "a timer set for a %s ends when %s takes over",
    async (first, second) => {
      const { session, output, reset } = setup();
      await session.playEntries(first, items("a", "b"), { index: 0 });
      await session.setSleepTimer({ durationMs: 60_000, fadeMs: 1_000 });
      // The same kind keeps it: an evening of several albums has one timer.
      await session.playEntries(first, items("c", "d"), { index: 0 });
      expect(session.getSnapshot().sleepTimer.mode).toBe("duration");
      reset();

      await session.playEntries(second, items("e", "f"), { index: 0 });
      await flush();
      expect(session.getSnapshot().sleepTimer.mode).toBe("off");
      expect(output.argsOf("setSleepTimer")).toEqual([null]);

      // The end of the track is the session's own: the queue goes on after it.
      await session.setSleepTimer("endOfTrack");
      reset();
      await session.playEntries(first, items("g", "h"), { index: 0 });
      await flush();
      expect(startsOf(output)[0].upcoming).toHaveLength(1);
    },
  );

  it("a volume change arms the next track again, so it plays at the new volume too", async () => {
    const { session, output } = setup();
    await session.playEntries("music", items("a", "b"), { index: 0 });
    await flush();
    output.calls.length = 0;
    await session.setVolume(0.5);
    // Off the engine first: it would advance to the one armed at the old volume.
    expect(output.callNames()).toEqual([
      "setUpcoming",
      "setVolume",
      "setUpcoming",
    ]);
    expect(output.argsOf("setUpcoming").map(keysOf)).toEqual([[], ["k1"]]);

    // The track ends before the next one is open again: the queue goes on.
    output.calls.length = 0;
    output.emit({ type: "ended", key: "k0", positionSeconds: 200 });
    await flush();
    expect(startsOf(output).map((start) => start.current.key)).toEqual(["k1"]);
  });

  it("a volume the engine refuses still leaves the next track armed", async () => {
    const { session, output } = setup();
    await session.playEntries("music", items("a", "b"), { index: 0 });
    await flush();
    output.calls.length = 0;
    jest.spyOn(output, "setVolume").mockRejectedValueOnce(new Error("gone"));
    await expect(session.setVolume(0.5)).rejects.toThrow("gone");
    expect(output.argsOf("setUpcoming").map(keysOf)).toEqual([[], ["k1"]]);
  });

  it("a volume change never empties the queue a TV holds", async () => {
    const { session, output } = setup({ id: "cast", reportsItself: true });
    await session.playEntries("music", items("a", "b"), { index: 0 });
    await flush();
    output.calls.length = 0;
    await session.setVolume(0.5);
    expect(output.argsOf("setUpcoming").map(keysOf)).not.toContainEqual([]);
  });

  it("says whether it plays since a start, which a session restored at launch does not", async () => {
    const first = setup();
    await first.session.playEntries("music", items("a", "b"), { index: 0 });
    expect(first.session.getSnapshot().live).toBe(true);
    first.output.emit(state("k0", "paused", 12));
    const restored = setup();
    expect(restored.session.getSnapshot().entries).toHaveLength(2);
    expect(restored.session.getSnapshot().live).toBe(false);
  });

  // The mini player's cross: a paused queue comes back at the next launch,
  // one that was closed does not.
  it("a stop forgets the kept queue, so the next launch restores nothing", async () => {
    const first = setup();
    await first.session.playEntries("music", items("a", "b"), { index: 0 });
    first.output.emit(state("k0", "playing", 12));
    await flush();
    expect(storage.getString(AUDIO_SESSION_STORAGE_KEY)).toBeDefined();

    await first.session.stop();
    await flush();
    expect(storage.getString(AUDIO_SESSION_STORAGE_KEY)).toBeUndefined();
    const relaunched = setup();
    expect(relaunched.session.getSnapshot()).toMatchObject({
      entries: [],
      kind: null,
    });
  });

  it("a volume change reaches the output only while something plays", async () => {
    const { session, output } = setup();
    await session.setVolume(0.5);
    expect(output.argsOf("setVolume")).toEqual([]);
    await session.playEntries("music", items("a"), { index: 0 });
    await session.setVolume(0.5);
    expect(output.argsOf("setVolume")).toEqual([0.5]);
  });

  it("removing the current entry while nothing plays starts the next one from its beginning", async () => {
    const { session, output, reset } = setup();
    await session.playEntries("music", items("a", "b", "c"), { index: 0 });
    output.emit(state("k0", "paused", 200));
    const leave = enterVideoSession();
    leave();
    await flush();
    reset();

    session.removeAt(0);
    expect(session.getPosition()).toBe(0);
    await session.play();
    expect(startsOf(output)[0].current.key).toBe("k1");
    expect(startsOf(output)[0].startSeconds).toBe(0);
  });

  it("songs added to an emptied queue are music, kept for the next launch", async () => {
    const { session } = setup();
    await session.playEntries("music", items("a"), { index: 0 });
    await session.stop();
    session.append(items("b"));
    expect(session.getSnapshot().kind).toBe("music");
    expect(storage.getString(AUDIO_SESSION_STORAGE_KEY)).toContain(
      '"kind":"music"',
    );
  });

  it("keeps the restored session through a signed-out first configure and an edit before sign-in", async () => {
    const first = setup();
    await first.session.playEntries("music", items("a", "b"), { index: 1 });
    first.output.emit(state("k1", "paused", 42));
    await flush();

    const second = setup({}, null);
    second.session.configure(null);
    await second.session.setRate(1.5);
    second.session.configure(accountA);
    expect(keysOf(second.session.getSnapshot().entries)).toEqual(["k0", "k1"]);
    expect(second.session.getPosition()).toBe(42);
    expect(storage.getString(AUDIO_SESSION_STORAGE_KEY)).toContain(
      '"rate":1.5',
    );
  });

  it.each([
    [
      "the end of the track, then a stop point, arms the next entry again",
      async (session: ReturnType<typeof setup>["session"]) => {
        await session.setSleepTimer("endOfTrack");
        await session.setStopAt(100);
      },
      (output: FakeAudioOutput) => {
        expect(keysOf(output.argsOf("setUpcoming").at(-1))[0]).toBe("k1");
        expect(output.argsOf("setStopAt")).toEqual([100]);
      },
    ],
    [
      "a duration, then a stop point, cancels the duration",
      async (session: ReturnType<typeof setup>["session"]) => {
        await session.setSleepTimer({ durationMs: 60_000, fadeMs: 5_000 });
        await session.setStopAt(100);
      },
      (output: FakeAudioOutput) => {
        expect(output.argsOf("setSleepTimer")).toEqual([
          { durationMs: 60_000, fadeMs: 5_000 },
          null,
        ]);
      },
    ],
    [
      "a stop point, then the end of the track, clears the stop point",
      async (session: ReturnType<typeof setup>["session"]) => {
        await session.setStopAt(100);
        await session.setSleepTimer("endOfTrack");
      },
      (output: FakeAudioOutput) => {
        expect(output.argsOf("setStopAt")).toEqual([100, null]);
        expect(output.argsOf("setUpcoming")).toEqual([[]]);
      },
    ],
  ])("switching sleep modes: %s", async (_name, act, check) => {
    const { session, output, reset } = setup();
    await session.playEntries("music", items("a", "b"), { index: 0 });
    await flush();
    reset();
    await act(session);
    check(output);
  });
});

describe("the phone's own copy of a track", () => {
  afterEach(() => store.set(settingsAtom, null));

  it.each([
    [undefined, "file:///cache/a"],
    [true, "file:///cache/a"],
    [false, null],
  ])("with preferLocalAudio %s plays from %s", (preferLocalAudio, expected) => {
    store.set(settingsAtom, { preferLocalAudio });
    expect(localCopyOf("a", "music")).toBe(expected);
    // The setting is about songs: a book plays from its download.
    expect(localCopyOf("a", "book")).toBe("file:///cache/a");
  });
});

describe("the reports the server took", () => {
  it("are heard with the time each was sent; one that failed is not", async () => {
    const output = fakeAudioOutput();
    let clock = 1_000;
    let refuse = false;
    let keyCount = 0;
    const session = createAudioSession({
      output,
      send: async () => {
        clock += 50;
        if (refuse) throw new Error("offline");
      },
      nextKey: () => `k${keyCount++}`,
      now: () => clock,
    });
    session.configure(accountA);
    const heard: string[] = [];
    session.subscribeReports((report, sentAt) =>
      heard.push(`${describeReport(report)} @${sentAt}`),
    );

    await session.playEntries("music", items("a"), { index: 0, play: true });
    await flush();
    output.emit(state("k0", "playing", 0));
    await flush();
    refuse = true;
    output.emit(state("k0", "paused", 12));
    await flush();

    expect(heard).toEqual(["start k0 0 @1000"]);
  });
});
