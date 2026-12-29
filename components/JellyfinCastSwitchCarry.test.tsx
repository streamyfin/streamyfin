import { act, render } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { Alert, AppState } from "react-native";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import {
  type CastDevice,
  type CastMediaStatus,
  NO_REMOTE_TARGET,
} from "@/modules/mpv-player/src/cast";
import { apiAtom } from "@/providers/JellyfinProvider";
import {
  type CastDoubleState,
  castDoubleDevice,
  castDoubleTarget,
  createCastDoubleState,
  emitCastEvent,
  emitCastSessionEvent,
  emitRemoteTarget,
  playOnDoubleTarget,
  sayTargetChanges,
  setCastSession,
  targetChanges,
} from "@/test-utils/cast";
import { makeApi } from "@/test-utils/jellyfinApi";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import { choosePlay, isPressForTargetHeld } from "@/utils/cast/playTarget";
import { JellyfinCastSwitchCarry } from "./JellyfinCastSwitchCarry";

let mockCast: CastDoubleState = createCastDoubleState();
// The real provider loads the native player module, which the test runtime has none of.
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ enabled: false }),
}));
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));
jest.mock("@/providers/JellyfinProvider", () => ({
  apiAtom: jest
    .requireActual("jotai")
    .atom(require("@/test-utils/jellyfinApi").makeApi()),
  userAtom: jest
    .requireActual("jotai")
    .atom({ Id: "user-1", ServerId: "server-1" }),
}));
// What reaches the receiver, and the remote player it opens, are the remote play's own spec; here, what is sent and to
// which TV.
const mockSend = jest.fn(async (..._args: unknown[]) => ({ status: "loaded" }));
jest.mock("@/utils/remotePlayer/playOnRemote", () => ({
  playOnRemote: (...args: unknown[]) => mockSend(...args),
}));

const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;

const NEXT_TV: CastDevice = {
  deviceId: "next-tv",
  friendlyName: "Bedroom TV",
  modelName: "Google TV Streamer",
  videoOut: true,
};

const status = (
  playerState: CastMediaStatus["playerState"],
  itemId = "film-1",
): CastMediaStatus => ({
  playerState,
  currentItemId: 1,
  streamPosition: 100,
  playbackRate: 1,
  volume: 1,
  isMuted: false,
  mediaInfo: {
    contentId: null,
    customData: {
      itemId,
      playSessionId: "ps-1",
      mediaSourceId: "source-1",
      audioStreamIndex: 2,
      subtitleStreamIndex: 5,
    },
    metadata: null,
  },
  customData: null,
});

// A slow server: the film's item answers once released.
const holdFilm = (itemId = "film-1") => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  api.mock.resetHandlers();
  api.mock.onGet(new RegExp(`/Items/${itemId}`)).reply(async () => {
    await held;
    return [200, { Id: itemId, Type: "Movie", MediaType: "Video" }];
  });
  return () => act(async () => release());
};

let now = 1_000_000;

// The app in the foreground unless a spec sends it away.
const appStateNow = Object.getOwnPropertyDescriptor(AppState, "currentState");
const setAppState = (state: string) =>
  Object.defineProperty(AppState, "currentState", {
    configurable: true,
    value: state,
  });

beforeEach(() => {
  setAppState("active");
  mockCast = createCastDoubleState();
  mockCast.mediaStatus = status("playing");
  mockCast.remoteTarget = castDoubleTarget("connected");
  now = 1_000_000;
  jest.spyOn(Date, "now").mockImplementation(() => now);
  api.mock.reset();
  api.mock.onGet(/\/Items\/film-1/).reply(200, {
    Id: "film-1",
    Type: "Movie",
    MediaType: "Video",
  });
  // A Play's film: the carries that take it read it as any other.
  api.mock.onGet(/\/Items\/film-2/).reply(200, {
    Id: "film-2",
    Type: "Movie",
    MediaType: "Video",
  });
  api.mock.onGet(/\/Items\/episode-1/).reply(200, {
    Id: "episode-1",
    Type: "Episode",
    MediaType: "Video",
  });
  api.mock.onGet(/\/Items\/track-1/).reply(200, {
    Id: "track-1",
    Type: "Audio",
    MediaType: "Audio",
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  if (appStateNow) Object.defineProperty(AppState, "currentState", appStateNow);
});

const start = async () => {
  await render(<JellyfinCastSwitchCarry />);
  await act(async () => {});
};

// "Change" in the output sheet: the session of the TV left ends with 2155, as a network loss, and the module then
// connects the asked TV a few seconds later. The client going away clears the media status first (Android). The end
// can also be heard while the target still reads the TV left (`endFirst`).
const change = async ({
  to = NEXT_TV,
  endFirst = false,
  whileEnding = () => {},
  whileConnecting = () => {},
  answer = () => emitRemoteTarget(mockCast, castDoubleTarget("connected", to)),
}: {
  to?: CastDevice;
  endFirst?: boolean;
  whileEnding?: () => void;
  whileConnecting?: () => void;
  answer?: () => void;
} = {}) => {
  now += 5_000;
  await act(async () => {
    emitCastSessionEvent(mockCast, "ending");
    emitCastEvent(mockCast, "onMediaStatusChanged", { status: null });
    whileEnding();
    if (endFirst) emitCastSessionEvent(mockCast, "ended", "Unknown (2155)");
    emitRemoteTarget(mockCast, castDoubleTarget("connecting", to));
    if (!endFirst) emitCastSessionEvent(mockCast, "ended", "Unknown (2155)");
  });
  now += 3_000;
  await act(async () => whileConnecting());
  await act(async () => answer());
};

test("a film playing on the TV left goes on on the TV a Change connects", async () => {
  await start();
  await change();

  expect(mockSend).toHaveBeenCalledTimes(1);
  const [, play, remote] = mockSend.mock.calls[0];
  expect(play).toEqual({
    item: expect.objectContaining({ Id: "film-1" }),
    // Where the TV left was at its end: its last estimate, 100 s, and the 5 s it played on. The 3 s the next TV took
    // to connect are not played time.
    positionTicks: 105 * JELLYFIN_TICKS_PER_SECOND,
    mediaSourceId: "source-1",
    audioIndex: 2,
    subtitleIndex: 5,
  });
  expect(remote).toMatchObject({ id: "next-tv" });
});

test("a film playing on the TV left goes on on a Play On device chosen after it", async () => {
  await start();
  await change({
    answer: () => emitRemoteTarget(mockCast, playOnDoubleTarget()),
  });

  expect(mockSend).toHaveBeenCalledTimes(1);
  const [, play, remote] = mockSend.mock.calls[0];
  expect(play).toMatchObject({ item: { Id: "film-1" } });
  expect(remote).toMatchObject({ kind: "playon", id: "playon:tablet" });
});

// Chosen over a receiver that plays, a Play On device waits for it to stop: its media goes first, then the server is
// waited for (6 s at most), and only then does the Cast session say that it ends (CombinedTargetPort).
describe("a Play On device chosen while a receiver plays", () => {
  const RECEIVER = castDoubleTarget("connected");
  const stopReceiver = async () => {
    now += 5_000;
    await act(async () =>
      emitRemoteTarget(mockCast, { ...RECEIVER, state: "ending" }),
    );
    await act(async () =>
      emitCastEvent(mockCast, "onMediaStatusChanged", {
        status: { ...status("idle"), idleReason: "cancelled" },
      }),
    );
    now += 4_000;
  };
  const endSession = () =>
    act(async () => {
      emitCastSessionEvent(mockCast, "ending");
      emitCastSessionEvent(mockCast, "ended");
    });

  test("gets the film from where the receiver stopped it", async () => {
    await start();
    await stopReceiver();
    // The state is at the end already as the first of these is heard.
    mockCast.remoteTarget = playOnDoubleTarget();
    await endSession();
    await act(async () =>
      sayTargetChanges(
        () => mockCast,
        targetChanges(playOnDoubleTarget()),
        async () => {},
      ),
    );

    expect(mockSend).toHaveBeenCalledTimes(1);
    const [, play, remote] = mockSend.mock.calls[0];
    expect(play).toMatchObject({
      item: { Id: "film-1" },
      positionTicks: 105 * JELLYFIN_TICKS_PER_SECOND,
    });
    expect(remote).toMatchObject({ id: "playon:tablet" });
  });

  test("gets nothing over a Play pressed while the receiver stops", async () => {
    await start();
    await stopReceiver();
    choosePlay();
    mockCast.remoteTarget = playOnDoubleTarget();
    await endSession();
    expect(mockSend).not.toHaveBeenCalled();
  });

  test("a receiver only stopped takes nothing to a device chosen later", async () => {
    await start();
    await stopReceiver();
    mockCast.remoteTarget = NO_REMOTE_TARGET;
    await endSession();
    await act(async () => emitRemoteTarget(mockCast, NO_REMOTE_TARGET));
    await act(async () => emitRemoteTarget(mockCast, playOnDoubleTarget()));
    expect(mockSend).not.toHaveBeenCalled();
  });

  test("a receiver that kept its session, its media stopped, has no film to take along later", async () => {
    await start();
    await stopReceiver();
    await act(async () =>
      emitRemoteTarget(mockCast, { ...RECEIVER, error: "It did not end" }),
    );
    mockCast.remoteTarget = playOnDoubleTarget();
    await endSession();
    expect(mockSend).not.toHaveBeenCalled();
  });
});

// The remote player says a load the next TV refuses, unless the iPad's panel was closed by hand: no screen opens then.
test.each([
  ["with no screen to say it on is said here", { noScreen: true }, 1],
  ["before any screen is only logged", {}, 0],
])("a film the next TV did not take, %s", async (_label, where, alerts) => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  mockSend.mockResolvedValueOnce({
    status: "failed",
    message: "The TV said no",
    ...where,
  } as never);
  await start();
  await change();

  expect(alert.mock.calls.map(([, message]) => message)).toEqual(
    Array(alerts).fill("The TV said no"),
  );
});

// The Streamer unplugged as it was tapped (03/12): the film had stopped on the TV left and played nowhere. The app
// goes back to the TV left, and the film with it, from where it was.
test.each([
  ["a film", "film-1"],
  ["an episode of a series", "episode-1"],
])(
  "%s a Change could not take to the next TV goes back on the TV left, from where it was",
  async (_name, itemId) => {
    jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    mockCast.mediaStatus = status("playing", itemId);
    await start();
    await change({
      // The module gives the next TV up after its bound, 30 s, and holds nothing.
      answer: () => {
        now += 30_000;
        emitRemoteTarget(mockCast, {
          ...NO_REMOTE_TARGET,
          error: "The receiver never answered the connection",
          failedTarget: castDoubleTarget("connecting", NEXT_TV).target,
        });
      },
    });

    expect(mockCast.connectRequests).toEqual([castDoubleDevice().deviceId]);
    expect(jest.mocked(Alert.alert).mock.calls[0]?.[0]).toBe(
      "cast.output.switch_failed_going_back",
    );
    expect(mockSend).not.toHaveBeenCalled();
    await act(async () => {
      // The session of the TV given up can still end on the way back: it is not the film's.
      emitCastSessionEvent(mockCast, "ended", "Unknown (2155)");
      emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
      emitRemoteTarget(mockCast, castDoubleTarget("connected"));
    });

    expect(mockSend).toHaveBeenCalledTimes(1);
    const [, play, remote] = mockSend.mock.calls[0];
    expect(play).toMatchObject({
      item: expect.objectContaining({ Id: itemId }),
      positionTicks: 105 * JELLYFIN_TICKS_PER_SECOND,
      mediaSourceId: "source-1",
      audioIndex: 2,
      subtitleIndex: 5,
    });
    expect(remote).toMatchObject({ id: castDoubleDevice().deviceId });
  },
);

// On Android the Cast remote is an activity of its own, which pauses the app's: an alert asked for then is lost
// (android-alert-lost-while-paused). The way back is said once the app is back, if it is still on.
describe("a way back while the app is away", () => {
  beforeEach(() => {
    stubReactNative({ OS: "android" });
    setAppState("background");
    jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  });

  // The next TV given up after its bound, the TV left is asked again.
  const failChange = async () => {
    await start();
    await change({
      answer: () => {
        now += 30_000;
        emitRemoteTarget(mockCast, {
          ...NO_REMOTE_TARGET,
          error: "The receiver never answered the connection",
          failedTarget: castDoubleTarget("connecting", NEXT_TV).target,
        });
      },
    });
    expect(mockCast.connectRequests).toEqual([castDoubleDevice().deviceId]);
  };
  const comeBack = () =>
    act(async () => {
      setAppState("active");
      emitAppState("active");
    });

  test("is said once the app is back", async () => {
    await failChange();
    expect(Alert.alert).not.toHaveBeenCalled();

    await comeBack();

    expect(jest.mocked(Alert.alert).mock.calls).toEqual([
      ["cast.output.switch_failed_going_back"],
    ]);
  });

  test("that failed meanwhile is not said", async () => {
    await failChange();
    await act(async () => {
      emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
      emitRemoteTarget(mockCast, {
        ...NO_REMOTE_TARGET,
        error: "The receiver never answered the connection",
        failedTarget: castDoubleTarget("connecting").target,
      });
    });

    await comeBack();

    expect(Alert.alert).not.toHaveBeenCalled();
  });
});

// T4a (bench 7, 03/12): the Change took, then the next TV's app closed 3 s after the tap, before the film played there.
// The app goes back to the TV left, and the film with it, from where it was, whichever of the end and the target
// comes first. The end can also be heard first while the module already reads the loss (Android, bench 8): the way
// back is not on its way yet when the end reads the target.
type LossOrder = "target first" | "end first" | "end first, loss read";
const loseNextTv = (order: LossOrder) => {
  const loss = {
    ...NO_REMOTE_TARGET,
    error: "The connection to this device was lost",
    failedTarget: castDoubleTarget("connected", NEXT_TV).target,
  };
  const end = () =>
    emitCastSessionEvent(mockCast, "ended", "Cast controller status (2055)");
  if (order === "end first, loss read") mockCast.remoteTarget = loss;
  if (order !== "target first") end();
  emitRemoteTarget(mockCast, loss);
  if (order === "target first") end();
};

test.each<[string, string, LossOrder]>([
  ["a film", "film-1", "target first"],
  ["an episode of a series", "episode-1", "target first"],
  ["a film, the end before the target", "film-1", "end first"],
  [
    "a film, the end before the target the module reads",
    "film-1",
    "end first, loss read",
  ],
])(
  "%s a next TV lost while it loads goes back on the TV left, from where it was",
  async (_name, itemId, order) => {
    jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    mockCast.mediaStatus = status("playing", itemId);
    await start();
    await change();
    expect(mockSend).toHaveBeenCalledTimes(1);
    // The next TV loads the film: its status, read again as its session starts, says buffering.
    mockCast.mediaStatus = status("buffering", itemId);
    await act(async () => {
      setCastSession(mockCast, "session-next", NEXT_TV);
      emitCastSessionEvent(mockCast, "started");
    });
    now += 3_000;
    await act(async () => loseNextTv(order));

    expect(mockCast.connectRequests).toEqual([castDoubleDevice().deviceId]);
    expect(jest.mocked(Alert.alert).mock.calls[0]?.[0]).toBe(
      "cast.output.switch_failed_going_back",
    );
    await act(async () => {
      setCastSession(mockCast, "session-back", castDoubleDevice());
      emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
      emitRemoteTarget(mockCast, castDoubleTarget("connected"));
    });

    expect(mockSend).toHaveBeenCalledTimes(2);
    const [, play, remote] = mockSend.mock.calls[1];
    expect(play).toMatchObject({
      item: expect.objectContaining({ Id: itemId }),
      positionTicks: 105 * JELLYFIN_TICKS_PER_SECOND,
      mediaSourceId: "source-1",
      audioIndex: 2,
      subtitleIndex: 5,
    });
    expect(remote).toMatchObject({ id: castDoubleDevice().deviceId });
  },
);

// The next TV unplugged as it loads (27/12): the SDK says reconnecting 19 s after it connected and the loss 34 s after,
// past the bound of a load.
test.each<LossOrder>(["target first", "end first", "end first, loss read"])(
  "a film goes back on the TV left when the next TV is cut while it loads and lost later, %s",
  async (order) => {
    jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    await start();
    await change();
    mockCast.mediaStatus = status("buffering");
    await act(async () => {
      setCastSession(mockCast, "session-next", NEXT_TV);
      emitCastSessionEvent(mockCast, "started");
    });
    now += 18_700;
    await act(async () =>
      emitRemoteTarget(mockCast, {
        ...castDoubleTarget("connecting", NEXT_TV),
        reconnecting: true,
      }),
    );
    now += 15_000;
    await act(async () => loseNextTv(order));
    expect(mockCast.connectRequests).toEqual([castDoubleDevice().deviceId]);
    await act(async () => {
      setCastSession(mockCast, "session-back", castDoubleDevice());
      emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
      emitRemoteTarget(mockCast, castDoubleTarget("connected"));
    });

    expect(mockSend).toHaveBeenCalledTimes(2);
    const [, play, remote] = mockSend.mock.calls[1];
    expect(play).toMatchObject({
      item: expect.objectContaining({ Id: "film-1" }),
      positionTicks: 105 * JELLYFIN_TICKS_PER_SECOND,
    });
    expect(remote).toMatchObject({ id: castDoubleDevice().deviceId });
  },
);

// A next TV already playing another phone's film has not taken the Change until it plays the one carried: lost
// before, the film still goes back to the TV left.
test("a next TV lost while it plays another item sends the film back to the TV left", async () => {
  jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  await start();
  await change();
  expect(mockSend).toHaveBeenCalledTimes(1);
  mockCast.mediaStatus = status("playing", "another-film");
  await act(async () => {
    setCastSession(mockCast, "session-next", NEXT_TV);
    emitCastSessionEvent(mockCast, "started");
    emitCastEvent(mockCast, "onMediaStatusChanged", {
      status: status("playing", "another-film"),
    });
  });
  now += 3_000;
  await act(async () => loseNextTv("target first"));

  expect(mockCast.connectRequests).toEqual([castDoubleDevice().deviceId]);
  await act(async () => {
    setCastSession(mockCast, "session-back", castDoubleDevice());
    emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
    emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  });
  expect(mockSend).toHaveBeenCalledTimes(2);
  const [, play, remote] = mockSend.mock.calls[1];
  expect(play).toMatchObject({
    item: expect.objectContaining({ Id: "film-1" }),
  });
  expect(remote).toMatchObject({ id: castDoubleDevice().deviceId });
});

// A Play chosen while the next TV loads the film wins over it: that TV lost then, the film does not go back, nor does
// the app, which would have nothing to take there (review of #2580). Whichever comes first, the end or the target: an
// end heard while the target still reads that TV is not a Change either.
test.each<LossOrder>(["target first", "end first", "end first, loss read"])(
  "a Play chosen while the next TV loads wins over the film going back, %s",
  async (order) => {
    jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    await start();
    await change();
    expect(mockSend).toHaveBeenCalledTimes(1);
    mockCast.mediaStatus = status("buffering");
    await act(async () => {
      setCastSession(mockCast, "session-next", NEXT_TV);
      emitCastSessionEvent(mockCast, "started");
    });
    choosePlay();
    now += 3_000;
    await act(async () => loseNextTv(order));
    expect(mockCast.connectRequests).toEqual([]);
    expect(Alert.alert).not.toHaveBeenCalled();
    await act(async () => {
      setCastSession(mockCast, "session-back", castDoubleDevice());
      emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
      emitRemoteTarget(mockCast, castDoubleTarget("connected"));
    });

    expect(mockSend).toHaveBeenCalledTimes(1);
  },
);

// The same Play once its film plays, or still loads, on the next TV: that TV lost within the bound of a load is a TV
// lost, not a Change that failed (review of #2580). Heard before the target, the end marked the film playing there as
// carried, which made the loss a Change that failed: the app went back to the TV left with the Play's film.
test.each(
  (["playing", "buffering"] as const).flatMap((state) =>
    (["target first", "end first", "end first, loss read"] as const).map(
      (order) => [state, order] as const,
    ),
  ),
)(
  "a next TV lost once a Play chosen there puts another film on it does not go back, %s, %s",
  async (state, order) => {
    jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    await start();
    await change();
    expect(mockSend).toHaveBeenCalledTimes(1);
    choosePlay();
    mockCast.mediaStatus = status(state, "film-2");
    await act(async () => {
      setCastSession(mockCast, "session-next", NEXT_TV);
      emitCastSessionEvent(mockCast, "started");
      emitCastEvent(mockCast, "onMediaStatusChanged", {
        status: status(state, "film-2"),
      });
    });
    now += 3_000;
    await act(async () => loseNextTv(order));

    expect(mockCast.connectRequests).toEqual([]);
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(mockSend).toHaveBeenCalledTimes(1);
  },
);

// Film B played on the next TV while the carried film still loaded there: a second Change carried the film B replaced,
// which its Play had made stale, and neither film went on (review of #2580). B goes on, as any video playing, and
// still buffering too, the end of the second Change heard before or after its target.
test.each<[CastMediaStatus["playerState"], string]>([
  ["playing", "the target first"],
  ["buffering", "the target first"],
  ["playing", "the end first"],
  ["buffering", "the end first"],
])(
  "a second Change carries the film a Play put on the next TV over the one still loading, %s, %s",
  async (state, order) => {
    await start();
    await change();
    expect(mockSend).toHaveBeenCalledTimes(1);
    choosePlay();
    mockCast.mediaStatus = status(state, "film-2");
    await act(async () => {
      setCastSession(mockCast, "session-next", NEXT_TV);
      emitCastSessionEvent(mockCast, "started");
      emitCastEvent(mockCast, "onMediaStatusChanged", {
        status: status(state, "film-2"),
      });
    });

    await change({
      to: { ...NEXT_TV, deviceId: "third-tv" },
      endFirst: order === "the end first",
    });

    expect(mockSend).toHaveBeenCalledTimes(2);
    const [, play, remote] = mockSend.mock.calls[1];
    expect(play).toMatchObject({
      item: expect.objectContaining({ Id: "film-2" }),
    });
    expect(remote).toMatchObject({ id: "third-tv" });
  },
);

// The film a Play won over, still loading on the next TV before the Play's own film got there, stays where it is on a
// second Change: that Play chose something else.
test("a second Change does not carry the film a Play won over, still loading on the next TV", async () => {
  await start();
  await change();
  expect(mockSend).toHaveBeenCalledTimes(1);
  mockCast.mediaStatus = status("buffering");
  await act(async () => {
    setCastSession(mockCast, "session-next", NEXT_TV);
    emitCastSessionEvent(mockCast, "started");
    emitCastEvent(mockCast, "onMediaStatusChanged", {
      status: status("buffering"),
    });
  });
  choosePlay();

  await change({ to: { ...NEXT_TV, deviceId: "third-tv" } });

  expect(mockSend).toHaveBeenCalledTimes(1);
});

// A, then B, then C before the film played on B: the film goes on to C, and C lost while it loads undoes that Change
// too, back to B with the film (review of #2580), whichever comes first of B's end and the target change.
test.each([
  ["the target first", false],
  ["the end first", true],
])(
  "a third TV lost while it loads, %s, sends the film back to the TV before it",
  async (_order, endFirst) => {
    jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    const THIRD_TV: CastDevice = { ...NEXT_TV, deviceId: "third-tv" };
    await start();
    await change();
    mockCast.mediaStatus = status("buffering");
    await act(async () => {
      setCastSession(mockCast, "session-next", NEXT_TV);
      emitCastSessionEvent(mockCast, "started");
    });
    await change({ to: THIRD_TV, endFirst });
    expect(mockSend).toHaveBeenCalledTimes(2);
    await act(async () => {
      setCastSession(mockCast, "session-third", THIRD_TV);
      emitCastSessionEvent(mockCast, "started");
    });
    now += 3_000;
    await act(async () => {
      emitRemoteTarget(mockCast, {
        ...NO_REMOTE_TARGET,
        error: "The connection to this device was lost",
        failedTarget: castDoubleTarget("connected", THIRD_TV).target,
      });
      emitCastSessionEvent(mockCast, "ended", "Cast controller status (2055)");
    });

    expect(mockCast.connectRequests).toEqual([NEXT_TV.deviceId]);
    await act(async () => {
      setCastSession(mockCast, "session-back", NEXT_TV);
      emitRemoteTarget(mockCast, castDoubleTarget("connecting", NEXT_TV));
      emitRemoteTarget(mockCast, castDoubleTarget("connected", NEXT_TV));
    });
    expect(mockSend).toHaveBeenCalledTimes(3);
    const [, play, remote] = mockSend.mock.calls[2];
    expect(play).toMatchObject({
      item: expect.objectContaining({ Id: "film-1" }),
    });
    expect(remote).toMatchObject({ id: NEXT_TV.deviceId });
  },
);

// A slow server can still be reading the film when the next TV is lost: the film goes back all the same.
test.each<[string, LossOrder]>([
  ["the target first", "target first"],
  ["the end first", "end first"],
  ["the end first, the loss read", "end first, loss read"],
])(
  "a next TV lost while a slow server reads the film, %s, takes the film back to the TV left",
  async (_name, order) => {
    jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    const release = holdFilm();
    await start();
    await change();
    await act(async () => {
      setCastSession(mockCast, "session-next", NEXT_TV);
      emitCastSessionEvent(mockCast, "started");
    });
    now += 3_000;
    await act(async () => loseNextTv(order));
    expect(mockCast.connectRequests).toEqual([castDoubleDevice().deviceId]);
    await act(async () => {
      setCastSession(mockCast, "session-back", castDoubleDevice());
      emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
      emitRemoteTarget(mockCast, castDoubleTarget("connected"));
    });
    await release();

    expect(mockSend).toHaveBeenCalledTimes(1);
    const [, play, remote] = mockSend.mock.calls[0];
    expect(play).toMatchObject({
      item: expect.objectContaining({ Id: "film-1" }),
      positionTicks: 105 * JELLYFIN_TICKS_PER_SECOND,
    });
    expect(remote).toMatchObject({ id: castDoubleDevice().deviceId });
  },
);

// A next TV that never answered sends the app back while a slow server still reads the film: the TV left connected
// again by then is that way back, not a reconnection that plays on by itself.
test("a way back over while a slow server reads the film still takes the film to the TV left", async () => {
  jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  const release = holdFilm();
  await start();
  await change({
    answer: () =>
      emitRemoteTarget(mockCast, {
        ...NO_REMOTE_TARGET,
        error: "The receiver never answered the connection",
        failedTarget: castDoubleTarget("connecting", NEXT_TV).target,
      }),
  });
  expect(mockCast.connectRequests).toEqual([castDoubleDevice().deviceId]);
  await act(async () => {
    setCastSession(mockCast, "session-back", castDoubleDevice());
    emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
    emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  });
  await release();

  expect(mockSend).toHaveBeenCalledTimes(1);
  const [, play, remote] = mockSend.mock.calls[0];
  expect(play).toMatchObject({
    positionTicks: 105 * JELLYFIN_TICKS_PER_SECOND,
  });
  expect(remote).toMatchObject({ id: castDoubleDevice().deviceId });
});

// Stopped from this phone while it loads, the next TV takes nothing elsewhere: not to a TV chosen while a slow server
// still reads the film, whether that read is the carry's to the next TV or the one its end starts.
test.each([
  ["the read for the next TV", true, []],
  ["the read its end starts", false, ["next-tv"]],
])(
  "a next TV stopped during %s sends the film to no TV chosen after",
  async (_name, readFirst, sent) => {
    const first = readFirst ? holdFilm() : null;
    await start();
    await change();
    expect(mockSend).toHaveBeenCalledTimes(readFirst ? 0 : 1);
    mockCast.mediaStatus = status("buffering");
    await act(async () => {
      setCastSession(mockCast, "session-next", NEXT_TV);
      emitCastSessionEvent(mockCast, "started");
    });
    const release = first ?? holdFilm();
    await act(async () => {
      emitCastSessionEvent(mockCast, "ending");
      emitRemoteTarget(mockCast, NO_REMOTE_TARGET);
      emitCastSessionEvent(mockCast, "ended");
    });
    const OTHER_TV = { ...NEXT_TV, deviceId: "other-tv" };
    await act(async () => {
      emitRemoteTarget(mockCast, castDoubleTarget("connecting", OTHER_TV));
      emitRemoteTarget(mockCast, castDoubleTarget("connected", OTHER_TV));
    });
    await release();

    expect(
      mockSend.mock.calls.map(([, , tv]) => (tv as { id: string }).id),
    ).toEqual(sent);
  },
);

// A TV lost with its end heard first, while a slow server reads the film that end carries, then another TV chosen
// before the read ends: a later connection, which gets nothing (review of #2621). The film played on that TV, or a
// Play's film loaded there over a carry that Play made stale.
test.each<[string, boolean]>([
  ["playing there", false],
  ["a Play put there over a carry still loading", true],
])(
  "a TV lost, its end first, while the film %s is read sends it to no TV chosen after",
  async (_name, overCarry) => {
    await start();
    let lostTv = castDoubleDevice();
    if (overCarry) {
      await change();
      choosePlay();
      mockCast.mediaStatus = status("buffering", "film-2");
      await act(async () => {
        setCastSession(mockCast, "session-next", NEXT_TV);
        emitCastSessionEvent(mockCast, "started");
        emitCastEvent(mockCast, "onMediaStatusChanged", {
          status: status("buffering", "film-2"),
        });
      });
      lostTv = NEXT_TV;
    }
    const sentBefore = mockSend.mock.calls.length;
    const release = holdFilm(overCarry ? "film-2" : "film-1");
    await act(async () => {
      emitCastSessionEvent(mockCast, "ended", "Cast controller status (2055)");
      emitRemoteTarget(mockCast, {
        ...NO_REMOTE_TARGET,
        error: "The connection to this device was lost",
        failedTarget: castDoubleTarget("connected", lostTv).target,
      });
    });
    const OTHER_TV = { ...NEXT_TV, deviceId: "other-tv" };
    await act(async () => {
      emitRemoteTarget(mockCast, castDoubleTarget("connecting", OTHER_TV));
      emitRemoteTarget(mockCast, castDoubleTarget("connected", OTHER_TV));
    });
    await release();

    expect(mockCast.connectRequests).toEqual([]);
    expect(mockSend).toHaveBeenCalledTimes(sentBefore);
  },
);

// A next TV that played the film and drops later was lost (correctifs 6): nothing goes back, nothing is sent again.
test("a next TV lost once it played does not send the film back", async () => {
  jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  await start();
  await change();
  mockCast.mediaStatus = status("playing");
  await act(async () => {
    setCastSession(mockCast, "session-next", NEXT_TV);
    emitCastSessionEvent(mockCast, "started");
    emitCastEvent(mockCast, "onMediaStatusChanged", {
      status: status("playing"),
    });
  });
  now += 3_000;
  await act(async () => loseNextTv("target first"));
  await act(async () => {});

  expect(mockCast.connectRequests).toEqual([]);
  expect(mockSend).toHaveBeenCalledTimes(1);
});

// As the music: a paused queue stays on the phone, and a paused film is not started on the next TV either.
test.each([
  [
    "a paused film",
    () => {
      mockCast.mediaStatus = status("paused");
    },
  ],
  [
    "a track of the music queue, which the music player carries",
    () => {
      mockCast.mediaStatus = status("playing", "track-1");
    },
  ],
  // Without its TV, the TV left cannot be told from the next one.
  [
    "a film read on a session that names no TV",
    () => {
      setCastSession(mockCast, "session-1", null);
    },
  ],
])("%s is not carried", async (_name, setUp) => {
  setUp();
  await start();
  await change();

  expect(mockSend).not.toHaveBeenCalled();
});

test.each([
  ["as the TV left ends", { whileEnding: choosePlay }],
  ["while the next TV connects", { whileConnecting: choosePlay }],
])("a Play chosen %s wins over the film carried", async (_name, moment) => {
  await start();
  await change(moment);

  expect(mockSend).not.toHaveBeenCalled();
});

// Nothing promises the end of the TV left comes before the next TV's start (cast-switch-ends-the-old-session): the
// next TV's first status, with nothing of ours on it, does not say the TV left stopped.
test("the next TV's first status, before the end of the TV left, keeps the film", async () => {
  await start();
  await act(async () => {
    setCastSession(mockCast, "session-2", NEXT_TV);
    mockCast.mediaStatus = status("idle");
    emitCastSessionEvent(mockCast, "started");
  });
  await act(async () => {
    emitCastEvent(mockCast, "onMediaStatusChanged", { status: status("idle") });
  });
  await change();

  expect(mockSend).toHaveBeenCalledTimes(1);
});

test("a stop asked from this phone carries nothing to a later connection", async () => {
  await start();
  await act(async () => {
    emitCastSessionEvent(mockCast, "ending");
    emitRemoteTarget(mockCast, {
      ...castDoubleTarget("connected"),
      state: "none",
      target: null,
    });
    emitCastSessionEvent(mockCast, "ended");
  });
  await act(async () => {
    emitRemoteTarget(mockCast, castDoubleTarget("connected", NEXT_TV));
  });

  expect(mockSend).not.toHaveBeenCalled();
});

// The app rebuilds its api for the same account when the server address changes, on another Wi-Fi network: the carry
// waiting for the next TV goes on, and sends through the api of the moment.
test("an api rebuilt for the same account keeps the carry on its way", async () => {
  const rebuilt = makeApi();
  await start();
  try {
    await change({
      whileConnecting: () => getDefaultStore().set(apiAtom, rebuilt),
    });
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect((mockSend.mock.calls[0][0] as { api: unknown }).api).toBe(rebuilt);
  } finally {
    await act(async () => getDefaultStore().set(apiAtom, api));
  }
});

// The session's end and the target's change come as separate events: the target can still read the TV left when
// the end arrives, and the film waits for the next TV. The same TV coming back (a reconnection) plays on its own. A
// slow server can still be reading the film through all of it.
test.each([
  ["", false],
  [", a slow server reading the film", true],
])(
  "an end read before the target moved waits for the next TV, not the one left%s",
  async (_name, slow) => {
    const release = slow ? holdFilm() : async () => {};
    await start();
    await act(async () => {
      emitCastSessionEvent(mockCast, "ended", "Unknown (2155)");
    });
    await act(async () => {
      emitRemoteTarget(mockCast, castDoubleTarget("connected"));
    });
    expect(mockSend).not.toHaveBeenCalled();

    await act(async () => {
      emitRemoteTarget(mockCast, castDoubleTarget("connecting", NEXT_TV));
    });
    await act(async () => {
      emitRemoteTarget(mockCast, castDoubleTarget("connected", NEXT_TV));
    });
    await release();
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0][2]).toMatchObject({ id: "next-tv" });
  },
);

// The same Change, its end heard first: the next TV lost while it loads still sends the app back with the film.
test("a Change whose end came before the target still goes back when the next TV is lost while it loads", async () => {
  jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  await start();
  await act(async () => {
    emitCastSessionEvent(mockCast, "ended", "Unknown (2155)");
  });
  await act(async () => {
    emitRemoteTarget(mockCast, castDoubleTarget("connecting", NEXT_TV));
  });
  await act(async () => {
    emitRemoteTarget(mockCast, castDoubleTarget("connected", NEXT_TV));
  });
  expect(mockSend).toHaveBeenCalledTimes(1);
  mockCast.mediaStatus = status("buffering");
  await act(async () => {
    setCastSession(mockCast, "session-next", NEXT_TV);
    emitCastSessionEvent(mockCast, "started");
  });
  now += 3_000;
  await act(async () => loseNextTv("target first"));

  expect(mockCast.connectRequests).toEqual([castDoubleDevice().deviceId]);
});

// After a network loss the SDK reconnects the same TV, which plays on by itself: the wait lets go at once, and the
// phone's music is not held back for it.
test("a reconnection to the TV left lets go of the wait and sends nothing", async () => {
  await start();
  await act(async () => {
    emitRemoteTarget(mockCast, {
      ...castDoubleTarget("connecting"),
      reconnecting: true,
    });
    emitCastSessionEvent(mockCast, "ended", "Unknown (2155)");
  });
  await act(async () => {
    emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  });

  expect(isPressForTargetHeld()).toBe(false);
  expect(mockSend).not.toHaveBeenCalled();
});

// The TV lost while a slow server still reads the film is a loss, whichever TV is chosen once the read ends: the
// carry does not hold the phone's music waiting for a next TV it must not send to.
test("a TV lost while a slow server reads the film holds nothing for a TV chosen after", async () => {
  const release = holdFilm();
  await start();
  await act(async () => {
    emitCastSessionEvent(mockCast, "ended", "Unknown (2155)");
  });
  await act(async () => {
    emitRemoteTarget(mockCast, {
      ...NO_REMOTE_TARGET,
      error: "The connection to this device was lost",
      failedTarget: castDoubleTarget("connected").target,
    });
    emitRemoteTarget(mockCast, castDoubleTarget("connecting", NEXT_TV));
  });
  await release();

  expect(isPressForTargetHeld()).toBe(false);
  expect(mockSend).not.toHaveBeenCalled();
});

// The same loss on the way back: a film sent to the next TV reads again once that TV is lost, and a late end of the
// session given up while the TV left connects back must not drop it.
test("a way back over a slow read keeps the film through a late end while the TV left connects", async () => {
  jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  await start();
  await change();
  expect(mockSend).toHaveBeenCalledTimes(1);
  mockCast.mediaStatus = status("buffering");
  await act(async () => {
    setCastSession(mockCast, "session-next", NEXT_TV);
    emitCastSessionEvent(mockCast, "started");
  });
  const release = holdFilm();
  now += 3_000;
  await act(async () => {
    emitCastSessionEvent(mockCast, "ended", "Cast controller status (2055)");
  });
  await act(async () => {
    emitRemoteTarget(mockCast, {
      ...NO_REMOTE_TARGET,
      error: "The connection to this device was lost",
      failedTarget: castDoubleTarget("connected", NEXT_TV).target,
    });
    emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
  });
  await release();
  await act(async () => {
    emitCastSessionEvent(mockCast, "ended", "Unknown (2155)");
    setCastSession(mockCast, "session-back", castDoubleDevice());
    emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  });

  expect(mockSend).toHaveBeenCalledTimes(2);
  expect(mockSend.mock.calls[1][2]).toMatchObject({
    id: castDoubleDevice().deviceId,
  });
});

// The end of a Change heard first, a slow server still reading the film, and the next TV connected and lost before
// the read ends: the way back to the TV left is already on its way, and the film goes with it (review of
// switch-carry's arrival mark, CodeRabbit).
test("a next TV that fails before a slow read ends takes the film back to the TV left", async () => {
  jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  const release = holdFilm();
  await start();
  await act(async () => {
    emitCastSessionEvent(mockCast, "ended", "Unknown (2155)");
  });
  await act(async () => {
    emitRemoteTarget(mockCast, castDoubleTarget("connecting", NEXT_TV));
    emitRemoteTarget(mockCast, castDoubleTarget("connected", NEXT_TV));
    emitRemoteTarget(mockCast, {
      ...NO_REMOTE_TARGET,
      error: "The connection to this device was lost",
      failedTarget: castDoubleTarget("connected", NEXT_TV).target,
    });
  });
  expect(mockCast.connectRequests).toEqual([castDoubleDevice().deviceId]);
  await act(async () => {
    setCastSession(mockCast, "session-back", castDoubleDevice());
    emitRemoteTarget(mockCast, castDoubleTarget("connecting"));
    emitRemoteTarget(mockCast, castDoubleTarget("connected"));
  });
  await release();

  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockSend.mock.calls[0][2]).toMatchObject({
    id: castDoubleDevice().deviceId,
  });
});

// The same shape, the read failing after the next TV connected: nothing is carried, so a later loss of that TV is a
// TV lost, not a Change that failed — the app must not go back to the TV left.
test("a slow read that fails after the next TV connected unmarks the carry", async () => {
  jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  api.mock.resetHandlers();
  api.mock.onGet(/\/Items\/film-1/).reply(async () => {
    await held;
    return [500, {}];
  });
  await start();
  await act(async () => {
    emitCastSessionEvent(mockCast, "ended", "Unknown (2155)");
  });
  await act(async () => {
    emitRemoteTarget(mockCast, castDoubleTarget("connecting", NEXT_TV));
    emitRemoteTarget(mockCast, castDoubleTarget("connected", NEXT_TV));
  });
  await act(async () => release());
  await act(async () => {
    emitRemoteTarget(mockCast, {
      ...NO_REMOTE_TARGET,
      error: "The connection to this device was lost",
      failedTarget: castDoubleTarget("connected", NEXT_TV).target,
    });
  });

  expect(mockCast.connectRequests).toEqual([]);
  expect(mockSend).not.toHaveBeenCalled();
});
