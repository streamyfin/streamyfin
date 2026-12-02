import { act, render } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import type {
  CastDevice,
  CastMediaStatus,
} from "@/modules/mpv-player/src/cast";
import { apiAtom } from "@/providers/JellyfinProvider";
import {
  type CastDoubleState,
  castDoubleTarget,
  createCastDoubleState,
  emitCastEvent,
  emitCastSessionEvent,
  emitRemoteTarget,
  setCastSession,
} from "@/test-utils/cast";
import { makeApi } from "@/test-utils/jellyfinApi";
import { choosePlay, isPressForTargetHeld } from "@/utils/cast/playTarget";
import { JellyfinCastSwitchCarry } from "./JellyfinCastSwitchCarry";

let mockCast: CastDoubleState = createCastDoubleState();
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
// What reaches the receiver is the send's own spec; here, what is sent and to which TV.
const mockSend = jest.fn(async (..._args: unknown[]) => ({ status: "loaded" }));
jest.mock("@/utils/cast/sendToReceiver", () => ({
  sendToReceiver: (...args: unknown[]) => mockSend(...args),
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

let now = 1_000_000;

beforeEach(() => {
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
  api.mock.onGet(/\/Items\/track-1/).reply(200, {
    Id: "track-1",
    Type: "Audio",
    MediaType: "Audio",
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

const start = async () => {
  await render(<JellyfinCastSwitchCarry />);
  await act(async () => {});
};

// "Change" in the output sheet: the session of the TV left ends with 2155, as a network loss, and the module then
// connects the asked TV a few seconds later. The client going away clears the media status first (Android).
const change = async ({
  to = NEXT_TV,
  whileEnding = () => {},
  whileConnecting = () => {},
}: {
  to?: CastDevice;
  whileEnding?: () => void;
  whileConnecting?: () => void;
} = {}) => {
  now += 5_000;
  await act(async () => {
    emitCastSessionEvent(mockCast, "ending");
    emitCastEvent(mockCast, "onMediaStatusChanged", { status: null });
    whileEnding();
    emitRemoteTarget(mockCast, castDoubleTarget("connecting", to));
    emitCastSessionEvent(mockCast, "ended", "Unknown (2155)");
  });
  now += 3_000;
  await act(async () => whileConnecting());
  await act(async () => {
    emitRemoteTarget(mockCast, castDoubleTarget("connected", to));
  });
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
    positionTicks: 105 * 10_000_000,
    mediaSourceId: "source-1",
    audioIndex: 2,
    subtitleIndex: 5,
  });
  expect(remote).toMatchObject({ id: "next-tv" });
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
// the end arrives, and the film waits for the next TV. The same TV coming back (a reconnection) plays on its own.
test("an end read before the target moved waits for the next TV, not the one left", async () => {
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
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockSend.mock.calls[0][2]).toMatchObject({ id: "next-tv" });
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
