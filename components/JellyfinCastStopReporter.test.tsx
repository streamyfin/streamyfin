import { act, render } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import {
  type CastMediaStatus,
  onCastMediaStatusChanged,
} from "@/modules/mpv-player/src/cast";
import type { UnansweredMediaStatus } from "@/modules/mpv-player/src/cast/Cast.types";
import { CastNative } from "@/modules/mpv-player/src/cast/CastModule";
import { apiAtom } from "@/providers/JellyfinProvider";
import {
  CAST_DOUBLE_DEVICE_ID,
  type CastDoubleState,
  castDoubleDevice,
  castDoubleTarget,
  createCastDoubleState,
  emitCastEvent,
  emitCastSessionEvent,
  playOnDoubleTarget,
  setCastSession,
} from "@/test-utils/cast";
import { makeApi } from "@/test-utils/jellyfinApi";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import { writeInfoLog } from "@/utils/log";
import { JellyfinCastStopReporter } from "./JellyfinCastStopReporter";

let mockCast: CastDoubleState = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));
jest.mock("@/providers/JellyfinProvider", () => ({
  apiAtom: jest.requireActual("jotai").atom({
    basePath: "https://jellyfin.example.com",
    accessToken: "SECRET_TOKEN",
  }),
  userAtom: jest.requireActual("jotai").atom({ Id: "user-1" }),
}));
const mockReport = jest.fn(async (_input: unknown) => true);
const mockWatch = jest.fn(
  async (_input: { signal?: AbortSignal }) => true as boolean,
);
jest.mock("@/utils/cast/reportOrphanedReceiverStop", () => ({
  reportOrphanedReceiverStop: (input: unknown) => mockReport(input),
  watchReceiverStop: (input: { signal?: AbortSignal }) => mockWatch(input),
}));
jest.mock("@/utils/log", () => ({
  logAndCaptureError: jest.fn(),
  writeErrorLog: jest.fn(),
  writeInfoLog: jest.fn(),
}));
// The refresh itself is covered by its own spec; here only when it runs.
const mockRefreshProgress = jest.fn(async () => {});
jest.mock("@/hooks/useRevalidatePlaybackProgressCache", () => ({
  useInvalidatePlaybackProgressCache: () => mockRefreshProgress,
}));

beforeEach(() => {
  mockCast = createCastDoubleState();
  mockCast.mediaStatus = {
    playerState: "playing",
    currentItemId: 1,
    streamPosition: 10,
    playbackRate: 1,
    volume: 1,
    isMuted: false,
    mediaInfo: {
      contentId: null,
      customData: { itemId: "item-1", playSessionId: "ps-1" },
      metadata: null,
    },
    customData: null,
  };
  mockReport.mockReset();
  mockReport.mockImplementation(async (_input: unknown) => true);
  mockWatch.mockReset();
  mockWatch.mockImplementation(async () => true);
});

// The output sheet's Stop stopped the receiver's media and keeps its app open until the server has the receiver's
// stop, which only JS can read: closing it before dropped that stop on the Google TV Streamer (15/12).
describe("a Stop that waits on the receiver", () => {
  const stopping = async (deviceId = CAST_DOUBLE_DEVICE_ID) => {
    await render(<JellyfinCastStopReporter />);
    await act(async () => {});
    await act(async () => {
      emitCastEvent(mockCast, "onReceiverStopping", { deviceId });
    });
  };

  test("tells native once the server has the receiver's stop", async () => {
    await stopping();

    expect(mockWatch.mock.calls[0][0]).toMatchObject({
      userId: "user-1",
      deviceName: "Living Room TV",
      itemId: "item-1",
    });
    expect(mockCast.receiverStopReports).toEqual([CAST_DOUBLE_DEVICE_ID]);
  });

  test("tells native nothing when the server never showed the stop", async () => {
    mockWatch.mockImplementation(async () => false);

    await stopping();

    expect(mockCast.receiverStopReports).toEqual([]);
  });

  test("leaves another receiver's wait alone", async () => {
    await stopping("another-tv");

    expect(mockWatch).not.toHaveBeenCalled();
    expect(mockCast.receiverStopReports).toEqual([]);
  });

  // The receiver had the wait to report its stop: the phone looks at once, and stops it only if it is still playing.
  test("has the end it brings looked at with no grace on top", async () => {
    await stopping();
    await act(async () => {
      emitCastSessionEvent(mockCast, "ended");
    });

    expect(mockReport).toHaveBeenCalledTimes(1);
    expect(mockReport.mock.calls[0][0]).toMatchObject({
      receiverClosed: true,
      stopWaited: true,
    });
  });

  test("stops reading the server once the session ended", async () => {
    let signal: AbortSignal | undefined;
    mockWatch.mockImplementation(async (input) => {
      signal = input.signal;
      return new Promise<boolean>(() => {});
    });

    await stopping();
    await act(async () => {
      emitCastSessionEvent(mockCast, "ended");
    });

    expect(signal?.aborted).toBe(true);
  });

  // iOS can refuse the end a Stop asks for: the session stays, and what plays next on it had no wait of its own.
  // Only the end of the playback stopped skips the grace.
  test.each([
    { name: "the playback it stopped", itemId: "item-1", play: "ps-1" },
    { name: "another item", itemId: "item-2", play: "ps-2" },
    { name: "the same item played again", itemId: "item-1", play: "ps-2" },
    {
      name: "another item, the server's answer in after it started",
      itemId: "item-2",
      play: "ps-2",
      answersLate: true,
    },
  ])("the end of $name", async (next) => {
    let answer: (stopped: boolean) => void = () => {};
    if (next.answersLate) {
      mockWatch.mockImplementation(
        () => new Promise<boolean>((resolve) => (answer = resolve)),
      );
    }
    await stopping();
    await act(async () => {
      const status = finishedStatus("playing");
      emitCastEvent(mockCast, "onMediaStatusChanged", {
        status: {
          ...status,
          mediaInfo: {
            contentId: null,
            customData: { itemId: next.itemId, playSessionId: next.play },
            metadata: null,
          },
        },
      });
    });
    await act(async () => answer(true));
    await act(async () => {
      emitCastSessionEvent(mockCast, "ended");
    });

    expect(mockReport).toHaveBeenCalledTimes(1);
    expect(mockReport.mock.calls[0][0]).toMatchObject({
      itemId: next.itemId,
      stopWaited: next.play === "ps-1",
    });
  });
});

// The SDK's own Stop (the notification, its dialog) closes the receiver app at once, as a switch does: those ends
// keep the grace before the phone looks. Looking at once had every stop reach the server twice on the Chromecast,
// whose receiver reports its own stop as its app closes (bench, 15/12: 20 out of 20).
test("an end no Stop waited on leaves the receiver its grace", async () => {
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});

  await act(async () => {
    emitCastSessionEvent(mockCast, "ended");
  });

  expect(mockReport).toHaveBeenCalledTimes(1);
  expect(mockReport.mock.calls[0][0]).toMatchObject({ receiverClosed: true });
  expect(mockReport.mock.calls[0][0]).not.toHaveProperty("stopWaited", true);
});

// The SDK reports no error only for a stop asked from this phone, which also
// closes the receiver app; any other end may leave the TV playing on its own.
test.each([
  ["without an error, as a closed receiver", null, true],
  [
    "with an error, as a receiver that may still play",
    "NETWORK_ERROR (7)",
    false,
  ],
])("reports the stop of the last cast %s", async (_name, error, closed) => {
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});

  await act(async () => {
    emitCastSessionEvent(mockCast, "ended", error);
  });

  expect(mockReport).toHaveBeenCalledTimes(1);
  expect(mockReport.mock.calls[0][0]).toMatchObject({
    userId: "user-1",
    deviceName: "Living Room TV",
    receiverClosed: closed,
    itemId: "item-1",
    playSessionId: "ps-1",
  });
});

// A disconnect that asked to keep the receiver ends without an error too, but
// the TV may still play (this session joined it) or have closed (it launched
// it): the report waits to see whether the receiver still checks in.
test("a disconnect without stop checks the TV before reporting", async () => {
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});

  await act(async () => {
    emitCastSessionEvent(mockCast, "ended", null, { withoutStop: true });
  });

  expect(mockReport).toHaveBeenCalledTimes(1);
  expect(mockReport.mock.calls[0][0]).toMatchObject({
    receiverClosed: false,
    itemId: "item-1",
  });
});

test("a stop still reports the orphaned session", async () => {
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});
  // A disconnect without stop first...
  mockCast.session = null;
  await act(async () => {
    emitCastSessionEvent(mockCast, "ended", null, { withoutStop: true });
  });

  // ...then a new cast to the same TV, stopped from the phone, which closes the receiver.
  mockCast.session = { id: "session-2", device: castDoubleDevice() };
  await act(async () => {
    emitCastSessionEvent(mockCast, "started");
  });
  await act(async () => {});
  await act(async () => {
    emitCastSessionEvent(mockCast, "ended");
  });

  expect(mockReport).toHaveBeenCalledTimes(2);
  expect(mockReport.mock.calls[1][0]).toMatchObject({
    deviceName: "Living Room TV",
    receiverClosed: true,
    itemId: "item-1",
  });
});

// Cast from a film's page, stopped from the Cast dialog, Play on the same page: the page still held the resume point
// it had before the cast and sent 0, and the receiver's next report wrote 0 over the server's position (iPhone 17e,
// 17/11). The pages read it again once the stop is on the server.
test("the pages read the resume point again once the stop of a cast is reported", async () => {
  let settle: (reported: boolean) => void = () => {};
  mockReport.mockImplementation(
    () => new Promise<boolean>((resolve) => (settle = resolve)),
  );
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});

  await act(async () => {
    emitCastSessionEvent(mockCast, "ended");
  });
  expect(mockReport).toHaveBeenCalledTimes(1);
  expect(mockRefreshProgress).not.toHaveBeenCalled();

  await act(async () => settle(true));
  expect(mockRefreshProgress).toHaveBeenCalledTimes(1);
});

// A closed receiver is checked once more a few seconds on, its last report able to play it on after the stop: a Play
// on the page in between sent the resume point from before the cast again, as on 17/11.
test("the pages read the resume point again once the first stop is in, and after the check that follows", async () => {
  let settle: (reported: boolean) => void = () => {};
  mockReport.mockImplementation((input) => {
    (input as { onFirstCheck?: () => void }).onFirstCheck?.();
    return new Promise<boolean>((resolve) => (settle = resolve));
  });
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});

  await act(async () => {
    emitCastSessionEvent(mockCast, "ended");
  });
  expect(mockRefreshProgress).toHaveBeenCalledTimes(1);

  await act(async () => settle(true));
  expect(mockRefreshProgress).toHaveBeenCalledTimes(2);
});

// The looks after a stop take 20 s: written once they were done, the line came 20 s after the server's stop, which it
// seemed to follow nothing (Android bench, 06/12). It is written as each stop goes through, saying which. A line is a
// Sentry breadcrumb too: the TV's name, which its owner gave it, stays in its local data (review of #2580).
test.each([
  ["first", "Cast: reported the stop the receiver could not"],
  [
    "again",
    "Cast: reported the stop the receiver could not, again after a late report of it",
  ],
  [
    "last",
    "Cast: reported the stop the receiver could not, again once it stayed silent",
  ],
])("logs the %s stop of a receiver as it goes through", async (which, line) => {
  mockReport.mockImplementation((input) => {
    (input as { onStop?: (step: string) => void }).onStop?.(which);
    return new Promise<boolean>(() => {});
  });
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});

  await act(async () => {
    emitCastSessionEvent(mockCast, "ended");
  });

  expect(jest.mocked(writeInfoLog).mock.calls).toEqual([
    [line, { receiver: "Living Room TV" }],
  ]);
});

test("a stop report that fails still has the pages read the resume point again", async () => {
  mockReport.mockImplementation(async () => {
    throw new Error("offline");
  });
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});

  await act(async () => {
    emitCastSessionEvent(mockCast, "ended", "NETWORK_ERROR (7)");
  });

  expect(mockRefreshProgress).toHaveBeenCalledTimes(1);
});

test("a session that cast no item has nothing to read again", async () => {
  mockCast.mediaStatus = null;
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});

  await act(async () => {
    emitCastSessionEvent(mockCast, "ended");
  });

  expect(mockReport).not.toHaveBeenCalled();
  expect(mockRefreshProgress).not.toHaveBeenCalled();
});

const SECOND_TV = {
  deviceId: "9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d",
  friendlyName: "Bedroom TV",
  modelName: "Google TV Streamer",
  videoOut: true,
};

// A TV picked during the Stop's wait ends the session before the receiver had the time to report its stop: taken for a
// wait given in full, the phone looked at once and the server had two stops (iPhone, 23/12, twice out of twice). The
// real report runs here, against a server the item plays on until a stop reaches it. Times in ms from the Stop.
describe("the stops the server gets for one Stop", () => {
  const NATIVE_WAIT_MS = 6_000;
  const { reportOrphanedReceiverStop, watchReceiverStop } = jest.requireActual(
    "@/utils/cast/reportOrphanedReceiverStop",
  );

  beforeEach(() => {
    jest.useFakeTimers();
    mockReport.mockImplementation(reportOrphanedReceiverStop);
    mockWatch.mockImplementation(watchReceiverStop);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test.each<{
    name: string;
    picked?: { at: number; tv: typeof SECOND_TV };
    receiverAt?: number;
    lostAt?: number;
    clockForwardAt?: number;
    stops: [string, number][];
  }>([
    {
      name: "another TV picked, then the receiver's stop",
      picked: { at: 2_000, tv: SECOND_TV },
      receiverAt: 3_000,
      stops: [["receiver", 3_000]],
    },
    {
      name: "another TV picked after the phone's clock moved forward",
      picked: { at: 2_000, tv: SECOND_TV },
      receiverAt: 3_000,
      clockForwardAt: 1_000,
      stops: [["receiver", 3_000]],
    },
    {
      name: "the same TV picked again, then the receiver's stop",
      picked: { at: 2_000, tv: castDoubleDevice() as typeof SECOND_TV },
      receiverAt: 3_000,
      stops: [["receiver", 3_000]],
    },
    {
      name: "another TV picked, the receiver silent",
      picked: { at: 2_000, tv: SECOND_TV },
      stops: [["phone", 7_000]],
    },
    {
      name: "the receiver's stop during the wait",
      receiverAt: 2_500,
      stops: [["receiver", 2_500]],
    },
    {
      name: "the whole wait, the receiver silent",
      stops: [["phone", NATIVE_WAIT_MS]],
    },
    {
      name: "a session lost and back during the wait, the receiver silent",
      lostAt: 1_000,
      stops: [["phone", NATIVE_WAIT_MS]],
    },
  ])("$name", async ({ picked, receiverAt, lostAt, clockForwardAt, stops }) => {
    const sent: [string, number][] = [];
    let playing = true;
    const start = performance.now();
    const stop = (from: string) => {
      playing = false;
      sent.push([from, performance.now() - start]);
    };
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(() => [
      200,
      [
        {
          Id: "session-tv",
          Client: "Chromecast",
          UserId: "user-1",
          DeviceName: "Living Room TV",
          NowPlayingItem: playing ? { Id: "item-1" } : undefined,
          LastPlaybackCheckIn: "2026-12-23T00:00:00.000Z",
        },
      ],
    ]);
    jest.spyOn(globalThis, "fetch").mockImplementation(async () => {
      stop("phone");
      return new Response(null, { status: 204 });
    });
    getDefaultStore().set(apiAtom, api as never);
    await render(<JellyfinCastStopReporter />);
    await act(async () => {
      emitCastEvent(mockCast, "onReceiverStopping", {
        deviceId: CAST_DOUBLE_DEVICE_ID,
      });
    });

    let ended = false;
    for (let at = 100; at <= 40_000; at += 100) {
      await act(async () => {
        await jest.advanceTimersByTimeAsync(100);
        if (at === receiverAt) stop("receiver");
        if (at === clockForwardAt) jest.setSystemTime(Date.now() + 60_000);
        if (at === lostAt) emitCastSessionEvent(mockCast, "suspended");
        if (lostAt && at === lostAt + 1_000) {
          emitCastSessionEvent(mockCast, "resumed");
        }
        // The session of the TV picked starts about a second after the end of the one left.
        if (picked && at === picked.at + 1_300) {
          setCastSession(mockCast, "session-2", picked.tv);
          emitCastSessionEvent(mockCast, "started");
        }
        const over =
          at === picked?.at ||
          at === NATIVE_WAIT_MS ||
          mockCast.receiverStopReports.length > 0;
        if (ended || !over) return;
        ended = true;
        if (picked) {
          mockCast.remoteTarget = castDoubleTarget("connecting", picked.tv);
        }
        emitCastSessionEvent(mockCast, "ended");
      });
    }

    expect(sent).toEqual(stops);
  });
});

const pendingSignal = (call: number) =>
  (mockReport.mock.calls[call][0] as { signal: AbortSignal }).signal;

// The check of a receiver that may still play waits for it (3 s, then 15 s), until it ends or is cancelled.
const holdReports = () =>
  mockReport.mockImplementation(
    (input: unknown) =>
      new Promise<boolean>((resolve) =>
        (input as { signal: AbortSignal }).signal.addEventListener(
          "abort",
          () => resolve(false),
        ),
      ),
  );

// A switch from the output sheet ends the session on the TV left (status 2155 on Android) and starts one on the
// next 7 ms later (bench, 15/11): the check of the TV left must go on, or its playback stays on the dashboard.
test("a session starting on another TV keeps the check of the TV left", async () => {
  holdReports();
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});

  await act(async () => {
    emitCastSessionEvent(mockCast, "ended", "Cast session status code 2155");
  });
  await act(async () => {
    setCastSession(mockCast, "session-2", SECOND_TV);
    emitCastSessionEvent(mockCast, "starting");
  });
  await act(async () => {
    emitCastSessionEvent(mockCast, "started");
  });

  expect(mockReport).toHaveBeenCalledTimes(1);
  expect(mockReport.mock.calls[0][0]).toMatchObject({
    deviceName: "Living Room TV",
    receiverClosed: false,
  });
  expect(pendingSignal(0).aborted).toBe(false);
});

// A switch stops the receiver app of the TV it leaves, so that TV never reports its own stop, yet the end comes
// with an error (2155 on Android). Checked as a TV that may play on, the report waited 3 s and 15 s more on
// timers Android holds while another screen covers the app: the Play of the resume opens the Cast controls, and
// the TV left stayed playing on the dashboard until the app came back (bench, 02/12). A lost session's TV may
// play on, the stop never reached it: that one keeps the check.
test.each([
  [
    "once the target is the next TV",
    castDoubleTarget("connecting", SECOND_TV),
    false,
    true,
  ],
  ["once the target is a Play On device", playOnDoubleTarget(), false, true],
  [
    "not while the target still reads the TV left",
    castDoubleTarget("connected"),
    false,
    false,
  ],
  [
    "not for a lost session",
    castDoubleTarget("connecting", SECOND_TV),
    true,
    false,
  ],
])(
  "the end of a TV left with an error reports at once %s",
  async (_name, target, lost, closed) => {
    await render(<JellyfinCastStopReporter />);
    await act(async () => {});

    await act(async () => {
      if (lost) emitCastSessionEvent(mockCast, "suspended");
      mockCast.remoteTarget = target;
      emitCastSessionEvent(mockCast, "ended", "Cast session status code 2155");
    });

    expect(mockReport).toHaveBeenCalledTimes(1);
    expect(mockReport.mock.calls[0][0]).toMatchObject({
      deviceName: "Living Room TV",
      receiverClosed: closed,
    });
  },
);

// The check of a TV must not stop a new cast the same TV plays.
test("a session starting on the same TV drops the check left over", async () => {
  holdReports();
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});

  await act(async () => {
    emitCastSessionEvent(mockCast, "ended", "NETWORK_ERROR (7)");
  });
  await act(async () => {
    setCastSession(mockCast, "session-2", castDoubleDevice());
    emitCastSessionEvent(mockCast, "starting");
  });
  await act(async () => {
    emitCastSessionEvent(mockCast, "started");
  });

  expect(pendingSignal(0).aborted).toBe(true);
});

// The next TV can end before the check of the TV left is done (a switch abandoned, a TV that drops at once): its end
// is not the TV left's, whose check goes on.
test("the end of the next TV keeps the check of the TV left", async () => {
  holdReports();
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});

  await act(async () => {
    emitCastSessionEvent(mockCast, "ended", "Cast session status code 2155");
  });
  await act(async () => {
    mockCast.mediaStatus = null;
    setCastSession(mockCast, "session-2", SECOND_TV);
    emitCastSessionEvent(mockCast, "starting");
  });
  await act(async () => {
    emitCastSessionEvent(mockCast, "started");
  });
  await act(async () => {
    emitCastSessionEvent(mockCast, "ended");
  });

  expect(mockReport).toHaveBeenCalledTimes(1);
  expect(pendingSignal(0).aborted).toBe(false);
});

// The receiver ends the last item of a cast (a queue's or a lone film's) without the server taking its stop: it
// empties its record of the item first. The session stayed "playing" 5 min 17 s, until the TV closed the receiver
// (K1, bench, 03/12). Once the last item finished, the receiver drops its media session, so an empty status follows.
const finishedStatus = (
  playerState: CastMediaStatus["playerState"],
  idleReason: CastMediaStatus["idleReason"] = "none",
): CastMediaStatus => ({
  ...(mockCast.mediaStatus as CastMediaStatus),
  playerState,
  idleReason,
  mediaInfo: null,
});

const finishItem = () => {
  emitCastEvent(mockCast, "onMediaStatusChanged", {
    status: finishedStatus("idle", "finished"),
  });
  emitCastEvent(mockCast, "onMediaStatusChanged", { status: null });
};

test("checks the server once the receiver finished its last item", async () => {
  holdReports();
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});

  await act(async () => finishItem());

  expect(mockReport).toHaveBeenCalledTimes(1);
  expect(mockReport.mock.calls[0][0]).toMatchObject({
    deviceName: "Living Room TV",
    receiverClosed: false,
    itemId: "item-1",
    playSessionId: "ps-1",
  });
  expect(pendingSignal(0).aborted).toBe(false);
});

test("logs the check of a finished item with the TV's name kept out of the line", async () => {
  holdReports();
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});

  await act(async () => finishItem());

  expect(jest.mocked(writeInfoLog).mock.calls).toEqual([
    [
      "Cast: the receiver finished its item, checking the server took its stop",
      { receiver: "Living Room TV" },
    ],
  ]);
});

// The receiver sends its status again on a volume change.
test("checks the end of a playback once", async () => {
  holdReports();
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});

  await act(async () => finishItem());
  await act(async () => finishItem());

  expect(mockReport).toHaveBeenCalledTimes(1);
});

// A check the server failed (unreachable, an error) was not made: the end sent again starts it anew, where it was taken
// for checked and the server kept the item playing (review of #2580).
test("checks an end again once its check failed", async () => {
  holdReports();
  mockReport.mockImplementationOnce(async () => {
    throw new Error("offline");
  });
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});
  await act(async () => finishItem());

  await act(async () => finishItem());

  expect(mockReport).toHaveBeenCalledTimes(2);
  expect(pendingSignal(1).aborted).toBe(false);
});

// The next item of a queue, or the episode the player starts after its countdown, loads on the same receiver.
test("a playback starting again on the receiver cancels the check", async () => {
  holdReports();
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});
  await act(async () => finishItem());

  await act(async () => {
    emitCastEvent(mockCast, "onMediaStatusChanged", {
      status: finishedStatus("playing"),
    });
  });

  expect(pendingSignal(0).aborted).toBe(true);
});

// An item whose end is the first status heard of it, as a queue that moved on while the session was away: the
// listener ran before the render that names the item, and checked the one before it (review of #2580).
test("checks the item its end names, not the one heard before it", async () => {
  holdReports();
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});

  await act(async () => {
    emitCastEvent(mockCast, "onMediaStatusChanged", {
      status: {
        ...finishedStatus("idle", "finished"),
        mediaInfo: {
          contentId: null,
          customData: { itemId: "item-2", playSessionId: "ps-2" },
          metadata: null,
        },
      },
    });
  });

  expect(mockReport).toHaveBeenCalledTimes(1);
  expect(mockReport.mock.calls[0][0]).toMatchObject({
    itemId: "item-2",
    playSessionId: "ps-2",
  });
});

// The server's address changing (another Wi-Fi network) cancels the checks under way: the end of that playback, sent
// again on a volume change, was then taken for checked though its check never ran (review of #2580).
test("checks an end again once a change of server address cancelled its check", async () => {
  holdReports();
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});
  await act(async () => finishItem());

  await act(async () => {
    getDefaultStore().set(apiAtom, {
      basePath: "https://jellyfin.local.example.com",
      accessToken: "SECRET_TOKEN",
    } as never);
  });
  await act(async () => finishItem());

  expect(pendingSignal(0).aborted).toBe(true);
  expect(mockReport).toHaveBeenCalledTimes(2);
  expect(pendingSignal(1).aborted).toBe(false);
});

test("the end of the cast session takes over the check", async () => {
  holdReports();
  await render(<JellyfinCastStopReporter />);
  await act(async () => {});
  await act(async () => finishItem());

  await act(async () => {
    emitCastSessionEvent(mockCast, "ended");
  });

  expect(pendingSignal(0).aborted).toBe(true);
  expect(mockReport).toHaveBeenCalledTimes(2);
  expect(mockReport.mock.calls[1][0]).toMatchObject({
    receiverClosed: true,
    itemId: "item-1",
  });
});

test.each([
  ["reported", true, 1],
  ["found nothing to report", false, 0],
])(
  "the pages read the resume point again when the check %s",
  async (_name, reported, reads) => {
    mockReport.mockImplementation(async () => reported);
    await render(<JellyfinCastStopReporter />);
    await act(async () => {});

    await act(async () => finishItem());

    expect(mockRefreshProgress).toHaveBeenCalledTimes(reads);
  },
);

// iOS suspends the session in the background: an end the receiver reports then reaches no one, and nothing tells it
// again once the session is back. The server kept the episode "playing" until the session ended (K1, app in the
// background, bench 05/12). The status is asked for again on the way back.
describe("an end the receiver reported while the app was away", () => {
  beforeEach(() => {
    stubReactNative({ OS: "ios" });
    mockCast.freshMediaStatus = finishedStatus("idle", "finished");
  });

  const renderReporter = async () => {
    await render(<JellyfinCastStopReporter />);
    await act(async () => {});
  };

  // A suspended session is asked once it is back, not before: it has no client to answer until then.
  test.each([
    [
      "its session is back",
      () => {
        emitCastSessionEvent(mockCast, "suspended");
        emitCastSessionEvent(mockCast, "resumed");
      },
    ],
    ["the app is back, its session kept", () => emitAppState("active")],
  ])("is checked once %s", async (_name, comeBack) => {
    holdReports();
    await renderReporter();

    await act(async () => comeBack());

    expect(mockReport).toHaveBeenCalledTimes(1);
    expect(mockReport.mock.calls[0][0]).toMatchObject({
      deviceName: "Living Room TV",
      receiverClosed: false,
      itemId: "item-1",
      playSessionId: "ps-1",
    });
  });

  // Android hears the end in the background; the check it started is the only one.
  test("is not checked again once its check started", async () => {
    holdReports();
    await renderReporter();
    await act(async () => finishItem());

    await act(async () => emitAppState("active"));

    expect(mockReport).toHaveBeenCalledTimes(1);
    expect(pendingSignal(0).aborted).toBe(false);
  });

  // The session's return cancels the checks of its TV: the check of the end it had heard starts again.
  test("is checked again once the session's return cancelled its check", async () => {
    holdReports();
    await renderReporter();
    await act(async () => finishItem());
    await act(async () => emitCastSessionEvent(mockCast, "suspended"));

    await act(async () => emitCastSessionEvent(mockCast, "resumed"));

    expect(pendingSignal(0).aborted).toBe(true);
    expect(mockReport).toHaveBeenCalledTimes(2);
    expect(pendingSignal(1).aborted).toBe(false);
  });

  test("is not taken from a status the receiver did not answer", async () => {
    mockCast.statusRequestAnswered = false;
    mockCast.mediaStatus = finishedStatus("idle", "finished");
    await renderReporter();

    await act(async () => emitAppState("active"));

    expect(mockReport).not.toHaveBeenCalled();
  });

  // The real receiver drops its media session once its item finished: the session back from its suspension can only
  // hear that it has no media. The episode stayed "playing" on the server until the next Play (K1, app in the
  // background, bench iOS 6, 06/12, twice).
  describe("once the receiver dropped its media session", () => {
    beforeEach(() => {
      mockCast.freshMediaStatus = null;
    });

    // The session's new client holds nothing until the receiver answers.
    const sessionComesBack = () => {
      emitCastSessionEvent(mockCast, "suspended");
      mockCast.mediaStatus = null;
      emitCastSessionEvent(mockCast, "resumed");
    };

    test("is checked once its session is back", async () => {
      holdReports();
      await renderReporter();

      await act(async () => sessionComesBack());

      expect(mockReport).toHaveBeenCalledTimes(1);
      expect(mockReport.mock.calls[0][0]).toMatchObject({
        deviceName: "Living Room TV",
        receiverClosed: false,
        itemId: "item-1",
        playSessionId: "ps-1",
      });
    });

    // In the foreground the end is heard as it comes: its stop goes out once (bench iOS 6, the witness).
    test("is not checked again once its stop went out", async () => {
      await renderReporter();
      await act(async () => finishItem());

      await act(async () => sessionComesBack());

      expect(mockReport).toHaveBeenCalledTimes(1);
    });

    test("is checked again once the session's return cancelled its check", async () => {
      holdReports();
      await renderReporter();
      await act(async () => finishItem());

      await act(async () => sessionComesBack());

      expect(pendingSignal(0).aborted).toBe(true);
      expect(mockReport).toHaveBeenCalledTimes(2);
      expect(pendingSignal(1).aborted).toBe(false);
    });

    // A queue going on, or a Play sent as the session came back: the next item loads after the answer.
    test.each(["loading", "playing"] as const)(
      "a playback %s after the answer cancels the check",
      async (playerState) => {
        holdReports();
        await renderReporter();
        await act(async () => sessionComesBack());

        await act(async () => {
          emitCastEvent(mockCast, "onMediaStatusChanged", {
            status: finishedStatus(playerState),
          });
        });

        expect(mockReport).toHaveBeenCalledTimes(1);
        expect(pendingSignal(0).aborted).toBe(true);
      },
    );

    // The SDK replaces a status request still in flight with the next one of the same type, which alone hears the
    // receiver. The session's ask ended unanswered 4 ms after the app's went out, twice, and the app's, which reads no
    // media as no news, heard it (bench iOS 7, 06/12): the episode stayed "playing". The order of the two varies.
    describe("asked by both ways back", () => {
      const requestMediaStatus = jest.mocked(CastNative!.requestMediaStatus);
      const asIs = requestMediaStatus.getMockImplementation()!;
      let answer: (status: CastMediaStatus | null) => void;

      beforeEach(() => {
        let inFlight:
          | ((status: CastMediaStatus | UnansweredMediaStatus | null) => void)
          | undefined;
        requestMediaStatus.mockImplementation(
          () =>
            new Promise((resolve) => {
              inFlight?.({ fresh: false });
              inFlight = resolve;
            }),
        );
        answer = (status) => inFlight?.(status);
      });

      afterEach(() => {
        requestMediaStatus.mockImplementation(asIs);
      });

      test.each([
        [
          "the app after its session",
          () => {
            emitCastSessionEvent(mockCast, "resumed");
            emitAppState("active");
          },
        ],
        [
          "its session after the app",
          () => {
            emitAppState("active");
            emitCastSessionEvent(mockCast, "resumed");
          },
        ],
      ])("asks once and checks the end, %s", async (_name, comeBack) => {
        holdReports();
        await renderReporter();
        await act(async () => {
          emitCastSessionEvent(mockCast, "suspended");
          mockCast.mediaStatus = null;
          comeBack();
        });

        await act(async () => answer(null));

        expect(requestMediaStatus).toHaveBeenCalledTimes(1);
        expect(mockReport).toHaveBeenCalledTimes(1);
      });
    });

    // An ask the app sent as it came back can still be out when the session is suspended and comes back: it belongs to
    // the connection suspended, which answers nothing, and was joined instead of asking the session back (review of
    // #2580). The end it heard while away stayed "playing".
    test("asks the session back again over an ask its suspension outlived", async () => {
      const requestMediaStatus = jest.mocked(CastNative!.requestMediaStatus);
      const asIs = requestMediaStatus.getMockImplementation()!;
      const asks: ((
        status: CastMediaStatus | UnansweredMediaStatus | null,
      ) => void)[] = [];
      requestMediaStatus.mockImplementation(
        () => new Promise((resolve) => asks.push(resolve)),
      );
      try {
        holdReports();
        await renderReporter();
        await act(async () => emitAppState("active"));
        await act(async () => {
          emitCastSessionEvent(mockCast, "suspended");
          mockCast.mediaStatus = null;
          emitCastSessionEvent(mockCast, "resumed");
        });

        await act(async () => asks[0]({ fresh: false }));
        await act(async () => asks[1]?.(null));

        expect(requestMediaStatus).toHaveBeenCalledTimes(2);
        expect(mockReport).toHaveBeenCalledTimes(1);
      } finally {
        requestMediaStatus.mockImplementation(asIs);
      }
    });

    // Android keeps its session in the background and hears the end there: the way back with no suspension is not
    // where an end gets lost.
    test("is not taken from the app's return without a suspension", async () => {
      await renderReporter();
      mockCast.mediaStatus = null;

      await act(async () => emitAppState("active"));

      expect(mockReport).not.toHaveBeenCalled();
    });
  });

  // The Android SDK names the media session it held before the cut, which a TV gone on to its next item refuses: every
  // screen stayed on the item before, and Pause did nothing (#2751).
  test("the item the TV went on to in a cut is told to the app as the session is back", async () => {
    stubReactNative({ OS: "android" });
    const next = { ...finishedStatus("playing"), streamPosition: 9 };
    mockCast.freshMediaStatus = null;
    mockCast.missedMediaStatus = next;
    await renderReporter();
    const heard: (CastMediaStatus | null)[] = [];
    const updates = onCastMediaStatusChanged((status) => heard.push(status));

    await act(async () => {
      emitCastSessionEvent(mockCast, "suspended");
      emitCastSessionEvent(mockCast, "resumed");
    });
    updates.remove();

    expect(heard).toEqual([next]);
    expect(mockReport).not.toHaveBeenCalled();
  });

  // Release builds write no native line: the app's own log says what the way back found and heard.
  test.each([
    [
      "the session's return, answered with no media",
      () => {
        mockCast.freshMediaStatus = null;
        mockCast.mediaStatus = null;
        emitCastSessionEvent(mockCast, "resumed");
      },
      [
        "Cast: session resumed",
        expect.stringMatching(
          /^Cast: asked the receiver its status again as the session came back: no media in \d+ ms$/,
        ),
      ],
    ],
    [
      "the app's return, its session still suspended",
      () => {
        emitCastSessionEvent(mockCast, "suspended");
        emitAppState("active");
      },
      [
        "Cast: session suspended",
        "Cast: the app came back with its session suspended, asking once it resumes",
      ],
    ],
    [
      "the app's return, answered with the end",
      () => emitAppState("active"),
      [
        "Cast: the app came back with its session, asking its status",
        expect.stringMatching(
          /^Cast: asked the receiver its status again as the app came back: idle \(finished\) in \d+ ms$/,
        ),
      ],
    ],
  ])("logs %s", async (_name, comeBack, lines) => {
    holdReports();
    await renderReporter();

    await act(async () => comeBack());

    expect(
      jest
        .mocked(writeInfoLog)
        .mock.calls.map(([line]) => line)
        .filter((line) => !line.includes("finished its item")),
    ).toEqual(lines);
  });
});
