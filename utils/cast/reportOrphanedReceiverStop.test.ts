import { CanceledError } from "axios";
import {
  RECEIVER_CLOSED_STOP_GRACE_MS,
  RECEIVER_STOP_POLL_MS,
  RECEIVER_STOP_WATCH_MS,
} from "@/constants/Cast";
import { setJellyfinHeaders } from "@/test-utils/customHeaders";
import { makeApi } from "@/test-utils/jellyfinApi";
import {
  reportOrphanedReceiverStop,
  watchReceiverStop,
} from "./reportOrphanedReceiverStop";

jest.mock("@/utils/customHeaders", () =>
  jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
);

// The real waits are 3 s and 15 s, 5 s before the first look at a closed
// receiver and 5 s before its second; what is compared between the reads
// matters here, not how long they wait. Kept above zero so they still show as
// delayed timers.
jest.mock("@/constants/Cast", () => ({
  ...jest.requireActual("@/constants/Cast"),
  RECEIVER_CLOSED_STOP_GRACE_MS: 5,
  RECEIVER_STOP_GRACE_MS: 5,
  RECEIVER_LIVENESS_WINDOW_MS: 5,
  RECEIVER_STOP_RECHECK_MS: 5,
}));

const receiverSession = (overrides: Record<string, unknown> = {}) => ({
  Id: "session-tv",
  Client: "Chromecast",
  UserId: "user-1",
  DeviceName: "Living Room TV",
  DeviceId: "TGl2aW5nIFJvb20gVFY=",
  ApplicationVersion: "1.3.0",
  NowPlayingItem: { Id: "item-festen" },
  PlayState: { PositionTicks: 540_380_000, MediaSourceId: "source-1" },
  LastPlaybackCheckIn: "2026-09-16T19:00:12.000Z",
  ...overrides,
});

const phoneSession = {
  Id: "session-phone",
  Client: "Streamyfin",
  UserId: "user-1",
  DeviceName: "Android",
  DeviceId: "phone-1",
};

let fetchMock: jest.SpiedFunction<typeof fetch>;

beforeEach(() => {
  // No proxy headers unless a test sets some.
  setJellyfinHeaders();
  fetchMock = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(null, { status: 204 }));
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const ended = (
  api: ReturnType<typeof makeApi>,
  overrides: Partial<Parameters<typeof reportOrphanedReceiverStop>[0]> = {},
) => ({
  api,
  userId: "user-1",
  deviceName: "Living Room TV",
  receiverClosed: true,
  itemId: "item-festen",
  playSessionId: "play-1",
  ...overrides,
});

const sentRequest = () => {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return {
    url,
    headers: init.headers as Record<string, string>,
    body: JSON.parse(init.body as string),
  };
};

describe("reportOrphanedReceiverStop", () => {
  test("reports the stop as the receiver once casting was stopped", async () => {
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(200, [phoneSession, receiverSession()]);

    expect(await reportOrphanedReceiverStop(ended(api))).toBe(true);

    const { url, headers, body } = sentRequest();
    expect(url).toBe("https://jellyfin.example.com/Sessions/Playing/Stopped");
    expect(headers.Authorization).toBe(
      'MediaBrowser Client="Chromecast", Device="Living%20Room%20TV", DeviceId="TGl2aW5nIFJvb20gVFY%3D", Version="1.3.0", Token="SECRET_TOKEN"',
    );
    expect(body).toEqual({
      ItemId: "item-festen",
      MediaSourceId: "source-1",
      PositionTicks: 540_380_000,
      PlaySessionId: "play-1",
    });
  });

  // Without it the server keeps the tuner's live stream open: its consumer count never went back down (Live TV,
  // 15/11).
  test("names the live stream the receiver played, so the server closes it", async () => {
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(200, [
      receiverSession({
        PlayState: {
          PositionTicks: 120_000_000,
          MediaSourceId: "source-live",
          LiveStreamId: "live-stream-1",
        },
      }),
    ]);

    expect(await reportOrphanedReceiverStop(ended(api))).toBe(true);

    expect(sentRequest().body).toEqual({
      ItemId: "item-festen",
      MediaSourceId: "source-live",
      PositionTicks: 120_000_000,
      LiveStreamId: "live-stream-1",
      PlaySessionId: "play-1",
    });
  });

  // The stop before the second one let go of the stream already: by then the TV can play a new cast of that channel,
  // from another device, whose stream a second close would end.
  test("leaves the live stream out of the second stop", async () => {
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(200, [
      receiverSession({
        PlayState: { PositionTicks: 1, LiveStreamId: "live-stream-1" },
      }),
    ]);

    await reportOrphanedReceiverStop(ended(api));

    const liveStreams = fetchMock.mock.calls.map(
      ([, init]) =>
        JSON.parse((init as RequestInit).body as string).LiveStreamId,
    );
    expect(liveStreams).toStrictEqual(["live-stream-1", undefined, undefined]);
  });

  // Between two reports the server moves a playing session on by itself, a
  // second every second. A Chromecast stalled at 8:46 was reported stopped
  // 171 s further (Sintel, 15/11).
  test("reports where the receiver last was, not where the server ran it on to", async () => {
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(200, [
      receiverSession({
        PlayState: { PositionTicks: 6_977_660_000, MediaSourceId: "source-1" },
        LastPlaybackCheckIn: "2026-11-15T10:17:41.1340000Z",
        LastActivityDate: "2026-11-15T10:20:32.1340000Z",
      }),
    ]);

    expect(await reportOrphanedReceiverStop(ended(api))).toBe(true);

    expect(sentRequest().body.PositionTicks).toBe(5_267_660_000);
  });

  test("keeps a paused receiver's position, which the server leaves alone", async () => {
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(200, [
      receiverSession({
        PlayState: {
          PositionTicks: 3_000_000_000,
          MediaSourceId: "source-1",
          IsPaused: true,
        },
        LastPlaybackCheckIn: "2026-11-15T10:17:41.000Z",
        LastActivityDate: "2026-11-15T10:20:32.000Z",
      }),
    ]);

    expect(await reportOrphanedReceiverStop(ended(api))).toBe(true);

    expect(sentRequest().body.PositionTicks).toBe(3_000_000_000);
  });

  test("never reports a position before the start", async () => {
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(200, [
      receiverSession({
        PlayState: { PositionTicks: 50_000_000, MediaSourceId: "source-1" },
        LastPlaybackCheckIn: "2026-11-15T10:17:41.000Z",
        LastActivityDate: "2026-11-15T10:20:32.000Z",
      }),
    ]);

    expect(await reportOrphanedReceiverStop(ended(api))).toBe(true);

    expect(sentRequest().body.PositionTicks).toBe(0);
  });

  // On the Chromecast the receiver reports its own stop as its app closes, up to
  // 3 s after the phone's look; the phone, looking at once, found it still
  // playing and stopped it too: two stops for one, the second at an older
  // position (bench, 15/12). On the Google TV Streamer the receiver says
  // nothing, so a session left playing is still stopped.
  test.each([
    ["left playing", [receiverSession()], 1],
    ["stopped by the receiver", [phoneSession], 0],
  ])(
    "leaves a closed receiver the time to report its own stop: %s",
    async (_, sessions, stops) => {
      jest.useFakeTimers();
      const api = makeApi();
      api.mock
        .onGet(/\/Sessions/)
        .replyOnce(200, sessions)
        .onGet(/\/Sessions/)
        .reply(200, [phoneSession]);

      const report = reportOrphanedReceiverStop(ended(api));
      await jest.advanceTimersByTimeAsync(RECEIVER_CLOSED_STOP_GRACE_MS - 1);
      expect(api.mock.history.get).toHaveLength(0);

      await jest.runAllTimersAsync();
      expect(await report).toBe(stops > 0);
      expect(api.mock.history.get.length).toBeGreaterThan(0);
      expect(fetchMock).toHaveBeenCalledTimes(stops);
    },
  );

  // The output sheet's Stop stopped the media first and left the receiver the
  // Cast port's wait to report it before it closed the app: no grace on top,
  // and no timer before the stop, which Android holds while the app is in the
  // background.
  test("looks at once at a receiver its Stop already waited on", async () => {
    const setTimeoutSpy = jest.spyOn(globalThis, "setTimeout");
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(200, [receiverSession()]);
    const atStop: { timers: number; reads: number }[] = [];
    fetchMock.mockImplementation(async () => {
      atStop.push({
        timers: setTimeoutSpy.mock.calls.filter(
          ([, delay]) => typeof delay === "number" && delay > 0,
        ).length,
        reads: api.mock.history.get.length,
      });
      return new Response(null, { status: 204 });
    });

    await reportOrphanedReceiverStop(ended(api, { stopWaited: true }));

    expect(atStop[0]).toEqual({ timers: 0, reads: 1 });
  });

  // The latest second look is counted from the stop: the grace before the
  // first look does not eat into it.
  test("counts the latest second look at a closed receiver from the stop", async () => {
    jest.useFakeTimers();
    const constants = jest.requireMock("@/constants/Cast");
    const grace = constants.RECEIVER_CLOSED_STOP_GRACE_MS;
    constants.RECEIVER_CLOSED_STOP_GRACE_MS =
      constants.RECEIVER_STOP_RECHECK_LATEST_MS;
    try {
      const api = makeApi();
      api.mock
        .onGet(/\/Sessions/)
        .replyOnce(200, [receiverSession()])
        .onGet(/\/Sessions/)
        .replyOnce(200, [receiverSession()])
        .onGet(/\/Sessions/)
        .reply(200, [phoneSession]);

      const report = reportOrphanedReceiverStop(ended(api));
      await jest.runAllTimersAsync();
      expect(await report).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      constants.RECEIVER_CLOSED_STOP_GRACE_MS = grace;
    }
  });

  test("looks for the receiver over the window the dashboard lists", async () => {
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(200, [receiverSession()]);

    await reportOrphanedReceiverStop(ended(api));

    expect(api.mock.history.get[0].url).toContain("activeWithinSeconds=960");
  });

  test("leaves a session alone when the receiver reported its own stop", async () => {
    const api = makeApi();
    api.mock
      .onGet(/\/Sessions/)
      .reply(200, [receiverSession({ NowPlayingItem: undefined })]);

    expect(await reportOrphanedReceiverStop(ended(api))).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("only stops the session of this user on this TV", async () => {
    const api = makeApi();
    api.mock
      .onGet(/\/Sessions/)
      .reply(200, [
        receiverSession({ UserId: "user-2" }),
        receiverSession({ DeviceName: "Chambre" }),
      ]);

    expect(await reportOrphanedReceiverStop(ended(api))).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("leaves the receiver alone once it plays another item", async () => {
    // Someone cast something else to the TV since: that playback is live.
    const api = makeApi();
    api.mock
      .onGet(/\/Sessions/)
      .reply(200, [receiverSession({ NowPlayingItem: { Id: "item-other" } })]);

    expect(await reportOrphanedReceiverStop(ended(api))).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("forwards gateway headers but never their Authorization", async () => {
    setJellyfinHeaders({
      "CF-Access-Client-Id": "gateway",
      authorization: "Basic x",
    });
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(200, [receiverSession()]);

    await reportOrphanedReceiverStop(ended(api));

    const { headers } = sentRequest();
    expect(headers["CF-Access-Client-Id"]).toBe("gateway");
    expect(headers.authorization).toBeUndefined();
    expect(headers.Authorization).toMatch(/^MediaBrowser Client="Chromecast"/);
  });

  test("after a connection loss, leaves a receiver that still checks in", async () => {
    const api = makeApi();
    api.mock
      .onGet(/\/Sessions/)
      .replyOnce(200, [receiverSession()])
      .onGet(/\/Sessions/)
      .replyOnce(200, [
        receiverSession({ LastPlaybackCheckIn: "2026-09-16T19:00:17.000Z" }),
      ]);

    expect(
      await reportOrphanedReceiverStop(ended(api, { receiverClosed: false })),
    ).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("after a connection loss, stops a receiver that stopped checking in", async () => {
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(200, [receiverSession()]);

    expect(
      await reportOrphanedReceiverStop(ended(api, { receiverClosed: false })),
    ).toBe(true);
    expect(api.mock.history.get).toHaveLength(2);
  });

  test("after a connection loss, leaves a paused receiver alone", async () => {
    // Paused, it stops reporting progress whether it is alive or not.
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(200, [
      receiverSession({
        PlayState: {
          PositionTicks: 1,
          MediaSourceId: "source-1",
          IsPaused: true,
        },
      }),
    ]);

    expect(
      await reportOrphanedReceiverStop(ended(api, { receiverClosed: false })),
    ).toBe(false);
    expect(api.mock.history.get).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("after a connection loss, leaves a session without a check-in time alone", async () => {
    const api = makeApi();
    api.mock
      .onGet(/\/Sessions/)
      .reply(200, [receiverSession({ LastPlaybackCheckIn: undefined })]);

    expect(
      await reportOrphanedReceiverStop(ended(api, { receiverClosed: false })),
    ).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("gives up after a connection loss once it is cancelled", async () => {
    const controller = new AbortController();
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(() => {
      // A new cast starts while the check waits for the receiver.
      controller.abort();
      return [200, [receiverSession()]];
    });

    expect(
      await reportOrphanedReceiverStop(
        ended(api, { receiverClosed: false, signal: controller.signal }),
      ),
    ).toBe(false);
    expect(api.mock.history.get).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Seen on an iPhone (bench, 03/12): a Change, the stop sent for the TV left, then a progress report of that TV's
  // reached the server 0.2 s later and played its session on until the idle check, 5 to 10 minutes. The TV's own
  // stop can come before that report as well. A cast stopped from the phone closes the receiver app the same way,
  // so its last report can follow the stop too. Checked once more a few seconds on, it is stopped again.
  test.each([
    [
      "playing on after the stop",
      [receiverSession()],
      [receiverSession()],
      2,
      3,
    ],
    [
      "playing on after its own stop",
      [phoneSession],
      [receiverSession()],
      1,
      3,
    ],
    // Out at the recheck, it is looked for once more, a window later.
    ["out once stopped", [receiverSession()], [phoneSession], 1, 3],
  ])(
    "checks a closed receiver once more: %s",
    async (_, first, second, stops, gets) => {
      const api = makeApi();
      api.mock
        .onGet(/\/Sessions/)
        .replyOnce(200, first)
        .onGet(/\/Sessions/)
        .replyOnce(200, second)
        .onGet(/\/Sessions/)
        .reply(200, [phoneSession]);
      // The pages read the resume point again from here, not once the check after it is done.
      const getsAtFirstCheck: number[] = [];
      const onFirstCheck = () =>
        getsAtFirstCheck.push(api.mock.history.get.length);

      expect(
        await reportOrphanedReceiverStop(ended(api, { onFirstCheck })),
      ).toBe(stops > 0);
      expect(api.mock.history.get).toHaveLength(gets);
      expect(fetchMock).toHaveBeenCalledTimes(stops);
      expect(getsAtFirstCheck).toEqual([1]);
    },
  );

  // C-lent (iOS bench, 03/12): the beta took 8 s to answer the TV's late report, and finished it after the second
  // stop: the server played the session on by itself, with no report since, until the end of the track. Once a
  // report would have come, the same silent session is stopped again; one that reports again plays for real.
  test.each([
    ["played on with no report since", [receiverSession()], 3],
    [
      "reporting again",
      [receiverSession({ LastPlaybackCheckIn: "2026-09-16T19:00:30.000Z" })],
      2,
    ],
    ["out", [phoneSession], 2],
    [
      "another session of that TV",
      [receiverSession({ Id: "session-tv-2" })],
      2,
    ],
  ])(
    "looks once more at a closed receiver stopped twice: %s",
    async (_, third, stops) => {
      const api = makeApi();
      api.mock
        .onGet(/\/Sessions/)
        .replyOnce(200, [receiverSession()])
        .onGet(/\/Sessions/)
        .replyOnce(200, [receiverSession()])
        .onGet(/\/Sessions/)
        .replyOnce(200, third);

      expect(await reportOrphanedReceiverStop(ended(api))).toBe(true);
      expect(api.mock.history.get).toHaveLength(3);
      expect(fetchMock).toHaveBeenCalledTimes(stops);
    },
  );

  // The looks after a stop take 20 s: told once they were done, each stop reached the app's log 20 s after the
  // server's line, which nothing then seemed to follow (Android bench, 06/12). Each stop is told as it goes through.
  test.each([
    [
      "a closed receiver",
      true,
      [
        ["first", 1],
        ["again", 2],
        ["last", 3],
      ],
    ],
    ["a connection loss", false, [["first", 2]]],
  ])(
    "tells each stop of %s as it goes through, before the next look",
    async (_, receiverClosed, told) => {
      const api = makeApi();
      api.mock.onGet(/\/Sessions/).reply(200, [receiverSession()]);
      const stops: [string, number][] = [];
      const onStop = (which: string) =>
        stops.push([which, api.mock.history.get.length]);

      expect(
        await reportOrphanedReceiverStop(
          ended(api, { receiverClosed, onStop }),
        ),
      ).toBe(true);
      expect(stops).toEqual(told);
    },
  );

  // C-lent bis (iOS bench, 03/12): the late report finished after the recheck, which found nothing to stop, and the
  // server played the session on by itself. A session found a window later is stopped once it stays silent one more.
  test.each([
    ["played on with no report since", [receiverSession()], 2, 4],
    [
      "reporting again",
      [receiverSession({ LastPlaybackCheckIn: "2026-09-16T19:00:30.000Z" })],
      1,
      4,
    ],
    [
      "paused, which reports nothing alive or not",
      [receiverSession({ PlayState: { IsPaused: true } })],
      1,
      4,
    ],
    ["out", [phoneSession], 1, 4],
  ])(
    "watches a closed receiver the recheck found out: %s",
    async (_, last, stops, gets) => {
      const api = makeApi();
      api.mock
        .onGet(/\/Sessions/)
        .replyOnce(200, [receiverSession()])
        .onGet(/\/Sessions/)
        .replyOnce(200, [phoneSession])
        .onGet(/\/Sessions/)
        .replyOnce(200, [receiverSession()])
        .onGet(/\/Sessions/)
        .replyOnce(200, last);

      expect(await reportOrphanedReceiverStop(ended(api))).toBe(true);
      expect(api.mock.history.get).toHaveLength(gets);
      expect(fetchMock).toHaveBeenCalledTimes(stops);
    },
  );

  // A recheck that comes back past the limit can name a new cast of that item from another device: it is stopped only
  // once it stays silent, never at once.
  test.each([
    ["silent", [receiverSession()], 2],
    [
      "reporting",
      [receiverSession({ LastPlaybackCheckIn: "2026-09-16T19:00:30.000Z" })],
      1,
    ],
  ])(
    "stops a session a slow recheck finds only once %s",
    async (_, last, stops) => {
      const api = makeApi();
      const now = Date.now();
      api.mock
        .onGet(/\/Sessions/)
        .replyOnce(200, [receiverSession()])
        .onGet(/\/Sessions/)
        .replyOnce(() => {
          jest.spyOn(Date, "now").mockReturnValue(now + 20_000);
          return [200, [receiverSession()]];
        })
        .onGet(/\/Sessions/)
        .replyOnce(200, last);

      expect(await reportOrphanedReceiverStop(ended(api))).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(stops);
    },
  );

  // Two stops went through: a last look the server fails does not undo them.
  test.each([
    ["its read", 502, 204, 2],
    ["its stop", 200, 502, 3],
  ])(
    "a stop reported twice stays reported when the last look fails at %s",
    async (_, read, stop, stops) => {
      const api = makeApi();
      api.mock
        .onGet(/\/Sessions/)
        .replyOnce(200, [receiverSession()])
        .onGet(/\/Sessions/)
        .replyOnce(200, [receiverSession()])
        .onGet(/\/Sessions/)
        .replyOnce(read, [receiverSession()]);
      fetchMock
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(new Response(null, { status: stop }));

      expect(await reportOrphanedReceiverStop(ended(api))).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(stops);
    },
  );

  test("checks a closed receiver no more once cancelled", async () => {
    // A new cast on that TV, or another account, while the check waits.
    const controller = new AbortController();
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(200, [receiverSession()]);
    fetchMock.mockImplementation(async () => {
      controller.abort();
      return new Response(null, { status: 204 });
    });
    await reportOrphanedReceiverStop(ended(api, { signal: controller.signal }));
    expect(api.mock.history.get).toHaveLength(1);
  });

  // Android holds a timer while the app is away or covered: the check then comes much later, when the TV can play
  // something new, even the same item started again from another device.
  test("drops the check of a closed receiver that comes late", async () => {
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(200, [receiverSession()]);
    const now = Date.now();
    fetchMock.mockImplementation(async () => {
      jest.spyOn(Date, "now").mockReturnValue(now + 60_000);
      return new Response(null, { status: 204 });
    });

    expect(await reportOrphanedReceiverStop(ended(api))).toBe(true);
    expect(api.mock.history.get).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("rejects when the server refuses the report", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 401 }));
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(200, [receiverSession()]);

    await expect(reportOrphanedReceiverStop(ended(api))).rejects.toThrow("401");
  });
});

// The output sheet's Stop stopped the receiver's media and keeps its app open until the server has the receiver's
// stop: closing it at the idle status dropped that stop on the Google TV Streamer (15/12).
describe("watchReceiverStop", () => {
  const watched = (api: ReturnType<typeof makeApi>, signal?: AbortSignal) => ({
    api,
    userId: "user-1",
    deviceName: "Living Room TV",
    itemId: "item-festen",
    signal,
  });

  beforeEach(() => {
    jest.useFakeTimers();
  });

  test("tells the stop once the session it saw playing plays the item no more", async () => {
    const api = makeApi();
    api.mock
      .onGet(/\/Sessions/)
      .replyOnce(200, [receiverSession()])
      .onGet(/\/Sessions/)
      .replyOnce(200, [receiverSession()])
      .onGet(/\/Sessions/)
      .reply(200, [receiverSession({ NowPlayingItem: null })]);

    const watch = watchReceiverStop(watched(api));
    await jest.advanceTimersByTimeAsync(2 * RECEIVER_STOP_POLL_MS);

    await expect(watch).resolves.toBe(true);
    expect(api.mock.history.get).toHaveLength(3);
  });

  // An empty answer from the start may be a session the server lists under another name: the native wait closes
  // the app then, and the phone's own look follows.
  test("tells no stop it did not see begin", async () => {
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(200, [phoneSession]);

    const watch = watchReceiverStop(watched(api));
    await jest.advanceTimersByTimeAsync(RECEIVER_STOP_WATCH_MS);

    await expect(watch).resolves.toBe(false);
    const reads = api.mock.history.get.length;
    await jest.advanceTimersByTimeAsync(RECEIVER_STOP_WATCH_MS);
    expect(api.mock.history.get).toHaveLength(reads);
  });

  test("stops reading once cancelled", async () => {
    const api = makeApi();
    api.mock.onGet(/\/Sessions/).reply(200, [receiverSession()]);
    const controller = new AbortController();

    const watch = watchReceiverStop(watched(api, controller.signal));
    await jest.advanceTimersByTimeAsync(0);
    controller.abort();

    await expect(watch).resolves.toBe(false);
    const reads = api.mock.history.get.length;
    await jest.advanceTimersByTimeAsync(RECEIVER_STOP_WATCH_MS);
    expect(api.mock.history.get).toHaveLength(reads);
  });

  // A slow server answers past the watch: that answer comes too late to close anything (review of #2648).
  test("tells no stop read past the watch, and ends with it", async () => {
    const api = makeApi();
    api.mock
      .onGet(/\/Sessions/)
      .replyOnce(200, [receiverSession()])
      .onGet(/\/Sessions/)
      .reply(
        ({ signal }) =>
          new Promise((resolve, reject) => {
            // The mock lets a cancelled request run on, where axios rejects it.
            signal?.addEventListener?.("abort", () =>
              reject(new CanceledError()),
            );
            setTimeout(
              () => resolve([200, [receiverSession({ NowPlayingItem: null })]]),
              2 * RECEIVER_STOP_WATCH_MS,
            );
          }),
      );
    let told: boolean | undefined;

    void watchReceiverStop(watched(api)).then((stopped) => {
      told = stopped;
    });
    await jest.advanceTimersByTimeAsync(RECEIVER_STOP_WATCH_MS);

    expect(told).toBe(false);
  });
});
