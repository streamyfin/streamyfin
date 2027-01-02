import { ADAPTIVE_RETRY_AFTER_FAILURE_MS } from "@/constants/Bitrate";
import {
  AdaptiveAuto,
  type AdaptiveStream,
  streamBitrateOf,
} from "./adaptiveAuto";

const MB = 1_000_000;

describe("what a stream carries", () => {
  test("is the file's bitrate when the file plays as is", () => {
    expect(streamBitrateOf("DirectPlay", { Bitrate: 10 * MB })).toBe(10 * MB);
  });

  test("is the file's bitrate for a remux, whatever cap its address carries", () => {
    expect(
      streamBitrateOf("DirectStream", {
        Bitrate: 10 * MB,
        TranscodingUrl:
          "/videos/1/master.m3u8?VideoBitrate=48000000&AudioBitrate=384000",
      }),
    ).toBe(10 * MB);
  });

  test("is the transcode's video and audio bitrates", () => {
    expect(
      streamBitrateOf("Transcode", {
        Bitrate: 60 * MB,
        TranscodingUrl:
          "/videos/1/master.m3u8?VideoBitrate=3116000&AudioBitrate=384000",
      }),
    ).toBe(3.5 * MB);
  });

  test("is unknown when neither says", () => {
    expect(
      streamBitrateOf("Transcode", { TranscodingUrl: "/videos/1/master.m3u8" }),
    ).toBeUndefined();
  });
});

/** A file streamed as is at 10 Mb/s, under the 48.5 Mb/s Auto started at. */
const direct = (now: number): AdaptiveStream => ({
  now,
  playMethod: "DirectPlay",
  cap: 48.5 * MB,
  streamBitrate: 10 * MB,
  mediaBitrate: 10 * MB,
  cacheTarget: 10,
});

const started = (stream: AdaptiveStream = direct(0)) => {
  const auto = new AdaptiveAuto({ ratio: 0.7 });
  auto.startStream(stream);
  auto.state(stream.now + 1_000, true, false);
  return auto;
};

/** Progress ticks, one a second from `from`, each playing a second of media. */
const ticks = (
  auto: AdaptiveAuto,
  from: number,
  caches: number[],
  firstPosition = 0,
  duration = 3_600,
) =>
  caches.map((cacheSeconds, i) =>
    auto.tick({
      now: from + i * 1_000,
      position: firstPosition + i,
      duration,
      cacheSeconds,
    }),
  );

describe("stepping down", () => {
  test("ask for the share of what the link carried when the stream stalls", () => {
    const auto = started();
    // The cache loses half a second a second: the link carries half the stream.
    ticks(auto, 7_000, [8, 7.5, 7, 6.5, 6, 5.5]);
    expect(auto.state(12_500, true, true)).toBeNull();

    expect(auto.check(14_600)).toEqual({
      kind: "stepDown",
      cap: 3.5 * MB,
      throughput: 5 * MB,
    });
  });

  test("step down when the cache stays low, before the stream stalls", () => {
    const auto = started();
    const actions = ticks(auto, 7_000, [5, 4, 3, 2.5, 1.5, 1.2, 1, 0.8]);

    expect(actions.slice(0, -1).every((action) => action === null)).toBe(true);
    expect(actions.at(-1)).toMatchObject({ kind: "stepDown" });
  });

  test("take the cap under three quarters of the bitrate when it cannot read the link", () => {
    const auto = started({
      ...direct(0),
      streamBitrate: undefined,
      cap: 10 * MB,
    });
    auto.state(7_000, true, true);

    expect(auto.check(9_100)).toEqual({ kind: "stepDown", cap: 4 * MB });
  });

  test("follow the caps when the cache held, as the link is not what stalled", () => {
    const auto = started();
    // The cache held: whatever stalled, the link is not the reading to follow.
    ticks(auto, 7_000, [9, 9, 9, 9, 9, 9]);
    auto.state(12_500, true, true);

    expect(auto.check(14_600)).toEqual({ kind: "stepDown", cap: 4 * MB });
  });

  // The player says it is loading until the first image, so a stream the link
  // cannot carry never counts as started.
  test("step down when a start shows no image for too long", () => {
    const auto = new AdaptiveAuto({ ratio: 0.7 });
    auto.startStream(direct(0));
    auto.state(1_000, true, true);

    expect(auto.check(15_900)).toBeNull();
    expect(auto.check(16_000)).toEqual({ kind: "stepDown", cap: 4 * MB });
    expect(auto.check(17_000)).toBeNull();
  });

  /** The 4 Mb/s transcode a start without an image asked for. */
  const transcoded = (now: number): AdaptiveStream => ({
    ...direct(now),
    playMethod: "Transcode",
    cap: 4 * MB,
    streamBitrate: 4 * MB,
  });

  // The server takes longer than the budget to send a resumed transcode's
  // first image: asking again cut each one before it, down to the lowest cap.
  test("step down once when the transcode it asked for is slow to start", () => {
    const auto = new AdaptiveAuto({ ratio: 0.7 });
    auto.startStream(direct(0));
    auto.state(1_000, true, true);
    expect(auto.check(16_000)).toMatchObject({ kind: "stepDown" });

    auto.startStream(transcoded(17_000));
    auto.state(17_500, true, true);

    expect(auto.check(33_000)).toBeNull();
    expect(auto.check(77_000)).toBeNull();
  });

  // A server can send the file itself again, whatever cap it was asked for:
  // each new request cut the same start before its image, every 15 seconds.
  test("step down once when the server sends the same file back", () => {
    const auto = new AdaptiveAuto({ ratio: 0.7 });
    auto.startStream(direct(0));
    auto.state(1_000, true, true);
    expect(auto.check(16_000)).toMatchObject({ kind: "stepDown" });

    auto.startStream(direct(17_000));
    auto.state(17_500, true, true);
    expect(auto.check(33_000)).toBeNull();
    expect(auto.check(77_000)).toBeNull();

    // Its first image came: a stall counts again.
    auto.state(80_000, true, false);
    auto.state(86_000, true, true);
    expect(auto.check(88_000)).toMatchObject({ kind: "stepDown" });
  });

  test("ask again for a start whose lower stream could not be had", () => {
    const auto = new AdaptiveAuto({ ratio: 0.7 });
    auto.startStream(direct(0));
    auto.state(1_000, true, true);
    expect(auto.check(16_000)).toMatchObject({ kind: "stepDown" });
    auto.swapFailed(17_000);

    expect(auto.check(17_000 + ADAPTIVE_RETRY_AFTER_FAILURE_MS)).toMatchObject({
      kind: "stepDown",
    });
  });

  test("step down when a transcode stalls after its first image", () => {
    const auto = new AdaptiveAuto({ ratio: 0.7 });
    auto.startStream(transcoded(0));
    auto.state(500, true, true);
    auto.state(26_000, true, false);
    auto.state(32_000, true, true);

    expect(auto.check(33_900)).toBeNull();
    expect(auto.check(34_000)).toEqual({ kind: "stepDown", cap: 2 * MB });
  });

  test("not count a start the user paused", () => {
    const auto = new AdaptiveAuto({ ratio: 0.7 });
    auto.startStream(direct(0));
    auto.state(1_000, true, true);
    auto.state(3_000, false, true);
    expect(auto.check(20_000)).toBeNull();

    auto.state(30_000, true, true);
    expect(auto.check(40_000)).toBeNull();
    expect(auto.check(45_000)).toMatchObject({ kind: "stepDown" });
  });

  test("count a start again from a seek", () => {
    const auto = new AdaptiveAuto({ ratio: 0.7 });
    auto.startStream(direct(0));
    auto.state(1_000, true, true);
    auto.seeked(14_000);

    expect(auto.check(20_000)).toBeNull();
    expect(auto.check(29_000)).toMatchObject({ kind: "stepDown" });
  });

  test("count nothing during the grace that follows a start", () => {
    const auto = started();
    auto.state(2_000, true, true);
    auto.state(5_900, true, false);

    expect(auto.check(7_000)).toBeNull();
  });

  test("count nothing during the grace that follows a seek", () => {
    const auto = started();
    auto.seeked(20_000);
    auto.state(20_500, true, true);

    expect(auto.check(24_000)).toBeNull();
  });

  test("leave the end of a file alone, where the cache empties by itself", () => {
    const auto = started();
    const actions = ticks(auto, 7_000, [1, 0.8, 0.5, 0.2, 0, 0], 3_590, 3_600);

    expect(actions.every((action) => action === null)).toBe(true);
  });

  test("not count a stall the user paused through", () => {
    const auto = started();
    auto.state(7_000, true, true);
    auto.state(7_500, false, true);

    expect(auto.check(12_000)).toBeNull();
  });

  test("never go under the lowest cap", () => {
    const auto = started({
      ...direct(0),
      cap: 250_000,
      streamBitrate: 250_000,
    });
    auto.state(7_000, true, true);

    expect(auto.check(10_000)).toBeNull();
  });

  // The user paused a stall: there is nothing to replace while paused.
  test("ask nothing once the user pauses a stalled stream", () => {
    const auto = started();
    auto.state(7_000, true, true);

    expect(auto.state(9_500, false, true)).toBeNull();
    expect(auto.check(12_000)).toBeNull();
  });

  test("leave a stall at the end of a file alone", () => {
    const auto = started();
    ticks(auto, 7_000, [5, 4], 3_588, 3_600);
    auto.state(9_000, true, true);

    expect(auto.check(12_000)).toBeNull();
  });

  // The lower stream could not start: the stalled one plays on, and Auto
  // asks again after a while instead of never again.
  test("ask again, after a while, when the stream it asked for could not start", () => {
    const auto = started();
    auto.state(7_000, true, true);
    expect(auto.check(9_100)).toMatchObject({ kind: "stepDown" });

    auto.swapFailed(9_200);

    expect(auto.check(20_000)).toBeNull();
    expect(auto.check(41_300)).toMatchObject({ kind: "stepDown" });
  });

  test("ask once, until the next stream starts", () => {
    const auto = started();
    auto.state(7_000, true, true);
    expect(auto.check(9_100)).toMatchObject({ kind: "stepDown" });

    expect(auto.check(12_000)).toBeNull();
  });
});

/**
 * A seek at `at` as ExoPlayer tells it: loading, then the seek, a tick a second
 * while it loads, each with the cache of `caches`, and, `landsAfter` ms later,
 * the landing. Then it plays with its cache full. The first action asked for.
 */
const seek = (
  auto: AdaptiveAuto,
  at: number,
  caches: number[],
  landsAfter = Number.POSITIVE_INFINITY,
) => {
  auto.state(at, true, true);
  auto.seeked(at);
  for (const [i, loaded] of caches.entries()) {
    const now = at + (i + 1) * 1_000;
    const landed = now >= at + landsAfter;
    if (landed && now - 1_000 < at + landsAfter) {
      auto.landed({ now: at + landsAfter, position: 90, cacheSeconds: loaded });
      auto.state(at + landsAfter, true, false);
    }
    const action = auto.tick({
      now,
      position: 90 + (landed ? (now - at - landsAfter) / 1_000 : 0),
      duration: 3_600,
      cacheSeconds: loaded,
    });
    if (action) return { after: now - at, ...action };
  }
  return null;
};
const nothing = (seconds: number) => Array<number>(seconds).fill(0);
const full = (seconds: number) => Array<number>(seconds).fill(25);

// Skipping an intro on a server slow to answer took a film that a home network
// carries with ease down to 250 kb/s, or to 8 Mb/s, after seven seconds.
describe("the load of a seek", () => {
  test("waits on the server as long as a start does", () => {
    expect(seek(started(), 20_000, nothing(20))).toEqual({
      after: 15_000,
      kind: "stepDown",
      cap: 4 * MB,
    });
  });

  test("waits as long when the cache is full and only the picture is late", () => {
    expect(seek(started(), 20_000, full(20))).toEqual({
      after: 15_000,
      kind: "stepDown",
      cap: 4 * MB,
    });
  });

  test("asks nothing once it landed, however long it took", () => {
    const caches = [...nothing(7), ...full(30)];

    expect(seek(started(), 20_000, caches, 7_500)).toBeNull();
  });

  test("does not add up with the load of another seek", () => {
    const auto = started();
    const caches = [...nothing(6), ...full(9)];

    expect(seek(auto, 20_000, caches, 6_500)).toBeNull();
    expect(seek(auto, 36_000, caches, 6_500)).toBeNull();
  });

  test("steps down on a link read as slow, at the share it carried", () => {
    const slow = Array.from({ length: 10 }, (_, i) => (i + 1) * 0.3);

    expect(seek(started(), 20_000, slow)).toEqual({
      after: 7_000,
      kind: "stepDown",
      cap: 2.1 * MB,
      throughput: 3 * MB,
    });
  });

  test("reads the link from the first media, not from the wait before it", () => {
    expect(
      seek(started(), 20_000, [...nothing(6), 1, 2, ...full(20)], 8_500),
    ).toBeNull();
  });

  test("never cuts a transcode that starts over at the new position", () => {
    const auto = started({
      ...direct(0),
      playMethod: "Transcode",
      cap: 4 * MB,
      streamBitrate: 4 * MB,
    });

    expect(seek(auto, 20_000, nothing(60))).toBeNull();
  });

  // iOS says a seek landed at the first position near its target, its image
  // still to come.
  test("never cuts a transcode said to have landed before its image", () => {
    const auto = started({
      ...direct(0),
      playMethod: "Transcode",
      cap: 4 * MB,
      streamBitrate: 4 * MB,
    });
    auto.seeked(20_000);
    auto.state(20_010, true, true);
    auto.landed({ now: 20_200, position: 90, cacheSeconds: 0 });

    expect(auto.check(80_000)).toBeNull();
  });

  test("starts its wait again after a pause", () => {
    const auto = started();
    expect(seek(auto, 20_000, nothing(6))).toBeNull();
    auto.state(26_500, false, true);
    auto.state(60_000, true, true);

    expect(auto.check(74_900)).toBeNull();
    expect(auto.check(75_000)).toMatchObject({ kind: "stepDown" });
  });

  // A mount that hands over its first bytes, then sleeps.
  test("reads no link from a cache that stopped at its first bytes", () => {
    expect(seek(started(), 20_000, Array<number>(20).fill(0.1))).toEqual({
      after: 15_000,
      kind: "stepDown",
      cap: 4 * MB,
    });
  });

  // The cache's end, 91.8 s, did not move: nothing came since the seek landed.
  test("goes on in a wait for what comes after the cache it landed on", () => {
    const auto = started();
    auto.seeked(20_000);
    auto.state(20_100, true, true);
    auto.state(21_000, true, false);
    auto.landed({ now: 21_200, position: 90, cacheSeconds: 1.8 });
    auto.state(23_000, true, true);

    expect(auto.check(37_900)).toBeNull();
    expect(auto.check(38_000)).toMatchObject({ kind: "stepDown" });
  });

  test("goes on after the landing of a seek inside the cache", () => {
    const auto = started();
    auto.seeked(20_000);
    auto.landed({ now: 20_100, position: 90, cacheSeconds: 1.9 });
    auto.state(22_000, true, true);

    expect(auto.check(36_900)).toBeNull();
    expect(auto.check(37_000)).toMatchObject({ kind: "stepDown" });
  });

  test("does not pass on to the stream that replaces this one", () => {
    const auto = started();
    auto.seeked(20_000);
    auto.startStream(direct(20_500));
    auto.state(21_000, true, false);
    auto.state(23_000, true, true);

    expect(auto.check(27_900)).toBeNull();
    expect(auto.check(28_000)).toMatchObject({ kind: "stepDown" });
  });

  test("waits as long when the player says it loads after the seek", () => {
    const auto = started();
    auto.seeked(20_000);
    auto.state(20_500, true, true);

    expect(auto.check(35_400)).toBeNull();
    expect(auto.check(35_500)).toEqual({ kind: "stepDown", cap: 4 * MB });
  });

  // The order each player tells a seek in: ExoPlayer loads, then seeks.
  describe.each(["ExoPlayer", "mpv"])("that %s landed too early", (player) => {
    /**
     * A seek that lands on the last of the cache, as a TV logged it: 97 ms of
     * play, then a wait during which the cache holds what `cacheAt` says, so
     * many seconds in. The first action asked for, from the start of the wait.
     */
    const waitAfterLanding = (
      cacheAt: (seconds: number) => number,
      lasts = Number.POSITIVE_INFINITY,
      stream = direct(0),
    ) => {
      const auto = started(stream);
      if (player === "ExoPlayer") auto.state(20_000, true, true);
      auto.seeked(20_000);
      if (player === "mpv") auto.state(20_010, true, true);
      auto.landed({ now: 20_380, position: 140, cacheSeconds: 0.1 });
      auto.state(20_380, true, false);
      const from = 20_477;
      auto.state(from, true, true);
      for (let second = 1; second <= 30; second++) {
        if (second === lasts) auto.state(from + second * 1_000, true, false);
        const action = auto.tick({
          now: from + second * 1_000,
          position: 140 + Math.max(0, second - lasts),
          duration: 3_600,
          cacheSeconds: cacheAt(second),
        });
        if (action) return { after: second * 1_000, ...action };
      }
      return null;
    };

    test("asks nothing while the cache fills as fast as the film plays", () => {
      expect(waitAfterLanding((second) => second, 12)).toBeNull();
    });

    test("waits on the server as long as a start does", () => {
      expect(waitAfterLanding(() => 0.1)).toEqual({
        after: 15_000,
        kind: "stepDown",
        cap: 4 * MB,
      });
    });

    // mpv reads nothing of the link while it waits: no other limit would do.
    test("waits no longer for a transcode, whose first image came", () => {
      const transcode: AdaptiveStream = {
        ...direct(0),
        playMethod: "Transcode",
        cap: 4 * MB,
        streamBitrate: 4 * MB,
      };

      expect(waitAfterLanding(() => 0.1, undefined, transcode)).toEqual({
        after: 15_000,
        kind: "stepDown",
        cap: 2 * MB,
      });
    });

    test("still steps down on a link read as slow", () => {
      expect(waitAfterLanding((second) => second * 0.5)).toEqual({
        after: 7_000,
        kind: "stepDown",
        cap: 3.5 * MB,
        throughput: 5 * MB,
      });
    });
  });

  // ExoPlayer ticks while it waits, mpv does not.
  describe.each(["ExoPlayer", "mpv"])(
    "that %s landed on its cache",
    (player) => {
      /**
       * Plays on from a landing at 140 s, `held` seconds of cache ahead, with a
       * link that brings `brings(second)` seconds of media a second. The player
       * says it holds `said` as it lands. The first action asked for, and when,
       * in ms since the landing.
       */
      const playOn = ({
        held,
        said = held,
        brings,
        from = 140,
      }: {
        held: number;
        said?: number;
        brings: (second: number) => number;
        from?: number;
      }) => {
        const auto = started();
        if (player === "ExoPlayer") auto.state(20_000, true, true);
        auto.seeked(20_000);
        if (player === "mpv") auto.state(20_010, true, true);
        const landing = 20_600;
        auto.landed({ now: landing, position: from, cacheSeconds: said });
        auto.state(landing, true, false);
        let position = from;
        let end = from + held;
        let waits = false;
        for (let after = 100; after <= 40_000; after += 100) {
          const now = landing + after;
          end += brings(after / 1_000) / 10;
          if (!waits) position = Math.min(position + 0.1, end);
          const cacheSeconds = end - position;
          const wasWaiting = waits;
          waits = waits ? cacheSeconds < 2.5 : cacheSeconds < 0.05;
          const action =
            waits !== wasWaiting
              ? auto.state(now, true, waits)
              : after % 1_000 !== 0
                ? null
                : waits && player === "mpv"
                  ? auto.check(now)
                  : auto.tick({ now, position, duration: 3_600, cacheSeconds });
          if (action) return { after, ...action };
        }
        return null;
      };
      const dead = () => 0;
      const silentFor = (seconds: number) => (second: number) =>
        second < seconds ? 0 : 3;

      // Seen on a TV: 2.7 s of cache, then a server silent for 9 s.
      test("asks nothing of a server that answers after the cache ran out", () => {
        expect(playOn({ held: 2.7, brings: silentFor(8.4) })).toBeNull();
      });

      test("waits on a dead link as long as a start does", () => {
        expect(playOn({ held: 2.7, brings: dead })).toMatchObject({
          after: 18_000,
          kind: "stepDown",
          cap: 4 * MB,
        });
      });

      // Eight seconds of play with nothing coming in read as a dead link.
      test("waits as long when it landed on enough cache to read the link", () => {
        expect(playOn({ held: 8, brings: dead })).toMatchObject({
          after: 23_000,
          kind: "stepDown",
          cap: 4 * MB,
        });
      });

      test("steps down on a slow link as soon as after any stall", () => {
        expect(playOn({ held: 2.7, brings: () => 1 / 3 })).toMatchObject({
          after: 7_000,
          kind: "stepDown",
        });
      });

      test("counts a stall once media came since the landing", () => {
        expect(
          playOn({ held: 2.7, brings: (second) => (second < 1 ? 1 : 0) }),
        ).toMatchObject({ after: 7_000, kind: "stepDown" });
      });

      // mpv can still say what it held before the seek.
      test("steps down on a slow link when it said it held more", () => {
        expect(
          playOn({ held: 2.7, said: 20, brings: () => 1 / 3 }),
        ).toMatchObject({ after: 7_000, kind: "stepDown" });
      });

      test("counts the stall when it said it held less", () => {
        expect(playOn({ held: 2.7, said: 0, brings: dead })).toMatchObject({
          after: 7_000,
          kind: "stepDown",
        });
      });

      // As a TV logged it: its clock jumped over the cache 97 ms after it landed.
      test("asks nothing when its clock jumps to the end of the cache", () => {
        const auto = started();
        auto.state(20_000, true, true);
        auto.seeked(20_000);
        auto.landed({ now: 20_380, position: 140.14, cacheSeconds: 2.84 });
        auto.state(20_380, true, false);
        auto.state(20_477, true, true);
        for (let second = 1; second <= 14; second++) {
          const now = 20_477 + second * 1_000;
          const tick = { now, position: 142.816, duration: 3_600 };
          expect(
            player === "mpv"
              ? auto.check(now)
              : auto.tick({ ...tick, cacheSeconds: 0.16 }),
          ).toBeNull();
        }
      });
    },
  );

  // Too slow to move the cache's end before the wait: read while it lasts.
  test("reads a link that slow from the wait, not from the play before it", () => {
    const auto = started();
    auto.state(20_000, true, true);
    auto.seeked(20_000);
    auto.landed({ now: 20_600, position: 140, cacheSeconds: 2.7 });
    auto.state(20_600, true, false);
    ticks(auto, 21_600, [1.8, 0.9], 141);
    auto.state(23_600, true, true);
    const actions = Array.from({ length: 8 }, (_, i) =>
      auto.tick({
        now: 24_600 + i * 1_000,
        position: 143,
        duration: 3_600,
        cacheSeconds: 0.1 * (i + 1),
      }),
    );

    expect(actions.findIndex((action) => action !== null)).toBe(5);
    expect(actions[5]).toMatchObject({ throughput: MB });
  });

  test("leaves a later stall counted as any other", () => {
    const auto = started();
    expect(seek(auto, 20_000, full(10), 1_000)).toBeNull();
    auto.state(40_000, true, true);

    expect(auto.check(42_000)).toMatchObject({ kind: "stepDown" });
  });
});

// mpv empties its cache for some tracks and waits for the new one, with no word
// of a seek: a subtitle picked in the film took it down to 500 kb/s.
describe("a change of track", () => {
  /** Plays with its cache full, changes track at 20 s and loads 200 ms later. */
  const changed = (stream?: AdaptiveStream) => {
    const auto = started(stream);
    ticks(auto, 7_000, Array<number>(13).fill(10));
    auto.trackChanged(20_000);
    auto.tick({
      now: 20_100,
      position: 13.1,
      duration: 3_600,
      cacheSeconds: 10,
    });
    auto.state(20_200, true, true);
    return auto;
  };

  test("asks nothing while the player loads the new track", () => {
    const auto = changed();

    expect(auto.check(23_000)).toBeNull();
    expect(auto.check(30_000)).toBeNull();
    expect(auto.state(30_500, true, false)).toBeNull();
  });

  test("asks nothing when the player says it loads before the change is known", () => {
    const auto = started();
    auto.state(20_000, true, true);
    auto.trackChanged(20_100);

    expect(auto.check(30_000)).toBeNull();
  });

  test("steps down when nothing comes for as long as a start may take", () => {
    const auto = changed();

    expect(auto.check(35_100)).toBeNull();
    expect(auto.check(35_300)).toMatchObject({ kind: "stepDown" });
  });

  const transcode: AdaptiveStream = {
    ...direct(0),
    playMethod: "Transcode",
    cap: 4 * MB,
    streamBitrate: 4 * MB,
  };

  // The conversion goes on where it was: this wait is not its first image's.
  test("steps down as late on a transcode", () => {
    const auto = changed(transcode);

    expect(auto.check(35_100)).toBeNull();
    expect(auto.check(35_300)).toMatchObject({ kind: "stepDown" });
  });

  test("leaves a transcode the time to start over when a seek is not loading yet", () => {
    const auto = started(transcode);
    auto.seeked(20_000);
    auto.trackChanged(20_100);
    auto.state(20_200, true, true);

    expect(auto.check(80_000)).toBeNull();
  });

  test("leaves a transcode the time to start over when a seek still loads", () => {
    const auto = started(transcode);
    auto.seeked(20_000);
    auto.state(20_100, true, true);
    auto.trackChanged(27_000);

    expect(auto.check(80_000)).toBeNull();
  });

  test("leaves a transcode the time to start over at a later seek", () => {
    const auto = changed(transcode);
    auto.state(21_000, true, false);
    auto.seeked(30_000);
    auto.state(30_100, true, true);

    expect(auto.check(90_000)).toBeNull();
  });

  // The cache it dropped is not media the link failed to carry.
  test("reads a slow link from what comes after the change", () => {
    const auto = changed();
    auto.state(26_000, true, false);
    const actions = ticks(
      auto,
      26_000,
      [4.5, 4, 3.5, 3, 2.5, 2, 1.5, 1, 0.5, 0],
    );

    expect(actions.find((action) => action !== null)).toMatchObject({
      kind: "stepDown",
      throughput: 5 * MB,
    });
  });

  test("leaves a later stall counted as any other", () => {
    const auto = changed();
    auto.state(21_000, true, false);
    auto.state(40_000, true, true);

    expect(auto.check(42_000)).toMatchObject({ kind: "stepDown" });
  });

  test("gives a stream with no image yet no more time", () => {
    const auto = new AdaptiveAuto({ ratio: 0.7 });
    auto.startStream(direct(0));
    auto.state(1_000, true, true);
    auto.trackChanged(14_000);

    expect(auto.check(16_000)).toMatchObject({ kind: "stepDown" });
  });
});

describe("stepping up", () => {
  /** The 3.5 Mb/s transcode a step down asked for. */
  const lowered = (now: number): AdaptiveStream => ({
    now,
    playMethod: "Transcode",
    cap: 3.5 * MB,
    streamBitrate: 3.5 * MB,
    mediaBitrate: 10 * MB,
    cacheTarget: 10,
  });

  test("measure again after two minutes without a stall, the cache full", () => {
    const auto = started(lowered(0));
    const early = ticks(auto, 100_000, [9, 9, 9]);
    const due = auto.tick({
      now: 121_000,
      position: 121,
      duration: 3_600,
      cacheSeconds: 9,
    });

    expect(early.every((action) => action === null)).toBe(true);
    expect(due).toEqual({ kind: "probe" });
  });

  // A measure whose result nobody took, the user's pick having asked for
  // another stream meanwhile, which could not start: Auto measured never again.
  test("measure again after a stream it was asked for could not start", () => {
    const auto = started(lowered(0));
    ticks(auto, 100_000, [9, 9, 9]);
    expect(
      auto.tick({
        now: 121_000,
        position: 121,
        duration: 3_600,
        cacheSeconds: 9,
      }),
    ).toEqual({ kind: "probe" });

    auto.swapFailed(122_000);

    expect(
      auto.tick({
        now: 160_000,
        position: 160,
        duration: 3_600,
        cacheSeconds: 9,
      }),
    ).toEqual({ kind: "probe" });
  });

  test("not measure while the cache is low", () => {
    const auto = started(lowered(0));

    expect(
      auto.tick({
        now: 121_000,
        position: 121,
        duration: 3_600,
        cacheSeconds: 5,
      }),
    ).toBeNull();
  });

  // A speed test that timed out before the first stream: Auto started at
  // 0.7 Mb/s on a link that carries far more, and stayed there for hours.
  test("measure a stream that transcodes at the bitrate Auto started at", () => {
    const auto = started({
      now: 0,
      playMethod: "Transcode",
      cap: 0.7 * MB,
      streamBitrate: 0.7 * MB,
      mediaBitrate: 10 * MB,
      cacheTarget: 10,
    });

    expect(
      auto.tick({
        now: 121_000,
        position: 121,
        duration: 3_600,
        cacheSeconds: 9,
      }),
    ).toEqual({ kind: "probe" });
    expect(auto.probeResult(130_000, 20 * MB)).toEqual({
      kind: "stepUp",
      cap: 20 * MB,
      measured: 20 * MB,
    });
  });

  test("not measure a stream that plays its file", () => {
    const auto = started(direct(0));

    expect(
      auto.tick({
        now: 121_000,
        position: 121,
        duration: 3_600,
        cacheSeconds: 9,
      }),
    ).toBeNull();
  });

  // Jellyfin names no bitrate for some files: the stream is the original all
  // the same, and a new one at a higher cap would be the same file again.
  test.each(["DirectPlay", "DirectStream"] as const)(
    "not measure a file played by %s whose bitrate is unknown",
    (playMethod) => {
      const auto = started({
        now: 0,
        playMethod,
        cap: 12 * MB,
        streamBitrate: undefined,
        mediaBitrate: undefined,
        cacheTarget: 10,
      });

      expect(
        auto.tick({
          now: 121_000,
          position: 121,
          duration: 3_600,
          cacheSeconds: 9,
        }),
      ).toBeNull();
    },
  );

  test("step up to the measure", () => {
    const auto = started(lowered(0));
    auto.tick({
      now: 121_000,
      position: 121,
      duration: 3_600,
      cacheSeconds: 9,
    });

    expect(auto.probeResult(130_000, 60 * MB)).toEqual({
      kind: "stepUp",
      cap: 60 * MB,
      measured: 60 * MB,
    });
  });

  // A step up would load a new stream, which plays: not while the user paused.
  test("not step up on a measure that comes back after the user paused", () => {
    const auto = started(lowered(0));
    auto.tick({
      now: 121_000,
      position: 121,
      duration: 3_600,
      cacheSeconds: 9,
    });
    auto.state(125_000, false, false);

    expect(auto.probeResult(130_000, 60 * MB)).toBeNull();
  });

  // What a stream loads after a seek says nothing of the link, and one that
  // loads or ends is not one to replace: the measure is taken again later.
  test("not step up on a measure that comes back right after a seek", () => {
    const auto = started(lowered(0));
    auto.tick({
      now: 121_000,
      position: 121,
      duration: 3_600,
      cacheSeconds: 9,
    });
    auto.seeked(128_000);

    expect(auto.probeResult(130_000, 60 * MB)).toBeNull();

    const tick = (now: number) =>
      auto.tick({
        now,
        position: now / 1_000,
        duration: 3_600,
        cacheSeconds: 9,
      });
    expect(tick(130_000 + 2 * 60_000 - 1_000)).toBeNull();
    expect(tick(130_000 + 2 * 60_000)).toEqual({ kind: "probe" });
  });

  test("not step up on a measure that comes back while the stream loads", () => {
    const auto = started(lowered(0));
    auto.tick({
      now: 121_000,
      position: 121,
      duration: 3_600,
      cacheSeconds: 9,
    });
    auto.state(129_000, true, true);

    expect(auto.probeResult(130_000, 60 * MB)).toBeNull();
  });

  test("not step up on a measure that comes back at the end of the file", () => {
    const auto = started(lowered(0));
    auto.tick({
      now: 121_000,
      position: 3_584,
      duration: 3_600,
      cacheSeconds: 9,
    });
    auto.tick({
      now: 122_000,
      position: 3_585,
      duration: 3_600,
      cacheSeconds: 9,
    });

    expect(auto.probeResult(130_000, 60 * MB)).toBeNull();
  });

  test("wait twice as long after a measure that allows no step up", () => {
    const auto = started(lowered(0));
    auto.tick({
      now: 121_000,
      position: 121,
      duration: 3_600,
      cacheSeconds: 9,
    });
    expect(auto.probeResult(130_000, 5 * MB)).toBeNull();

    const tick = (now: number) =>
      auto.tick({
        now,
        position: now / 1_000,
        duration: 3_600,
        cacheSeconds: 9,
      });
    expect(tick(130_000 + 4 * 60_000 - 1_000)).toBeNull();
    expect(tick(130_000 + 4 * 60_000)).toEqual({ kind: "probe" });
  });

  test("never measure a stream that plays the file itself", () => {
    const auto = started();

    expect(
      auto.tick({
        now: 200_000,
        position: 200,
        duration: 3_600,
        cacheSeconds: 9,
      }),
    ).toBeNull();
  });

  test("wait twice as long after a step up the link did not hold", () => {
    const auto = started(lowered(0));
    auto.tick({
      now: 121_000,
      position: 121,
      duration: 3_600,
      cacheSeconds: 9,
    });
    auto.probeResult(130_000, 60 * MB);
    // The stream at 48.5 Mb/s stalls a minute later and steps down again.
    auto.startStream({
      ...lowered(131_000),
      cap: 48.5 * MB,
      streamBitrate: 10 * MB,
    });
    auto.state(132_000, true, false);
    auto.state(190_000, true, true);
    expect(auto.check(192_100)).toMatchObject({ kind: "stepDown" });
    auto.startStream(lowered(193_000));
    auto.state(194_000, true, false);

    const tick = (now: number) =>
      auto.tick({
        now,
        position: now / 1_000,
        duration: 3_600,
        cacheSeconds: 9,
      });
    expect(tick(192_100 + 4 * 60_000 - 1_000)).toBeNull();
    expect(tick(192_100 + 4 * 60_000)).toEqual({ kind: "probe" });
  });
});
