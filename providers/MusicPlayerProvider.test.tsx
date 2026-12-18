import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, render, screen, waitFor } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { Text } from "react-native";
import {
  MUSIC_CAST_PROGRESS_TICK_MS,
  MUSIC_CAST_START_FAILURE_WINDOW_MS,
  RECEIVER_MAX_QUEUE_ITEMS,
} from "@/constants/Cast";
import {
  NO_REMOTE_TARGET,
  type RemoteTarget,
} from "@/modules/mpv-player/src/cast/Cast.types";
import { userAtom } from "@/providers/JellyfinProvider";
import {
  claimAudioOwner,
  onAudioClaim,
  releaseAudioOwner,
} from "@/services/audioOwner";
import { resetTrackPlayerSetupForTests } from "@/services/trackPlayerSetup";
import {
  type CastDoubleState,
  createCastDoubleState,
  emitCastEvent,
  emitCastSessionEvent,
  emitRemoteTarget,
  nextCastDoubleState,
  setCastSession,
} from "@/test-utils/cast";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import { watchVideoStart } from "@/test-utils/videoStart";
import { JELLYFIN_CAST_NAMESPACE } from "@/utils/cast/jellyfinReceiver";
import { choosePlay, holdForTarget } from "@/utils/cast/playTarget";
import { watchSwitchBack } from "@/utils/cast/switchBack";
import { isExpectedError } from "@/utils/errors";
import { logAndCaptureError, writeInfoLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import {
  noteNativeQueueRanOut,
  pauseNative,
  playNative,
} from "@/utils/music/nativePlay";
import { editNativeQueue } from "@/utils/music/nativeQueue";
import { enterVideoSession } from "@/utils/videoSession";
import { MusicPlayerProvider, useMusicPlayer } from "./MusicPlayerProvider";

interface NativeTrack {
  id: string;
}

/**
 * The native queue, with the bounds react-native-track-player enforces on iOS
 * (RNTrackPlayer.swift): `skip` rejects past the last track, and `add` rejects
 * with the very same message when asked to insert past the end.
 */
const mockNative = {
  queue: [] as NativeTrack[],
  activeIndex: undefined as number | undefined,
  /** Whether the phone plays: what play and pause last left it at. */
  playing: false,
  /**
   * Where the player stands short of playing, still meaning to play if `playing`: a failed stream, one loading again,
   * the queue's end.
   */
  stoppedOn: undefined as "error" | "buffering" | "ended" | undefined,
  /** Runs inside a read of the playback state, before it answers. */
  beforeStateRead: undefined as (() => Promise<void>) | undefined,
  /** Runs between the native side answering playWhenReady and the caller seeing the answer. */
  afterIntentRead: undefined as (() => Promise<void>) | undefined,
  /** Where the native player stands, in seconds. */
  position: 0,
  /** How long the track it stands on is, in seconds. */
  duration: 0,
  /** Whether it played its queue out: at the very end, play() alone plays nothing there. */
  ended: false,
  /** Runs inside a pause, before it lands. */
  onPause: undefined as (() => Promise<void>) | undefined,
  /** Run inside an add or a play, before it lands. */
  onAdd: undefined as (() => Promise<void>) | undefined,
  onPlay: undefined as (() => Promise<void>) | undefined,
  onReset: undefined as (() => Promise<void>) | undefined,
  /** Runs inside a seek, before it lands. */
  onSeek: undefined as (() => Promise<void>) | undefined,
  /** Runs inside an updateOptions, before it lands. */
  onOptions: undefined as (() => Promise<void>) | undefined,
  outOfBounds: () => new Error("The track index is out of bounds"),
  /**
   * Runs between the native side answering a queue read and the caller seeing
   * the answer, which is when another caller's edit can slip in.
   */
  afterQueueRead: undefined as (() => Promise<void>) | undefined,
  beforeProgress: undefined as (() => Promise<void>) | undefined,
  /** Whether setupPlayer has succeeded: the native side rejects most calls before. */
  initialized: false,
  /** Every native call that sets up or changes the queue, in order. */
  calls: [] as string[],
  /** What setupPlayer rejects with, as RNTP's native side does (a code). */
  setupError: undefined as (Error & { code?: string }) | undefined,
  /** How long setupPlayer takes to answer, in milliseconds. */
  setupDelayMs: 0,
  repeatModes: [] as number[],
  /** The playback speed. Android's reset keeps it, so a book's speed outlives the book. */
  rate: 1,
  /** The lock screen buttons each updateOptions asked for, in order. */
  options: [] as unknown[][],
  notInitialized: () => new Error("The player is not initialized"),
  /** What the app listens to on the native player, by event name. */
  listeners: new Map<string, (event: unknown) => unknown>(),
};

// The package is installed from git with `main` pointing at a build output it
// does not ship, so only Metro (through the `react-native` field) resolves it.
jest.mock(
  "react-native-track-player",
  () => ({
    __esModule: true,
    Event: { PlaybackQueueEnded: "playback-queue-ended" },
    Capability: {
      Play: "play",
      Pause: "pause",
      Stop: "stop",
      SeekTo: "seek",
      SkipToNext: "next",
      SkipToPrevious: "previous",
      JumpForward: "jump-forward",
      JumpBackward: "jump-backward",
    },
    RepeatMode: { Off: 0, Track: 1, Queue: 2 },
    State: {
      Ended: "ended",
      Playing: "playing",
      Paused: "paused",
      Buffering: "buffering",
      Loading: "loading",
      Error: "error",
    },
    default: {
      addEventListener: (
        name: string,
        listener: (event: unknown) => unknown,
      ) => {
        mockNative.listeners.set(name, listener);
        return { remove: () => mockNative.listeners.delete(name) };
      },
      setupPlayer: async () => {
        mockNative.calls.push("setupPlayer");
        await (mockNative.setupDelayMs
          ? new Promise((resolve) =>
              setTimeout(resolve, mockNative.setupDelayMs),
            )
          : Promise.resolve());
        if (mockNative.initialized) {
          throw Object.assign(new Error("already initialized"), {
            code: "player_already_initialized",
          });
        }
        if (mockNative.setupError) throw mockNative.setupError;
        mockNative.initialized = true;
      },
      updateOptions: async (options: { capabilities?: unknown[] }) => {
        await mockNative.onOptions?.();
        mockNative.options.push(options.capabilities ?? []);
      },
      setRepeatMode: async (mode: number) => {
        mockNative.repeatModes.push(mode);
      },
      setVolume: async () => undefined,
      setRate: async (rate: number) => {
        mockNative.rate = rate;
      },
      play: async () => {
        if (!mockNative.initialized) throw mockNative.notInitialized();
        await mockNative.onPlay?.();
        if (mockNative.ended && mockNative.position >= mockNative.duration) {
          return;
        }
        mockNative.playing = true;
        mockNative.ended = false;
      },
      pause: async () => {
        await mockNative.onPause?.();
        mockNative.playing = false;
      },
      seekTo: async (position: number) => {
        await mockNative.onSeek?.();
        mockNative.position = position;
      },
      getPlaybackState: async () => {
        await mockNative.beforeStateRead?.();
        if (!mockNative.initialized) throw mockNative.notInitialized();
        return {
          state:
            mockNative.stoppedOn ??
            (mockNative.ended
              ? "ended"
              : mockNative.playing
                ? "playing"
                : "paused"),
        };
      },
      getPlayWhenReady: async () => {
        const answer = mockNative.playing;
        await mockNative.afterIntentRead?.();
        return answer;
      },
      getProgress: async () => {
        await mockNative.beforeProgress?.();
        return {
          position: mockNative.position,
          duration: mockNative.duration,
          buffered: 0,
        };
      },
      getQueue: async () => {
        const answer = [...mockNative.queue];
        await mockNative.afterQueueRead?.();
        return answer;
      },
      getActiveTrackIndex: async () => mockNative.activeIndex,
      getActiveTrack: async () =>
        mockNative.activeIndex === undefined
          ? undefined
          : mockNative.queue[mockNative.activeIndex],
      reset: async () => {
        mockNative.calls.push("reset");
        if (!mockNative.initialized) throw mockNative.notInitialized();
        await mockNative.onReset?.();
        // RNTP's reset stops what plays as it clears the queue, and a queue that ran out with it: the next one plays.
        mockNative.playing = false;
        mockNative.ended = false;
        mockNative.position = 0;
        mockNative.duration = 0;
        mockNative.queue = [];
        mockNative.activeIndex = undefined;
      },
      add: async (
        tracks: NativeTrack | NativeTrack[],
        insertBeforeIndex = -1,
      ) => {
        mockNative.calls.push("add");
        if (!mockNative.initialized) throw mockNative.notInitialized();
        await mockNative.onAdd?.();
        const added = Array.isArray(tracks) ? tracks : [tracks];
        const count = mockNative.queue.length;
        const index = insertBeforeIndex === -1 ? count : insertBeforeIndex;
        if (index < 0 || index > count) throw mockNative.outOfBounds();
        mockNative.queue.splice(index, 0, ...added);
        if (mockNative.activeIndex === undefined) {
          mockNative.activeIndex = 0;
        } else if (index <= mockNative.activeIndex) {
          mockNative.activeIndex += added.length;
        }
        return index;
      },
      remove: async (indexes: number | number[]) => {
        const sorted = (Array.isArray(indexes) ? indexes : [indexes]).sort(
          (a, b) => b - a,
        );
        for (const index of sorted) {
          if (index < 0 || index > mockNative.queue.length - 1) {
            throw mockNative.outOfBounds();
          }
          mockNative.queue.splice(index, 1);
          if (
            mockNative.activeIndex !== undefined &&
            index < mockNative.activeIndex
          ) {
            mockNative.activeIndex -= 1;
          }
        }
      },
      skip: async (index: number) => {
        if (index < 0 || index > mockNative.queue.length - 1) {
          throw mockNative.outOfBounds();
        }
        mockNative.activeIndex = index;
        // Another track, from its start.
        mockNative.position = 0;
        mockNative.ended = false;
      },
      skipToNext: async () => {
        if ((mockNative.activeIndex ?? -1) < mockNative.queue.length - 1) {
          mockNative.activeIndex = (mockNative.activeIndex ?? -1) + 1;
        }
      },
      skipToPrevious: async () => {
        if ((mockNative.activeIndex ?? 0) > 0) {
          mockNative.activeIndex = (mockNative.activeIndex ?? 0) - 1;
        }
      },
    },
  }),
  { virtual: true },
);

/** The socket's subscribers, by message type. */
const mockHandlers = new Map<string, (data: unknown) => void>();

/** Stream URL requests the spec keeps pending, by item id. */
const mockHeldStreams = new Map<string, Array<() => void>>();

/** How long a stream URL request takes, in milliseconds: the network. */
const mockStream = {
  delayMs: 0,
  /** Tracks the server gives no stream for. */
  missing: new Set<string>(),
};

jest.mock("@/utils/jellyfin/audio/getAudioStreamUrl", () => ({
  getAudioStreamUrl: async (_api: unknown, _userId: string, itemId: string) => {
    const held = mockHeldStreams.get(itemId);
    if (held) await new Promise<void>((release) => held.push(release));
    if (mockStream.delayMs) {
      await new Promise((resolve) => setTimeout(resolve, mockStream.delayMs));
    }
    if (mockStream.missing.has(itemId)) return null;
    return {
      url: `https://jellyfin.example.com/Audio/${itemId}/stream`,
      sessionId: `session-${itemId}`,
      mediaSource: null,
      isTranscoding: false,
    };
  },
}));
let mockCast: CastDoubleState = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));
jest.mock("@/utils/customHeaders", () => ({
  getJellyfinHeadersForUrl: () => undefined,
}));
jest.mock("@/utils/atoms/settings", () => ({
  settingsAtom: jest.requireActual("jotai").atom({}),
}));
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  const { makeApi: make } = jest.requireActual("@/test-utils/jellyfinApi");
  const mockApi = make();
  return {
    apiAtom: atom(mockApi),
    userAtom: atom({ Id: "user", ServerId: "server" }),
    mockApi,
  };
});
/** The phone's network as the provider reads it, changed by the tests that drop it. */
const mockNetwork = { isConnected: true, serverConnected: true };
jest.mock("@/providers/NetworkStatusProvider", () => ({
  useNetworkStatus: () => mockNetwork,
}));
/** The tracks downloaded on the phone, by item id, for the tests that play one. */
const mockLocalPaths = new Map<string, string>();
jest.mock("@/providers/AudioStorage", () => ({
  initAudioStorage: async () => undefined,
  setMaxCacheSizeMB: () => undefined,
  getLocalPath: (id: string) => mockLocalPaths.get(id) ?? null,
  isDownloading: () => false,
  downloadTrack: async () => undefined,
}));
jest.mock("@/providers/WebSocketProvider", () => ({
  useWebSocketContext: () => ({
    subscribe: (type: string, handler: (data: unknown) => void) => {
      mockHandlers.set(type, handler);
      return () => mockHandlers.delete(type);
    },
  }),
}));

const api: ReturnType<typeof makeApi> = jest.requireMock(
  "@/providers/JellyfinProvider",
).mockApi;

const START_URL = "https://jellyfin.example.com/Sessions/Playing";
const PROGRESS_URL = "https://jellyfin.example.com/Sessions/Playing/Progress";
const STOPPED_URL = "https://jellyfin.example.com/Sessions/Playing/Stopped";

const track = (id: string): BaseItemDto => ({
  Id: id,
  Name: id,
  ServerId: "server",
});
const ALBUM = ["t0", "t1", "t2", "t3", "t4"].map(track);
const TRACK = track("track-1");

/** Keeps the stream URL request of these tracks pending until released. */
const holdStreams = (...ids: string[]) => {
  for (const id of ids) mockHeldStreams.set(id, []);
};

/** Lets every pending stream URL request through, and the ones after it. */
const releaseStreams = async () => {
  const pending = [...mockHeldStreams.values()].flat();
  mockHeldStreams.clear();
  await act(async () => {
    for (const release of pending) release();
  });
  await settle();
};

/** Lets the pending stream URL request of one track through. */
const releaseStream = (id: string) => {
  const pending = mockHeldStreams.get(id) ?? [];
  mockHeldStreams.delete(id);
  for (const release of pending) release();
};

/** Lets the promise chains started by the last action run out. */
const settle = async () => {
  for (let i = 0; i < 20; i++) {
    await act(async () => {});
  }
};

type Player = ReturnType<typeof useMusicPlayer>;
let player: Player;

const Probe = () => {
  player = useMusicPlayer();
  return (
    <Text>{`${player.repeatMode} ${player.shuffleEnabled ? "shuffled" : "sorted"}`}</Text>
  );
};

/**
 * Runs a player action to its end. The context types them as returning
 * nothing, since screens fire them from a press handler without awaiting,
 * which is why a rejection in one surfaces as an unhandled rejection.
 */
const run = async (action: (player: Player) => unknown) => {
  await act(async () => {
    await action(player);
  });
  await settle();
};

const mount = async () => {
  await render(
    <MusicPlayerProvider>
      <Probe />
    </MusicPlayerProvider>,
  );
  await settle();
};

/** What a previous launch left behind: a queue, and the track it was on. */
const persistQueue = (queue: BaseItemDto[], queueIndex: number) => {
  storage.set("music_player_queue", JSON.stringify(queue));
  storage.set("music_player_queue_index", queueIndex.toString());
  storage.set("music_player_queue_owner", "server:user");
};

const nativeIds = () => mockNative.queue.map((t) => t.id);
const nativeActiveId = () =>
  mockNative.activeIndex === undefined
    ? undefined
    : mockNative.queue[mockNative.activeIndex]?.id;

const reports = (url: string) =>
  api.mock.history.post
    .filter((request) => request.url === url)
    .map((request) => JSON.parse(request.data));

/** A remote control's command, as the socket delivers it. */
const receive = (Name: string, Arguments: Record<string, string>) =>
  act(async () => mockHandlers.get("GeneralCommand")?.({ Name, Arguments }));

/** Lets a request that was on its way reach the server double. */
const settleRequests = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

/**
 * The native player running out of tracks: it pauses on the last one, says so
 * with this event alone (no track change follows), and its state turns paused.
 */
const queueEnds = async (position = 30) => {
  await act(async () => {
    mockNative.playing = false;
    mockNative.ended = true;
    mockNative.position = position;
    mockNative.duration = position;
    await mockNative.listeners.get("playback-queue-ended")?.({
      track: mockNative.activeIndex,
      position,
    });
  });
  await settle();
  await run((p) => p.setIsPlaying(false));
};

/** Mounts the player with one track playing and its start reported. */
const startPlaying = async () => {
  await mount();
  await act(async () => player.playQueue([TRACK]));
  await waitFor(() => expect(reports(START_URL)).toHaveLength(1));
};

beforeEach(() => {
  clearMmkv();
  // Each test starts with a native player that was never set up.
  resetTrackPlayerSetupForTests();
  mockLocalPaths.clear();
  mockHandlers.clear();
  mockHeldStreams.clear();
  mockNative.queue = [];
  mockNative.activeIndex = undefined;
  mockNative.playing = false;
  mockNative.stoppedOn = undefined;
  mockNative.beforeStateRead = undefined;
  mockNative.afterIntentRead = undefined;
  mockNative.position = 0;
  mockNative.duration = 0;
  mockNative.ended = false;
  mockNative.onPause = undefined;
  mockNative.onAdd = undefined;
  mockNative.onPlay = undefined;
  mockNative.onReset = undefined;
  mockNative.onSeek = undefined;
  mockNative.onOptions = undefined;
  mockNative.afterQueueRead = undefined;
  mockNative.beforeProgress = undefined;
  mockNetwork.isConnected = true;
  mockNetwork.serverConnected = true;
  mockNative.initialized = false;
  mockNative.calls = [];
  mockNative.setupError = undefined;
  mockNative.setupDelayMs = 0;
  mockStream.delayMs = 0;
  mockStream.missing.clear();
  mockNative.repeatModes = [];
  mockNative.rate = 1;
  mockNative.options = [];
  (logAndCaptureError as jest.Mock).mockClear();
  getDefaultStore().set(userAtom, { Id: "user", ServerId: "server" });
  api.mock.reset();
  api.mock.onPost().reply(204);
  // The session of the test before ends with it: a PlayNow it never answered would hold the casts of this one, every
  // test opening the same session id.
  emitCastSessionEvent(mockCast, "ended");
  // No Cast session unless a test opens one: the player plays on the phone.
  mockCast = nextCastDoubleState(mockCast);
  mockCast.castState = "notConnected";
  setCastSession(mockCast, null);
});

/** The PlayNow messages sent to the receiver, parsed. */
const playNows = () =>
  mockCast.sent
    .map(
      (entry) =>
        JSON.parse(entry.message) as {
          command: string;
          options: {
            items: { Id: string }[];
            startIndex?: number;
            startPositionTicks?: number;
          };
        },
    )
    .filter((message) => message.command === "PlayNow");

/** A Cast session that comes up, as the SDK reports it: the state and the session, whatever the target says. */
const castSessionUp = () =>
  act(async () => {
    mockCast.castState = "connected";
    setCastSession(mockCast, "session-1");
    emitCastEvent(mockCast, "onCastStateChanged", { state: "connected" });
  });

/** A Cast session that connects, as the module reports it: the target holds it. */
const connectCast = () =>
  act(async () => {
    emitRemoteTarget(mockCast, {
      ...NO_REMOTE_TARGET,
      state: "connected",
      target: LIVING_ROOM,
    });
    mockCast.castState = "connected";
    setCastSession(mockCast, "session-1");
    emitCastEvent(mockCast, "onCastStateChanged", { state: "connected" });
  });

/** The state read connected before the session has started, as on iOS, for the receiver picked in the sheet. */
const connectedBeforeSession = () =>
  act(async () => {
    emitRemoteTarget(mockCast, {
      ...NO_REMOTE_TARGET,
      state: "connecting",
      target: LIVING_ROOM,
    });
    mockCast.castState = "connected";
    emitCastEvent(mockCast, "onCastStateChanged", { state: "connected" });
  });

/** The session starting after that, which gives it its client. */
const sessionStarts = () =>
  act(async () => {
    setCastSession(mockCast, "session-ios");
    emitCastEvent(mockCast, "onSessionEvent", {
      event: "started",
      sessionId: "session-ios",
      error: null,
    });
  });

/** The receiver loading an item, which settles the cast. */
const receiverLoads = async (itemId: string) => {
  await act(async () => {
    emitCastEvent(mockCast, "onMediaStatusChanged", {
      status: {
        playerState: "buffering",
        currentItemId: 1,
        streamPosition: 0,
        playbackRate: 1,
        volume: 1,
        isMuted: false,
        mediaInfo: { customData: { itemId, playSessionId: "ps-cast" } },
        customData: null,
      } as never,
    });
  });
  await settle();
};

/** The Cast module double, whose transport calls the tests read. */
const castNative = () =>
  jest.requireMock("@/modules/mpv-player/src/cast/CastModule").CastNative as {
    play: jest.Mock;
    pause: jest.Mock;
    seek: jest.Mock;
    stop: jest.Mock;
    getMediaStatus: jest.Mock;
  };

/** The receiver's status for an item it plays, under one of its play sessions. */
const receiverStatus = async (
  itemId: string,
  playerState: string,
  streamPosition = 0,
  playSessionId = "ps-1",
  extra: Record<string, unknown> = {},
) => {
  const status = {
    playerState,
    currentItemId: 1,
    streamPosition,
    playbackRate: 1,
    volume: 1,
    isMuted: false,
    mediaInfo: { customData: { itemId, playSessionId, ...extra } },
    customData: null,
  } as never;
  await act(async () => {
    // The module answers a status read with the last status it reported.
    mockCast.mediaStatus = status;
    emitCastEvent(mockCast, "onMediaStatusChanged", { status });
  });
  await settle();
};

/**
 * The receiver going idle on an item, for a reason. Its own position then
 * reads 0, and the iOS SDK drops the media from such a status.
 */
const receiverIdle = async (
  itemId: string,
  idleReason: string,
  { playSessionId = "ps-1", withMedia = true } = {},
) => {
  const status = {
    playerState: "idle",
    idleReason,
    currentItemId: 1,
    streamPosition: 0,
    playbackRate: 1,
    volume: 1,
    isMuted: false,
    mediaInfo: withMedia ? { customData: { itemId, playSessionId } } : null,
    customData: null,
  } as never;
  await act(async () => {
    mockCast.mediaStatus = status;
    emitCastEvent(mockCast, "onMediaStatusChanged", { status });
  });
  await settle();
};

/** Where a PlayNow starts its first track, in seconds. */
const startSeconds = (index: number) =>
  (playNows()[index].options.startPositionTicks ?? 0) / 10_000_000;

/** What was sent to the receiver besides PlayNow, parsed. */
const receiverCommands = () =>
  mockCast.sent
    .map(
      (entry) =>
        JSON.parse(entry.message) as {
          command: string;
          options: Record<string, unknown>;
        },
    )
    .filter((message) => message.command !== "PlayNow");

/**
 * What a cast tells the receiver first once it plays the queue: the phone's
 * repeat mode, off unless the test saved another one.
 */
const repeatOnStart = (RepeatMode = "RepeatNone") =>
  expect.objectContaining({
    command: "SetRepeatMode",
    options: { RepeatMode },
  });

/** An album cast to a connected session, its second track playing there at 12 s. */
const castAlbum = async () => {
  mockCast.castState = "connected";
  setCastSession(mockCast, "session-1");
  await mount();
  await run((p) => p.playQueue(ALBUM, 1));
  await receiverStatus("t1", "playing", 12);
};

/** The session ending, as the module reports it: the target holds nothing any more. */
const disconnectCast = () =>
  act(async () => {
    mockCast.castState = "notConnected";
    setCastSession(mockCast, null);
    emitCastEvent(mockCast, "onCastStateChanged", { state: "notConnected" });
    emitRemoteTarget(mockCast, NO_REMOTE_TARGET);
  });

const LIVING_ROOM: RemoteTarget = {
  kind: "cast",
  id: "device-1",
  name: "Living room",
  capabilities: { volume: true },
};

/**
 * iOS suspends the session when the app goes to the background, as seen on an
 * iPhone: the state reads not connected, the target reconnects.
 */
const suspendCast = (sessionId = "session-1", target = LIVING_ROOM) =>
  act(async () => {
    setCastSession(mockCast, null);
    emitCastEvent(mockCast, "onSessionEvent", {
      event: "suspended",
      sessionId,
      error: null,
    });
    emitRemoteTarget(mockCast, {
      ...NO_REMOTE_TARGET,
      state: "connecting",
      target,
      reconnecting: true,
    });
    mockCast.castState = "notConnected";
    emitCastEvent(mockCast, "onCastStateChanged", { state: "notConnected" });
  });

/** The target reads the session connected, as the module reports it once it is. */
const targetConnected = () =>
  act(async () => {
    emitRemoteTarget(mockCast, {
      ...NO_REMOTE_TARGET,
      state: "connected",
      target: LIVING_ROOM,
    });
  });

/** The state reads not connected before the target says what became of the session. */
const castStateNotConnected = () =>
  act(async () => {
    mockCast.castState = "notConnected";
    emitCastEvent(mockCast, "onCastStateChanged", { state: "notConnected" });
  });

/**
 * A suspension in the order an iPhone reports it, each event rendered on its
 * own: the state reads not connected while the target still reads connected,
 * and only then does the target say it reconnects (139 ms later on the bench).
 */
const suspendCastStateFirst = async () => {
  await castStateNotConnected();
  await act(async () => {
    setCastSession(mockCast, null);
    emitCastEvent(mockCast, "onSessionEvent", {
      event: "suspended",
      sessionId: "session-1",
      error: null,
    });
    emitRemoteTarget(mockCast, {
      ...NO_REMOTE_TARGET,
      state: "connecting",
      target: LIVING_ROOM,
      reconnecting: true,
    });
  });
};

/** The SDK resumes the suspended session once the app is back. */
const resumeCast = (sessionId = "session-1", target = LIVING_ROOM) =>
  act(async () => {
    setCastSession(
      mockCast,
      sessionId,
      target === BEDROOM ? BEDROOM_DEVICE : undefined,
    );
    emitRemoteTarget(mockCast, {
      ...NO_REMOTE_TARGET,
      state: "connected",
      target,
    });
    emitCastEvent(mockCast, "onSessionEvent", {
      event: "resumed",
      sessionId,
      error: null,
    });
    mockCast.castState = "connected";
    emitCastEvent(mockCast, "onCastStateChanged", { state: "connected" });
  });

/** The suspended session never comes back: the SDK ends it. */
const endSuspendedCast = () =>
  act(async () => {
    emitRemoteTarget(mockCast, NO_REMOTE_TARGET);
    emitCastEvent(mockCast, "onSessionEvent", {
      event: "ended",
      sessionId: "session-1",
      error: "com.google.cast.GCKError 1: Network connection error",
    });
  });

const BEDROOM: RemoteTarget = {
  kind: "cast",
  id: "device-2",
  name: "Bedroom",
  capabilities: { volume: true },
};

const BEDROOM_DEVICE = {
  deviceId: "device-2",
  friendlyName: "Bedroom",
  modelName: "Google TV Streamer",
  videoOut: true,
};

/**
 * "Change" in the output sheet, in the order an Android phone reports it
 * (bench, 15/11): the session on the TV left ends (status 2155), the target
 * goes on to the next TV, whose session starts with no media.
 */
/** The first half of a Change: the session on the TV left ends, the target goes on to the next TV. */
const leaveForBedroom = async () => {
  await act(async () => {
    emitRemoteTarget(mockCast, {
      ...NO_REMOTE_TARGET,
      state: "ending",
      target: LIVING_ROOM,
    });
  });
  await act(async () => {
    mockCast.castState = "connecting";
    setCastSession(mockCast, null);
    emitCastEvent(mockCast, "onCastStateChanged", { state: "connecting" });
    emitCastEvent(mockCast, "onSessionEvent", {
      event: "ended",
      sessionId: "session-1",
      error: "Cast session status code 2155",
    });
    emitRemoteTarget(mockCast, {
      ...NO_REMOTE_TARGET,
      state: "connecting",
      target: BEDROOM,
    });
  });
  await settle();
};

const switchCast = async (whileConnecting?: () => Promise<void>) => {
  await leaveForBedroom();
  await whileConnecting?.();
  await act(async () => {
    mockCast.mediaStatus = null;
    setCastSession(mockCast, "session-2", BEDROOM_DEVICE);
    emitCastEvent(mockCast, "onSessionEvent", {
      event: "started",
      sessionId: "session-2",
      error: null,
    });
    emitRemoteTarget(mockCast, {
      ...NO_REMOTE_TARGET,
      state: "connected",
      target: BEDROOM,
    });
    mockCast.castState = "connected";
    emitCastEvent(mockCast, "onCastStateChanged", { state: "connected" });
  });
  await settle();
};

describe("MusicPlayerProvider and a Cast session", () => {
  test("plays a queue on the receiver while a session is connected, not on the phone", async () => {
    mockCast.castState = "connected";
    setCastSession(mockCast, "session-1");
    await mount();

    await run((p) => p.playQueue(ALBUM, 1));

    expect(playNows()).toHaveLength(1);
    expect(playNows()[0].options.items.map((item) => item.Id)).toEqual(
      ALBUM.map((item) => item.Id),
    );
    expect(playNows()[0].options.startIndex).toBe(1);
    expect(nativeIds()).toEqual([]);
    await receiverLoads("t1");
  });

  // The receiver gets at most RECEIVER_MAX_QUEUE_ITEMS tracks: the player shows
  // those, not tracks the receiver can never move on to.
  test.each([0, 150])(
    "shows the part of a long queue the receiver got, started at %i",
    async (startIndex) => {
      const queue = Array.from(
        { length: RECEIVER_MAX_QUEUE_ITEMS + 60 },
        (_, index) => track(`long-${index}`),
      );
      mockCast.castState = "connected";
      setCastSession(mockCast, "session-1");
      await mount();

      await run((p) => p.playQueue(queue, startIndex));
      const sent = playNows()[0].options.items.map((item) => item.Id);
      await receiverStatus(`long-${startIndex}`, "playing");

      expect(sent).toHaveLength(RECEIVER_MAX_QUEUE_ITEMS);
      expect(player.queue.map((item) => item.Id)).toEqual(sent);
      expect(player.currentTrack?.Id).toBe(`long-${startIndex}`);
      expect(player.queue[player.queueIndex]?.Id).toBe(`long-${startIndex}`);
    },
  );

  test("sends the queue the phone plays to the receiver when a session connects", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    expect(player.isPlaying).toBe(true);

    await connectCast();
    await settle();

    expect(playNows()).toHaveLength(1);
    expect(playNows()[0].options.items.map((item) => item.Id)).toEqual(
      ALBUM.map((item) => item.Id),
    );
    // The phone stops, and the player shows the receiver loading the queue.
    expect(mockNative.playing).toBe(false);
    expect(player.isPlaying).toBe(true);
    await receiverLoads("t0");
  });

  // Seen on an iPhone (bench, 03/12): a track played on the phone, then Cast from the album's page, and the TV started
  // it over. A Play on a paused queue and a Change carry the position: so does this move.
  test("a session that connects while the phone plays takes the track from where the phone is", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 1));
    await run((p) => p.setProgress(30));

    await connectCast();
    await settle();

    expect(playNows()[0].options.startIndex).toBe(1);
    expect(startSeconds(0)).toBeCloseTo(30, 0);
  });

  // Until the next progress tick, the position the phone held was the last track's: the TV would start the next one
  // near its end.
  test.each([
    [
      "moved on by itself",
      (p: Player) => {
        mockNative.activeIndex = 2;
        return p.syncFromTrackPlayer();
      },
    ],
    ["skipped to", (p: Player) => p.next()],
    ["jumped in the queue to", (p: Player) => p.jumpToIndex(2)],
  ])(
    "a session that connects as the phone %s the next track starts it from 0",
    async (_, change) => {
      await mount();
      await run((p) => p.playQueue(ALBUM, 1));
      await run((p) => p.setProgress(200));
      await run(change);

      await connectCast();
      await settle();

      expect(playNows()[0].options.startIndex).toBe(2);
      expect(startSeconds(0)).toBe(0);
    },
  );

  // Only paused, the phone's player stayed on the lock screen, the notification and the headset buttons, whose Play
  // started the phone alongside the TV, and its session went on reporting under the receiver's.
  test("lets go of the phone's player when the queue moves to the receiver", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    expect(nativeIds().length).toBeGreaterThan(0);

    await connectCast();
    await settle();
    await receiverLoads("t0");

    expect(nativeIds()).toEqual([]);
    expect(mockNative.calls).toContain("reset");
    // The phone's own Now Playing details go with it: the badges would describe its last track.
    expect(player.mediaSource).toBeNull();
    // A repeat change during the cast goes to the receiver only: the phone has no track to report.
    const before = reports(PROGRESS_URL).length;
    await run((p) => p.setRepeatMode("all"));
    await settle();
    expect(reports(PROGRESS_URL)).toHaveLength(before);
  });

  // A Play pressed on a film while the receiver connects is for the receiver: the phone's music stops for it rather
  // than move there and replace it.
  test("gives way to a Play waiting for the receiver when a session connects", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    expect(player.isPlaying).toBe(true);

    const release = holdForTarget();
    try {
      await connectCast();
      await settle();
    } finally {
      release();
    }

    expect(playNows()).toHaveLength(0);
    expect(mockNative.playing).toBe(false);
    expect(player.isPlaying).toBe(false);
  });

  // A queue restored at launch waits paused: the session may well be for a film.
  // Seen on an Android phone (bench, 15/11): Cancel while the TV launched its app. The SDK starts the session anyway and
  // the module ends it once it is up, out of the target's sight; the queue went to it, the phone stopped, and the cast
  // failed on the closed channel with "could not play this stream". The phone goes on (Gauvain, 15/11).
  test("a session that starts after its connection was cancelled leaves the phone playing", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 1));
    expect(player.isPlaying).toBe(true);

    await act(async () => {
      emitRemoteTarget(mockCast, {
        ...NO_REMOTE_TARGET,
        state: "connecting",
        target: LIVING_ROOM,
      });
    });
    // Cancel: the target lets the launch go at once.
    await act(async () => {
      emitRemoteTarget(mockCast, NO_REMOTE_TARGET);
    });
    // The launch comes up all the same, and is ended right after.
    await castSessionUp();
    await settle();
    await disconnectCast();
    await settle();

    expect(playNows()).toHaveLength(0);
    expect(player.isPlaying).toBe(true);
    expect(mockNative.playing).toBe(true);
    expect(player.currentTrack?.Id).toBe("t1");
  });

  test("leaves a paused queue on the phone when a session connects", async () => {
    persistQueue(ALBUM, 2);
    await mount();

    await connectCast();
    await settle();

    expect(playNows()).toEqual([]);
  });

  // Reported by the Android bench of #2551: a stream error, then a Chromecast picked in the output sheet. The phone
  // does not play the stream again for a Cast session (MusicPlaybackEngine), so the queue the error stopped while it
  // meant to play goes to the receiver as one that plays. A pause keeps it on the phone, as before.
  describe("a session that connects after a stream error", () => {
    let releasePress = () => {};
    afterEach(() => {
      releasePress();
      releasePress = () => {};
      claimAudioOwner("music");
      releaseAudioOwner("music");
    });

    /** The phone played a track (the album's second) to 30 s, then the stream failed: the polling reads it stopped. */
    const failStream = async ({
      paused = false,
      queue = ALBUM,
      index = 1,
    } = {}) => {
      await mount();
      await run((p) => p.playQueue(queue, index));
      await run((p) => p.setProgress(30));
      if (paused) await run((p) => p.pause());
      mockNative.stoppedOn = "error";
      await run((p) => p.setIsPlaying(false));
    };

    /**
     * A session connects, and `meanwhile` happens while the phone's player is read: during the state read, or once
     * the native side answered the last read, playWhenReady, before the caller sees it.
     */
    const connectWhileRead = async (
      meanwhile: () => unknown = () => {},
      at: "state" | "intent" = "state",
    ) => {
      let answer = () => {};
      const hold = () =>
        new Promise<void>((resolve) => {
          answer = resolve;
        });
      if (at === "state") mockNative.beforeStateRead = hold;
      else mockNative.afterIntentRead = hold;
      await connectCast();
      await settle();
      await meanwhile();
      await act(async () => answer());
      await settle();
    };

    test("moves the queue the error stopped while it meant to play, from where it stopped", async () => {
      await failStream();

      await connectWhileRead();

      expect(playNows()).toHaveLength(1);
      expect(playNows()[0].options.startIndex).toBe(1);
      expect(startSeconds(0)).toBeCloseTo(30, 0);
      // Taken by the receiver, the phone lets go of its failed player.
      await receiverLoads("t1");
      expect(nativeIds()).toEqual([]);
    });

    // Reported on #2551 by CodeRabbit: the queue went from the track's first place, and the receiver played on from there.
    // Seen on the Android bench of #2551 (8p): a stream error, a Chromecast picked, then Play on the mini player while
    // it connects. The Play loads the stream again on the phone, the network still down, and the session found it
    // loading: the queue stayed on the phone, which failed again, and the TV got nothing.
    test("moves the queue a Play loads again on the phone while the session connects, the phone silent", async () => {
      await failStream();
      await act(async () => {
        emitRemoteTarget(mockCast, {
          ...NO_REMOTE_TARGET,
          state: "connecting",
          target: LIVING_ROOM,
        });
      });
      await run((p) => p.togglePlayPause());
      mockNative.stoppedOn = "buffering";
      await run((p) => p.setIsPlaying(false));

      await connectWhileRead();

      expect(playNows()).toHaveLength(1);
      expect(playNows()[0].options.startIndex).toBe(1);
      expect(startSeconds(0)).toBeCloseTo(30, 0);
      expect(mockNative.playing).toBe(false);
    });

    test("moves a track that is twice in the queue from the place it failed at", async () => {
      await failStream({
        queue: [track("t0"), track("t1"), track("t0")],
        index: 2,
      });

      await connectWhileRead();

      expect(playNows()[0].options.startIndex).toBe(2);
    });

    // Reported on #2551 by CodeRabbit: the queue the error stopped went after the one picked, and replaced it.
    test("leaves the receiver to a queue picked while the player is read", async () => {
      await failStream();

      await connectWhileRead(() =>
        run((p) => p.playQueue([track("n0"), track("n1")], 0)),
      );

      expect(playNows().map((sent) => sent.options.items[0].Id)).toEqual([
        "n0",
      ]);
    });

    test.each([
      [
        "the user paused it",
        async () => {
          await mount();
          await run((p) => p.playQueue(ALBUM, 1));
          await run((p) => p.pause());
        },
        () => {},
      ],
      ["it failed while paused", () => failStream({ paused: true }), () => {}],
      // Reported on #2551 by CodeRabbit.
      [
        "the user pauses it while the player is read",
        () => failStream(),
        () => run((p) => p.pause()),
      ],
      [
        "it played to the end of the queue",
        async () => {
          await failStream();
          mockNative.stoppedOn = "ended";
        },
        () => {},
      ],
      [
        "a Play waits for the receiver while the player is read",
        () => failStream(),
        () => {
          releasePress = holdForTarget();
        },
      ],
      [
        "a book holds the player",
        async () => {
          persistQueue(ALBUM, 2);
          claimAudioOwner("audiobook");
          await mount();
          // The book's own stream failed while it played.
          mockNative.playing = true;
          mockNative.stoppedOn = "error";
        },
        () => {},
      ],
    ])(
      "leaves the queue on the phone when %s",
      async (_, arrange, meanwhile) => {
        await arrange();

        await connectWhileRead(meanwhile);

        expect(playNows()).toEqual([]);
        // Nor a cast tried and failed: it would say so to the user.
        expect(logAndCaptureError).not.toHaveBeenCalled();
      },
    );

    // Reported on #2551 by CodeRabbit: the hand-off still paused the phone for the session that had dropped, so a
    // stream that came back stayed silent.
    test.each(["state", "intent"] as const)(
      "leaves the phone meaning to play when the session drops during the %s read",
      async (at) => {
        await failStream();

        await connectWhileRead(() => disconnectCast(), at);

        expect(playNows()).toEqual([]);
        expect(logAndCaptureError).not.toHaveBeenCalled();
        expect(mockNative.playing).toBe(true);
      },
    );

    // Earlier, the reset of the switch leaves playWhenReady false: once the native side answered it, only the account
    // tells the read is stale.
    test("leaves the queue on the phone when the account changes as the player is read", async () => {
      await failStream();

      await connectWhileRead(
        () =>
          act(async () => {
            getDefaultStore().set(userAtom, {
              Id: "other",
              ServerId: "server",
            });
          }),
        "intent",
      );

      expect(playNows()).toEqual([]);
    });
  });

  // Seen on the iPhone simulator (15/11): the iOS SDK reports the state connected before the session has started, so
  // the connection had no client to send with; the phone went silent and the TV got nothing.
  test("sends the queue once the session starts when the state reads connected first, as on iOS", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 1));

    await connectedBeforeSession();
    await settle();
    // Nothing to send with yet: the phone keeps playing.
    expect(playNows()).toHaveLength(0);
    expect(mockNative.playing).toBe(true);

    await act(async () => {
      setCastSession(mockCast, "session-ios");
      emitCastEvent(mockCast, "onSessionEvent", {
        event: "started",
        sessionId: "session-ios",
        error: null,
      });
    });
    // The session read, then its client, then the move: one render more than a connection seen whole.
    await waitFor(() => expect(playNows()).toHaveLength(1));
    expect(playNows()[0].options.startIndex).toBe(1);
    await receiverLoads("t1");
  });

  // The same iOS window for a tap: the cast had no client to send with, the phone stopped, and the TV got nothing.
  test.each<[string, (p: Player) => unknown]>([
    ["a track", (p) => p.playTrack(ALBUM[1], ALBUM)],
    ["a queue", (p) => p.playQueue(ALBUM, 1)],
  ])(
    "%s tapped before the session starts reaches the receiver once it does, as on iOS",
    async (_, tap) => {
      await mount();
      await connectedBeforeSession();
      await settle();

      await run(tap);
      await act(async () => {
        setCastSession(mockCast, "session-ios");
        emitCastEvent(mockCast, "onSessionEvent", {
          event: "started",
          sessionId: "session-ios",
          error: null,
        });
      });

      await waitFor(() => expect(playNows()).toHaveLength(1));
      expect(playNows()[0].options.startIndex).toBe(1);
      await receiverLoads("t1");
    },
  );

  // The session can start while the tapped track still loads on the phone: the move waits for it to play.
  test("moves a tap to the receiver when the session starts before the phone plays it", async () => {
    await mount();
    await connectedBeforeSession();
    await settle();
    holdStreams("t1");
    await run((p) => p.playQueue(ALBUM, 1));
    expect(player.isLoading).toBe(true);

    await act(async () => {
      setCastSession(mockCast, "session-ios");
      emitCastEvent(mockCast, "onSessionEvent", {
        event: "started",
        sessionId: "session-ios",
        error: null,
      });
    });
    await settle();
    expect(playNows()).toHaveLength(0);

    await releaseStreams();
    await waitFor(() => expect(playNows()).toHaveLength(1));
    expect(playNows()[0].options.startIndex).toBe(1);
    expect(mockNative.playing).toBe(false);
    await receiverLoads("t1");
  });

  // A tap cast to the receiver replaces a track still loading on the phone: that one plays neither there nor on the TV.
  test("keeps a track cast once the session is ready over one still loading on the phone", async () => {
    await mount();
    await connectedBeforeSession();
    await settle();
    holdStreams("t1");
    await run((p) => p.playQueue(ALBUM, 1));
    await act(async () => {
      setCastSession(mockCast, "session-ios");
      emitCastEvent(mockCast, "onSessionEvent", {
        event: "started",
        sessionId: "session-ios",
        error: null,
      });
    });
    await settle();

    await run((p) => p.playQueue(ALBUM, 3));
    await receiverLoads("t3");
    // The receiver has the tap: the player shows no load of the phone's.
    expect(player.isLoading).toBe(false);
    expect(player.loadingTrackId).toBeNull();
    await releaseStreams();

    expect(playNows().map((message) => message.options.startIndex)).toEqual([
      3,
    ]);
    expect(mockNative.playing).toBe(false);
    expect(player.isLoading).toBe(false);
  });

  // The tap spends the move: the queue the phone still plays, its pause in flight, must not replace the tap on the TV.
  test("keeps a tap on the receiver over the queue the phone still plays", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    await connectedBeforeSession();
    holdStreams("t1");
    await run((p) => p.playQueue(ALBUM, 1));
    await sessionStarts();
    await settle();
    let releasePause = () => {};
    const paused = new Promise<void>((resolve) => {
      releasePause = resolve;
    });
    mockNative.onPause = () => paused;

    await run((p) => p.playQueue(ALBUM, 3));
    await releaseStreams();
    await act(async () => releasePause());
    await settle();

    expect(playNows().map((message) => message.options.startIndex)).toEqual([
      3,
    ]);
    await receiverLoads("t3");
  });

  // A tap while the phone's own start is in its last native calls: the phone stays silent beside the TV.
  test.each([
    ["add", "onAdd"],
    ["play", "onPlay"],
  ] as const)(
    "keeps the phone silent when a tap reaches the receiver during its native %s",
    async (_, hook) => {
      await mount();
      await connectedBeforeSession();
      await settle();
      let release = () => {};
      mockNative[hook] = () =>
        new Promise<void>((resolve) => {
          release = resolve;
        });
      await run((p) => p.playQueue(ALBUM, 1));
      await sessionStarts();
      await settle();

      await run((p) => p.playQueue(ALBUM, 3));
      mockNative[hook] = undefined;
      await act(async () => release());
      await settle();

      expect(mockNative.playing).toBe(false);
      expect(playNows().map((message) => message.options.startIndex)).toEqual([
        3,
      ]);
      await receiverLoads("t3");
    },
  );

  // With no start of its own in flight, the phone keeps loading its paused queue: it is what plays if the TV turns the tap down.
  // A jump to a track not loaded yet shows the same spinner as a start, and is not one.
  test.each<[string, () => Promise<void>]>([
    ["paused", async () => {}],
    [
      "jumping to a track it has not loaded yet",
      async () => {
        holdStreams("t4");
        await act(async () => {
          void player.jumpToIndex(4);
        });
        await settle();
        expect(player.isLoading).toBe(true);
      },
    ],
  ])(
    "leaves the phone its whole queue when a tap goes to the receiver, %s",
    async (_, beforeTap) => {
      await mount();
      holdStreams("t2");
      await run((p) => p.playQueue(ALBUM, 0));
      await run((p) => p.pause());
      await connectCast();
      await settle();
      await beforeTap();

      await run((p) => p.playQueue(ALBUM, 3));
      await releaseStreams();

      expect(nativeIds()).toEqual(ALBUM.map((item) => item.Id));
      await receiverLoads("t3");
    },
  );

  // The receiver is the player while it has the queue: the mini player and
  // Now Playing show what it plays, not what the phone last played.
  test("shows the track the receiver plays, and where it is", async () => {
    await castAlbum();

    expect(player.queue.map((item) => item.Id)).toEqual(
      ALBUM.map((item) => item.Id),
    );
    expect(player.currentTrack?.Id).toBe("t1");
    expect(player.queueIndex).toBe(1);
    expect(player.isPlaying).toBe(true);
    expect(player.progress).toBeCloseTo(12, 0);

    await receiverStatus("t2", "playing", 3);
    expect(player.currentTrack?.Id).toBe("t2");
    expect(player.queueIndex).toBe(2);
  });

  // The receiver reports its position when its state changes: in between,
  // the mini player's bar keeps moving, and stands still while paused.
  test("the position counts on between the receiver's reports while it plays", async () => {
    await castAlbum();
    const tick = () =>
      act(
        () =>
          new Promise((resolve) =>
            setTimeout(resolve, MUSIC_CAST_PROGRESS_TICK_MS + 100),
          ),
      );

    await tick();
    expect(player.progress).toBeGreaterThan(12.5);
    expect(player.progress).toBeLessThan(14);

    await receiverStatus("t1", "paused", 20);
    await tick();
    expect(player.progress).toBe(20);
  });

  test("play and pause drive the receiver, and the phone stays silent", async () => {
    await castAlbum();
    castNative().pause.mockClear();
    castNative().play.mockClear();

    await run((p) => p.togglePlayPause());
    expect(castNative().pause).toHaveBeenCalledWith("session-1");
    await receiverStatus("t1", "paused", 14);
    expect(player.isPlaying).toBe(false);

    await run((p) => p.togglePlayPause());
    expect(castNative().play).toHaveBeenCalledWith("session-1");
    expect(nativeIds()).toEqual([]);
  });

  test("next and previous move the receiver through its queue", async () => {
    await castAlbum();

    await run((p) => p.next());
    await receiverStatus("t2", "playing", 1);
    await run((p) => p.previous());

    expect(receiverCommands().map((message) => message.command)).toEqual([
      "SetRepeatMode",
      "NextTrack",
      "PreviousTrack",
    ]);
    expect(nativeIds()).toEqual([]);
  });

  // As on the phone: past three seconds Previous goes back to the start of the track. The receiver never goes back to
  // the start of the item it plays, its PreviousTrack goes to the track before, or nowhere from the first.
  test("previous past three seconds takes the receiver back to the start of the track", async () => {
    await castAlbum();
    castNative().seek.mockClear();

    await run((p) => p.previous());

    expect(castNative().seek).toHaveBeenCalledWith(0, "session-1");
    expect(receiverCommands().map((message) => message.command)).not.toContain(
      "PreviousTrack",
    );
  });

  test("a seek moves the receiver", async () => {
    await castAlbum();
    castNative().seek.mockClear();

    await run((p) => p.seek(42));

    expect(castNative().seek).toHaveBeenCalledWith(42, "session-1");
  });

  // A stream the receiver cannot seek in, transcoded music, is reloaded from
  // the new position, which only the receiver's own Seek does.
  test("a seek in a stream the receiver cannot seek in goes through the receiver", async () => {
    await castAlbum();
    await receiverStatus("t1", "playing", 12, "ps-1", { canClientSeek: false });
    castNative().seek.mockClear();

    await run((p) => p.seek(42));

    expect(castNative().seek).not.toHaveBeenCalled();
    expect(receiverCommands()).toEqual([
      repeatOnStart(),
      expect.objectContaining({ command: "Seek", options: { position: 42 } }),
    ]);
  });

  test("a track picked in the queue starts there on the receiver", async () => {
    await castAlbum();
    // The album's Play opens the receiver's controls.
    expect(mockCast.dialogs).toEqual(["expandedControls"]);

    await run((p) => p.jumpToIndex(3));
    await receiverStatus("t3", "buffering", 0, "ps-2");

    expect(playNows()).toHaveLength(2);
    expect(playNows()[1].options.startIndex).toBe(3);
    expect(player.currentTrack?.Id).toBe("t3");
    expect(nativeIds()).toEqual([]);
    // Picked in Now Playing, the player that drives the receiver already.
    expect(mockCast.dialogs).toEqual(["expandedControls"]);
  });

  // As on Spotify: the queue comes back to the phone, paused where the TV was.
  test("a session that ends hands the receiver's queue back to the phone, paused", async () => {
    await castAlbum();
    await receiverStatus("t2", "playing", 30);

    await disconnectCast();
    await settle();

    expect(player.queue.map((item) => item.Id)).toEqual(
      ALBUM.map((item) => item.Id),
    );
    expect(player.currentTrack?.Id).toBe("t2");
    expect(player.queueIndex).toBe(2);
    expect(player.isPlaying).toBe(false);
    expect(player.progress).toBeCloseTo(30, 0);
    expect(nativeIds()).toEqual([]);
  });

  // Seen on an iPhone: an album cast before the phone ever played music has no
  // native player, and a reset before setup rejects into Sentry.
  test("handing back a queue the phone never played resets nothing and logs nothing", async () => {
    await castAlbum();
    await receiverStatus("t2", "playing", 30);

    await disconnectCast();
    await settle();

    expect(mockNative.calls).not.toContain("reset");
    expect(logAndCaptureError).not.toHaveBeenCalled();
    expect(player.currentTrack?.Id).toBe("t2");
  });

  // The phone played before the cast: its native queue goes, so next and
  // previous do not walk it once the queue is back.
  test("handing back a queue drops the native queue the phone played before", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    await connectCast();
    await settle();
    await receiverLoads("t0");
    mockNative.calls = [];

    await disconnectCast();
    await settle();

    expect(mockNative.calls).toEqual(["reset"]);
    expect(nativeIds()).toEqual([]);
    expect(logAndCaptureError).not.toHaveBeenCalled();
  });

  // The reattach of a restored queue ends with a live service: the reset of a
  // hand-back made meanwhile waits for it.
  test("handing back a queue while the reattach is in flight resets the player once it is up", async () => {
    mockNative.setupDelayMs = 300;
    persistQueue(ALBUM, 2);
    await castAlbum();
    await disconnectCast();
    await settle();
    expect(mockNative.calls).toEqual(["setupPlayer"]);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });

    // Reset behind the setup, never before it: the move to the receiver and the hand-back each let go of the queue.
    expect(mockNative.calls[0]).toBe("setupPlayer");
    expect(mockNative.calls.slice(1)).toContain("reset");
    expect(new Set(mockNative.calls.slice(1))).toEqual(new Set(["reset"]));
    expect(logAndCaptureError).not.toHaveBeenCalled();
  });

  // Seen on an iPhone: the app went to the background, the TV played on, and
  // the phone came back with the queue paused where the suspension found it.
  // A play there then played on both.
  test("a session suspended in the background keeps the receiver's queue, and follows it again once resumed", async () => {
    await castAlbum();

    await suspendCast();
    await settle();
    expect(player.currentTrack?.Id).toBe("t1");

    await resumeCast();
    await receiverStatus("t2", "playing", 40);

    expect(player.currentTrack?.Id).toBe("t2");
    expect(player.isPlaying).toBe(true);
    castNative().pause.mockClear();
    await run((p) => p.togglePlayPause());
    expect(castNative().pause).toHaveBeenCalledWith("session-1");
    expect(nativeIds()).toEqual([]);
  });

  test("a suspended session that never comes back hands the queue back", async () => {
    await castAlbum();
    await suspendCast();
    await settle();

    await endSuspendedCast();
    await settle();

    expect(player.currentTrack?.Id).toBe("t1");
    expect(player.isPlaying).toBe(false);
    expect(player.progress).toBeCloseTo(12, 0);
    expect(nativeIds()).toEqual([]);
  });

  // Seen on an iPhone: the state read not connected one render before the
  // target said it reconnects, and that render handed the queue back. The TV
  // played the next track while the phone stayed on the first, paused.
  test("a suspension whose state comes before the target's keeps the receiver's queue", async () => {
    await castAlbum();
    await targetConnected();

    await suspendCastStateFirst();
    await settle();
    // The receiver still holds the queue: the phone cannot edit it.
    expect(player.canEditQueue).toBe(false);

    await resumeCast();
    await receiverStatus("t2", "playing", 40);

    expect(player.currentTrack?.Id).toBe("t2");
    expect(player.isPlaying).toBe(true);
    expect(nativeIds()).toEqual([]);
  });

  test("a session that ends with its state read first still hands the queue back", async () => {
    await castAlbum();
    await targetConnected();

    await castStateNotConnected();
    await act(async () => {
      setCastSession(mockCast, null);
      emitRemoteTarget(mockCast, NO_REMOTE_TARGET);
      emitCastEvent(mockCast, "onSessionEvent", {
        event: "ended",
        sessionId: "session-1",
        error: null,
      });
    });
    await settle();

    expect(player.canEditQueue).toBe(true);
    expect(player.currentTrack?.Id).toBe("t1");
    expect(player.isPlaying).toBe(false);
    expect(player.progress).toBeCloseTo(12, 0);
  });

  test("an AirPlay target taking over from the Cast session hands the queue back", async () => {
    await castAlbum();
    await targetConnected();

    await castStateNotConnected();
    await act(async () => {
      setCastSession(mockCast, null);
      emitRemoteTarget(mockCast, {
        ...NO_REMOTE_TARGET,
        state: "connected",
        target: { ...LIVING_ROOM, kind: "airplay", id: "airplay-1" },
      });
    });
    await settle();

    expect(player.canEditQueue).toBe(true);
    expect(player.currentTrack?.Id).toBe("t1");
    expect(player.isPlaying).toBe(false);
  });

  // As on Spotify: connected to a TV, play sends the paused queue there, from
  // the track and the place it paused on, and the phone stays silent.
  // Seen on an Android phone (bench, 15/11): "Change" to the Streamer in the middle of a track left it on the app's
  // screen with nothing to play, and the phone paused where the Chromecast was.
  test("a switch to another receiver moves the queue it played there, from where it was", async () => {
    await castAlbum();
    await targetConnected();
    await receiverStatus("t2", "playing", 30);

    await switchCast();

    expect(playNows()).toHaveLength(2);
    expect(playNows()[1].options.items.map((item) => item.Id)).toEqual(
      ALBUM.map((item) => item.Id),
    );
    expect(playNows()[1].options.startIndex).toBe(2);
    expect(startSeconds(1)).toBeCloseTo(30, 0);
    expect(mockNative.playing).toBe(false);
    expect(nativeIds()).toEqual([]);
    await receiverLoads("t2");
    expect(player.currentTrack?.Id).toBe("t2");
  });

  // The Streamer unplugged as it was tapped (03/12): the queue had stopped on the TV left and played nowhere. The
  // app goes back to the TV left, and the queue with it, from where it was.
  test("a switch the next receiver fails takes the queue back to the TV left, from where it was", async () => {
    const stopSwitchBack = watchSwitchBack({ tell: () => {} });
    try {
      await castAlbum();
      await targetConnected();
      await receiverStatus("t2", "playing", 30);

      await leaveForBedroom();
      await act(async () => {
        mockCast.castState = "notConnected";
        emitCastEvent(mockCast, "onCastStateChanged", {
          state: "notConnected",
        });
        emitRemoteTarget(mockCast, {
          ...NO_REMOTE_TARGET,
          error: "The receiver never answered the connection",
          failedTarget: BEDROOM,
        });
      });
      await settle();
      expect(mockCast.connectRequests).toEqual([LIVING_ROOM.id]);
      await act(async () => {
        setCastSession(mockCast, "session-3");
        emitCastEvent(mockCast, "onSessionEvent", {
          event: "started",
          sessionId: "session-3",
          error: null,
        });
        emitRemoteTarget(mockCast, {
          ...NO_REMOTE_TARGET,
          state: "connected",
          target: LIVING_ROOM,
        });
        mockCast.castState = "connected";
        emitCastEvent(mockCast, "onCastStateChanged", { state: "connected" });
      });
      await settle();
    } finally {
      stopSwitchBack();
    }

    expect(playNows()).toHaveLength(2);
    expect(playNows()[1].options.startIndex).toBe(2);
    expect(startSeconds(1)).toBeCloseTo(30, 0);
    expect(mockNative.playing).toBe(false);
  });

  // The next TV's app closed: the connection to it is lost and its session ends.
  const loseBedroom = async () => {
    await act(async () => {
      mockCast.castState = "notConnected";
      setCastSession(mockCast, null);
      emitCastEvent(mockCast, "onCastStateChanged", {
        state: "notConnected",
      });
      emitRemoteTarget(mockCast, {
        ...NO_REMOTE_TARGET,
        error: "The connection to this device was lost",
        failedTarget: BEDROOM,
      });
      emitCastEvent(mockCast, "onSessionEvent", {
        event: "ended",
        sessionId: "session-2",
        error: "Cast controller status code 2055",
      });
    });
    await settle();
  };

  // T4a (bench 7, 03/12): the Change took, then the next TV's app closed before the queue played there. The app goes
  // back to the TV left, and the queue sent to the next TV goes with it, from where it was.
  test.each([
    ["before it reported", async () => {}],
    // Its loading view then comes back to the phone as the session ends, after the way back started.
    [
      "once it reported buffering",
      () => receiverStatus("t2", "buffering", 30, "ps-2"),
    ],
    // A next TV already playing another phone's track has not taken the queue until it plays the track carried.
    [
      "while it plays another phone's track",
      () => receiverStatus("other-track", "playing", 12, "ps-other"),
    ],
  ])(
    "a next receiver lost while it loads, %s, takes the queue back to the TV left, from where it was",
    async (_name, meanwhile) => {
      const stopSwitchBack = watchSwitchBack({ tell: () => {} });
      try {
        await castAlbum();
        await targetConnected();
        await receiverStatus("t2", "playing", 30);

        await switchCast();
        expect(playNows()).toHaveLength(2);
        await meanwhile();
        await loseBedroom();
        expect(mockCast.connectRequests).toEqual([LIVING_ROOM.id]);
        await act(async () => {
          setCastSession(mockCast, "session-3");
          emitCastEvent(mockCast, "onSessionEvent", {
            event: "started",
            sessionId: "session-3",
            error: null,
          });
          emitRemoteTarget(mockCast, {
            ...NO_REMOTE_TARGET,
            state: "connected",
            target: LIVING_ROOM,
          });
          mockCast.castState = "connected";
          emitCastEvent(mockCast, "onCastStateChanged", { state: "connected" });
        });
        await settle();
      } finally {
        stopSwitchBack();
      }

      expect(playNows()).toHaveLength(3);
      expect(playNows()[2].options.startIndex).toBe(2);
      expect(startSeconds(2)).toBeCloseTo(30, 0);
      expect(mockNative.playing).toBe(false);
    },
  );

  // A Play chosen on the next TV (a film) wins over the queue the Change took there: that TV lost while it loads is a
  // TV lost, as for a film, not a Change that failed (review of #2580).
  test("a next receiver lost while it loads, once a Play was chosen there, takes nothing back to the TV left", async () => {
    const stopSwitchBack = watchSwitchBack({ tell: () => {} });
    try {
      await castAlbum();
      await targetConnected();
      await receiverStatus("t2", "playing", 30);
      await switchCast();
      expect(playNows()).toHaveLength(2);

      choosePlay();
      await loseBedroom();
    } finally {
      stopSwitchBack();
    }

    expect(mockCast.connectRequests).toEqual([]);
    expect(playNows()).toHaveLength(2);
  });

  // Played there, the queue sent to the next TV is that TV's: a later Change from it that fails goes back to it
  // without the queue of the TV before, which would start over what it paused.
  test("a next receiver that played gets nothing sent again when a Change from it fails", async () => {
    const KITCHEN: RemoteTarget = {
      ...BEDROOM,
      id: "device-3",
      name: "Kitchen",
    };
    const stopSwitchBack = watchSwitchBack({ tell: () => {} });
    try {
      await castAlbum();
      await targetConnected();
      await receiverStatus("t2", "playing", 30);
      await switchCast();
      expect(playNows()).toHaveLength(2);
      await receiverStatus("t2", "playing", 31, "ps-2");
      await receiverStatus("t2", "paused", 35, "ps-2");

      await act(async () => {
        mockCast.castState = "connecting";
        setCastSession(mockCast, null);
        emitCastEvent(mockCast, "onCastStateChanged", { state: "connecting" });
        emitCastEvent(mockCast, "onSessionEvent", {
          event: "ended",
          sessionId: "session-2",
          error: "Cast session status code 2155",
        });
        emitRemoteTarget(mockCast, {
          ...NO_REMOTE_TARGET,
          state: "connecting",
          target: KITCHEN,
        });
      });
      await act(async () => {
        mockCast.castState = "notConnected";
        emitCastEvent(mockCast, "onCastStateChanged", {
          state: "notConnected",
        });
        emitRemoteTarget(mockCast, {
          ...NO_REMOTE_TARGET,
          error: "The receiver never answered the connection",
          failedTarget: KITCHEN,
        });
      });
      await settle();
      expect(mockCast.connectRequests).toEqual([BEDROOM.id]);
      await act(async () => {
        setCastSession(mockCast, "session-3", BEDROOM_DEVICE);
        emitCastEvent(mockCast, "onSessionEvent", {
          event: "started",
          sessionId: "session-3",
          error: null,
        });
        emitRemoteTarget(mockCast, {
          ...NO_REMOTE_TARGET,
          state: "connected",
          target: BEDROOM,
        });
        mockCast.castState = "connected";
        emitCastEvent(mockCast, "onCastStateChanged", { state: "connected" });
      });
      await settle();
    } finally {
      stopSwitchBack();
    }

    expect(playNows()).toHaveLength(2);
  });

  // A tap on the next TV is the pick that counts: the queue the switch carried must not come back over it when
  // the session is suspended and resumed later.
  test("a tap on the next receiver drops the queue a switch carried there", async () => {
    await castAlbum();
    await targetConnected();
    await receiverStatus("t2", "playing", 30);

    // A track tapped while the next TV connects still loads on the phone when it is ready: the move waits.
    await switchCast(async () => {
      holdStreams("t1");
      await run((p) => p.playQueue(ALBUM, 1));
    });
    await run((p) => p.playQueue(ALBUM, 3));
    await receiverLoads("t3");
    await releaseStreams();
    const sentBefore = playNows().length;

    await suspendCast("session-2", BEDROOM);
    await settle();
    await resumeCast("session-2", BEDROOM);
    await settle();

    expect(playNows().slice(sentBefore)).toEqual([]);
    expect(playNows()[sentBefore - 1].options.startIndex).toBe(3);
  });

  test("a switch while the receiver is paused leaves the queue on the phone, paused", async () => {
    await castAlbum();
    await targetConnected();
    await receiverStatus("t2", "paused", 30);

    await switchCast();

    expect(playNows()).toHaveLength(1);
    expect(player.currentTrack?.Id).toBe("t2");
    expect(player.isPlaying).toBe(false);
    expect(player.progress).toBeCloseTo(30, 0);
  });

  // A Play pressed on a film while switching receivers leaves the carried
  // queue uncast and must not call TrackPlayer.pause() when nothing plays on
  // the phone (TrackPlayer may be uninitialized and pause would reject).
  describe("holding for another Play on a carried queue", () => {
    let pauseSpy: jest.SpyInstance | undefined;

    afterEach(() => {
      pauseSpy?.mockRestore();
      pauseSpy = undefined;
    });

    test("does not call TrackPlayer.pause or cast when holding for a target on a carried queue", async () => {
      await castAlbum();
      await targetConnected();
      await receiverStatus("t2", "playing", 30);

      const tp = jest.requireMock("react-native-track-player").default;
      pauseSpy = jest
        .spyOn(tp, "pause")
        .mockRejectedValue(mockNative.notInitialized());

      let release: (() => void) | undefined;
      try {
        await switchCast(async () => {
          release = holdForTarget();
        });

        expect(pauseSpy).not.toHaveBeenCalled();
        expect(playNows()).toHaveLength(1);
      } finally {
        release?.();
      }
    });
  });

  test("a session that ended with no receiver asked for sends nothing to the next one connected", async () => {
    await castAlbum();
    await targetConnected();
    await receiverStatus("t2", "playing", 30);

    await act(async () => {
      emitRemoteTarget(mockCast, {
        ...NO_REMOTE_TARGET,
        state: "ending",
        target: LIVING_ROOM,
      });
    });
    await disconnectCast();
    await act(async () => {
      emitRemoteTarget(mockCast, NO_REMOTE_TARGET);
    });
    await settle();
    await connectCast();
    await settle();

    expect(playNows()).toHaveLength(1);
    expect(player.isPlaying).toBe(false);
  });

  test("play on a paused queue while a session is connected sends it to the receiver from where it paused", async () => {
    await castAlbum();
    await receiverStatus("t2", "playing", 30);
    await disconnectCast();
    await settle();
    await connectCast();
    await settle();

    await run((p) => p.togglePlayPause());

    const sent = playNows();
    expect(sent).toHaveLength(2);
    expect(sent[1].options.items.map((item) => item.Id)).toEqual(
      ALBUM.map((item) => item.Id),
    );
    expect(sent[1].options.startIndex).toBe(2);
    // The position counts on from the receiver's last report until the hand-back.
    expect(startSeconds(1)).toBeCloseTo(30, 1);
    expect(nativeIds()).toEqual([]);
    expect(mockNative.playing).toBe(false);
    await receiverLoads("t2");
  });

  // A queue that holds a track twice, paused on its second time: the receiver got the queue from the first one,
  // and played again what came between.
  test("play on a paused queue with a track twice sends it from the time it paused on", async () => {
    persistQueue([track("t0"), track("t1"), track("t0")], 2);
    await mount();
    await connectCast();
    await settle();

    await run((p) => p.togglePlayPause());

    const sent = playNows();
    expect(sent).toHaveLength(1);
    expect(sent[0].options.startIndex).toBe(2);
  });

  // The iOS window again, for Play: the cast had no client to send with, and the paused queue played nowhere.
  // The session can also get its client while the phone still fetches the track: the move waits for it to play.
  test.each([
    ["once the phone plays it", false],
    ["while the phone still fetches the track", true],
  ])(
    "play on a paused queue before the session starts reaches the receiver when the session starts %s, as on iOS",
    async (_, fetching) => {
      persistQueue(ALBUM, 2);
      await mount();
      await connectedBeforeSession();
      await settle();

      if (fetching) holdStreams("t2");
      await act(async () => {
        void player.togglePlayPause();
      });
      await settle();
      expect(playNows()).toHaveLength(0);
      expect(mockNative.playing).toBe(!fetching);

      await act(async () => {
        setCastSession(mockCast, "session-ios");
        emitCastEvent(mockCast, "onSessionEvent", {
          event: "started",
          sessionId: "session-ios",
          error: null,
        });
      });
      await settle();
      if (fetching) await releaseStreams();

      await waitFor(() => expect(playNows()).toHaveLength(1));
      expect(playNows()[0].options.startIndex).toBe(2);
      expect(mockNative.playing).toBe(false);
      await receiverLoads("t2");
    },
  );

  // Play on the paused queue while a track tapped in that window still loads on the phone: the TV got the paused
  // queue, then the load played on the phone and the move sent it to the TV too.
  test("play while a tapped track still loads on the phone sends the paused queue to the receiver alone, as on iOS", async () => {
    persistQueue(ALBUM, 2);
    await mount();
    await connectedBeforeSession();
    await settle();
    holdStreams("t1");
    await run((p) => p.playQueue(ALBUM, 1));
    await act(async () => {
      setCastSession(mockCast, "session-ios");
      emitCastEvent(mockCast, "onSessionEvent", {
        event: "started",
        sessionId: "session-ios",
        error: null,
      });
    });
    await settle();

    await run((p) => p.togglePlayPause());
    await receiverLoads("t2");
    await releaseStreams();

    expect(playNows().map((message) => message.options.startIndex)).toEqual([
      2,
    ]);
    expect(mockNative.playing).toBe(false);
    expect(player.isLoading).toBe(false);
  });

  // Play pressed again while the first Play still resumes on the phone: that resume landed and played next to the TV,
  // then the move sent the queue a second time, from the start of the track.
  test.each([
    ["fetches the stream", "stream"],
    ["adds the track", "add"],
    ["starts the phone", "play"],
    ["plays a queue already loaded", "live"],
  ] as const)(
    "play pressed again while the phone still resumes, as it %s, sends the queue once and leaves the phone silent, as on iOS",
    async (_, step) => {
      if (step !== "live") persistQueue(ALBUM, 2);
      await mount();
      if (step === "live") {
        await run((p) => p.playQueue(ALBUM, 2));
        await run((p) => p.pause());
      }
      await connectedBeforeSession();
      await settle();
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      if (step === "stream") holdStreams("t2");
      if (step === "add") mockNative.onAdd = () => held;
      if (step === "play" || step === "live") mockNative.onPlay = () => held;
      await act(async () => {
        void player.togglePlayPause();
      });
      await settle();
      mockNative.onAdd = undefined;
      await sessionStarts();
      await settle();

      await run((p) => p.togglePlayPause());
      await receiverLoads("t2");
      let phonePlays = 0;
      mockNative.onPlay = async () => {
        phonePlays += 1;
      };
      await act(async () => release());
      await releaseStreams();

      expect({
        sends: playNows().map((message) => message.options.startIndex),
        phonePlays,
      }).toEqual({ sends: [2], phonePlays: 0 });
      expect(mockNative.playing).toBe(false);
    },
  );

  // Seen on an iPhone: the TV played the queue while the server still listed
  // the phone as playing it, from the last report before its pause.
  test("play on a paused queue while a session is connected ends the phone's play session on the server", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    await run((p) => p.pause());
    await connectCast();
    await settle();
    expect(reports(STOPPED_URL)).toEqual([]);

    await run((p) => p.togglePlayPause());
    expect(reports(STOPPED_URL)).toEqual([]);
    await receiverLoads("t0");

    expect(reports(STOPPED_URL)).toEqual([
      expect.objectContaining({ ItemId: "t0", PlaySessionId: "session-t0" }),
    ]);
  });

  // A receiver that refuses the queue leaves it on the phone: its play session goes on, as the server still lists
  // it, instead of a session the server heard stop that a play on the phone then resumes.
  test("a queue the receiver refuses keeps the phone's play session", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    await run((p) => p.pause());
    await connectCast();
    await settle();

    await run((p) => p.togglePlayPause());
    await act(async () => {
      emitCastEvent(mockCast, "onReceiverMessage", {
        namespace: JELLYFIN_CAST_NAMESPACE,
        message: JSON.stringify({ type: "error", message: "refused" }),
      });
    });
    await settle();

    expect(playNows()).toHaveLength(1);
    expect(reports(STOPPED_URL)).toEqual([]);
    // The phone lets go of its player only once the receiver took the queue: here it keeps it, to play it again.
    expect(nativeIds()).toEqual(ALBUM.map((item) => item.Id));
  });

  test("the queue the phone plays ends its play session on the server when a session connects", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));

    await connectCast();
    await settle();
    expect(reports(STOPPED_URL)).toEqual([]);
    await receiverLoads("t0");

    expect(reports(STOPPED_URL)).toEqual([
      expect.objectContaining({ ItemId: "t0", PlaySessionId: "session-t0" }),
    ]);
  });

  // A downloaded track plays in a phone session without a play session id: the hand-off ends that one too, or the
  // server lists the phone next to the TV, paused by the hand-off.
  test("a downloaded track the phone plays ends its play session on the server when a session connects", async () => {
    mockLocalPaths.set("t0", "file:///music/t0.flac");
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));

    await connectCast();
    await settle();
    await receiverLoads("t0");

    expect(reports(STOPPED_URL)).toEqual([
      expect.objectContaining({ ItemId: "t0" }),
    ]);
    expect(reports(STOPPED_URL)[0].PlaySessionId).toBeUndefined();
  });

  // A downloaded track the phone kept for a film the receiver connected for: a track tapped next goes to the receiver,
  // and the phone's session, which has no play session id, ends with it rather than stay listed on the server.
  test("a track cast over a downloaded track ends the downloaded track's phone session", async () => {
    mockLocalPaths.set("t0", "file:///music/t0.flac");
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    const release = holdForTarget();
    try {
      await connectCast();
      await settle();
    } finally {
      release();
    }

    await run((p) => p.playTrack(ALBUM[1], ALBUM));
    await settle();
    await receiverLoads("t1");

    expect(reports(STOPPED_URL)).toEqual([
      expect.objectContaining({ ItemId: "t0" }),
    ]);
  });

  // The receiver drops while the phone lets go of its player for it, and a track is tapped then: the phone starts
  // it, and the end of that letting go must not clear the newer start's spinner.
  test("a hand-off that ends after a newer phone start leaves its spinner", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    const letGo: Array<() => void> = [];
    mockNative.onReset = () =>
      new Promise<void>((resolve) => {
        letGo.push(resolve);
      });
    await connectCast();
    await settle();
    await receiverLoads("t0");
    await settle();
    await disconnectCast();
    await settle();
    mockNative.onReset = undefined;
    holdStreams("t2");
    await run((p) => p.playTrack(ALBUM[2], ALBUM));
    expect(player.loadingTrackId).toBe("t2");

    await act(async () => {
      for (const resolve of letGo) resolve();
    });
    await settle();

    expect(player.isLoading).toBe(true);
    expect(player.loadingTrackId).toBe("t2");
    await releaseStreams();
  });

  // A track picked while the session has no client yet: the phone's session is reported stopped, then the cast
  // pauses the phone, and that pause was reported for the stopped track.
  test("a track picked before the session's client is ready reports no pause after its stop", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    await connectedBeforeSession();
    await settle();
    const before = reports(PROGRESS_URL).length;

    await run((p) => p.playTrack(ALBUM[1], ALBUM));
    await settle();

    expect(reports(STOPPED_URL)).toHaveLength(1);
    expect(reports(PROGRESS_URL)).toHaveLength(before);
  });

  test("stopping the queue on the receiver does not end the phone's play session a second time", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    await connectCast();
    await settle();
    await receiverLoads("t0");
    await receiverStatus("t0", "playing", 5);

    await run((p) => p.stop());

    expect(
      reports(STOPPED_URL).filter((r) => r.PlaySessionId === "session-t0"),
    ).toHaveLength(1);
  });

  // The hand-off ended the phone's session, and a repeat change then reported it playing again.
  test("a repeat change after the hand-off reports nothing for the phone", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    await connectCast();
    await settle();
    await receiverLoads("t0");
    await receiverStatus("t0", "playing", 5);
    const before = reports(PROGRESS_URL).length;

    await run((p) => p.setRepeatMode("all"));

    expect(player.repeatMode).toBe("all");
    expect(reports(PROGRESS_URL).slice(before)).toEqual([]);
  });

  // A film cast from its page replaces the music on the TV: the queue comes back to the phone, paused where the
  // receiver left it, as at the end of a session.
  test("the player lets go of a receiver that plays something else", async () => {
    await castAlbum();
    castNative().pause.mockClear();

    await receiverStatus("film-1", "playing", 5, "ps-film");

    expect(player.currentTrack?.Id).toBe("t1");
    expect(player.isPlaying).toBe(false);
    expect(player.progress).toBeCloseTo(12, 0);
    await run((p) => p.togglePlayPause());
    expect(castNative().pause).not.toHaveBeenCalled();
  });

  // Offline, a new play stays on the phone; the queue already on the TV does not
  // come back for a drop of the phone's own network while the session lasts.
  test("keeps the receiver's queue through a network drop on the phone", async () => {
    await castAlbum();

    mockNetwork.serverConnected = false;
    await receiverStatus("t1", "playing", 14);
    expect(player.currentTrack?.Id).toBe("t1");
    expect(player.isPlaying).toBe(true);

    mockNetwork.serverConnected = true;
    await receiverStatus("t1", "playing", 16);
    castNative().pause.mockClear();
    await run((p) => p.togglePlayPause());
    expect(castNative().pause).toHaveBeenCalledWith("session-1");
  });

  test("an account switch drops the receiver's queue from the player", async () => {
    await castAlbum();

    await act(async () => {
      getDefaultStore().set(userAtom, { Id: "other", ServerId: "server" });
    });
    await settle();
    expect(player.queue).toEqual([]);

    await disconnectCast();
    await settle();
    expect(player.queue).toEqual([]);
  });

  test("repeat follows to the receiver", async () => {
    await castAlbum();

    await run((p) => p.setRepeatMode("all"));

    expect(player.repeatMode).toBe("all");
    expect(receiverCommands()).toEqual([
      repeatOnStart(),
      repeatOnStart("RepeatAll"),
    ]);
  });

  // The receiver keeps one repeat mode for as long as its app runs, whatever
  // it is sent to play: a cast tells it the phone's.
  test("a cast tells the receiver the phone's repeat mode", async () => {
    storage.set("music_player_repeat_mode", "all");
    await castAlbum();

    expect(player.repeatMode).toBe("all");
    expect(receiverCommands()).toEqual([repeatOnStart("RepeatAll")]);
  });

  // Until the receiver reports the queue, its commands are held back: the
  // player would show a mode the receiver does not play in.
  test("repeat stays as it was when the receiver is not told", async () => {
    mockCast.castState = "connected";
    setCastSession(mockCast, "session-1");
    await mount();
    await run((p) => p.playQueue(ALBUM, 1));
    const before = player.repeatMode;

    await run((p) => p.setRepeatMode(before === "all" ? "one" : "all"));

    expect(player.repeatMode).toBe(before);
    expect(receiverCommands()).toEqual([]);
    // Settles the cast, which would otherwise wait on into the next test.
    await receiverStatus("t1", "playing");
  });

  // The receiver has no command to take a track out or move one, so the
  // queue screen offers none while it has the queue.
  test("the queue cannot be edited while the receiver has it", async () => {
    await castAlbum();
    expect(player.canEditQueue).toBe(false);

    await disconnectCast();
    await settle();
    expect(player.canEditQueue).toBe(true);
  });

  // Stopped from the TV's remote, the receiver keeps the session and reports
  // the track it stopped on as idle, its media session over: play sends the
  // queue again from that track, where a play on the receiver did nothing.
  test("play casts the queue again from where the receiver stopped", async () => {
    await castAlbum();
    await receiverStatus("t1", "idle", 0);
    expect(player.isPlaying).toBe(false);
    expect(player.currentTrack?.Id).toBe("t1");

    await run((p) => p.togglePlayPause());

    expect(playNows()).toHaveLength(2);
    expect(playNows()[1].options.items.map((item) => item.Id)).toEqual(
      ALBUM.map((item) => item.Id),
    );
    expect(playNows()[1].options.startIndex).toBe(1);
    await receiverStatus("t1", "playing", 0, "ps-2");
    expect(player.isPlaying).toBe(true);
  });

  // Stop on the TV's remote: play goes on from where the TV stopped, which
  // the player shows, and not from the top of the track.
  test.each([
    ["with its media", true],
    ["without it, as the iOS SDK reports", false],
  ])(
    "play after a stop on the TV goes on from where it stopped, the status %s",
    async (_, withMedia) => {
      await castAlbum();
      await receiverStatus("t1", "playing", 40);
      await receiverIdle("t1", "cancelled", { withMedia });
      expect(player.isPlaying).toBe(false);
      expect(player.progress).toBeCloseTo(40, 0);

      await run((p) => p.togglePlayPause());

      expect(playNows()).toHaveLength(2);
      expect(playNows()[1].options.startIndex).toBe(1);
      expect(startSeconds(1)).toBeCloseTo(40, 0);
      await receiverStatus("t1", "playing", 40, "ps-2");
    },
  );

  // Play on the music player after the receiver stopped sends the queue again: the user drives the receiver from
  // that player already, as for a pick in the queue, so its expanded controls stay closed.
  test("play after the receiver stopped opens no expanded controls", async () => {
    await castAlbum();
    await receiverStatus("t1", "playing", 40);
    await receiverIdle("t1", "cancelled");
    const opened = mockCast.dialogs.length;

    await run((p) => p.togglePlayPause());
    await receiverStatus("t1", "buffering", 40, "ps-2");

    expect(playNows()).toHaveLength(2);
    expect(mockCast.dialogs).toHaveLength(opened);
  });

  // The receiver sends a status again on a change of volume, say: the place
  // it stopped on stays where it was.
  test("a later status of the stopped receiver leaves the place it stopped on", async () => {
    await castAlbum();
    await receiverStatus("t1", "playing", 40);
    await receiverIdle("t1", "cancelled");
    const realNow = Date.now();
    const now = jest.spyOn(Date, "now").mockReturnValue(realNow + 30_000);
    try {
      await receiverIdle("t1", "cancelled");
      expect(player.progress).toBeCloseTo(40, 0);

      await run((p) => p.togglePlayPause());
    } finally {
      now.mockRestore();
    }

    expect(startSeconds(1)).toBeCloseTo(40, 0);
    await receiverStatus("t1", "playing", 40, "ps-2");
  });

  // At the end of the queue, or after the receiver could not play the track,
  // there is no place to go on from: play starts the track again.
  test.each([
    ["the queue's last track ended", "t4", 4, 40, "finished"],
    ["the receiver failed on it", "t1", 1, 40, "error"],
    ["it stopped in its last seconds", "t1", 1, 149.5, "cancelled"],
  ])(
    "play casts the track again from its top when %s",
    async (_, itemId, index, position, reason) => {
      await castAlbum();
      await receiverStatus(itemId, "playing", position, "ps-1", {
        runtimeTicks: 150 * 10_000_000,
      });
      await receiverIdle(itemId, reason);
      // The cast started at the top: nothing to send again on its own.
      expect(playNows()).toHaveLength(1);
      expect(player.progress).toBe(0);

      await run((p) => p.togglePlayPause());

      expect(playNows()).toHaveLength(2);
      expect(playNows()[1].options.startIndex).toBe(index);
      expect(startSeconds(1)).toBe(0);
      await receiverStatus(itemId, "playing", 0, "ps-2");
    },
  );

  // Between two tracks the receiver is idle on the one it finished while it
  // fetches the next: the queue goes on, and nothing casts it again.
  test("the receiver moving on to the next track is not a stop", async () => {
    await castAlbum();
    await receiverIdle("t1", "finished");
    expect(player.isPlaying).toBe(true);

    await run((p) => p.togglePlayPause());

    expect(playNows()).toHaveLength(1);
  });

  // The receiver ignores seek and PreviousTrack on a queue it stopped: previous
  // sends the queue again, as play does. Past the restart threshold that is
  // the same track from its top.
  test("previous casts the track again from its top when the stopped receiver was past three seconds", async () => {
    await castAlbum();
    await receiverStatus("t1", "playing", 40);
    await receiverIdle("t1", "cancelled");
    castNative().seek.mockClear();
    const opened = mockCast.dialogs.length;

    await run((p) => p.previous());

    expect(playNows()).toHaveLength(2);
    expect(playNows()[1].options.startIndex).toBe(1);
    expect(startSeconds(1)).toBe(0);
    expect(castNative().seek).not.toHaveBeenCalled();
    expect(mockCast.dialogs).toHaveLength(opened);
    await receiverStatus("t1", "playing", 0, "ps-2");
  });

  // Inside the threshold previous means the track before, here the first one
  // of the album.
  test("previous casts the track before when the stopped receiver was within three seconds", async () => {
    await castAlbum();
    await receiverStatus("t1", "playing", 2);
    await receiverIdle("t1", "cancelled");
    castNative().seek.mockClear();
    const opened = mockCast.dialogs.length;

    await run((p) => p.previous());

    expect(playNows()).toHaveLength(2);
    expect(playNows()[1].options.startIndex).toBe(0);
    expect(startSeconds(1)).toBe(0);
    expect(castNative().seek).not.toHaveBeenCalled();
    expect(mockCast.dialogs).toHaveLength(opened);
    await receiverStatus("t0", "playing", 0, "ps-2");
  });

  /** A stopped receiver on the album's first track, within the restart threshold. */
  const stoppedOnFirstTrack = async () => {
    mockCast.castState = "connected";
    setCastSession(mockCast, "session-1");
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    await receiverStatus("t0", "playing", 2);
    await receiverIdle("t0", "cancelled");
  };

  // No track before the first and no wrap without repeat all: nothing plays.
  test("previous on the stopped first track with repeat off sends nothing", async () => {
    await stoppedOnFirstTrack();
    const sent = mockCast.sent.length;

    await run((p) => p.previous());

    expect(mockCast.sent.length).toBe(sent);
    expect(playNows()).toHaveLength(1);
    expect(receiverCommands().map((message) => message.command)).not.toContain(
      "PreviousTrack",
    );
  });

  // With repeat all the first track's previous is the queue's last, as on the phone.
  test("previous on the stopped first track with repeat all wraps to the last track", async () => {
    storage.set("music_player_repeat_mode", "all");
    await stoppedOnFirstTrack();
    const opened = mockCast.dialogs.length;

    await run((p) => p.previous());

    expect(playNows()).toHaveLength(2);
    expect(playNows()[1].options.startIndex).toBe(4);
    expect(startSeconds(1)).toBe(0);
    expect(mockCast.dialogs).toHaveLength(opened);
    await receiverStatus("t4", "playing", 0, "ps-2");
  });

  /** A queue the phone took back at 30 s on its third track, played to a connected session from there. */
  const castFromPosition = async () => {
    await castAlbum();
    await receiverStatus("t2", "playing", 30);
    await disconnectCast();
    await settle();
    await connectCast();
    await settle();
    await run((p) => p.togglePlayPause());
    expect(startSeconds(1)).toBeCloseTo(30, 0);
    await receiverStatus("t2", "buffering", 30, "ps-cast");
  };

  // Seen on a Google TV Streamer with a FLAC track: sent to start at 1:25, the
  // receiver stopped on an error a second later and the TV showed nothing.
  test.each([
    ["with its media", true],
    ["without it, as the iOS SDK reports", false],
  ])(
    "a receiver that fails to start a track at a position gets it again from its top, once, the status %s",
    async (_, withMedia) => {
      await castFromPosition();
      const dialogs = mockCast.dialogs.length;

      await receiverIdle("t2", "error", {
        playSessionId: "ps-cast",
        withMedia,
      });

      expect(playNows()).toHaveLength(3);
      expect(playNows()[2].options.startIndex).toBe(2);
      expect(startSeconds(2)).toBe(0);
      await receiverStatus("t2", "playing", 0, "ps-retry");
      expect(player.isPlaying).toBe(true);
      // Sent again with no press: nothing opens over what the user looks at.
      expect(mockCast.dialogs).toHaveLength(dialogs);

      // The track fails from its top too: no more tries on its own.
      await receiverIdle("t2", "error", {
        playSessionId: "ps-retry",
        withMedia,
      });
      expect(playNows()).toHaveLength(3);
    },
  );

  test("an error well after the receiver started at the position is not sent again on its own", async () => {
    await castFromPosition();
    const realNow = Date.now();
    const now = jest
      .spyOn(Date, "now")
      .mockReturnValue(realNow + MUSIC_CAST_START_FAILURE_WINDOW_MS + 1_000);
    try {
      await receiverIdle("t2", "error", { playSessionId: "ps-cast" });
    } finally {
      now.mockRestore();
    }

    expect(playNows()).toHaveLength(2);
  });

  // The receiver adds both at the end of its queue, and the player shows its order.
  test("tracks added during a cast go to the receiver's queue", async () => {
    await castAlbum();

    await run((p) => p.playNext(track("n1")));
    await run((p) => p.addToQueue(track("l1")));

    const [repeat, ...queued] = receiverCommands();
    expect(repeat).toEqual(repeatOnStart());
    expect(
      queued.map((message) => [
        message.command,
        (message.options.items as { Id: string }[]).map((item) => item.Id),
      ]),
    ).toEqual([
      ["PlayNext", ["n1"]],
      ["PlayLast", ["l1"]],
    ]);
    expect(player.queue.map((item) => item.Id)).toEqual([
      ...ALBUM.map((item) => item.Id),
      "n1",
      "l1",
    ]);
    expect(nativeIds()).toEqual([]);
  });

  // The receiver has no command to take a track out or move one.
  test("queue edits the receiver cannot follow change nothing during a cast", async () => {
    await castAlbum();
    const shuffled = player.shuffleEnabled;

    await run((p) => p.removeFromQueue(3));
    await run((p) => p.moveInQueue(0, 2));
    await run((p) => p.reorderQueue([...ALBUM].reverse()));
    await run((p) => p.toggleShuffle());
    await run((p) => p.clearQueue());

    expect(player.queue.map((item) => item.Id)).toEqual(
      ALBUM.map((item) => item.Id),
    );
    expect(player.shuffleEnabled).toBe(shuffled);
    expect(receiverCommands()).toEqual([repeatOnStart()]);
  });

  test("a queue handed back plays on with the rest of it", async () => {
    await castAlbum();
    await receiverStatus("t2", "playing", 30);
    await disconnectCast();
    await settle();

    await run((p) => p.resume());
    await settle();

    expect(nativeIds()).toEqual(ALBUM.map((item) => item.Id));
    expect(nativeActiveId()).toBe("t2");
  });

  // The account can switch while the phone stops for the cast.
  test("drops a queue moved to the receiver when the account switched during the pause", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    let release = () => {};
    mockNative.onPause = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });

    await connectCast();
    await settle();
    await act(async () => {
      getDefaultStore().set(userAtom, { Id: "other", ServerId: "server" });
    });
    await settle();
    await act(async () => release());
    await settle();

    expect(playNows()).toEqual([]);
  });

  test("drops a queue whose cast was on its way when the account switched", async () => {
    mockCast.castState = "connected";
    setCastSession(mockCast, "session-1");
    await mount();
    let release = () => {};
    castNative().getMediaStatus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(null);
        }),
    );

    await act(async () => {
      player.playQueue(ALBUM, 0);
    });
    await settle();
    await act(async () => {
      getDefaultStore().set(userAtom, { Id: "other", ServerId: "server" });
    });
    await settle();
    await act(async () => release());
    await settle();

    expect(playNows()).toEqual([]);
  });
});

describe("MusicPlayerProvider and the native queue", () => {
  test("a video entering during a jump's Play leaves the old track paused without reporting a stop", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    mockNative.ended = true;
    mockNative.playing = false;
    mockNative.onPlay = async () => watchVideoStart().leave();

    await run((p) => p.jumpToIndex(1));

    expect(mockNative.playing).toBe(false);
    expect(player.currentTrack?.Id).toBe("t0");
    expect(reports(STOPPED_URL)).toEqual([]);
  });

  test.each(["new queue", "new resume", "new session", "audiobook"])(
    "a cancelled jump waiting on Play leaves the %s playing",
    async (next) => {
      await mount();
      await run((p) => p.playQueue(ALBUM, 0));
      mockNative.ended = true;
      mockNative.playing = false;
      let release = () => {};
      mockNative.onPlay = () =>
        new Promise<void>((resolve) => {
          release = resolve;
        });
      await run((p) => {
        void p.jumpToIndex(1);
      });
      mockNative.onPlay = undefined;
      watchVideoStart().leave();
      if (next === "new queue") await run((p) => p.playQueue([ALBUM[3]]));
      else if (next === "new resume") await run((p) => p.resume());
      else {
        await act(async () => {
          if (next === "audiobook") claimAudioOwner("audiobook");
          else
            getDefaultStore().set(userAtom, {
              Id: "other",
              ServerId: "server",
            });
        });
        mockNative.playing = true;
      }
      const current = player.currentTrack;
      const stops = reports(STOPPED_URL);
      await act(async () => release());
      await settle();

      expect(mockNative.playing).toBe(true);
      expect(player.currentTrack).toEqual(current);
      expect(reports(STOPPED_URL)).toEqual(stops);
    },
  );

  test("the app's Pause during a live resume leaves the song paused", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    await run((p) => p.pause());
    mockNative.onPlay = async () => player.pause();

    await run((p) => p.resume());

    expect(mockNative.playing).toBe(false);
    expect(player.isPlaying).toBe(false);
  });

  test("a video cancels a pending jump that would restart an ended queue", async () => {
    await mount();
    holdStreams("t1");
    await run((p) => p.playQueue(ALBUM, 0));
    mockNative.ended = true;
    mockNative.playing = false;
    holdStreams("t3");
    await act(async () => {
      void player.jumpToIndex(3);
    });
    await settle();
    expect(player.isLoading).toBe(true);
    const video = watchVideoStart();
    try {
      await releaseStreams();
      expect(mockNative.playing).toBe(false);
      expect(player.isLoading).toBe(false);
    } finally {
      video.leave();
    }
  });

  test("resumes the previous song after a video interrupts a native add", async () => {
    await mount();
    await run((p) => p.playQueue([ALBUM[0]], 0));
    await run((p) => p.pause());
    let release = () => {};
    mockNative.onAdd = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    await run((p) => p.playQueue([ALBUM[1]], 0));
    const video = watchVideoStart();
    mockNative.onAdd = undefined;
    await act(async () => release());
    await settle();
    video.leave();
    expect(mockNative.playing).toBe(false);
    await run((p) => p.resume());
    expect(nativeActiveId()).toBe("t0");
    expect(mockNative.playing).toBe(true);
  });

  // The next Play used to mistake the one track added before cancellation
  // for a queue left running by the Android service.
  test.each(["onAdd", "onSeek"] as const)(
    "restores the whole queue after a video interrupts resume at %s",
    async (hook) => {
      persistQueue(ALBUM, 2);
      await mount();
      mockNative[hook] = async () => {
        mockNative[hook] = undefined;
        watchVideoStart().leave();
      };
      await run((p) => p.resume());
      expect(mockNative.playing).toBe(false);

      await run((p) => p.resume());
      expect(mockNative.playing).toBe(true);
      expect(nativeActiveId()).toBe("t2");
      expect(nativeIds()).toEqual(ALBUM.map((track) => track.Id));
    },
  );

  test("switching accounts during a resume's add leaves no old tracks", async () => {
    persistQueue(ALBUM, 2);
    await mount();
    let release = () => {};
    mockNative.onAdd = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    await run((p) => {
      void p.resume();
    });
    mockNative.onAdd = undefined;
    await act(async () => {
      getDefaultStore().set(userAtom, { Id: "other", ServerId: "server" });
    });
    await act(async () => release());
    await settle();
    expect(nativeIds()).toEqual([]);
    expect(mockNative.playing).toBe(false);
  });

  // A cancelled resume used to pause whatever had taken over by the time
  // the native call answered, even another Play of the same song.
  test.each([
    ["surviving service", "beforeProgress", "new queue"],
    ["restored queue", "onPlay", "new resume"],
    ["live queue", "onPlay", "new resume"],
    ["live queue", "onPlay", "new queue"],
    ["restored queue", "onPlay", "audiobook"],
  ] as const)(
    "a cancelled resume of a %s waiting on %s leaves the %s playing",
    async (source, hook, next) => {
      if (source !== "live queue") persistQueue(ALBUM, 2);
      await mount();
      if (source === "surviving service") {
        mockNative.queue = [{ id: "t2" }];
        mockNative.activeIndex = 0;
      } else if (source === "live queue") {
        await run((p) => p.playQueue(ALBUM, 2));
        await run((p) => p.pause());
      }
      let release = () => {};
      mockNative[hook] = () =>
        new Promise<void>((resolve) => {
          release = resolve;
        });
      await run((p) => {
        void p.resume();
      });
      mockNative[hook] = undefined;
      watchVideoStart().leave();
      if (next === "new queue") await run((p) => p.playQueue([ALBUM[3]]));
      else if (next === "new resume") await run((p) => p.resume());
      else {
        await act(async () => {
          claimAudioOwner("audiobook");
          mockNative.queue = [{ id: "book" }];
          mockNative.playing = true;
        });
      }
      expect(mockNative.playing).toBe(true);
      await act(async () => release());
      await settle();
      expect(mockNative.playing).toBe(true);
      if (next === "new resume") {
        expect(nativeIds()).toEqual(ALBUM.map((track) => track.Id));
      }
    },
  );

  test.each(["start", "resume"])(
    "a video cancels a music %s still fetching its stream",
    async (action) => {
      if (action === "resume") persistQueue(ALBUM, 1);
      await mount();
      holdStreams("t1");
      await act(async () => {
        if (action === "resume") void player.resume();
        else player.playQueue(ALBUM, 1);
      });
      await settle();
      expect(mockHeldStreams.get("t1")).toHaveLength(1);
      const video = watchVideoStart();
      try {
        await releaseStreams();
        expect(mockNative.playing).toBe(false);
        expect(player.isLoading).toBe(false);
      } finally {
        video.leave();
      }
    },
  );

  // Sentry REACT-NATIVE-AW. Playback starts on one track and the rest of the
  // queue is added in the background, a network round trip per track, so the
  // native queue is shorter than the one on screen for a while. Tapping a row
  // further down asked the native side to insert at the row's index.
  test("jumps to a track the background load has not reached yet", async () => {
    await mount();
    holdStreams("t1");
    await run((p) => p.playQueue(ALBUM, 0));
    expect(nativeIds()).toEqual(["t0"]);

    holdStreams("t2");
    await run((p) => p.jumpToIndex(3));

    expect(nativeActiveId()).toBe("t3");
    expect(player.currentTrack?.Id).toBe("t3");
    expect(player.queueIndex).toBe(3);
    expect(player.isLoading).toBe(false);

    // The load catches up without playing t3 twice or out of turn.
    await releaseStreams();
    expect(nativeIds()).toEqual(["t0", "t1", "t2", "t3", "t4"]);
    expect(nativeActiveId()).toBe("t3");
  });

  test("jumps back to a track that comes before the one playback started on", async () => {
    await mount();
    holdStreams("t0");
    await run((p) => p.playQueue(ALBUM, 3));
    expect(nativeIds()).toEqual(["t3"]);

    holdStreams("t2");
    await run((p) => p.jumpToIndex(1));
    expect(nativeIds()).toEqual(["t1", "t3"]);
    expect(nativeActiveId()).toBe("t1");

    await releaseStreams();
    expect(nativeIds()).toEqual(["t0", "t1", "t2", "t3", "t4"]);
    expect(nativeActiveId()).toBe("t1");
    expect(player.currentTrack?.Id).toBe("t1");
    expect(player.queueIndex).toBe(1);
  });

  // The tracks in front of the start track go in once they are all prepared.
  // Nothing moved playback meanwhile, so the position is theirs to set.
  test("points at the track playback started on once the earlier tracks are in", async () => {
    await mount();
    holdStreams("t0");
    await run((p) => p.playQueue(ALBUM, 3));
    expect(nativeIds()).toEqual(["t3"]);

    await releaseStreams();

    expect(nativeIds()).toEqual(["t0", "t1", "t2", "t3", "t4"]);
    expect(nativeActiveId()).toBe("t3");
    expect(player.currentTrack?.Id).toBe("t3");
    expect(player.queueIndex).toBe(3);
  });

  // A jump reads the native queue and then acts on what it read, and the
  // background load edits that queue on its own schedule. Here the load gets
  // its next stream URL right after the jump's read: without taking turns it
  // appends t1 (then t2, t3...) under the jump, which goes on to add t3 a
  // second time and to skip to the index it worked out from the stale read.
  test("plays the tapped track when the background load adds one at the same moment", async () => {
    await mount();
    holdStreams("t1");
    await run((p) => p.playQueue(ALBUM, 0));
    expect(nativeIds()).toEqual(["t0"]);

    let reads = 0;
    mockNative.afterQueueRead = async () => {
      reads += 1;
      // The jump's second read, the one it takes after preparing the track.
      if (reads !== 2) return;
      releaseStream("t1");
      for (let i = 0; i < 20; i++) await Promise.resolve();
    };
    await run((p) => p.jumpToIndex(3));
    mockNative.afterQueueRead = undefined;
    await settle();

    expect(nativeIds()).toEqual(["t0", "t1", "t2", "t3", "t4"]);
    expect(nativeActiveId()).toBe("t3");
    expect(player.currentTrack?.Id).toBe("t3");
  });

  // Switching account resets the player, and nothing of the previous account
  // may come back into it. A jump that was waiting for its stream URL used to
  // carry on: it added the old account's track to the emptied queue and made
  // it the current track again.
  test("drops a jump whose track arrives after the session switched account", async () => {
    await mount();
    holdStreams("t1");
    await run((p) => p.playQueue(ALBUM, 0));

    holdStreams("t3");
    let jump: unknown;
    await act(async () => {
      jump = player.jumpToIndex(3);
    });
    await act(async () => {
      getDefaultStore().set(userAtom, { Id: "other", ServerId: "server" });
    });
    await settle();
    expect(nativeIds()).toEqual([]);

    await releaseStreams();
    await act(async () => {
      await jump;
    });

    expect(nativeIds()).toEqual([]);
    expect(player.currentTrack).toBeNull();
    expect(player.isLoading).toBe(false);
  });

  // The same switch, later: the stream URL is in and the jump is already
  // reading the queue. Checking the session once after the request is not
  // enough, it has to hold at the moment the track is added.
  test("drops a jump when the account switches while it reads the queue", async () => {
    await mount();
    holdStreams("t1");
    await run((p) => p.playQueue(ALBUM, 0));

    let reads = 0;
    let finishRead = () => {};
    mockNative.afterQueueRead = async () => {
      reads += 1;
      // The jump's second read, the one it takes after preparing the track.
      if (reads !== 2) return;
      await new Promise<void>((resolve) => {
        finishRead = resolve;
      });
    };
    let jump: unknown;
    await act(async () => {
      jump = player.jumpToIndex(3);
    });
    await settle();

    await act(async () => {
      getDefaultStore().set(userAtom, { Id: "other", ServerId: "server" });
    });
    await settle();
    expect(nativeIds()).toEqual([]);

    mockNative.afterQueueRead = undefined;
    await act(async () => {
      finishRead();
      await jump;
    });
    await settle();

    expect(nativeIds()).toEqual([]);
    expect(player.currentTrack).toBeNull();
    expect(player.isLoading).toBe(false);
  });

  // The rest of a resumed queue loads one track at a time: a queue played
  // meanwhile resets the player, and the old load must not add to the new one.
  test("a queue played while a resumed one still loads keeps only its own tracks", async () => {
    persistQueue(ALBUM, 0);
    await mount();
    holdStreams("t2");
    await run((p) => p.resume());
    expect(nativeIds()).toEqual(["t0", "t1"]);

    await run((p) => p.playQueue(["n0", "n1"].map(track), 0));
    await releaseStreams();

    expect(nativeIds()).toEqual(["n0", "n1"]);
    expect(player.queue.map((item) => item.Id)).toEqual(["n0", "n1"]);
  });

  test("a queue played while another still loads keeps only its own tracks", async () => {
    await mount();
    holdStreams("t2");
    await run((p) => p.playQueue(ALBUM, 0));
    expect(nativeIds()).toEqual(["t0", "t1"]);

    await run((p) => p.playQueue(["n0", "n1"].map(track), 0));
    await releaseStreams();

    expect(nativeIds()).toEqual(["n0", "n1"]);
  });

  test("a stopped player gets no tracks from the load that was running", async () => {
    await mount();
    holdStreams("t2");
    await run((p) => p.playQueue(ALBUM, 0));

    await run((p) => p.stop());
    await releaseStreams();

    expect(nativeIds()).toEqual([]);
  });

  test("a cleared queue gets no tracks from the load that was running", async () => {
    await mount();
    holdStreams("t2");
    await run((p) => p.playQueue(ALBUM, 0));

    await run((p) => p.clearQueue());
    await releaseStreams();

    expect(nativeIds()).toEqual(["t0"]);
    expect(player.queue.map((item) => item.Id)).toEqual(["t0"]);
  });

  // Same report, the other way in: a queue restored after a restart is only
  // on screen. Resuming loads the one track it stopped on, then the rest in
  // the background; t1 held here keeps that load from catching up.
  test("jumps to another track of a queue restored after a restart", async () => {
    persistQueue(ALBUM, 2);
    await mount();
    holdStreams("t1");
    await run((p) => p.resume());
    expect(nativeIds()).toEqual(["t2"]);

    await run((p) => p.jumpToIndex(4));
    expect(nativeIds()).toEqual(["t2", "t4"]);
    expect(nativeActiveId()).toBe("t4");
    expect(player.currentTrack?.Id).toBe("t4");

    await run((p) => p.jumpToIndex(0));
    expect(nativeIds()).toEqual(["t0", "t2", "t4"]);
    expect(nativeActiveId()).toBe("t0");
    expect(player.queueIndex).toBe(0);
  });

  // Resume used to load the track it stopped on and nothing else, so the
  // native queue had no track after it: next did nothing and playback stopped
  // at the end of that track.
  test("resuming a restored queue loads the rest of it behind the track", async () => {
    persistQueue(ALBUM, 1);
    await mount();
    await run((p) => p.resume());

    expect(nativeIds()).toEqual(["t0", "t1", "t2", "t3", "t4"]);
    expect(nativeActiveId()).toBe("t1");
    expect(player.queueIndex).toBe(1);

    await run((p) => p.next());

    expect(nativeActiveId()).toBe("t2");
    expect(player.currentTrack?.Id).toBe("t2");
  });

  // The previous queue's load must not add its tracks behind a new one.
  test("a new queue stops the background load of the previous one", async () => {
    await mount();
    holdStreams("t3");
    await run((p) => p.playQueue(ALBUM, 0));
    expect(nativeIds()).toEqual(["t0", "t1", "t2"]);

    await run((p) => p.playQueue(["x0", "x1"].map(track), 0));
    await releaseStreams();

    expect(nativeIds()).toEqual(["x0", "x1"]);
  });

  // A track jumpToIndex loaded paused is live when Play resumes it: the
  // resume played it without the session its PlaybackInfo opened, and every
  // stop report after it was skipped.
  test("resuming a jump-loaded track keeps its playback session", async () => {
    persistQueue(ALBUM, 2);
    await mount();
    await run((p) => p.jumpToIndex(3));
    expect(nativeActiveId()).toBe("t3");

    await run((p) => p.resume());

    expect(player.currentTrack?.Id).toBe("t3");
    expect(player.playSessionId).toBe("session-t3");
  });

  // A film playing out of sight in its picture in picture window lets go, as for a start.
  test("resuming paused music says it plays, as a start does", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    await run((p) => p.pause());
    const heard: string[] = [];
    const stop = onAudioClaim((owner) => heard.push(owner));
    try {
      await run((p) => p.resume());
    } finally {
      stop();
    }

    expect(heard).toEqual(["music"]);
  });

  // An id cannot tell two copies of a track apart; the row's index can, once
  // the native queue has caught up with the one on screen.
  test("jumps to the second copy of a track that is queued twice", async () => {
    await mount();
    await run((p) => p.playQueue(["a", "b", "a"].map(track), 0));
    expect(nativeIds()).toEqual(["a", "b", "a"]);

    await run((p) => p.jumpToIndex(2));

    expect(mockNative.activeIndex).toBe(2);
    expect(player.queueIndex).toBe(2);
  });

  test("previous wraps to the last track loaded while the queue is still loading", async () => {
    storage.set("music_player_repeat_mode", "all");
    await mount();
    holdStreams("t2");
    await run((p) => p.playQueue(ALBUM, 0));
    expect(nativeIds()).toEqual(["t0", "t1"]);

    await run((p) => p.previous());

    expect(nativeActiveId()).toBe("t1");
    expect(player.currentTrack?.Id).toBe("t1");
    expect(player.queueIndex).toBe(1);
  });

  // The native queue lines up with the one on screen here, so the copy the
  // player landed on is the row at the same index, not the first row that
  // has its id.
  test("previous wraps to the last copy of a track that is queued twice", async () => {
    storage.set("music_player_repeat_mode", "all");
    await mount();
    await run((p) => p.playQueue(["a", "b", "a"].map(track), 0));

    await run((p) => p.previous());

    expect(mockNative.activeIndex).toBe(2);
    expect(player.queueIndex).toBe(2);
  });

  // After a jump has loaded a track on demand the native queue has gaps, and
  // its neighbours are not the rows next to each other on screen.
  test("next and previous show the track the player moved to across a gap", async () => {
    persistQueue(ALBUM, 2);
    await mount();
    // The rest of the restored queue is still loading.
    holdStreams("t1");
    await run((p) => p.resume());
    await run((p) => p.jumpToIndex(4));
    expect(nativeIds()).toEqual(["t2", "t4"]);

    await run((p) => p.previous());
    expect(nativeActiveId()).toBe("t2");
    expect(player.currentTrack?.Id).toBe("t2");
    expect(player.queueIndex).toBe(2);

    await run((p) => p.next());
    expect(nativeActiveId()).toBe("t4");
    expect(player.currentTrack?.Id).toBe("t4");
    expect(player.queueIndex).toBe(4);
  });

  // A queue restored after a restart is only on screen until playback
  // resumes: nothing is loaded natively to skip to, so next walks the queue
  // it has and leaves the native side alone.
  test("next walks a restored queue while nothing is loaded", async () => {
    storage.set("music_player_progress", "42");
    persistQueue(
      ALBUM.map((t, i) => ({ ...t, RunTimeTicks: (i + 1) * 600_000_000 })),
      2,
    );
    await mount();
    expect(player.progress).toBe(42);
    expect(player.duration).toBe(180);

    const tp = jest.requireMock("react-native-track-player").default;
    const skipSpy = jest.spyOn(tp, "skip");
    const skipToNextSpy = jest.spyOn(tp, "skipToNext");
    try {
      await run((p) => p.next());

      expect(nativeIds()).toEqual([]);
      expect(player.currentTrack?.Id).toBe("t3");
      expect(player.queueIndex).toBe(3);
      expect(player.progress).toBe(0);
      expect(player.duration).toBe(240);
      expect(skipSpy).not.toHaveBeenCalled();
      expect(skipToNextSpy).not.toHaveBeenCalled();
    } finally {
      skipSpy.mockRestore();
      skipToNextSpy.mockRestore();
    }
  });

  // The restored queue's position lives in state until resume loads the track
  // and seeks to it, so a seek before that moves only state.
  test("seek on a restored queue moves the position without a loaded track", async () => {
    persistQueue(ALBUM, 2);
    await mount();

    const tp = jest.requireMock("react-native-track-player").default;
    const seekSpy = jest.spyOn(tp, "seekTo");
    try {
      await run((p) => p.seek(30));

      expect(player.progress).toBe(30);
      expect(seekSpy).not.toHaveBeenCalled();
    } finally {
      seekSpy.mockRestore();
    }
  });

  // streamUrl is never persisted, so a reattached or jump-loaded track has
  // none while the native side does. seek asks the player, not the flag.
  test("seek reaches the native player once a track is loaded", async () => {
    await startPlaying();

    const tp = jest.requireMock("react-native-track-player").default;
    const seekSpy = jest.spyOn(tp, "seekTo");
    try {
      await run((p) => p.seek(30));

      expect(seekSpy).toHaveBeenCalledWith(30);
      expect(player.progress).toBe(30);
    } finally {
      seekSpy.mockRestore();
    }
  });

  // The insert position used to be read before the stream URL request, and a
  // queue started during that request is shorter than the position.
  test("plays next after the track that is playing once the stream URL arrives", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    await run((p) => p.jumpToIndex(4));
    expect(nativeActiveId()).toBe("t4");

    holdStreams("extra");
    let queued: unknown;
    await act(async () => {
      queued = player.playNext(track("extra"));
    });
    await run((p) => p.jumpToIndex(1));
    expect(nativeActiveId()).toBe("t1");

    await releaseStreams();
    await act(async () => {
      await queued;
    });

    expect(nativeIds()).toEqual(["t0", "t1", "extra", "t2", "t3", "t4"]);
    expect(player.queue.map((t) => t.Id)).toEqual(nativeIds());
    expect(nativeActiveId()).toBe("t1");
  });

  // A new queue supersedes a Play next still waiting on its stream URL. The
  // state skipped it while the native queue took it, so the track played
  // after the new album's first one with nothing on screen for it.
  test("drops a Play next whose stream URL arrives after a new queue started", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));

    holdStreams("extra");
    let queued: unknown;
    await act(async () => {
      queued = player.playNext(track("extra"));
    });
    await run((p) => p.playQueue([track("other")], 0));

    await releaseStreams();
    await act(async () => {
      await queued;
    });

    expect(nativeIds()).toEqual(["other"]);
    expect(player.queue.map((t) => t.Id)).toEqual(["other"]);
  });
});

describe("MusicPlayerProvider repeat and shuffle", () => {
  test("the playback start report carries the saved modes", async () => {
    storage.set("music_player_repeat_mode", "all");
    storage.set("music_player_shuffle_enabled", true);

    await startPlaying();

    expect(reports(START_URL)[0]).toMatchObject({
      ItemId: "track-1",
      RepeatMode: "RepeatAll",
      PlaybackOrder: "Shuffle",
    });
  });

  // The heartbeat is 10 s apart. A remote control that had to wait for it
  // would show the old mode long after its own command was obeyed.
  test("a remote repeat command is applied and reported at once", async () => {
    await startPlaying();

    await receive("SetRepeatMode", { RepeatMode: "RepeatOne" });

    expect(screen.getByText("one sorted")).toBeTruthy();
    await waitFor(() =>
      expect(reports(PROGRESS_URL)).toEqual([
        expect.objectContaining({
          ItemId: "track-1",
          RepeatMode: "RepeatOne",
          PlaybackOrder: "Default",
        }),
      ]),
    );
    // The app's own repeat button reads the same setting on the next launch.
    expect(storage.getString("music_player_repeat_mode")).toBe("one");
  });

  test("a remote shuffle command is applied and reported at once", async () => {
    await startPlaying();

    await receive("SetShuffleQueue", { ShuffleMode: "Shuffle" });

    expect(screen.getByText("off shuffled")).toBeTruthy();
    await waitFor(() =>
      expect(reports(PROGRESS_URL)).toEqual([
        expect.objectContaining({ PlaybackOrder: "Shuffle" }),
      ]),
    );

    await receive("SetShuffleQueue", { ShuffleMode: "Sorted" });

    expect(screen.getByText("off sorted")).toBeTruthy();
    await waitFor(() =>
      expect(reports(PROGRESS_URL)[1]).toMatchObject({
        PlaybackOrder: "Default",
      }),
    );
  });

  // The command names a mode, it does not toggle: a remote that sends the
  // mode already in effect must not flip it, or reshuffle the queue.
  test("a command for the mode already in effect changes nothing", async () => {
    storage.set("music_player_shuffle_enabled", true);
    await startPlaying();

    await receive("SetShuffleQueue", { ShuffleMode: "Shuffle" });
    expect(screen.getByText("off shuffled")).toBeTruthy();

    // The next real change is the first thing the server hears about.
    await receive("SetShuffleQueue", { ShuffleMode: "Sorted" });
    await waitFor(() => expect(reports(PROGRESS_URL)).not.toEqual([]));
    expect(reports(PROGRESS_URL)).toEqual([
      expect.objectContaining({ PlaybackOrder: "Default" }),
    ]);
  });

  test("the app's own shuffle and repeat buttons report at once too", async () => {
    await startPlaying();

    await act(async () => player.toggleShuffle());
    await act(async () => player.setRepeatMode("all"));

    await waitFor(() =>
      expect(reports(PROGRESS_URL)).toEqual([
        expect.objectContaining({ PlaybackOrder: "Shuffle" }),
        expect.objectContaining({
          PlaybackOrder: "Shuffle",
          RepeatMode: "RepeatAll",
        }),
      ]),
    );
  });

  // The engine offers a heartbeat every 10 s of playback and the provider
  // drops one that follows another too closely. A mode report is not a
  // heartbeat: counting it would cost the next real one.
  test("a mode report does not hold back the next heartbeat", async () => {
    await startPlaying();
    await receive("SetRepeatMode", { RepeatMode: "RepeatAll" });
    await waitFor(() => expect(reports(PROGRESS_URL)).toHaveLength(1));

    await act(async () => player.reportProgress());

    await waitFor(() => expect(reports(PROGRESS_URL)).toHaveLength(2));
  });

  // The session is the whole app's: the command also arrives while a video
  // plays, or with nothing playing at all. Neither is the music player's to
  // act on, and a progress report from it would invent a playing session.
  test("a command is left alone while no music is playing", async () => {
    await mount();

    await receive("SetRepeatMode", { RepeatMode: "RepeatAll" });
    await receive("SetShuffleQueue", { ShuffleMode: "Shuffle" });
    await settleRequests();

    expect(screen.getByText("off sorted")).toBeTruthy();
    expect(api.mock.history.post).toEqual([]);
  });

  // A song paused in the mini player still counts as a track of the music
  // player's own. With a video on screen the remote is controlling the video:
  // obeying it here reshuffled the song's queue, and the report that follows
  // a mode change put the song in place of the video on the server.
  test("a command is left to the video while one is on screen", async () => {
    await startPlaying();
    const leaveVideo = enterVideoSession();
    try {
      await receive("SetRepeatMode", { RepeatMode: "RepeatAll" });
      await receive("SetShuffleQueue", { ShuffleMode: "Shuffle" });
      await settleRequests();

      expect(screen.getByText("off sorted")).toBeTruthy();
      expect(reports(PROGRESS_URL)).toEqual([]);
    } finally {
      leaveVideo();
    }

    // Back on the music player, the same command is its own again.
    await receive("SetRepeatMode", { RepeatMode: "RepeatAll" });

    expect(screen.getByText("all sorted")).toBeTruthy();
    await waitFor(() => expect(reports(PROGRESS_URL)).toHaveLength(1));
  });

  test("unmounting releases a video waiting for a song's unsent pause", async () => {
    await startPlaying();
    const start = watchVideoStart();
    try {
      await settle();
      expect(start.went).toBe(false);
      await screen.unmount();
      await settle();
      expect(start.went).toBe(true);
    } finally {
      start.leave();
    }
  });

  // The server knows one session for the whole app: a film's start report
  // sent before the song's pause was answered left the song listed over the
  // film (Native player, Android emulator, 16/12).
  test("a video that comes on screen while a song plays waits for the song's pause to reach the server", async () => {
    await startPlaying();
    let answerPause = () => {};
    api.mock.resetHandlers();
    api.mock.onPost(PROGRESS_URL).replyOnce(
      () =>
        new Promise((resolve) => {
          answerPause = () => resolve([204]);
        }),
    );
    api.mock.onPost().reply(204);
    const start = watchVideoStart();
    try {
      // What PlaybackService does as the video enters.
      await run((p) => p.pause());
      expect(reports(PROGRESS_URL)).toEqual([
        expect.objectContaining({ IsPaused: true }),
      ]);
      expect(start.went).toBe(false);

      await act(async () => answerPause());
      await settle();
      expect(start.went).toBe(true);
    } finally {
      start.leave();
    }
  });

  // A pause of the song before it played again is not the one the video
  // waits for: on a slow network its answer came after the video entered
  // (review of 2731d4d66).
  test.each(["manual", "video"])("ignores a prior %s pause", async (source) => {
    await startPlaying();
    const answers: Array<() => void> = [];
    api.mock.resetHandlers();
    api.mock
      .onPost(PROGRESS_URL)
      .reply((config) =>
        JSON.parse(config.data).IsPaused
          ? new Promise((resolve) => answers.push(() => resolve([204])))
          : [204],
      );
    api.mock.onPost().reply(204);
    const first = source === "video" ? watchVideoStart() : undefined;
    try {
      await run((p) => p.pause());
    } finally {
      first?.leave();
    }
    await run((p) => p.resume());
    const start = watchVideoStart();
    try {
      if (first) {
        await run((p) => p.pause());
        expect(answers).toHaveLength(2);
      }
      await act(async () => answers.shift()?.());
      await settle();
      expect(start.went).toBe(false);

      if (!first) await run((p) => p.pause());
      await act(async () => answers.shift()?.());
      await settle();
      expect(start.went).toBe(true);
    } finally {
      start.leave();
    }
  });

  test("a video that comes on screen with the song paused waits for nothing", async () => {
    await startPlaying();
    await run((p) => p.pause());
    const start = watchVideoStart();
    try {
      await settle();
      expect(start.went).toBe(true);
    } finally {
      start.leave();
    }
  });

  test("changing a mode with nothing playing reports nothing", async () => {
    await mount();

    await act(async () => player.setRepeatMode("one"));
    await settleRequests();

    expect(screen.getByText("one sorted")).toBeTruthy();
    expect(api.mock.history.post).toEqual([]);
  });
});

const setupCalls = () =>
  mockNative.calls.filter((call) => call === "setupPlayer").length;

const nativeError = (code: string) => Object.assign(new Error(code), { code });

describe("MusicPlayerProvider native player setup", () => {
  test("mounting with no saved queue never sets up the player", async () => {
    await mount();

    expect(mockNative.calls).toEqual([]);
    expect(player.isPlayerReady).toBe(false);
  });

  test("mounting with a saved queue for this account sets up the player once", async () => {
    persistQueue(ALBUM, 1);

    await mount();

    expect(setupCalls()).toBe(1);
    expect(player.isPlayerReady).toBe(true);
    // Only reattached: nothing is loaded until the user resumes.
    expect(nativeIds()).toEqual([]);
  });

  test("mounting with another account's queue does not set up the player", async () => {
    persistQueue(ALBUM, 1);
    storage.set("music_player_queue_owner", "server:someone-else");

    await mount();

    expect(mockNative.calls).toEqual([]);
    expect(player.isPlayerReady).toBe(false);
  });

  test("starting playback sets up the player before the first reset and add", async () => {
    await mount();

    await run((p) => p.playQueue([TRACK]));

    expect(mockNative.calls.slice(0, 3)).toEqual([
      "setupPlayer",
      "reset",
      "add",
    ]);
    expect(player.isPlayerReady).toBe(true);
    expect(nativeIds()).toEqual(["track-1"]);
  });

  // The second tap lands while the first is still waiting for the setup. Both
  // must leave the setup waiting for the same moment, or both reset and add
  // behind each other and the queue holds two tracks with the first playing.
  test("two starts at once set up the player once and leave the last tap playing", async () => {
    mockNative.setupDelayMs = 40;
    mockStream.delayMs = 5;
    await mount();

    await act(async () => {
      player.playQueue([TRACK]);
      await new Promise((resolve) => setTimeout(resolve, 10));
      player.playQueue([track("track-2")]);
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    await settle();

    expect(setupCalls()).toBe(1);
    expect(nativeIds()).toEqual(["track-2"]);
    expect(nativeActiveId()).toBe("track-2");
    expect(player.currentTrack?.Id).toBe("track-2");
    expect(player.isLoading).toBe(false);
  });

  test("adding to the queue sets up the player first", async () => {
    await mount();

    await run((p) => p.addToQueue(TRACK));

    expect(mockNative.calls).toEqual(["setupPlayer", "add"]);
  });

  test("playing next sets up the player first", async () => {
    await mount();

    await run((p) => p.playNext(TRACK));

    expect(mockNative.calls).toEqual(["setupPlayer", "add"]);
  });

  test("resuming a restored queue sets up the player before it loads the track", async () => {
    persistQueue(ALBUM, 2);
    await mount();
    expect(setupCalls()).toBe(1);

    await run((p) => p.resume());

    expect(nativeIds()).toEqual(["t0", "t1", "t2", "t3", "t4"]);
    expect(nativeActiveId()).toBe("t2");
    expect(setupCalls()).toBe(1);
  });

  // A JS reload keeps the native module alive, and an Android relaunch finds the
  // service still running: both answer setupPlayer with this code.
  test("an already initialized player counts as ready", async () => {
    mockNative.initialized = true;
    await mount();

    await run((p) => p.playQueue([TRACK]));

    expect(player.isPlayerReady).toBe(true);
    expect(nativeIds()).toEqual(["track-1"]);
  });

  // Android refuses setupPlayer while the app is in the background. The old code
  // took any failure for "already set up", so every later call hit a dead player.
  test("a failed setup is retried by the next start and never marks the player ready", async () => {
    mockNative.setupError = nativeError(
      "android_cannot_setup_player_in_background",
    );
    await mount();

    await run((p) => p.playQueue([TRACK]));

    expect(player.isPlayerReady).toBe(false);
    expect(nativeIds()).toEqual([]);
    expect(mockNative.calls).toEqual(["setupPlayer"]);
    expect(player.isLoading).toBe(false);

    mockNative.setupError = undefined;
    await run((p) => p.playQueue([TRACK]));

    expect(setupCalls()).toBe(2);
    expect(player.isPlayerReady).toBe(true);
    expect(nativeIds()).toEqual(["track-1"]);
  });

  // Starting while the app is backgrounded is an expected outcome on Android:
  // it belongs in the local log and never in Sentry.
  test("a start refused for the background is logged as an expected error", async () => {
    mockNative.setupError = nativeError(
      "android_cannot_setup_player_in_background",
    );
    await mount();

    await run((p) => p.playQueue([TRACK]));

    const logged = (logAndCaptureError as jest.Mock).mock.calls;
    expect(logged).toHaveLength(1);
    expect(isExpectedError(logged[0][1])).toBe(true);
  });

  test("any other setup failure stays reportable", async () => {
    mockNative.setupError = nativeError("something_else");
    await mount();

    await run((p) => p.playQueue([TRACK]));

    const logged = (logAndCaptureError as jest.Mock).mock.calls;
    expect(logged).toHaveLength(1);
    expect(isExpectedError(logged[0][1])).toBe(false);
  });

  // The reattach is still in flight when the user stops or logs out. The reset
  // must wait for it, or the setup ends with a live service and an empty queue.
  test("stopping while the reattach is in flight resets the player once it is up", async () => {
    mockNative.setupDelayMs = 40;
    persistQueue(ALBUM, 2);
    await mount();
    expect(mockNative.calls).toEqual(["setupPlayer"]);

    await run((p) => p.stop());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });

    expect(mockNative.calls).toEqual(["setupPlayer", "reset"]);
  });

  test("switching account while the reattach is in flight resets the player once it is up", async () => {
    mockNative.setupDelayMs = 40;
    persistQueue(ALBUM, 2);
    await mount();

    await act(async () => {
      getDefaultStore().set(userAtom, { Id: "other", ServerId: "server" });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });

    expect(mockNative.calls).toEqual(["setupPlayer", "reset"]);
  });

  test("stopping a reattach that failed does not reset or retry", async () => {
    mockNative.setupDelayMs = 40;
    mockNative.setupError = nativeError(
      "android_cannot_setup_player_in_background",
    );
    persistQueue(ALBUM, 2);
    await mount();

    await run((p) => p.stop());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });

    expect(mockNative.calls).toEqual(["setupPlayer"]);
  });

  test("a setup that fails while restoring the queue is left for the next start to retry", async () => {
    persistQueue(ALBUM, 2);
    mockNative.setupError = nativeError(
      "android_cannot_setup_player_in_background",
    );

    await mount();

    expect(player.isPlayerReady).toBe(false);
    expect(player.currentTrack?.Id).toBe("t2");

    mockNative.setupError = undefined;
    await run((p) => p.resume());

    expect(player.isPlayerReady).toBe(true);
    expect(nativeIds()).toEqual(["t0", "t1", "t2", "t3", "t4"]);
    expect(nativeActiveId()).toBe("t2");
  });

  // The controls share one guard, and it starts the setup instead of skipping
  // it: after a failed or in flight reattach the button would otherwise be dead.
  test("a control with no player sets one up instead of doing nothing", async () => {
    await mount();

    await run((p) => p.pause());

    expect(mockNative.calls).toEqual(["setupPlayer"]);
    expect(player.isPlayerReady).toBe(true);
  });

  test("stopping a restored queue clears it without a player", async () => {
    persistQueue(ALBUM, 2);
    mockNative.setupError = nativeError(
      "android_cannot_setup_player_in_background",
    );
    await mount();

    await run((p) => p.stop());

    expect(player.currentTrack).toBeNull();
    expect(storage.getString("music_player_queue")).toBeUndefined();
  });

  test("switching account with no player does not touch the native side", async () => {
    await mount();

    await act(async () => {
      getDefaultStore().set(userAtom, { Id: "other", ServerId: "server" });
    });
    await settle();

    expect(mockNative.calls).toEqual([]);
  });

  // The effect used to run before the player existed, and ran again only when
  // the mode changed, so a saved mode never reached the native side.
  test("a saved repeat mode reaches the native player once it is set up", async () => {
    storage.set("music_player_repeat_mode", "all");
    await mount();
    expect(mockNative.repeatModes).toEqual([]);

    await run((p) => p.playQueue([TRACK]));

    expect(mockNative.repeatModes).toEqual([2]);
  });

  test("a saved repeat mode reaches the native player when a restored queue reattaches", async () => {
    storage.set("music_player_repeat_mode", "one");
    persistQueue(ALBUM, 0);

    await mount();

    expect(mockNative.repeatModes).toEqual([1]);
  });

  // The restored queue is on screen with working controls while the reattach
  // is still in flight: a control waits for it instead of doing nothing.
  test("pause waits for a reattach that is still in flight", async () => {
    const tp = jest.requireMock("react-native-track-player").default;
    let finishSetup!: () => void;
    const setupSpy = jest.spyOn(tp, "setupPlayer").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishSetup = resolve;
        }),
    );
    const pauseSpy = jest.spyOn(tp, "pause");
    try {
      persistQueue(ALBUM, 2);
      await mount();
      expect(setupSpy).toHaveBeenCalledTimes(1);

      let paused: unknown;
      await act(async () => {
        paused = player.pause();
      });
      await settle();
      expect(pauseSpy).not.toHaveBeenCalled();

      await act(async () => {
        finishSetup();
        await paused;
      });
      expect(pauseSpy).toHaveBeenCalledTimes(1);
    } finally {
      setupSpy.mockRestore();
      pauseSpy.mockRestore();
    }
  });

  // Android refuses setupPlayer in the background, so a restored queue can be
  // on screen with a dead reattach behind it. A control retries the setup.
  test("pause retries a reattach that failed", async () => {
    mockNative.setupError = nativeError(
      "android_cannot_setup_player_in_background",
    );
    persistQueue(ALBUM, 2);
    await mount();
    expect(setupCalls()).toBe(1);
    expect(player.isPlayerReady).toBe(false);

    const tp = jest.requireMock("react-native-track-player").default;
    const pauseSpy = jest.spyOn(tp, "pause");
    try {
      mockNative.setupError = undefined;
      await run((p) => p.pause());

      expect(setupCalls()).toBe(2);
      expect(pauseSpy).toHaveBeenCalledTimes(1);
    } finally {
      pauseSpy.mockRestore();
    }
  });

  // A setup that keeps failing must not reject out of the control: the next
  // tap is the retry.
  test("seek swallows a setup that fails on every call", async () => {
    mockNative.setupError = nativeError(
      "android_cannot_setup_player_in_background",
    );
    persistQueue(ALBUM, 2);
    await mount();

    const tp = jest.requireMock("react-native-track-player").default;
    const seekSpy = jest.spyOn(tp, "seekTo");
    try {
      await run((p) => p.seek(10));

      expect(setupCalls()).toBe(2);
      expect(seekSpy).not.toHaveBeenCalled();
      expect(player.isPlayerReady).toBe(false);
    } finally {
      seekSpy.mockRestore();
    }
  });

  // Two starts that both wait on the setup resume together behind it. The
  // sequence in isStale drops the first, or its phase-two adds land inside
  // the second start's queue.
  test("a second start wins when two wait on the same setup", async () => {
    mockNative.setupDelayMs = 40;
    mockStream.delayMs = 5;
    await mount();

    await act(async () => {
      player.playQueue(ALBUM, 0);
      player.playQueue([track("s0"), track("s1")], 0);
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    await settle();

    expect(player.currentTrack?.Id).toBe("s0");
    expect(nativeIds()).toEqual(["s0", "s1"]);
  });

  // The setup wait sits before jumpToIndex reads its generation. A switch of
  // account during it must stop the jump, or the old account's track goes
  // into the player the teardown just reset.
  test("a jump that outlives its account does not load the track", async () => {
    mockNative.setupDelayMs = 20;
    persistQueue(ALBUM, 2);
    await mount();

    const jumping = act(async () => {
      await player.jumpToIndex(3);
    });
    await act(async () => {
      getDefaultStore().set(userAtom, { Id: "other", ServerId: "server" });
    });
    await jumping;
    await settle();

    expect(nativeIds()).toEqual([]);
  });

  // A restored queue lives in state only: the controls that walk it need no
  // player, so a failed setup must not dead them.
  test("next and seek move a restored queue while the setup fails", async () => {
    mockNative.setupError = nativeError(
      "android_cannot_setup_player_in_background",
    );
    persistQueue(ALBUM, 2);
    await mount();

    await run((p) => p.next());
    expect(player.currentTrack?.Id).toBe("t3");
    expect(player.queueIndex).toBe(3);

    await run((p) => p.seek(30));
    expect(player.progress).toBe(30);
  });

  // A service that kept the restored track answers getActiveTrack with it:
  // the tap is a resume, and a reset would restart the stream it still has.
  test("resume plays the track a surviving service already holds", async () => {
    persistQueue(ALBUM, 2);
    await mount();

    mockNative.queue = [{ id: "t2" }];
    mockNative.activeIndex = 0;

    await run((p) => p.resume());

    expect(mockNative.calls).not.toContain("reset");
    expect(mockNative.calls).not.toContain("add");
    expect(player.isPlaying).toBe(true);
  });

  // A stop while that resume read where the service stands: the resume went on to report the start of a
  // track the stop had just removed, and the server listed a play nobody had.
  test("a stop during the resume's progress read reports no start", async () => {
    persistQueue(ALBUM, 2);
    await mount();
    mockNative.queue = [{ id: "t2" }];
    mockNative.activeIndex = 0;
    mockNative.beforeProgress = async () => {
      mockNative.beforeProgress = undefined;
      await player.stop();
    };

    await run((p) => p.resume());
    await settle();

    expect(reports(START_URL)).toHaveLength(0);
  });

  // A newer start while that resume read where the service stands: the resume still reported the start of the track
  // it found and put that track back on screen, while the player went on with the newer queue.
  test("a newer start during the resume's progress read wins over the resume", async () => {
    persistQueue(ALBUM, 2);
    await mount();
    mockNative.queue = [{ id: "t2" }];
    mockNative.activeIndex = 0;
    mockNative.beforeProgress = async () => {
      mockNative.beforeProgress = undefined;
      await player.playQueue(ALBUM, 3);
    };

    await run((p) => p.resume());
    await settle();

    expect(reports(START_URL).map((report) => report.ItemId)).not.toContain(
      "t2",
    );
    expect(player.currentTrack?.Id).toBe("t3");
  });

  // A start waiting on the setup would otherwise resume behind the reset a
  // stop just ran and play a queue that no longer exists.
  test("a stop cancels a start still waiting on the setup", async () => {
    mockNative.setupDelayMs = 40;
    mockStream.delayMs = 5;
    await mount();

    await act(async () => {
      player.playQueue(ALBUM, 0);
      await new Promise((resolve) => setTimeout(resolve, 10));
      await player.stop();
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    await settle();

    expect(nativeIds()).toEqual([]);
    expect(player.currentTrack).toBeNull();
  });
});

describe("MusicPlayerProvider and the server's reports of a play on the phone", () => {
  // Seen on an iPhone simulator (15/11): Play on the queue the app restored at launch played it, and the server never
  // heard of it; only the heartbeats named it, with no start.
  test("a queue restored at launch reports its start once played", async () => {
    persistQueue(ALBUM, 1);
    await mount();

    await run((p) => p.togglePlayPause());

    await waitFor(() => expect(reports(START_URL)).toHaveLength(1));
    expect(reports(START_URL)[0]).toMatchObject({
      ItemId: "t1",
      PlaySessionId: "session-t1",
      IsPaused: false,
    });
  });

  // The start of a resume said position 0: the server showed the track from its beginning until the next heartbeat,
  // 10 s later (Android emulator, 15/11).
  test("a restored queue's start reports where it resumes", async () => {
    persistQueue(ALBUM, 1);
    storage.set("music_player_progress", "42");
    await mount();

    await run((p) => p.togglePlayPause());

    await waitFor(() => expect(reports(START_URL)).toHaveLength(1));
    expect(reports(START_URL)[0]).toMatchObject({
      ItemId: "t1",
      PositionTicks: 42 * 10_000_000,
    });
  });

  test("the start of the track a surviving service holds reports where it stands", async () => {
    persistQueue(ALBUM, 2);
    storage.set("music_player_progress", "12");
    await mount();
    mockNative.queue = [{ id: "t2" }];
    mockNative.activeIndex = 0;
    // The service may have played on after the app went: its position is the one that plays.
    mockNative.position = 61;

    await run((p) => p.resume());

    await waitFor(() => expect(reports(START_URL)).toHaveLength(1));
    expect(reports(START_URL)[0]).toMatchObject({
      ItemId: "t2",
      PositionTicks: 61 * 10_000_000,
    });
  });

  // The heartbeat goes every 10 s of playback, and a paused track plays none: the server showed it playing long after
  // the pause (n° 14). A downloaded track plays without a play session id, and its start is reported all the same.
  test.each([
    ["streamed", null],
    ["downloaded", "file:///music/track-1.flac"],
  ])("a pause of a %s track is reported at once", async (_, localPath) => {
    if (localPath) mockLocalPaths.set("track-1", localPath);
    await startPlaying();
    const before = reports(PROGRESS_URL).length;

    await run((p) => p.togglePlayPause());

    await waitFor(() => expect(reports(PROGRESS_URL)).toHaveLength(before + 1));
    expect(reports(PROGRESS_URL)[before]).toMatchObject({
      ItemId: "track-1",
      IsPaused: true,
    });

    await run((p) => p.togglePlayPause());

    await waitFor(() => expect(reports(PROGRESS_URL)).toHaveLength(before + 2));
    expect(reports(PROGRESS_URL)[before + 1]).toMatchObject({
      IsPaused: false,
    });
  });

  // The lock screen, the notification and a headset pause the native player itself: the app hears it from the state.
  test("a pause made outside the app is reported at once", async () => {
    await startPlaying();
    const before = reports(PROGRESS_URL).length;

    await run((p) => p.setIsPlaying(false));

    await waitFor(() => expect(reports(PROGRESS_URL)).toHaveLength(before + 1));
    expect(reports(PROGRESS_URL)[before]).toMatchObject({ IsPaused: true });
  });

  test.each([
    ["track", (p: Player) => p.playTrack(ALBUM[0])],
    ["queue", (p: Player) => p.playQueue([ALBUM[0]])],
  ])(
    "a failed %s replacement keeps reporting the downloaded track",
    async (_, replace) => {
      mockLocalPaths.set("track-1", "file:///music/track-1.flac");
      await startPlaying();
      mockStream.missing.add("t0");

      await run(replace);

      expect(nativeActiveId()).toBe("track-1");
      expect(mockNative.playing).toBe(true);
      expect(reports(STOPPED_URL)).toHaveLength(0);

      await run((p) => p.togglePlayPause());

      expect(reports(PROGRESS_URL)).toContainEqual(
        expect.objectContaining({ ItemId: "track-1", IsPaused: true }),
      );

      mockStream.missing.delete("t0");
      const before = api.mock.history.post.length;
      await run(replace);

      expect(nativeActiveId()).toBe("t0");
      expect(reports(STOPPED_URL)).toEqual([
        expect.objectContaining({ ItemId: "track-1" }),
      ]);
      expect(api.mock.history.post.slice(before).map(({ url }) => url)).toEqual(
        [STOPPED_URL, START_URL],
      );
    },
  );

  // Seen on an iPhone simulator (06/12): the server showed a new queue's first track at 20 s from its start, where
  // the track played before had stopped (20290 ms).
  test("a new queue's track is reported from its start, not where the last one stood", async () => {
    await startPlaying();
    await run((p) => p.setProgress(20));
    await run((p) => p.playQueue(ALBUM, 4));
    const before = reports(PROGRESS_URL).length;

    // The native player buffers the new track before it plays: the edge is reported.
    await run((p) => p.setIsPlaying(false));

    await waitFor(() => expect(reports(PROGRESS_URL)).toHaveLength(before + 1));
    expect(reports(PROGRESS_URL)[before]).toMatchObject({
      ItemId: "t4",
      PositionTicks: 0,
    });
  });

  // Seen on an iPhone simulator (08/12): once a track's load stopped reading as a pause, a track the player moved on
  // to by itself reached the server only at its first heartbeat, 10 s in, and the server showed the one before.
  test("a track the player moves on to by itself is reported at once", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    await run((p) => p.setProgress(30));
    const before = reports(PROGRESS_URL).length;

    mockNative.activeIndex = 1;
    await run((p) => p.syncFromTrackPlayer());

    expect(reports(PROGRESS_URL).slice(before)).toEqual([
      expect.objectContaining({
        ItemId: "t1",
        PositionTicks: 0,
        IsPaused: false,
      }),
    ]);
  });

  // Seen on an Android emulator (08/12, E2): Play on a track paused near its end, and the player moved on to the next
  // one at once. The Play's report of the track left and the report of the next one went out together, and the server
  // listed the track left for 10 s, until the next heartbeat.
  test("a track the player moves on to while a Play's report is on its way is reported once that one is answered", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    await run((p) => p.setProgress(60));
    await run((p) => p.setIsPlaying(false));
    let answerPlay = () => {};
    api.mock.resetHandlers();
    api.mock.onPost(PROGRESS_URL).replyOnce(
      () =>
        new Promise((resolve) => {
          answerPlay = () => resolve([204]);
        }),
    );
    api.mock.onPost().reply(204);
    const before = reports(PROGRESS_URL).length;

    await run((p) => p.setIsPlaying(true));
    mockNative.activeIndex = 1;
    await run((p) => p.syncFromTrackPlayer());
    expect(reports(PROGRESS_URL).slice(before)).toEqual([
      expect.objectContaining({ ItemId: "t0", IsPaused: false }),
    ]);

    await act(async () => answerPlay());
    await settle();
    expect(reports(PROGRESS_URL).slice(before)).toEqual([
      expect.objectContaining({ ItemId: "t0", IsPaused: false }),
      expect.objectContaining({
        ItemId: "t1",
        PositionTicks: 0,
        IsPaused: false,
      }),
    ]);
  });

  // Seen on an iPhone simulator (08/12): after Next or Previous in the app, the server heard the stop of the track
  // left and nothing of the new one until its first heartbeat, 10 s in. The skip sets the track before the player
  // says it moved, so the change read for point 16 never came. A downloaded track has no play session id, and its stop
  // left the server with nothing listed until then.
  const next = (p: Player) => p.next();
  const previous = (p: Player) => p.previous();
  test.each([
    { skip: next, name: "Next", start: 0, itemId: "t1" },
    {
      skip: next,
      name: "Next on the last track, repeating",
      start: 4,
      itemId: "t0",
    },
    { skip: previous, name: "Previous", start: 2, itemId: "t1" },
    {
      skip: previous,
      name: "Previous on the first track, repeating",
      start: 0,
      itemId: "t4",
    },
    {
      skip: (p: Player) => p.jumpToIndex(3),
      name: "a jump",
      start: 0,
      itemId: "t3",
    },
    {
      skip: next,
      name: "Next on a downloaded track",
      start: 0,
      itemId: "t1",
      downloaded: true,
    },
    // A skip to the same track again changes no id: a lone track repeating, or the next copy of it in the queue.
    {
      skip: next,
      name: "Next on a lone downloaded track, repeating,",
      queue: [ALBUM[0]],
      start: 0,
      itemId: "t0",
      downloaded: true,
    },
    {
      skip: previous,
      name: "Previous on a lone downloaded track, repeating,",
      queue: [ALBUM[0]],
      start: 0,
      itemId: "t0",
      downloaded: true,
    },
    {
      skip: next,
      name: "Next on a downloaded track followed by a copy of it",
      queue: [ALBUM[0], ALBUM[0], ALBUM[1]],
      start: 0,
      itemId: "t0",
      downloaded: true,
    },
  ])(
    "the track $name moves to is reported at once",
    async ({ skip, queue, start, itemId, downloaded }) => {
      storage.set("music_player_repeat_mode", "all");
      if (downloaded) mockLocalPaths.set("t0", "file:///music/t0.flac");
      await mount();
      await run((p) => p.playQueue(queue ?? ALBUM, start));
      const before = reports(PROGRESS_URL).length;

      await run(skip);

      expect(reports(PROGRESS_URL).slice(before)).toEqual([
        expect.objectContaining({
          ItemId: itemId,
          PositionTicks: 0,
          IsPaused: false,
        }),
      ]);
    },
  );

  // The server's stop clears whatever the session plays: landing after the new track's report, it would clear that.
  test("the track Next moves to is reported once the server answered the stop of the one left", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    let answerStop = () => {};
    api.mock.resetHandlers();
    api.mock.onPost(STOPPED_URL).replyOnce(
      () =>
        new Promise((resolve) => {
          answerStop = () => resolve([204]);
        }),
    );
    api.mock.onPost().reply(204);
    const before = reports(PROGRESS_URL).length;

    await run((p) => p.next());
    expect(reports(STOPPED_URL)).toHaveLength(1);
    expect(reports(PROGRESS_URL)).toHaveLength(before);

    await act(async () => answerStop());
    await settle();
    expect(reports(PROGRESS_URL).slice(before)).toEqual([
      expect.objectContaining({ ItemId: "t1" }),
    ]);
  });

  // A skip reports the track it leaves stopped, and the next one plays on with its heartbeats and no start of its
  // own: the pauses of that one went unreported again (n° 14).
  test.each([
    ["next", (p: Player) => p.next(), "t1"],
    ["previous", (p: Player) => p.previous(), "t4"],
    ["a jump", (p: Player) => p.jumpToIndex(3), "t3"],
  ])("a pause after %s is reported at once", async (_, skip, itemId) => {
    storage.set("music_player_repeat_mode", "all");
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    await run(skip);
    expect(reports(STOPPED_URL)).toHaveLength(1);
    const before = reports(PROGRESS_URL).length;

    await run((p) => p.togglePlayPause());

    await waitFor(() => expect(reports(PROGRESS_URL)).toHaveLength(before + 1));
    expect(reports(PROGRESS_URL)[before]).toMatchObject({
      ItemId: itemId,
      IsPaused: true,
    });
  });

  // The receiver's pause is the receiver's to report: the phone's session ended when the queue left it.
  test.each([
    ["streamed", null],
    ["downloaded", "file:///music/t0.flac"],
  ])(
    "a pause on the receiver of a %s track reports nothing for the phone",
    async (_, localPath) => {
      if (localPath) mockLocalPaths.set("t0", localPath);
      await mount();
      await run((p) => p.playQueue(ALBUM, 0));
      await connectCast();
      await settle();
      await receiverLoads("t0");
      const before = reports(PROGRESS_URL).length;

      await run((p) => p.setIsPlaying(false));
      await settle();

      expect(reports(PROGRESS_URL)).toHaveLength(before);
    },
  );
});

describe("MusicPlayerProvider at the end of a queue played on the phone", () => {
  // Seen on an Android emulator (05/12) and an iPhone simulator (06/12): the last track ended, no stop went out, and
  // the server listed the phone paused on it for good. The web client reports the stop there.
  test.each([
    ["streamed queue", async () => run((p) => p.playQueue(ALBUM, 4))],
    [
      "downloaded track",
      async () => {
        mockLocalPaths.set("t4", "file:///music/t4.flac");
        await run((p) => p.playQueue(ALBUM, 4));
      },
    ],
    [
      "shuffled queue",
      async () => {
        await run((p) => p.toggleShuffle());
        await run((p) => p.playQueue(ALBUM, 2));
      },
    ],
  ])("the end of a %s reports its stop once", async (_, start) => {
    await mount();
    await start();
    // The native player reaches its last track, and the app follows it.
    mockNative.activeIndex = mockNative.queue.length - 1;
    await run((p) => p.syncFromTrackPlayer());
    const lastId = nativeActiveId();
    const progressBefore = reports(PROGRESS_URL).length;

    await queueEnds(30);

    expect(reports(STOPPED_URL)).toEqual([
      expect.objectContaining({ ItemId: lastId, PositionTicks: 300_000_000 }),
    ]);
    // The pause that follows is no longer that session's: reported, it would list the phone again.
    expect(reports(PROGRESS_URL)).toHaveLength(progressBefore);
    expect(writeInfoLog).toHaveBeenCalledWith(
      expect.stringContaining("Music: the queue ended on the phone"),
      { itemId: lastId },
    );

    // Another end, then the mini player closed: the session already ended.
    await queueEnds(30);
    await run((p) => p.stop());
    expect(reports(STOPPED_URL)).toHaveLength(1);
  });

  // Seen on an Android emulator (06/12, once in four): the pause of the end reached the server 3 ms after the stop,
  // and the server listed the phone paused on the last track again, for good.
  test("a pause on its way as the queue ends reaches the server before the stop", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    let answerPause = () => {};
    api.mock.resetHandlers();
    api.mock.onPost(PROGRESS_URL).replyOnce(
      () =>
        new Promise((resolve) => {
          answerPause = () => resolve([204]);
        }),
    );
    api.mock.onPost().reply(204);
    await run((p) => p.setIsPlaying(false));

    await act(async () => {
      void mockNative.listeners.get("playback-queue-ended")?.({
        track: 4,
        position: 30,
      });
    });
    await settle();
    expect(reports(STOPPED_URL)).toHaveLength(0);

    await act(async () => answerPause());
    await settle();
    expect(reports(STOPPED_URL)).toHaveLength(1);
  });

  test("a pause or the position's last tick as the queue ends reports nothing after the stop", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    await run((p) => p.setProgress(30));
    const progress = reports(PROGRESS_URL).length;
    const starts = reports(START_URL).length;
    let releaseRead = () => {};
    mockNative.afterQueueRead = () =>
      new Promise<void>((resolve) => {
        releaseRead = resolve;
      });

    await act(async () => {
      void mockNative.listeners.get("playback-queue-ended")?.({
        track: 4,
        position: 30,
      });
    });
    // The native player's pause lands while the end reads the queue.
    await run((p) => p.setIsPlaying(false));
    mockNative.afterQueueRead = undefined;
    await act(async () => releaseRead());
    await settle();
    // The heartbeat of the position at the end comes after.
    await run((p) => p.reportProgress());

    expect(reports(STOPPED_URL)).toHaveLength(1);
    expect(reports(PROGRESS_URL)).toHaveLength(progress);
    expect(reports(START_URL)).toHaveLength(starts);
  });

  // Seen on an iPhone simulator and an Android emulator (06/12): Play after the end showed the track playing and played
  // nothing (D-M9). Played again, the server heard nothing of it, and its start waited for a heartbeat that a replay
  // ending within 10 s never sends (decision 435).
  test("Play after the end plays the last track again from its start, and reports its start and then its stop", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    await queueEnds(30);
    const starts = reports(START_URL).length;

    await run((p) => p.togglePlayPause());

    expect(mockNative).toMatchObject({ playing: true, position: 0 });
    expect(player.progress).toBe(0);
    expect(reports(START_URL)).toHaveLength(starts + 1);
    expect(reports(START_URL)[starts]).toMatchObject({
      ItemId: "t4",
      IsPaused: false,
    });
    expect(reports(START_URL)[starts]).not.toHaveProperty("PositionTicks");

    // It ends again before its first heartbeat.
    await queueEnds(30);
    expect(reports(STOPPED_URL)).toHaveLength(2);
  });

  // Seen on an iPhone (08/12, E1): Play from the lock screen after the end played the track from its start, and its
  // start reached the server at 90.1 s. iOS answers a seek as it asks for it (RNTrackPlayer.seekTo), and the read
  // after the play still found the end.
  test("a replay from the lock screen reports its start from 0 while iOS still reads the end", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    await queueEnds(30);
    const starts = reports(START_URL).length;
    const native = jest.requireMock("react-native-track-player").default;
    const seekTo = native.seekTo;
    // The item leaves its end, and its position moves only once the seek lands, after the reads below.
    native.seekTo = async () => {
      mockNative.ended = false;
    };
    try {
      await act(async () => {
        await playNative();
      });
      await run((p) => p.setIsPlaying(true));
    } finally {
      native.seekTo = seekTo;
    }

    expect(reports(START_URL)).toHaveLength(starts + 1);
    expect(reports(START_URL)[starts]).toMatchObject({ ItemId: "t4" });
    expect(reports(START_URL)[starts]).not.toHaveProperty("PositionTicks");
  });

  // Seen on an Android emulator (08/12, E1): a Pause right after a replay from the notification reached the server at
  // the end's 64 s, the player at 0: the app still held the end's position, and no read at 0 replaces it.
  test("a Pause right after a replay from the lock screen reports the track at its start", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    await run((p) => p.setProgress(30));
    await queueEnds(30);
    await act(async () => {
      await playNative();
    });
    await run((p) => p.setIsPlaying(true));
    const before = reports(PROGRESS_URL).length;

    await act(async () => {
      await pauseNative();
    });
    await run((p) => p.setIsPlaying(false));

    expect(reports(PROGRESS_URL).slice(before)).toEqual([
      expect.objectContaining({
        ItemId: "t4",
        IsPaused: true,
        PositionTicks: 0,
      }),
    ]);
  });

  // Seen on an iPhone simulator (06/12): Previous after the end left the track at 0:00, still (D-M9).
  test("Previous after the end plays the track again from its start", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    await queueEnds(30);
    const starts = reports(START_URL).length;

    await run((p) => p.previous());
    // The native player plays, and the app hears it from its state.
    await run((p) => p.setIsPlaying(true));

    expect(mockNative).toMatchObject({ playing: true, position: 0 });
    expect(reports(START_URL)).toHaveLength(starts + 1);
    expect(reports(START_URL)[starts]).toMatchObject({ ItemId: "t4" });
  });

  // A seek while paused after the end is no play: a start would list the phone playing while it is paused. The start
  // waited for a heartbeat, which the engine only offers 10 s after the last one: from 23 s, past the end, so neither
  // the start nor the stop went out.
  test("a paused seek after the end reports no start, and Play plays on from there and reports it", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    await queueEnds(30);
    const starts = reports(START_URL).length;

    await run((p) => p.seek(23));
    expect(reports(START_URL)).toHaveLength(starts);

    await run((p) => p.togglePlayPause());

    expect(mockNative).toMatchObject({ playing: true, position: 23 });
    expect(reports(START_URL)).toHaveLength(starts + 1);
    expect(reports(START_URL)[starts]).toMatchObject({
      ItemId: "t4",
      PositionTicks: 230_000_000,
    });
    await queueEnds(30);
    expect(reports(STOPPED_URL)).toHaveLength(2);
  });

  // The end of a 5 s last track, then a jump back to a longer one: every heartbeat stood past where the queue ended,
  // and the whole track played unreported.
  test("a jump after the end reports the start of the track jumped to", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    await queueEnds(5);
    const starts = reports(START_URL).length;

    await run((p) => p.jumpToIndex(1));
    await run((p) => p.setIsPlaying(true));

    expect(reports(START_URL)).toHaveLength(starts + 1);
    expect(reports(START_URL)[starts]).toMatchObject({ ItemId: "t1" });
    expect(reports(START_URL)[starts]).not.toHaveProperty("PositionTicks");
  });

  // A queue read the native side refuses left the session closed and the end marked for good: no heartbeat went out
  // again, and the rejection went unhandled.
  test("an end whose native queue cannot be read leaves the session open", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    const progress = reports(PROGRESS_URL).length;
    mockNative.afterQueueRead = async () => {
      throw mockNative.notInitialized();
    };

    await act(async () => {
      await Promise.resolve(
        mockNative.listeners.get("playback-queue-ended")?.({
          track: 4,
          position: 30,
        }),
      ).catch(() => {});
    });
    mockNative.afterQueueRead = undefined;
    await settle();
    await run((p) => p.reportProgress());

    expect(reports(STOPPED_URL)).toHaveLength(0);
    expect(reports(PROGRESS_URL)).toHaveLength(progress + 1);
  });

  // The log's messages go to Sentry as breadcrumbs, where a track's title says what the user listens to.
  test("the log of the end and of a replay names no track, and keeps its id locally", async () => {
    await mount();
    await run((p) =>
      p.playQueue([{ ...track("t9"), Name: "A Private Title" }]),
    );
    await queueEnds(30);
    await run((p) => p.togglePlayPause());

    expect(writeInfoLog).toHaveBeenCalledWith(
      expect.stringContaining("Music: the queue ended on the phone"),
      { itemId: "t9" },
    );
    expect(writeInfoLog).toHaveBeenCalledWith(
      expect.stringContaining("played again after the queue ended"),
      { itemId: "t9" },
    );
    const messages = jest.mocked(writeInfoLog).mock.calls.map(([m]) => m);
    expect(messages.join("\n")).not.toContain("A Private Title");
  });

  // On a slow network the stop of the end waits for the report on its way: a Play meanwhile must not reach the server
  // first, or the stop that follows ends the replay's session there.
  test("Play while the end's stop waits reports the replay's start after that stop", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    let answerPause = () => {};
    api.mock.resetHandlers();
    api.mock.onPost(PROGRESS_URL).replyOnce(
      () =>
        new Promise((resolve) => {
          answerPause = () => resolve([204]);
        }),
    );
    api.mock.onPost().reply(204);
    await run((p) => p.setIsPlaying(false));
    await act(async () => {
      Object.assign(mockNative, { ended: true, position: 30, duration: 30 });
      void mockNative.listeners.get("playback-queue-ended")?.({
        track: 4,
        position: 30,
      });
    });
    await settle();

    await run((p) => p.togglePlayPause());
    await act(async () => answerPause());
    await settle();

    const ended = api.mock.history.post
      .map((request) => request.url)
      .filter((url) => url === START_URL || url === STOPPED_URL);
    expect(ended.slice(-2)).toEqual([STOPPED_URL, START_URL]);
  });

  // Sent as soon as the end's stop was sent, the replay's start was on its way with it, and a slow network could land
  // it first: the stop then ended the replay's session at the server (review of 4b95829ae).
  test("Play after the end reports the replay's start once the server answered the end's stop", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    let answerStop = () => {};
    api.mock.resetHandlers();
    api.mock.onPost(STOPPED_URL).replyOnce(
      () =>
        new Promise((resolve) => {
          answerStop = () => resolve([204]);
        }),
    );
    api.mock.onPost().reply(204);
    const starts = reports(START_URL).length;
    await act(async () => {
      Object.assign(mockNative, { ended: true, position: 30, duration: 30 });
      void mockNative.listeners.get("playback-queue-ended")?.({
        track: 4,
        position: 30,
      });
    });
    await settle();
    await run((p) => p.setIsPlaying(false));

    await run((p) => p.togglePlayPause());
    expect(reports(STOPPED_URL)).toHaveLength(1);
    expect(reports(START_URL)).toHaveLength(starts);

    await act(async () => answerStop());
    await settle();
    expect(reports(START_URL)).toHaveLength(starts + 1);
  });

  // Reported on #2581 by CodeRabbit: a replay plays on while its start waits for the end's stop, and reached the margin
  // of the end before the stop was answered: its start said 0, and so did the app, at 29 s. Only a replay that began
  // at the end and has not moved since reads the end its seek leaves.
  test.each([
    ["went on from a seek after the end", () => run((p) => p.seek(23))],
    [
      "restarted the track, its seek on its way on iOS",
      async () => {
        // The item leaves its end, and its position moves only once the seek lands.
        jest.requireMock("react-native-track-player").default.seekTo =
          async () => {
            mockNative.ended = false;
          };
      },
    ],
  ])(
    "a replay that %s and plays into the end's margin during the wait reports where it plays",
    async (_, beforePlay) => {
      await mount();
      await run((p) => p.playQueue(ALBUM, 4));
      let answerStop = () => {};
      api.mock.resetHandlers();
      api.mock.onPost(STOPPED_URL).replyOnce(
        () =>
          new Promise((resolve) => {
            answerStop = () => resolve([204]);
          }),
      );
      api.mock.onPost().reply(204);
      const starts = reports(START_URL).length;
      await act(async () => {
        Object.assign(mockNative, { ended: true, position: 30, duration: 30 });
        void mockNative.listeners.get("playback-queue-ended")?.({
          track: 4,
          position: 30,
        });
      });
      await settle();
      await run((p) => p.setIsPlaying(false));
      const native = jest.requireMock("react-native-track-player").default;
      const seekTo = native.seekTo;
      try {
        await beforePlay();
        await run((p) => p.togglePlayPause());
      } finally {
        native.seekTo = seekTo;
      }
      expect(mockNative.playing).toBe(true);
      mockNative.position = 29;
      await act(async () => answerStop());
      await settle();

      expect(reports(START_URL)).toHaveLength(starts + 1);
      expect(reports(START_URL)[starts]).toMatchObject({
        ItemId: "t4",
        PositionTicks: 290_000_000,
      });
      expect(player.progress).toBe(29);
    },
  );

  // Reported on #2581 by CodeRabbit (review of 3aff77e6a): the replay began at t4's end, its seek still on its way, and
  // a jump to t1 during the wait, then a seek to 31 s there, reported t1's start at 0. The end read belongs to t4 only.
  test("a jump during the wait after a restart at the end reports where the track jumped to plays", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    let answerStop = () => {};
    api.mock.resetHandlers();
    api.mock.onPost(STOPPED_URL).replyOnce(
      () =>
        new Promise((resolve) => {
          answerStop = () => resolve([204]);
        }),
    );
    api.mock.onPost().reply(204);
    const starts = reports(START_URL).length;
    await act(async () => {
      Object.assign(mockNative, { ended: true, position: 30, duration: 30 });
      void mockNative.listeners.get("playback-queue-ended")?.({
        track: 4,
        position: 30,
      });
    });
    await settle();
    await run((p) => p.setIsPlaying(false));
    const native = jest.requireMock("react-native-track-player").default;
    const seekTo = native.seekTo;
    // The item leaves its end, and its position moves only once the seek lands: the replay begins at 30 of 30.
    native.seekTo = async () => {
      mockNative.ended = false;
    };
    try {
      await run((p) => p.togglePlayPause());
    } finally {
      native.seekTo = seekTo;
    }

    await run((p) => p.jumpToIndex(1));
    mockNative.duration = 180;
    await run((p) => p.seek(31));
    await act(async () => answerStop());
    await settle();

    expect(reports(START_URL).slice(starts)).toEqual([
      expect.objectContaining({ ItemId: "t1", PositionTicks: 310_000_000 }),
    ]);
    expect(player.progress).toBe(31);
  });

  // On a slow network the stop's answer took longer than the replay's first 10 s: its heartbeat went out before its
  // start, and the server listed the replay playing before it started (iOS simulator, 6 s each way, 08/12).
  test("a heartbeat while the replay's start waits for the end's stop goes out only after that start", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    let answerStop = () => {};
    api.mock.resetHandlers();
    api.mock.onPost(STOPPED_URL).replyOnce(
      () =>
        new Promise((resolve) => {
          answerStop = () => resolve([204]);
        }),
    );
    api.mock.onPost().reply(204);
    const posts = api.mock.history.post.length;
    await act(async () => {
      Object.assign(mockNative, { ended: true, position: 30, duration: 30 });
      void mockNative.listeners.get("playback-queue-ended")?.({
        track: 4,
        position: 30,
      });
    });
    await settle();
    await run((p) => p.setIsPlaying(false));
    await run((p) => p.togglePlayPause());

    let sent = true;
    await act(async () => {
      sent = player.reportProgress();
    });
    expect(sent).toBe(false);
    await act(async () => answerStop());
    await settle();
    await run((p) => p.reportProgress());

    expect(
      api.mock.history.post.slice(posts).map((request) => request.url),
    ).toEqual([STOPPED_URL, START_URL, PROGRESS_URL]);
  });

  // A queue played during that wait ends the replay, but the hold outlived it: the new queue's heartbeats waited for
  // the end's stop too, ~12 s at 6 s each way (review of 2336dc4cb). Until its own start, it has no session to report.
  test("a queue played while the replay's start waits for the end's stop sends its heartbeat from its start", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    let answerStop = () => {};
    api.mock.resetHandlers();
    api.mock.onPost(STOPPED_URL).replyOnce(
      () =>
        new Promise((resolve) => {
          answerStop = () => resolve([204]);
        }),
    );
    api.mock.onPost().reply(204);
    const posts = api.mock.history.post.length;
    await act(async () => {
      Object.assign(mockNative, { ended: true, position: 30, duration: 30 });
      void mockNative.listeners.get("playback-queue-ended")?.({
        track: 4,
        position: 30,
      });
    });
    await settle();
    await run((p) => p.setIsPlaying(false));
    await run((p) => p.togglePlayPause());

    holdStreams("t1");
    await run((p) => p.playQueue(ALBUM, 1));
    const heartbeat = async () => {
      let sent = false;
      await act(async () => {
        sent = player.reportProgress();
      });
      await settle();
      return sent;
    };
    expect(await heartbeat()).toBe(false);
    await releaseStreams();

    expect(await heartbeat()).toBe(true);
    const sessionReports = () =>
      api.mock.history.post
        .slice(posts)
        .filter((request) =>
          [STOPPED_URL, START_URL, PROGRESS_URL].includes(request.url ?? ""),
        )
        .map((request) => [request.url, JSON.parse(request.data).ItemId]);
    expect(sessionReports()).toEqual([
      [STOPPED_URL, "t4"],
      [START_URL, "t1"],
      [PROGRESS_URL, "t1"],
    ]);
    // The replay it ended reports nothing once the stop is answered.
    await act(async () => answerStop());
    await settle();
    expect(sessionReports()).toHaveLength(3);
  });

  // A Pause from the lock screen during Play's reads cancelled that Play, and the app still showed the track playing
  // (review of dbdf2fa9b).
  test("a Pause from the lock screen while Play reads the player leaves the app paused", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));
    await run((p) => p.togglePlayPause());
    let release = () => {};
    mockNative.beforeProgress = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });

    await act(async () => {
      void player.togglePlayPause();
    });
    await act(async () => pauseNative());
    mockNative.beforeProgress = undefined;
    await act(async () => release());
    await settle();

    expect(mockNative.playing).toBe(false);
    expect(player.isPlaying).toBe(false);
  });

  // That Pause, landing while Play took the ended track back to its start, left the app showing the track's end while
  // the player stood at 0:00 (review of 457818cd2).
  test("a Pause from the lock screen while Play goes back to the start shows the track paused at 0:00", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    await run((p) => p.setProgress(30));
    await queueEnds(30);
    mockNative.onSeek = () => pauseNative();

    await run((p) => p.togglePlayPause());

    expect(mockNative).toMatchObject({ playing: false, position: 0 });
    expect(player.isPlaying).toBe(false);
    expect(player.progress).toBe(0);
  });

  // The replay's track was read as its start began waiting for the end's stop: a jump during that wait still sent the
  // start for the track left (review of dbdf2fa9b).
  test("a jump while the replay's start waits for the end reports the track jumped to", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    let answerStop = () => {};
    api.mock.resetHandlers();
    api.mock.onPost(STOPPED_URL).replyOnce(
      () =>
        new Promise((resolve) => {
          answerStop = () => resolve([204]);
        }),
    );
    api.mock.onPost().reply(204);
    const starts = reports(START_URL).length;
    await act(async () => {
      Object.assign(mockNative, { ended: true, position: 30, duration: 30 });
      void mockNative.listeners.get("playback-queue-ended")?.({
        track: 4,
        position: 30,
      });
    });
    await settle();
    await run((p) => p.setIsPlaying(false));
    await run((p) => p.togglePlayPause());

    await run((p) => p.jumpToIndex(1));
    await act(async () => answerStop());
    await settle();

    expect(reports(START_URL).slice(starts)).toEqual([
      expect.objectContaining({ ItemId: "t1" }),
    ]);
  });

  // A pause while the replay's start waited for the end reached no session, and the start then said the phone was
  // playing (review of 4b95829ae). Paused, the replay is reported at the next Play, as after a seek while paused.
  test("a pause while the replay's start waits for the end reports nothing until the next Play", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    let answerStop = () => {};
    api.mock.resetHandlers();
    api.mock.onPost(STOPPED_URL).replyOnce(
      () =>
        new Promise((resolve) => {
          answerStop = () => resolve([204]);
        }),
    );
    api.mock.onPost().reply(204);
    const starts = reports(START_URL).length;
    await act(async () => {
      Object.assign(mockNative, { ended: true, position: 30, duration: 30 });
      void mockNative.listeners.get("playback-queue-ended")?.({
        track: 4,
        position: 30,
      });
    });
    await settle();
    await run((p) => p.setIsPlaying(false));
    await run((p) => p.togglePlayPause());

    await run((p) => p.togglePlayPause());
    await act(async () => answerStop());
    await settle();
    expect(reports(START_URL)).toHaveLength(starts);

    await run((p) => p.togglePlayPause());
    expect(reports(START_URL)).toHaveLength(starts + 1);
    expect(reports(START_URL)[starts]).toMatchObject({
      ItemId: "t4",
      IsPaused: false,
    });
  });

  // Seen on an iPhone simulator (08/12): after the end of a queue, a track tapped in the album played, and the player
  // turned to playing as the new queue loaded. That read as the last track played again: a start went out for it,
  // which the server showed for 3 s while the phone played the track tapped, with no stop after it.
  test("a track tapped after the end reports its own start, not the last track's", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    await queueEnds(30);
    const starts = reports(START_URL).length;
    holdStreams("t2");

    await run((p) => p.playQueue(ALBUM, 2));
    await run((p) => p.setIsPlaying(true));
    await releaseStreams();

    expect(reports(START_URL).slice(starts)).toEqual([
      expect.objectContaining({ ItemId: "t2" }),
    ]);
    expect(nativeActiveId()).toBe("t2");
    expect(mockNative.playing).toBe(true);
  });

  // Seen on an iPhone simulator (08/12): after the end, a track tapped in the queue stood at 0:00, Play showing, and
  // the server heard its start and then a pause. The player that ran out does not play again on a skip alone.
  test("a track tapped in the queue after the end plays, and reports its start", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    await queueEnds(30);
    const starts = reports(START_URL).length;

    await run((p) => p.jumpToIndex(1));
    await run((p) => p.setIsPlaying(true));

    expect(mockNative).toMatchObject({ playing: true, position: 0 });
    expect(nativeActiveId()).toBe("t1");
    expect(reports(START_URL).slice(starts)).toEqual([
      expect.objectContaining({ ItemId: "t1" }),
    ]);
  });

  // Reported on #2581 by CodeRabbit (review of 3aff77e6a): once its queue ran out, iOS can say paused at 89.894 s of
  // 90 s instead of ended (iPhone, 08/12). Previous went back to 0:00 and a jump to another track, neither playing.
  test.each([
    ["Previous", "t4", () => run((p) => p.previous())],
    ["a jump", "t1", () => run((p) => p.jumpToIndex(1))],
  ])(
    "%s after an end iOS reads as paused plays %s from its start",
    async (_, id, step) => {
      await mount();
      await run((p) => p.playQueue(ALBUM, 4));
      await queueEnds(90);
      // The end's event came, then a paused state short of the duration.
      Object.assign(mockNative, { ended: false, position: 89.894 });
      noteNativeQueueRanOut(true);
      try {
        await step();
      } finally {
        noteNativeQueueRanOut(false);
      }

      expect(mockNative).toMatchObject({ playing: true, position: 0 });
      expect(nativeActiveId()).toBe(id);
    },
  );

  // The end left the session without a play session id: closing the mini player during the replay sent no stop, and
  // the server listed the phone playing.
  test("closing the player during a replay after the end reports its stop", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    await queueEnds(30);
    await run((p) => p.togglePlayPause());

    await run((p) => p.stop());

    expect(reports(STOPPED_URL)).toHaveLength(2);
    expect(reports(STOPPED_URL)[1]).toMatchObject({ ItemId: "t4" });
  });

  // Seen on an iPhone simulator (08/12, twice): the mini player closed after the end, and its reset read as playing
  // for a moment. The app reported the last track played again and nothing after: the server listed it for good.
  test("closing the player after the end reports no replay when its reset reads as playing", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    await queueEnds(30);
    const starts = reports(START_URL).length;
    let releaseReset = () => {};
    mockNative.onReset = () =>
      new Promise<void>((resolve) => {
        releaseReset = resolve;
      });

    await act(async () => {
      void player.stop();
    });
    await settle();
    await run((p) => p.setIsPlaying(true));
    await act(async () => releaseReset());
    await settle();

    expect(reports(START_URL)).toHaveLength(starts);
    expect(reports(STOPPED_URL)).toHaveLength(1);
  });

  // Seen on an Android emulator (08/12): after a replay, a track tapped in the album started with no stop of the one
  // playing, and the server never heard it end. A replay's session has no play session id, as on closing the player.
  const replayByPlay = async () => run((p) => p.togglePlayPause());
  const replayByJump = async () => {
    await run((p) => p.jumpToIndex(1));
    await run((p) => p.setIsPlaying(true));
  };
  test.each([
    [
      "a track tapped",
      replayByPlay,
      async () => run((p) => p.playTrack(ALBUM[1], ALBUM)),
      "t4",
    ],
    [
      "a queue played",
      replayByPlay,
      async () => run((p) => p.playQueue(ALBUM, 1)),
      "t4",
    ],
    ["Previous", replayByPlay, async () => run((p) => p.previous()), "t4"],
    [
      "a track tapped once paused",
      replayByJump,
      async () => {
        await run((p) => p.togglePlayPause());
        await run((p) => p.playTrack(ALBUM[3], ALBUM));
      },
      "t1",
    ],
    [
      "a queue played once the replay moved on by itself",
      replayByJump,
      async () => {
        mockNative.activeIndex = 2;
        await run((p) => p.syncFromTrackPlayer());
        await run((p) => p.playQueue(ALBUM, 4));
      },
      "t2",
    ],
    ["Next", replayByJump, async () => run((p) => p.next()), "t1"],
    [
      "a jump in the queue",
      replayByJump,
      async () => run((p) => p.jumpToIndex(3)),
      "t1",
    ],
  ])(
    "%s during a replay after the end reports the stop of the track it leaves",
    async (_, replay, step, leftId) => {
      await mount();
      await run((p) => p.playQueue(ALBUM, 4));
      await queueEnds(30);
      await replay();

      await step();

      expect(reports(STOPPED_URL).slice(1)).toEqual([
        expect.objectContaining({ ItemId: leftId }),
      ]);
    },
  );

  // The track left already had its stop at the end, even when the replay's start lands while the jump waits for Play.
  test("a jump after the end whose replay starts during the jump reports no second stop", async () => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 4));
    await queueEnds(30);
    let releasePlay = () => {};
    mockNative.onPlay = () =>
      new Promise<void>((resolve) => {
        releasePlay = resolve;
      });

    await act(async () => {
      void player.jumpToIndex(1);
    });
    await settle();
    mockNative.onPlay = undefined;
    await run((p) => p.setIsPlaying(true));
    await act(async () => releasePlay());
    await settle();

    expect(reports(START_URL).at(-1)).toMatchObject({ ItemId: "t1" });
    expect(reports(STOPPED_URL)).toHaveLength(1);
  });

  // A downloaded track's session has no play session id either.
  test("Next on a downloaded track reports its stop once", async () => {
    mockLocalPaths.set("t0", "file:///music/t0.flac");
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));

    await run((p) => p.next());

    expect(reports(STOPPED_URL)).toEqual([
      expect.objectContaining({ ItemId: "t0" }),
    ]);
  });

  test.each([
    // The rest of the queue is still being added behind the track that ended.
    [
      "the native queue still loads",
      async () => {
        holdStreams("t1");
        await run((p) => p.playQueue(ALBUM, 0));
      },
    ],
    // The receiver plays the queue and reports its own stop.
    [
      "the queue plays on the receiver",
      async () => {
        await run((p) => p.playQueue(ALBUM, 4));
        await connectCast();
        await settle();
        await receiverLoads("t4");
      },
    ],
  ])("an end while %s reports no stop", async (_, start) => {
    await mount();
    await start();
    const stopsBefore = reports(STOPPED_URL).length;

    await queueEnds(30);

    expect(reports(STOPPED_URL)).toHaveLength(stopsBefore);
    await releaseStreams();
  });

  // A pause the user makes, a track change and the wrap of a repeated queue go on in the same session.
  test.each([
    ["a pause", async () => run((p) => p.togglePlayPause())],
    [
      "the next track",
      async () => {
        mockNative.activeIndex = 1;
        await run((p) => p.syncFromTrackPlayer());
      },
    ],
    [
      "a repeated queue's wrap",
      async () => {
        await run((p) => p.setRepeatMode("all"));
        mockNative.activeIndex = 4;
        await run((p) => p.syncFromTrackPlayer());
        mockNative.activeIndex = 0;
        await run((p) => p.syncFromTrackPlayer());
      },
    ],
  ])("%s reports no stop", async (_, step) => {
    await mount();
    await run((p) => p.playQueue(ALBUM, 0));

    await step();

    expect(reports(STOPPED_URL)).toHaveLength(0);
  });
});

// Reported on #2532 (D3): a stopped book gives the player up to no one, and
// music only put its own buttons back when it took the player from a book, so
// the lock screen kept the book's jumps, which do nothing for a song.
describe("MusicPlayerProvider after an audiobook stopped", () => {
  // The owner is module state: the next spec starts from music's.
  afterEach(() => {
    claimAudioOwner("music");
    releaseAudioOwner("music");
  });

  /** Music played, then a book took the player at its own speed and stopped. */
  const stopABookAfterMusic = async () => {
    await mount();
    await run((p) => p.playQueue([TRACK]));
    await act(async () => {
      claimAudioOwner("audiobook");
      mockNative.rate = 1.5;
      releaseAudioOwner("audiobook");
    });
    mockNative.options = [];
  };

  test("playing a queue puts music's lock screen buttons back", async () => {
    await stopABookAfterMusic();

    await run((p) => p.playQueue([TRACK]));

    expect(mockNative.options.at(-1)).toEqual(
      expect.arrayContaining(["next", "previous"]),
    );
  });

  test("playing a queue puts the speed back to normal", async () => {
    await stopABookAfterMusic();

    await run((p) => p.playQueue([TRACK]));

    expect(mockNative.rate).toBe(1);
  });

  // Found reviewing the D3 and D4 fixes: only the first of two quick starts
  // saw the book, and the newer one, the one that goes on, had nothing to undo.
  test("two quick starts still put music's buttons and speed back", async () => {
    await stopABookAfterMusic();

    await run((p) => Promise.all([p.playQueue([TRACK]), p.playQueue(ALBUM)]));

    expect(mockNative.options.at(-1)).toEqual(
      expect.arrayContaining(["next", "previous"]),
    );
    expect(mockNative.rate).toBe(1);
  });

  // Reported on #2532 by CodeRabbit: on Android a book the service played on
  // is joined at launch, and music's own setup then put its buttons over it.
  test("a queue restored while a book holds the player leaves the book's buttons", async () => {
    persistQueue(ALBUM, 2);
    claimAudioOwner("audiobook");

    await mount();

    expect(mockNative.initialized).toBe(true);
    expect(mockNative.options).toEqual([]);
  });

  // Reported on #2532 by CodeRabbit: a book taking the player while music put
  // its own options back got music's repeat mode and normal speed after its own.
  test("a book that takes the player while music restores it keeps its repeat and speed", async () => {
    await stopABookAfterMusic();
    const repeatsBefore = mockNative.repeatModes.length;
    mockNative.onOptions = async () => {
      mockNative.onOptions = undefined;
      claimAudioOwner("audiobook");
      mockNative.rate = 1.25;
    };

    await run((p) => p.playQueue([TRACK]));

    expect(mockNative.rate).toBe(1.25);
    expect(mockNative.repeatModes).toHaveLength(repeatsBefore);
  });

  // Reported on #2532 by CodeRabbit: a downloaded track, played without a play
  // session id, was left playing on the server when a book took the player.
  test.each([
    ["streamed", null],
    ["downloaded", "file:///music/t0.flac"],
  ])(
    "a %s track a book takes the player from is reported stopped",
    async (_, path) => {
      if (path) mockLocalPaths.set("t0", path);
      await mount();
      await run((p) => p.playQueue(ALBUM, 0));

      await act(async () => {
        claimAudioOwner("audiobook");
      });
      await settle();

      expect(reports(STOPPED_URL)).toEqual([
        expect.objectContaining({ ItemId: "t0" }),
      ]);
    },
  );

  // Reported on #2532 by CodeRabbit: a music start that failed after taking
  // the player from a book left the book playing on, with no controls in the
  // app.
  test("a music start that fails after taking the player from a book stops the book", async () => {
    await mount();
    await act(async () => {
      claimAudioOwner("audiobook");
    });
    mockNative.queue = [{ id: "b0", url: "https://server/b0" } as NativeTrack];
    mockNative.activeIndex = 0;
    mockNative.playing = true;
    mockStream.missing.add(TRACK.Id!);

    await run((p) => p.playQueue([TRACK]));

    expect(mockNative.queue).toEqual([]);
    expect(mockNative.playing).toBe(false);
  });

  // Reported reviewing #2532: a second start, quick behind the first, found
  // the book's buttons already put back and did not stop the book's parts
  // when it failed in turn.
  test("a second quick music start that fails stops the book too", async () => {
    await mount();
    await act(async () => {
      claimAudioOwner("audiobook");
    });
    mockNative.queue = [{ id: "b0", url: "https://server/b0" } as NativeTrack];
    mockNative.activeIndex = 0;
    mockNative.playing = true;
    holdStreams(ALBUM[0].Id!);
    mockStream.missing.add(TRACK.Id!);

    await act(async () => {
      player.playQueue([ALBUM[0]]);
    });
    await settle();
    await run((p) => p.playQueue([TRACK]));
    await releaseStreams();

    expect(mockNative.queue).toEqual([]);
    expect(mockNative.playing).toBe(false);
  });

  // Reported on #2532 by CodeRabbit: a stop while music's player setup was
  // still running reset the player once it ended, a book's queue loaded in
  // between with it.
  test("a stop during music's setup leaves a book loaded meanwhile", async () => {
    await mount();
    let finishSetup = () => {};
    mockNative.onOptions = () =>
      new Promise<void>((resolve) => {
        mockNative.onOptions = undefined;
        finishSetup = resolve;
      });
    await act(async () => {
      player.playQueue([TRACK]);
    });
    await run((p) => p.stop());

    await act(async () => {
      claimAudioOwner("audiobook");
      await editNativeQueue(async () => {
        mockNative.queue = [
          { id: "b0", url: "https://server/b0" } as NativeTrack,
        ];
      });
    });
    await act(async () => finishSetup());
    await settle();

    expect(mockNative.queue.map((track) => track.id)).toEqual(["b0"]);
  });

  test("music playing on from itself does not set its buttons again", async () => {
    await mount();
    await run((p) => p.playQueue([TRACK]));
    mockNative.options = [];

    await run((p) => p.playQueue(ALBUM));

    expect(mockNative.options).toEqual([]);
  });
});
