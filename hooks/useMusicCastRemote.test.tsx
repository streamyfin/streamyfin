import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook } from "@testing-library/react-native";
import { RECEIVER_NEXT_ITEM_WAIT_MS } from "@/constants/Cast";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import {
  CAST_DOUBLE_DEVICE_ID,
  type CastDoubleState,
  createCastDoubleState,
  emitCastEvent,
  emitCastSessionEvent,
  setCastSession,
} from "@/test-utils/cast";
import { makeApi } from "@/test-utils/jellyfinApi";
import {
  type MusicCastRemoteView,
  useMusicCastRemote,
} from "./useMusicCastRemote";

let mockCast: CastDoubleState = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));
jest.mock("@/utils/log", () => ({
  logAndCaptureError: jest.fn(),
  writeErrorLog: jest.fn(),
}));

const castNative = () =>
  jest.requireMock("@/modules/mpv-player/src/cast/CastModule").CastNative as {
    pause: jest.Mock;
    play: jest.Mock;
    stop: jest.Mock;
  };

const track = (id: string): BaseItemDto => ({
  Id: id,
  Name: id,
  RunTimeTicks: 150 * JELLYFIN_TICKS_PER_SECOND,
});
/** An album with a track queued twice. */
const ALBUM = ["a", "b", "a", "c"].map(track);

type Props = Parameters<typeof useMusicCastRemote>[0];

const api = makeApi();
let sessions = 0;
let props: Props;

beforeEach(() => {
  // The module keeps its channels per session: a fresh one per test.
  sessions += 1;
  mockCast = createCastDoubleState();
  mockCast.castState = "connected";
  setCastSession(mockCast, `session-${sessions}`);
  castNative().pause.mockClear();
  props = {
    api,
    userId: "user",
    ownerKey: "server:user",
    connected: true,
    repeatMode: "off",
    onHandBack: jest.fn(),
  };
});

const mountRemote = () =>
  renderHook((current: Props) => useMusicCastRemote(current), {
    initialProps: props,
  });

/** The receiver reporting an item under one of its play sessions. */
const receiverStatus = (
  itemId: string,
  playSessionId: string,
  playerState = "playing",
  streamPosition = 0,
  idleReason?: string,
) =>
  act(async () => {
    const status = {
      playerState,
      idleReason,
      currentItemId: 1,
      streamPosition,
      playbackRate: 1,
      volume: 1,
      isMuted: false,
      mediaInfo: { customData: { itemId, playSessionId } },
      customData: null,
    } as never;
    mockCast.mediaStatus = status;
    emitCastEvent(mockCast, "onMediaStatusChanged", { status });
  });

const settle = () => act(async () => {});

// A film still plays while the queue loads: a pause then would pause the film.
test("ignores the controls until the receiver reports the queue", async () => {
  const { result } = await mountRemote();
  await settle();
  await receiverStatus("film", "ps-film", "playing", 100);

  await act(async () => {
    result.current.begin(ALBUM, 0);
  });
  await act(async () => {
    await result.current.pause();
  });
  expect(castNative().pause).not.toHaveBeenCalled();

  await receiverStatus("a", "ps-1");
  await act(async () => {
    await result.current.pause();
  });
  expect(castNative().pause).toHaveBeenCalledTimes(1);
});

test("hands back nothing when the session ends before the receiver reports", async () => {
  const { result, rerender } = await mountRemote();
  await settle();

  await act(async () => {
    result.current.begin(ALBUM, 3);
  });
  await act(async () => {
    rerender({ ...props, connected: false });
  });

  expect(props.onHandBack).not.toHaveBeenCalled();
});

test("hands back where the receiver was when the session ends", async () => {
  const { result, rerender } = await mountRemote();
  await settle();

  await act(async () => {
    result.current.begin(ALBUM, 0);
  });
  await receiverStatus("b", "ps-1", "playing", 30);
  await act(async () => {
    rerender({ ...props, connected: false });
  });

  const view = (props.onHandBack as jest.Mock).mock
    .calls[0]?.[0] as MusicCastRemoteView;
  expect(view.currentTrack.Id).toBe("b");
  expect(view.queueIndex).toBe(1);
  expect(view.progress).toBeCloseTo(30, 0);
});

/** Each render's track, and whether the queue was handed back by then. */
const mountRecording = async () => {
  const seen: { track: string | null; handedBack: boolean }[] = [];
  const hook = await renderHook(
    (current: Props) => {
      const remote = useMusicCastRemote(current);
      seen.push({
        track: remote.view?.currentTrack.Id ?? null,
        handedBack: (current.onHandBack as jest.Mock).mock.calls.length > 0,
      });
      return remote;
    },
    { initialProps: props },
  );
  return { ...hook, seen };
};

/** Renders after the receiver's track first showed, where the phone had neither the receiver's place nor its queue back. */
const gapsBeforeHandBack = (
  seen: { track: string | null; handedBack: boolean }[],
  track = "b",
) => {
  const shown = seen.findIndex(
    (render) => render.track === track && !render.handedBack,
  );
  // Never shown before the hand-back: there is no place the test could have seen kept.
  if (shown < 0)
    throw new Error(`no render showed ${track} before the hand-back`);
  return seen
    .slice(shown)
    .filter((render) => render.track === null && !render.handedBack);
};

// A render without the receiver's place showed the queue the phone had before the cast: the mini player's artwork
// flipped to it and back within a frame, and Android's expo-image kept the old one (16/11).
test("keeps the receiver's place until the session's end hands the queue back", async () => {
  const { result, rerender, seen } = await mountRecording();
  await settle();

  await act(async () => {
    result.current.begin(ALBUM, 0);
  });
  await receiverStatus("b", "ps-1", "playing", 30);
  await act(async () => {
    rerender({ ...props, connected: false });
  });

  expect(props.onHandBack).toHaveBeenCalledTimes(1);
  expect(gapsBeforeHandBack(seen)).toEqual([]);
});

test("keeps the receiver's place until a film cast over the queue hands it back", async () => {
  const { result, seen } = await mountRecording();
  await settle();

  await act(async () => {
    result.current.begin(ALBUM, 0);
  });
  await receiverStatus("b", "ps-1", "playing", 30);
  await receiverStatus("film", "ps-film", "playing", 5);

  expect(props.onHandBack).toHaveBeenCalledTimes(1);
  expect(gapsBeforeHandBack(seen)).toEqual([]);
});

// A track picked in the queue is cast again: until it loads, the receiver
// still plays where it was, and that is what the phone takes back.
test("hands back the reported place, not a pick still loading", async () => {
  const { result, rerender } = await mountRemote();
  await settle();

  await act(async () => {
    result.current.begin(ALBUM, 0);
  });
  await receiverStatus("a", "ps-1", "playing", 10);
  await act(async () => {
    result.current.begin(ALBUM, 3);
  });
  await act(async () => {
    rerender({ ...props, connected: false });
  });

  const view = (props.onHandBack as jest.Mock).mock
    .calls[0]?.[0] as MusicCastRemoteView;
  expect(view.currentTrack.Id).toBe("a");
  expect(view.queueIndex).toBe(0);
  expect(view.progress).toBeCloseTo(10, 0);
});

test("follows a track queued twice to the copy the receiver plays", async () => {
  const { result } = await mountRemote();
  await settle();

  await act(async () => {
    result.current.begin(ALBUM, 0);
  });
  await receiverStatus("a", "ps-1");
  expect(result.current.view?.queueIndex).toBe(0);
  await receiverStatus("b", "ps-2");
  expect(result.current.view?.queueIndex).toBe(1);
  await receiverStatus("a", "ps-3");
  expect(result.current.view?.queueIndex).toBe(2);
  await receiverStatus("c", "ps-4");
  expect(result.current.view?.queueIndex).toBe(3);
  // Previous from the last track goes back to the second copy.
  await receiverStatus("a", "ps-5");
  expect(result.current.view?.queueIndex).toBe(2);
});

// The receiver still plays the earlier queue when a new cast does not start.
test("a cast that does not start puts back the queue the receiver plays", async () => {
  const { result } = await mountRemote();
  await settle();
  const first = [track("x"), track("y")];

  await act(async () => {
    result.current.begin(first, 0);
  });
  await receiverStatus("x", "ps-1");
  let failed = 0;
  await act(async () => {
    failed = result.current.begin(ALBUM, 0);
  });
  await act(async () => {
    result.current.end(failed);
  });

  expect(result.current.view?.queue.map((item) => item.Id)).toEqual(["x", "y"]);
  expect(result.current.view?.currentTrack.Id).toBe("x");
});

// CodeRabbit on #2265: the stopped queue came back to the Cast controls when
// the cast sent before the receiver answered the stop did not start.
test("a cast that does not start leaves out the queue stopped before it", async () => {
  const { result, rerender } = await mountRemote();
  await settle();
  await act(async () => {
    result.current.begin([track("x"), track("y")], 0);
  });
  await receiverStatus("x", "ps-1");

  let answer = () => {};
  castNative().stop.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        answer = resolve;
      }),
  );
  // Not awaited: the stop ends only with that answer.
  await act(async () => {
    result.current.stop();
  });
  let failed = 0;
  await act(async () => {
    failed = result.current.begin(ALBUM, 0);
  });
  await act(async () => answer());
  expect(result.current.view?.currentTrack.Id).toBe("a");
  await act(async () => {
    result.current.end(failed);
  });
  expect(result.current.view).toBeNull();

  // Nor does the end of the session bring it back to the phone.
  await act(async () => {
    rerender({ ...props, connected: false });
  });
  expect(props.onHandBack).not.toHaveBeenCalled();
});

test("an account switch drops the queue and hands nothing back", async () => {
  const { result, rerender } = await mountRemote();
  await settle();

  await act(async () => {
    result.current.begin(ALBUM, 0);
  });
  await receiverStatus("a", "ps-1", "playing", 10);
  await act(async () => {
    rerender({ ...props, userId: "other", ownerKey: "server:other" });
  });
  expect(result.current.view).toBeNull();

  await act(async () => {
    rerender({
      ...props,
      userId: "other",
      ownerKey: "server:other",
      connected: false,
    });
  });
  expect(props.onHandBack).not.toHaveBeenCalled();
});

/** A status as the module reports it, null once the receiver has no media. */
const rawStatus = (status: unknown) =>
  act(async () => {
    mockCast.mediaStatus = status as never;
    emitCastEvent(mockCast, "onMediaStatusChanged", {
      status: status as never,
    });
  });

/** Keeps the receiver channel from opening until the returned release runs. */
const holdChannel = () => {
  let release = () => {};
  mockCast.holdAdd = new Promise<void>((resolve) => {
    release = resolve;
  });
  return () => act(async () => release());
};

const sentCommands = () =>
  mockCast.sent.map(
    (entry) => (JSON.parse(entry.message) as { command: string }).command,
  );

// A film cast from its page takes the receiver: the player showed the track
// the phone had before the cast, not the one the receiver left (bench, 15/11).
test("a film cast over the queue hands it back, paused where the receiver was", async () => {
  const { result, rerender } = await mountRemote();
  await settle();

  await act(async () => {
    result.current.begin(ALBUM, 0);
  });
  await receiverStatus("b", "ps-1", "playing", 30);
  await receiverStatus("film", "ps-film", "playing", 5);
  expect(result.current.view).toBeNull();

  const onHandBack = props.onHandBack as jest.Mock;
  expect(onHandBack).toHaveBeenCalledTimes(1);
  const view = onHandBack.mock.calls[0]?.[0] as MusicCastRemoteView;
  expect(view.currentTrack.Id).toBe("b");
  expect(view.queueIndex).toBe(1);
  expect(view.progress).toBeCloseTo(30, 0);
  expect(view.isPlaying).toBe(false);

  // The film's session ending hands nothing back a second time.
  await act(async () => {
    rerender({ ...props, connected: false });
  });
  expect(onHandBack).toHaveBeenCalledTimes(1);
});

// Media loaded by a sender that is not Jellyfin carries none of the receiver's
// own data: the queue is gone from the receiver, and comes back to the phone.
test("hands the queue back once the receiver plays media another sender loaded", async () => {
  const { result, rerender } = await mountRemote();
  await settle();

  await act(async () => {
    result.current.begin(ALBUM, 0);
  });
  await receiverStatus("b", "ps-1", "playing", 30);
  await rawStatus({
    playerState: "playing",
    currentItemId: 7,
    streamPosition: 4,
    playbackRate: 1,
    volume: 1,
    isMuted: false,
    mediaInfo: { customData: null },
    customData: null,
  });
  expect(result.current.view).toBeNull();
  const onHandBack = props.onHandBack as jest.Mock;
  expect(onHandBack).toHaveBeenCalledTimes(1);
  const view = onHandBack.mock.calls[0]?.[0] as MusicCastRemoteView;
  expect(view.currentTrack.Id).toBe("b");
  expect(view.isPlaying).toBe(false);

  await act(async () => {
    rerender({ ...props, connected: false });
  });
  expect(onHandBack).toHaveBeenCalledTimes(1);
});

// Stopped from the TV's remote, say: the receiver keeps the session and plays
// nothing. The player shows where it stopped, not the queue loading from its
// first track.
test("shows where the receiver stopped once it plays nothing", async () => {
  const { result, rerender } = await mountRemote();
  await settle();

  await act(async () => {
    result.current.begin(ALBUM, 0);
  });
  await receiverStatus("b", "ps-1", "playing", 30);
  await rawStatus(null);

  expect(result.current.view?.currentTrack.Id).toBe("b");
  expect(result.current.view?.queueIndex).toBe(1);
  expect(result.current.view?.isPlaying).toBe(false);
  expect(result.current.view?.progress).toBeCloseTo(30, 0);
  expect(result.current.stopped).toBe(true);

  await act(async () => {
    rerender({ ...props, connected: false });
  });
  const view = (props.onHandBack as jest.Mock).mock
    .calls[0]?.[0] as MusicCastRemoteView;
  expect(view.currentTrack.Id).toBe("b");
  expect(view.progress).toBeCloseTo(30, 0);
});

// Stopped with a null status after playing: the hand-back when the session
// ends carries the paused state and computed resumeAt, not the pre-stop
// playing snapshot.
test("hands back paused at resumeAt after the receiver emits a null status", async () => {
  jest.useFakeTimers();
  try {
    const { result, rerender } = await mountRemote();
    await settle();

    await act(async () => {
      result.current.begin(ALBUM, 0);
    });
    await receiverStatus("b", "ps-1", "playing", 30);
    await act(async () => {
      jest.advanceTimersByTime(5_400);
    });
    await rawStatus(null);

    expect(result.current.view?.isPlaying).toBe(false);
    expect(result.current.view?.progress).toBeCloseTo(35.4, 1);

    await act(async () => {
      rerender({ ...props, connected: false });
    });
    const view = (props.onHandBack as jest.Mock).mock
      .calls[0]?.[0] as MusicCastRemoteView;
    expect(view.currentTrack.Id).toBe("b");
    expect(view.isPlaying).toBe(false);
    expect(view.progress).toBeCloseTo(35.4, 1);
  } finally {
    jest.useRealTimers();
  }
});

// "Change" to another TV ends this session before the state says so: the
// status the client drops with it is not the receiver stopping, and the
// queue still playing must reach the hand back to go on on the next TV.
test("hands back a playing queue when the session ends before the state", async () => {
  const { result, rerender } = await mountRemote();
  await settle();

  await act(async () => {
    result.current.begin(ALBUM, 0);
  });
  await receiverStatus("b", "ps-1", "playing", 30);
  await act(async () => {
    setCastSession(mockCast, null);
    emitCastSessionEvent(mockCast, "ended");
  });
  await act(async () => {
    rerender({ ...props, connected: false });
  });

  const view = (props.onHandBack as jest.Mock).mock
    .calls[0]?.[0] as MusicCastRemoteView;
  expect(view.currentTrack.Id).toBe("b");
  expect(view.isPlaying).toBe(true);
});

// What a Google TV Streamer did on 2026-11-03 after a Stop from its remote:
// the sender keeps the last track's status, idle. Its media session is over,
// so a play there does nothing.
test("an idle receiver counts as stopped on the track it reports", async () => {
  const { result } = await mountRemote();
  await settle();

  await act(async () => {
    result.current.begin(ALBUM, 0);
  });
  await receiverStatus("b", "ps-1", "playing", 30);
  expect(result.current.stopped).toBe(false);
  await receiverStatus("b", "ps-1", "idle", 0);

  expect(result.current.view?.currentTrack.Id).toBe("b");
  expect(result.current.view?.isPlaying).toBe(false);
  expect(result.current.stopped).toBe(true);
});

// The receiver reports the track it finished as idle while it fetches the
// next one, and a stream it reloads from a Seek as interrupted: the queue goes
// on, and Play, Next or Previous then would race the receiver's own move.
describe("an idle receiver going on with the queue", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  const castAlbumAt = async (
    startIndex: number,
  ): Promise<{ current: ReturnType<typeof useMusicCastRemote> }> => {
    const { result } = await mountRemote();
    await settle();
    await act(async () => {
      result.current.begin(ALBUM, startIndex);
    });
    return result;
  };

  test("still plays while the receiver fetches the next track", async () => {
    const result = await castAlbumAt(1);
    await receiverStatus("b", "ps-1", "playing", 148);
    await receiverStatus("b", "ps-1", "idle", 0, "finished");

    expect(result.current.stopped).toBe(false);
    expect(result.current.view?.currentTrack.Id).toBe("b");
    expect(result.current.view?.isPlaying).toBe(true);
  });

  test("still plays while the receiver reloads the stream", async () => {
    const result = await castAlbumAt(1);
    await receiverStatus("b", "ps-1", "playing", 30);
    await receiverStatus("b", "ps-1", "idle", 0, "interrupted");

    expect(result.current.stopped).toBe(false);
    expect(result.current.view?.isPlaying).toBe(true);
  });

  // The native side refuses a send named for another session: a command meant for one TV never reaches the next.
  test("a command names the Cast session the remote drives", async () => {
    const result = await castAlbumAt(1);
    await receiverStatus("b", "ps-1", "playing", 30);
    const { sendMessage } = jest.requireMock(
      "@/modules/mpv-player/src/cast/CastModule",
    ).CastNative as { sendMessage: jest.Mock };
    sendMessage.mockClear();

    await act(async () => {
      await result.current.next();
    });

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][2]).toBe(mockCast.session?.id);
  });

  // The receiver takes the Cast device's id as its DeviceId, for music as for video: one device per TV on the server.
  test("a command carries the Cast device's id", async () => {
    const result = await castAlbumAt(1);
    await receiverStatus("b", "ps-1", "playing", 30);
    const before = mockCast.sent.length;

    await act(async () => {
      await result.current.next();
    });

    expect(
      mockCast.sent.slice(before).map((entry) => JSON.parse(entry.message)),
    ).toEqual([
      expect.objectContaining({
        command: "NextTrack",
        receiverId: CAST_DOUBLE_DEVICE_ID,
      }),
    ]);
  });

  test("sends neither Next nor Previous while the receiver moves on", async () => {
    const result = await castAlbumAt(1);
    await receiverStatus("b", "ps-1", "playing", 148);
    await receiverStatus("b", "ps-1", "idle", 0, "finished");
    const before = mockCast.sent.length;
    // Previous past a few seconds seeks natively, which the receiver's messages do not record.
    const { seek } = jest.requireMock(
      "@/modules/mpv-player/src/cast/CastModule",
    ).CastNative as { seek: jest.Mock };
    seek.mockClear();

    await act(async () => {
      await result.current.next();
      await result.current.previous();
    });

    expect(mockCast.sent.slice(before)).toEqual([]);
    expect(seek).not.toHaveBeenCalled();
  });

  // A transcoded track reports its place from where its stream started: its idle status between two tracks still
  // reads past the restart threshold, and a Seek then would reach the receiver while it loads the next one.
  test("sends no Seek for Previous while the receiver moves on from a transcoded track", async () => {
    const result = await castAlbumAt(1);
    const transcoded = (playerState: string, idleReason?: string) =>
      act(async () => {
        const status = {
          playerState,
          idleReason,
          currentItemId: 1,
          streamPosition: 0,
          playbackRate: 1,
          volume: 1,
          isMuted: false,
          mediaInfo: {
            customData: {
              itemId: "b",
              playSessionId: "ps-1",
              canClientSeek: false,
              startPositionTicks: 600_000_000,
            },
          },
          customData: null,
        } as never;
        mockCast.mediaStatus = status;
        emitCastEvent(mockCast, "onMediaStatusChanged", { status });
      });
    await transcoded("playing");
    await transcoded("idle", "finished");
    const before = mockCast.sent.length;

    await act(async () => {
      await result.current.previous();
    });

    expect(mockCast.sent.slice(before)).toEqual([]);
  });

  test("counts as stopped once the receiver stayed idle past the wait", async () => {
    jest.useFakeTimers();
    const result = await castAlbumAt(1);
    await receiverStatus("b", "ps-1", "playing", 148);
    await receiverStatus("b", "ps-1", "idle", 0, "finished");
    expect(result.current.stopped).toBe(false);

    await act(async () => {
      jest.advanceTimersByTime(RECEIVER_NEXT_ITEM_WAIT_MS);
    });

    expect(result.current.stopped).toBe(true);
    expect(result.current.view?.isPlaying).toBe(false);
    expect(result.current.view?.progress).toBe(0);
  });

  // A Change to another TV between two tracks: the queue goes on there from the track the receiver was fetching,
  // not again from the one it finished.
  test("a session ended between two tracks hands back the next one", async () => {
    const { result, rerender } = await mountRemote();
    await settle();
    await act(async () => {
      result.current.begin(ALBUM, 1);
    });
    await receiverStatus("b", "ps-1", "playing", 148);
    await receiverStatus("b", "ps-1", "idle", 0, "finished");
    await act(async () => {
      rerender({ ...props, connected: false });
    });

    const view = (props.onHandBack as jest.Mock).mock
      .calls[0]?.[0] as MusicCastRemoteView;
    expect(view.queueIndex).toBe(2);
    expect(view.progress).toBe(0);
  });

  // The place a stop resumes from is the first idle report's: one sent again later (a volume change) is not.
  test("a wait that runs out resumes from the first idle report", async () => {
    jest.useFakeTimers();
    const result = await castAlbumAt(1);
    await receiverStatus("b", "ps-1", "playing", 30);
    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });
    await receiverStatus("b", "ps-1", "idle", 0, "interrupted");
    await act(async () => {
      jest.advanceTimersByTime(RECEIVER_NEXT_ITEM_WAIT_MS - 1_000);
    });
    await receiverStatus("b", "ps-1", "idle", 0, "interrupted");
    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });

    expect(result.current.stopped).toBe(true);
    expect(result.current.view?.progress).toBeCloseTo(31, 0);
  });

  test("a status sent again while it waits does not extend the wait", async () => {
    jest.useFakeTimers();
    const result = await castAlbumAt(1);
    await receiverStatus("b", "ps-1", "playing", 148);
    await receiverStatus("b", "ps-1", "idle", 0, "finished");
    await act(async () => {
      jest.advanceTimersByTime(RECEIVER_NEXT_ITEM_WAIT_MS - 1_000);
    });
    // A volume change, say: the same idle status again.
    await receiverStatus("b", "ps-1", "idle", 0, "finished");

    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });

    expect(result.current.stopped).toBe(true);
  });

  test("the last track finished ends the queue at once", async () => {
    const result = await castAlbumAt(3);
    await receiverStatus("c", "ps-1", "playing", 148);
    await receiverStatus("c", "ps-1", "idle", 0, "finished");

    expect(result.current.stopped).toBe(true);
    expect(result.current.view?.isPlaying).toBe(false);
  });

  test.each(["all", "one"] as const)(
    "with repeat %s, the last track finished goes on",
    async (repeatMode) => {
      props = { ...props, repeatMode };
      const result = await castAlbumAt(3);
      await receiverStatus("c", "ps-1", "playing", 148);
      await receiverStatus("c", "ps-1", "idle", 0, "finished");

      expect(result.current.stopped).toBe(false);
      expect(result.current.view?.isPlaying).toBe(true);
    },
  );

  test("a stop from the TV's remote is a stop at once", async () => {
    const result = await castAlbumAt(1);
    await receiverStatus("b", "ps-1", "playing", 30);
    await receiverStatus("b", "ps-1", "idle", 0, "cancelled");

    expect(result.current.stopped).toBe(true);
  });

  /** An idle status as the iOS SDK reports it: the reason, and no media. */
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

  // Seen on an iPhone (2026-11-15): at each change of track the player showed
  // the finished one at 0:00 with Play for a second, as the iOS SDK drops the
  // media from an idle status. The idle report is about the track last reported.
  test.each(["finished", "interrupted"])(
    "still plays while the receiver moves on, its %s status without the media as on iOS",
    async (idleReason) => {
      const result = await castAlbumAt(1);
      await receiverStatus("b", "ps-1", "playing", 148);
      await idleWithoutMedia(idleReason);

      expect(result.current.stopped).toBe(false);
      expect(result.current.view?.currentTrack.Id).toBe("b");
      expect(result.current.view?.isPlaying).toBe(true);
      const before = mockCast.sent.length;
      await act(async () => {
        await result.current.next();
      });
      expect(mockCast.sent.slice(before)).toEqual([]);
    },
  );

  test("the last track finished, its status without the media as on iOS, ends the queue at once", async () => {
    const result = await castAlbumAt(3);
    await receiverStatus("c", "ps-1", "playing", 148);
    await idleWithoutMedia("finished");

    expect(result.current.stopped).toBe(true);
    expect(result.current.view?.currentTrack.Id).toBe("c");
    expect(result.current.view?.progress).toBe(0);
  });

  test("a stop from the TV's remote, its status without the media as on iOS, stops where it was", async () => {
    const result = await castAlbumAt(1);
    await receiverStatus("b", "ps-1", "playing", 30);
    await idleWithoutMedia("cancelled");

    expect(result.current.stopped).toBe(true);
    expect(result.current.view?.currentTrack.Id).toBe("b");
    expect(result.current.view?.progress).toBeCloseTo(30, 0);
  });
});

// The receiver appends what it is sent to the queue it plays then, so the
// tracks go to the queue that was there when they were sent, or nowhere.
test("an enqueue that lands after another cast began leaves that queue alone", async () => {
  const { result } = await mountRemote();
  await settle();
  const first = [track("x"), track("y")];

  await act(async () => {
    result.current.begin(first, 0);
  });
  await receiverStatus("x", "ps-1");
  const release = holdChannel();
  let enqueued: Promise<unknown> = Promise.resolve();
  await act(async () => {
    enqueued = result.current.enqueue("PlayLast", [track("n1")]);
  });
  await act(async () => {
    result.current.begin(ALBUM, 0);
  });
  await release();
  await act(async () => {
    await enqueued;
  });

  expect(result.current.view?.queue.map((item) => item.Id)).toEqual(
    ALBUM.map((item) => item.Id),
  );
});

// Every message carries the account's credentials, and the receiver signs in
// with the last ones it got.
test("a command still waiting on the channel when the account switched sends nothing", async () => {
  const { result, rerender } = await mountRemote();
  await settle();

  await act(async () => {
    result.current.begin(ALBUM, 0);
  });
  await receiverStatus("a", "ps-1");
  const release = holdChannel();
  let pending: Promise<unknown>[] = [];
  await act(async () => {
    pending = [
      result.current.enqueue("PlayLast", [track("n1")]),
      result.current.next(),
      result.current.setRepeat("all"),
    ];
  });
  await act(async () => {
    rerender({ ...props, userId: "other", ownerKey: "server:other" });
  });
  await release();
  await act(async () => {
    await Promise.all(pending);
  });

  expect(sentCommands()).toEqual([]);
});

test("a repeat change reports whether the receiver was told", async () => {
  const { result } = await mountRemote();
  await settle();

  await act(async () => {
    result.current.begin(ALBUM, 0);
  });
  let sent: boolean | undefined;
  await act(async () => {
    sent = await result.current.setRepeat("all");
  });
  expect(sent).toBe(false);

  await receiverStatus("a", "ps-1");
  await act(async () => {
    sent = await result.current.setRepeat("all");
  });
  expect(sent).toBe(true);
  expect(sentCommands()).toEqual(["SetRepeatMode"]);
});
