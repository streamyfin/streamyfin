import type {
  BaseItemDto,
  DeviceProfile,
} from "@jellyfin/sdk/lib/generated-client/models";
import { act, render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { Platform, Text } from "react-native";
import { audioStorageEvents } from "@/providers/AudioStorage";
import {
  handleAudiobookPlaybackState,
  handleAudiobookProgress,
  handleAudiobookRemoteJump,
  handleAudiobookRemotePause,
  handleAudiobookRemotePlay,
  handleAudiobookRemoteSeek,
  handleAudiobookRemoteStop,
  resetAudiobookPlaybackForTests,
} from "@/services/AudiobookPlayback";
import {
  claimAudioOwner,
  getAudioOwner,
  onAudioClaim,
  releaseAudioOwner,
} from "@/services/audioOwner";
import { resetTrackPlayerSetupForTests } from "@/services/trackPlayerSetup";
import { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { watchVideoStart } from "@/test-utils/videoStart";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { type Audiobook, bookFromParts } from "@/utils/audiobooks/books";
import { autoRewindSeconds } from "@/utils/audiobooks/sleepTimer";
import {
  getLocalProgress,
  loadSession,
  saveSession,
  setLocalProgress,
} from "@/utils/audiobooks/storage";
import { editNativeQueue } from "@/utils/music/nativeQueue";
import {
  AudiobookPlayerProvider,
  useAudiobookPlayer,
  useAudiobookProgress,
} from "./AudiobookPlayerProvider";

type Listener = (event: Record<string, unknown>) => void;

/** The native player: its queue, every call that changes it, and its listeners. */
const mockNative = {
  queue: [] as { id: string; url: string; audiobookId?: string }[],
  /** What the player plays when the app starts, as a service left it. */
  active: { index: undefined as number | undefined, position: 0, state: "" },
  calls: [] as string[],
  listeners: new Map<string, Listener[]>(),
  /** Calls that reject, by name. */
  failing: new Set<string>(),
  /** Holds the playback state read until it settles. */
  heldState: null as Promise<void> | null,
  heldRate: null as Promise<void> | null,
  /** The options the player was last given. */
  options: null as { capabilities?: number[] } | null,
};

// The package is installed from git with `main` pointing at a build output it
// does not ship, so only Metro (through the `react-native` field) resolves it.
jest.mock(
  "react-native-track-player",
  () => {
    const record =
      (name: string) =>
      async (...args: unknown[]) => {
        mockNative.calls.push(
          args.length && typeof args[0] !== "object"
            ? `${name}(${args.join(",")})`
            : name,
        );
        if (mockNative.failing.has(name)) throw new Error(`${name} failed`);
      };
    return {
      __esModule: true,
      Capability: {
        Play: 0,
        Pause: 1,
        Stop: 2,
        SeekTo: 3,
        JumpForward: 4,
        JumpBackward: 5,
        SkipToNext: 6,
        SkipToPrevious: 7,
      },
      RepeatMode: { Off: 0, Track: 1, Queue: 2 },
      PitchAlgorithm: { Voice: 2 },
      State: {
        Playing: "playing",
        Paused: "paused",
        Buffering: "buffering",
        Loading: "loading",
      },
      Event: {
        PlaybackActiveTrackChanged: "playback-active-track-changed",
        PlaybackState: "playback-state",
        PlaybackQueueEnded: "playback-queue-ended",
        PlaybackProgressUpdated: "playback-progress-updated",
        PlaybackError: "playback-error",
      },
      default: {
        setupPlayer: record("setupPlayer"),
        updateOptions: async (options: { capabilities?: number[] }) => {
          mockNative.options = options;
        },
        setRepeatMode: record("setRepeatMode"),
        setVolume: async () => undefined,
        play: record("play"),
        pause: record("pause"),
        setRate: async (rate: number) => {
          await record("setRate")(rate);
          await mockNative.heldRate;
        },
        seekTo: record("seekTo"),
        updateMetadataForTrack: async () => undefined,
        reset: async () => {
          mockNative.calls.push("reset");
          mockNative.queue = [];
        },
        add: async (track: { id: string; url: string }, index?: number) => {
          mockNative.calls.push(`add(${track.id})`);
          if (
            mockNative.failing.has("add") ||
            mockNative.failing.has(`add(${track.url})`)
          ) {
            throw new Error("add failed");
          }
          if (index === undefined) mockNative.queue.push(track);
          else mockNative.queue.splice(index, 0, track);
        },
        skip: record("skip"),
        seekBy: record("seekBy"),
        getQueue: async () => [...mockNative.queue],
        getActiveTrackIndex: async () => mockNative.active.index,
        getActiveTrack: async () =>
          mockNative.active.index === undefined
            ? undefined
            : mockNative.queue[mockNative.active.index],
        getProgress: async () => ({ position: mockNative.active.position }),
        getPlaybackState: async () => {
          await mockNative.heldState;
          return { state: mockNative.active.state };
        },
        remove: async (indexes: number | number[]) => {
          mockNative.calls.push(`remove(${indexes})`);
          const sorted = [indexes].flat().sort((a, b) => b - a);
          for (const index of sorted) mockNative.queue.splice(index, 1);
        },
        addEventListener: (event: string, listener: Listener) => {
          const list = mockNative.listeners.get(event) ?? [];
          list.push(listener);
          mockNative.listeners.set(event, list);
          return {
            remove: () => {
              mockNative.listeners.set(
                event,
                (mockNative.listeners.get(event) ?? []).filter(
                  (l) => l !== listener,
                ),
              );
            },
          };
        },
      },
    };
  },
  { virtual: true },
);

/** Parts the server gives no stream for. */
const mockUnavailable = new Set<string>();
/**
 * Holds every stream read until it settles, to act while a part loads; keeps
 * the device profile each read asked with.
 */
const mockStreams = {
  held: null as Promise<void> | null,
  /** Holds one part's stream read only. */
  heldPart: null as { itemId: string; until: Promise<void> } | null,
  profiles: [] as unknown[],
};

jest.mock("@/utils/jellyfin/audio/getAudioStreamUrl", () => ({
  getAudioStreamUrl: async (
    _api: unknown,
    _userId: string,
    itemId: string,
    profile?: unknown,
  ) => {
    mockStreams.profiles.push(profile);
    await mockStreams.held;
    if (mockStreams.heldPart?.itemId === itemId) {
      await mockStreams.heldPart.until;
    }
    return mockUnavailable.has(itemId)
      ? null
      : {
          url: `https://jellyfin.example.com/Audio/${itemId}/stream`,
          sessionId: `session-${itemId}`,
          mediaSource: { Id: itemId, Container: "m4b" },
          isTranscoding: false,
        };
  },
}));
jest.mock("@/providers/AudioStorage", () => {
  const { EventEmitter } = jest.requireActual("eventemitter3");
  return {
    audioStorageEvents: new EventEmitter(),
    initAudioStorage: async () => undefined,
    getLocalPath: () => null,
    isDownloading: () => false,
    downloadTrack: async () => undefined,
  };
});
jest.mock("@/providers/NetworkStatusProvider", () => ({
  useNetworkStatus: () => ({ isConnected: true, serverConnected: true }),
}));

const HOUR = 3600;
const ticks = (seconds: number) => seconds * 10_000_000;

const part = (
  id: string,
  userData: Partial<NonNullable<BaseItemDto["UserData"]>> = {},
): BaseItemDto => ({
  Id: id,
  Name: id,
  Type: "AudioBook",
  ServerId: "server",
  ParentId: "folder",
  RunTimeTicks: ticks(HOUR),
  UserData: { Key: id, ...userData },
});

const api = makeApi();
const START_URL = "https://jellyfin.example.com/Sessions/Playing";
const STOP_URL = "https://jellyfin.example.com/Sessions/Playing/Stopped";
const PROGRESS_URL = "https://jellyfin.example.com/Sessions/Playing/Progress";

const fire = async (event: string, payload: Record<string, unknown>) => {
  await act(async () => {
    for (const listener of mockNative.listeners.get(event) ?? []) {
      listener(payload);
    }
  });
  await settle();
};

const settle = async () => {
  for (let i = 0; i < 20; i++) {
    await act(async () => {});
  }
};

type Player = ReturnType<typeof useAudiobookPlayer>;
let player: Player;
let position = 0;

const Probe = () => {
  player = useAudiobookPlayer();
  position = useAudiobookProgress().position;
  return <Text>{player.book?.title ?? "none"}</Text>;
};

const mount = async () => {
  await render(
    <QueryWrapper>
      <AudiobookPlayerProvider>
        <Probe />
      </AudiobookPlayerProvider>
    </QueryWrapper>,
  );
  await settle();
};

const run = async (action: (player: Player) => unknown) => {
  await act(async () => {
    await action(player);
  });
  await settle();
};

const reported = (url: string) =>
  (api.mock.history.post ?? [])
    .filter((request) => request.url === url)
    .map((request) => JSON.parse(request.data).ItemId);

beforeEach(() => {
  clearMmkv();
  resetTrackPlayerSetupForTests();
  mockNative.queue = [];
  mockNative.active = { index: undefined, position: 0, state: "" };
  mockNative.calls = [];
  mockNative.failing.clear();
  mockNative.heldState = null;
  mockNative.heldRate = null;
  mockNative.options = null;
  mockUnavailable.clear();
  mockStreams.held = null;
  mockStreams.heldPart = null;
  mockStreams.profiles = [];
  api.mock.reset();
  api.mock.resetHistory();
  api.mock.onPost().reply(204);
  getDefaultStore().set(apiAtom, api);
  getDefaultStore().set(userAtom, { Id: "user", ServerId: "server" });
});

afterEach(() => {
  // A fresh owner for the next test.
  claimAudioOwner("music");
});

describe("playing a book", () => {
  test("starts where the server has it and queues the parts after", async () => {
    const book = bookFromParts([
      part("p1", { Played: true, LastPlayedDate: "2026-11-01T10:00:00Z" }),
      part("p2", {
        PlaybackPositionTicks: ticks(600),
        LastPlayedDate: "2026-11-02T10:00:00Z",
      }),
      part("p3"),
    ]);
    await mount();
    await run((p) => p.playBook(book));

    expect(mockNative.calls).toEqual(
      expect.arrayContaining([
        "reset",
        "add(p2)",
        "seekTo(600)",
        "play",
        "setRate(1)",
        "add(p3)",
      ]),
    );
    expect(mockNative.queue.map((track) => track.id)).toEqual(["p2", "p3"]);
    expect(getAudioOwner()).toBe("audiobook");
    expect(player.isLive).toBe(true);
    expect(player.partIndex).toBe(1);
    expect(position).toBe(HOUR + 600);
    expect(reported(START_URL)).toEqual(["p2"]);
  });

  // Reported by the iPhone bench of #2532 (D2): on a slow stream, iOS let go
  // of the Play of a book loaded at a place as it seeked there: the book
  // stayed paused, its pause reported, until a second tap.
  test("a Play the player lets go of before the book moved plays again", async () => {
    const book = bookFromParts([
      part("p1", { PlaybackPositionTicks: ticks(1245) }),
    ]);
    await mount();
    await run((p) => p.playBook(book));
    await fire("playback-state", { state: "playing" });
    mockNative.calls = [];

    await fire("playback-state", { state: "ready" });

    expect(mockNative.calls).toEqual(["play"]);
    expect(player.isPlaying).toBe(true);
    expect(reported(PROGRESS_URL)).toEqual([]);

    // Once it played on from there, a stop from outside (headphones
    // unplugged) is a pause.
    await fire("playback-progress-updated", { position: 1247, track: 0 });
    await fire("playback-state", { state: "paused" });
    expect(mockNative.calls).toEqual(["play"]);
    expect(player.isPlaying).toBe(false);
  });

  // CodeRabbit on #2532: a place picked before the book played on from the
  // load's kept its Play, so headphones unplugged there did not pause it.
  test("a place picked right after the load leaves a stop from outside a pause", async () => {
    const book = bookFromParts([
      part("p1", { PlaybackPositionTicks: ticks(1245) }),
    ]);
    await mount();
    await run((p) => p.playBook(book));
    await fire("playback-state", { state: "playing" });
    await run((p) => p.seekTo(300));
    await fire("playback-progress-updated", { position: 310, track: 0 });
    mockNative.calls = [];

    await fire("playback-state", { state: "paused" });

    expect(mockNative.calls).toEqual([]);
    expect(player.isPlaying).toBe(false);
  });

  // Reported by the iPhone bench of #2532 on a slow stream: a place picked
  // while the book played (a bookmark, the bar) played a second there and
  // stopped, as a load's Play did (D2).
  test.each([
    ["in another part", HOUR + 24, "skip(1,24)"],
    ["in the part playing", 1742, "seekTo(1742)"],
  ])(
    "a Play the player lets go of after a place picked %s plays again",
    async (_where, place, call) => {
      await mount();
      await run((p) => p.playBook(bookFromParts([part("p1"), part("p2")])));
      await fire("playback-state", { state: "playing" });
      await run((p) => p.seekTo(place));
      expect(mockNative.calls).toContain(call);
      mockNative.calls = [];
      api.mock.resetHistory();

      await fire("playback-state", { state: "ready" });

      expect(mockNative.calls).toEqual(["play"]);
      expect(player.isPlaying).toBe(true);
      expect(reported(PROGRESS_URL)).toEqual([]);

      // Once it played on from there, a stop from outside is a pause.
      await fire("playback-progress-updated", {
        position: (place % HOUR) + 2,
        track: place >= HOUR ? 1 : 0,
      });
      await fire("playback-state", { state: "paused" });
      expect(mockNative.calls).toEqual(["play"]);
      expect(player.isPlaying).toBe(false);
    },
  );

  test("a place picked while the book is paused leaves it paused", async () => {
    await mount();
    await run((p) => p.playBook(bookFromParts([part("p1"), part("p2")])));
    await fire("playback-state", { state: "playing" });
    await run((p) => p.pause());
    await run((p) => p.seekTo(1742));
    mockNative.calls = [];

    await fire("playback-state", { state: "ready" });

    expect(mockNative.calls).toEqual([]);
    expect(player.isPlaying).toBe(false);
  });

  // Decided on #2532 (A1): Android 13 and later show a session's previous
  // and next, never its jumps, so a book's notification had Pause alone.
  // They move by chapter. An iPhone's lock screen shows one pair: the jumps.
  describe("its notification", () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    test.each([
      ["android", true],
      ["ios", false],
    ] as const)("on %s has chapter buttons: %s", async (os, chapters) => {
      const { Capability } = jest.requireMock("react-native-track-player");
      jest.replaceProperty(Platform, "OS", os);
      await mount();
      await run((p) => p.playBook(bookFromParts([part("p1"), part("p2")])));

      const capabilities = mockNative.options?.capabilities ?? [];
      expect(capabilities).toEqual(
        expect.arrayContaining([
          Capability.JumpBackward,
          Capability.JumpForward,
        ]),
      );
      expect(
        [Capability.SkipToPrevious, Capability.SkipToNext].map((c) =>
          capabilities.includes(c),
        ),
      ).toEqual([chapters, chapters]);
    });
  });

  // AVPlayer plays a progressive transcode at 1x only (jest-expo runs as iOS).
  test("asks for its parts with a profile that transcodes over HLS", async () => {
    await mount();
    await run((p) => p.playBook(bookFromParts([part("p1"), part("p2")])));

    const protocols = mockStreams.profiles.map(
      (profile) =>
        (profile as DeviceProfile | undefined)?.TranscodingProfiles?.find(
          (transcode) => transcode.Type === "Audio",
        )?.Protocol,
    );
    expect(protocols.length).toBeGreaterThan(0);
    expect(new Set(protocols)).toEqual(new Set(["hls"]));
  });

  test("tells how the part playing plays, the next one once it plays", async () => {
    const book = bookFromParts([part("p1"), part("p2")]);
    await mount();
    await run((p) => p.playBook(book));
    expect(player.partMedia).toEqual({
      mediaSource: { Id: "p1", Container: "m4b" },
      method: "DirectStream",
    });

    await fire("playback-active-track-changed", {
      index: 1,
      lastPosition: HOUR,
    });

    expect(player.partMedia?.mediaSource?.Id).toBe("p2");
  });

  test("a part ending reports it and starts the next", async () => {
    const book = bookFromParts([part("p1"), part("p2")]);
    await mount();
    await run((p) => p.playBook(book));
    api.mock.resetHistory();

    await fire("playback-active-track-changed", {
      index: 1,
      lastPosition: HOUR,
    });

    expect(reported(STOP_URL)).toEqual(["p1"]);
    expect(reported(START_URL)).toEqual(["p2"]);
    expect(player.partIndex).toBe(1);
  });

  test("seeking back before the part it started on reloads from there", async () => {
    const book = bookFromParts([
      part("p1"),
      part("p2", {
        PlaybackPositionTicks: ticks(60),
        LastPlayedDate: "2026-11-02T10:00:00Z",
      }),
    ]);
    await mount();
    await run((p) => p.playBook(book));
    mockNative.calls = [];

    await run((p) => p.seekTo(120));

    expect(
      mockNative.calls.filter((call) => !call.startsWith("setRepeatMode")),
    ).toEqual(expect.arrayContaining(["reset", "add(p1)", "seekTo(120)"]));
    expect(mockNative.queue.map((track) => track.id)).toEqual(["p1", "p2"]);
    expect(player.partIndex).toBe(0);
  });

  // Reported on #2532 by CodeRabbit: a refused native call was taken for
  // one that worked.
  test("a part the player refuses to skip to leaves the book where it was", async () => {
    await mount();
    await run((p) => p.playBook(bookFromParts([part("p1"), part("p2")])));
    await fire("playback-progress-updated", { position: 200, track: 0 });
    mockNative.failing.add("skip");
    api.mock.resetHistory();

    await run((p) => p.seekTo(HOUR + 100));

    expect(player.partIndex).toBe(0);
    expect(position).toBe(200);
    expect(reported(START_URL)).toEqual([]);
  });

  test("a play the player refuses leaves Play to tap again", async () => {
    await mount();
    await run((p) => p.playBook(bookFromParts([part("p1")])));
    await run((p) => p.pause());
    mockNative.failing.add("play");

    await run((p) => p.play());

    expect(player.isPlaying).toBe(false);
  });

  // A film playing out of sight in its picture in picture window lets go, as for a start.
  test("resuming a paused book says it plays, as a start does", async () => {
    await mount();
    await run((p) => p.playBook(bookFromParts([part("p1")])));
    await run((p) => p.pause());
    const heard: string[] = [];
    const stop = onAudioClaim((owner) => heard.push(owner));
    try {
      await run((p) => p.play());
    } finally {
      stop();
    }

    expect(player.isPlaying).toBe(true);
    expect(heard).toEqual(["audiobook"]);
  });

  // A late rate change used to pause the Play that followed a Pause.
  test.each(["resume", "book load"])(
    "a delayed rate change leaves a newer %s playing",
    async (next) => {
      await mount();
      await run((p) => p.playBook(bookFromParts([part("p1")])));
      await run((p) => p.pause());
      mockNative.calls = [];
      let release = () => {};
      mockNative.heldRate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await run((p) => {
        void p.play();
      });
      expect(mockNative.calls).toEqual(["play", "setRate(1)"]);
      mockNative.heldRate = null;
      await run((p) => p.pause());
      if (next === "resume") await run((p) => p.play());
      else await run((p) => p.playBook(bookFromParts([part("p2")])));

      await act(async () => release());
      await settle();
      expect(player.isPlaying).toBe(true);
      expect(
        mockNative.calls.filter((call) => call === "play" || call === "pause"),
      ).toEqual(["play", "pause", "play"]);
    },
  );

  test("skipping within the part playing only seeks", async () => {
    const book = bookFromParts([part("p1")]);
    await mount();
    await run((p) => p.playBook(book));
    await fire("playback-progress-updated", { position: 100, track: 0 });
    mockNative.calls = [];

    await run((p) => p.skipBy(-15));

    expect(mockNative.calls).toEqual(["seekTo(85)"]);
  });
});

// Reported on #2532 (D1): the library list asks for no chapters, so a book
// played from a card's menu had one chapter, and no author from People.
describe("a book from a library list", () => {
  // The SDK puts the query in the URL.
  const ITEMS = /^https:\/\/jellyfin\.example\.com\/Items\?/;
  const twoChapters = [
    { Name: "One", StartPositionTicks: 0 },
    { Name: "Two", StartPositionTicks: ticks(600) },
  ];
  const itemRequests = () =>
    (api.mock.history.get ?? []).filter((request) =>
      ITEMS.test(request.url ?? ""),
    );

  test("reads its chapters and people before it plays", async () => {
    api.mock.onGet(ITEMS).reply(200, {
      Items: [
        {
          ...part("p1"),
          Chapters: twoChapters,
          People: [{ Name: "Jules Verne", Type: "Author" }],
        },
      ],
    });
    await mount();

    await run((p) => p.playBook(bookFromParts([part("p1")])));

    expect(player.chapters.map((chapter) => chapter.title)).toEqual([
      "One",
      "Two",
    ]);
    expect(player.book?.authors).toEqual(["Jules Verne"]);
    expect(itemRequests()[0]?.url).toContain("ids=p1");
  });

  test("plays with what it has when the server cannot tell more", async () => {
    api.mock.onGet(ITEMS).networkError();
    await mount();

    await run((p) => p.playBook(bookFromParts([part("p1")])));

    expect(player.isLive).toBe(true);
    expect(player.chapters).toHaveLength(1);
  });

  test("a book read with its chapters is not read again", async () => {
    await mount();

    await run((p) =>
      p.playBook(bookFromParts([{ ...part("p1"), Chapters: twoChapters }])),
    );

    expect(itemRequests()).toEqual([]);
    expect(player.chapters).toHaveLength(2);
  });
});

// Reported on #2532 (D11): a chapter or a bookmark tapped on the loaded book,
// paused for a while, started 5 to 30 seconds early, in the chapter before.
describe("resuming after a pause", () => {
  const seeks = () => mockNative.calls.filter((c) => c.startsWith("seekTo"));
  const book = bookFromParts([{ ...part("p1"), Chapters: [] }]);

  const pausedFifteenMinutes = async (book: Audiobook) => {
    await mount();
    await run((p) => p.playBook(book));
    await fire("playback-progress-updated", { position: 900, track: 0 });
    await run((p) => p.pause());
    const now = Date.now();
    jest.spyOn(Date, "now").mockReturnValue(now + 15 * 60_000);
    mockNative.calls = [];
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test.each([
    [
      "tapped on the book's page",
      (p: Player) => p.playBook(book, { position: 600 }),
    ],
    [
      "picked in the player, then played",
      async (p: Player) => {
        await p.seekTo(600);
        await p.play();
      },
    ],
  ])("a chapter %s starts at the chapter", async (_label, action) => {
    await pausedFifteenMinutes(book);

    await run(action);

    expect(seeks()).toEqual(["seekTo(600)"]);
    expect(mockNative.calls).toContain("play");
  });

  // Reported on #2532 by CodeRabbit: the lock screen's play went straight
  // to the native player, past the rewind.
  test.each([
    ["in the app", (p: Player) => p.play()],
    ["from the lock screen", () => handleAudiobookRemotePlay()],
  ])("play %s steps back by the pause's length", async (_label, action) => {
    await pausedFifteenMinutes(book);

    await run(action);

    expect(seeks()).toEqual(["seekTo(885)"]);
  });

  // Reported by the iPhone bench of #2532: AVPlayer tells the time on a
  // jump, so the rewind's came before Play was through and was told to the
  // server as a pause; the server showed the book paused ten seconds.
  test("the time told by the rewind is not a pause", async () => {
    await pausedFifteenMinutes(book);
    const native = jest.requireMock("react-native-track-player").default;
    const seekTo = native.seekTo;
    jest.spyOn(native, "seekTo").mockImplementation(async (...args) => {
      await seekTo(...args);
      for (const listener of mockNative.listeners.get(
        "playback-progress-updated",
      ) ?? []) {
        listener({ position: args[0], track: 0 });
      }
    });
    api.mock.resetHistory();
    const told = () =>
      (api.mock.history.post ?? [])
        .filter((request) => request.url === PROGRESS_URL)
        .map((request) => JSON.parse(request.data).IsPaused);

    await run((p) => p.play());
    await fire("playback-progress-updated", { position: 886, track: 0 });

    expect(seeks()).toEqual(["seekTo(885)"]);
    expect(told()).toEqual([false]);
  });
});

// Reported on #2532 (D10): a book that failed to load left what played before
// it playing, music or another book, with nothing left in the app to pause it.
describe("a book that fails to load", () => {
  test.each([
    [
      "music",
      async () => {
        mockNative.queue = [{ id: "song", url: "song" }];
      },
    ],
    ["another book", () => run((p) => p.playBook(bookFromParts([part("a1")])))],
  ])("stops %s, and play tries the book again", async (_label, before) => {
    await mount();
    await before();
    mockUnavailable.add("b1");

    await run((p) => p.playBook(bookFromParts([part("b1")])));

    expect(mockNative.queue).toEqual([]);
    expect(player.isPlaying).toBe(false);

    mockUnavailable.delete("b1");
    await run((p) => p.togglePlayPause());

    expect(mockNative.queue.map((track) => track.id)).toEqual(["b1"]);
  });
});

describe("the end of a book", () => {
  test("plays the next book in the queue", async () => {
    const first = bookFromParts([part("a1")]);
    const second = bookFromParts([part("b1")]);
    await mount();
    await run((p) => p.playBook(first));
    await run((p) => p.addToQueue(second));
    expect(player.queue.map((book) => book.id)).toEqual(["b1"]);

    await fire("playback-queue-ended", { track: 0, position: HOUR });

    expect(player.book?.id).toBe("b1");
    expect(player.queue).toEqual([]);
    expect(getLocalProgress("server:user", "a1")?.finished).toBe(true);
    // Its end is told once, not again by the next book's load.
    expect(reported(STOP_URL)).toEqual(["a1"]);
  });

  // Reported on #2532 by CodeRabbit: the last report can come a second before
  // the end, too early for the timer, and the next book played on past it.
  test("an end of chapter timer ends with it, and the next book waits", async () => {
    const first = bookFromParts([part("a1")]);
    await mount();
    await run((p) => p.playBook(first));
    await run((p) => p.addToQueue(bookFromParts([part("b1")])));
    await run((p) => p.setSleepTimer({ mode: "chapter" }));
    mockNative.calls = [];

    await fire("playback-queue-ended", { track: 0, position: HOUR });

    expect(player.sleepTimer).toEqual({ mode: "off" });
    expect(player.book?.id).toBe("b1");
    expect(player.isPlaying).toBe(false);
    expect(mockNative.calls).not.toContain("play");
  });

  test("play on a finished book starts it over", async () => {
    const book = bookFromParts([part("a1"), part("a2")]);
    await mount();
    await run((p) => p.playBook(book, { position: HOUR + 10 }));
    // Loaded from the second part, which is the native queue's first track.
    await fire("playback-queue-ended", { track: 0, position: HOUR });
    expect(player.isLive).toBe(false);
    mockNative.calls = [];

    await run((p) => p.play());

    expect(mockNative.calls).toEqual(
      expect.arrayContaining(["reset", "add(a1)", "play"]),
    );
    expect(mockNative.calls).not.toContain("seekTo(3600)");
  });

  // Reported on #2532 (D15): a file a little shorter than the server's run
  // time (a VBR mp3, a transcoded part) never finished the book.
  test("a file shorter than the server says still ends the book", async () => {
    const book = bookFromParts([part("a1")]);
    await mount();
    await run((p) => p.playBook(book));
    // The player knows the file's own length.
    await fire("playback-progress-updated", {
      position: HOUR - 21,
      duration: HOUR - 20,
      track: 0,
    });

    await fire("playback-queue-ended", { track: 0, position: HOUR - 20 });

    expect(getLocalProgress("server:user", "a1")?.finished).toBe(true);
  });

  // A reset empties the native queue too: only the end of the part counts.
  test("a queue emptied far from the part's end is not the end", async () => {
    const book = bookFromParts([part("a1")]);
    await mount();
    await run((p) => p.playBook(book));

    await fire("playback-queue-ended", { track: 0, position: 12 });

    expect(getLocalProgress("server:user", "a1")?.finished).toBe(false);
  });
});

// Reported on #2532 (D12): the loaded book marked finished, or played to its
// end, went back to unfinished with the next save: a progress tick, a pause,
// closing the player. Marked unfinished, it stayed at its end.
describe("finishing the loaded book", () => {
  const book = bookFromParts([{ ...part("a1"), Chapters: [] }]);
  const saved = () => getLocalProgress("server:user", "a1");

  const playing = async () => {
    await mount();
    await run((p) => p.playBook(book));
    await fire("playback-progress-updated", { position: 1200, track: 0 });
  };

  test("marked finished while it plays, it stops and stays finished", async () => {
    await playing();
    // The load reset the player too: only the one marking it finished counts.
    mockNative.calls = [];

    await run((p) => p.markFinished(book));
    expect(mockNative.calls).toContain("reset");
    expect(mockNative.queue).toEqual([]);
    await fire("playback-progress-updated", { position: 1210, track: 0 });
    await run((p) => p.pause());
    await run((p) => p.stop());

    expect(saved()).toMatchObject({ finished: true, partPosition: HOUR });
  });

  // Reported on #2532 by CodeRabbit: Jellyfin keeps a part's date when it is
  // marked played without one, and an earlier part played last made another
  // device resume the finished book at the part after it.
  test("each part is marked played later than the one before", async () => {
    const parts = bookFromParts([part("m1"), part("m2"), part("m3")]);
    await mount();

    await run((p) => p.markFinished(parts));

    const marked = (api.mock.history.post ?? [])
      .filter((request) => request.url?.includes("/UserPlayedItems/"))
      .map((request) => {
        const url = new URL(request.url ?? "", "https://jellyfin.example.com");
        return {
          id: url.pathname.split("/").at(-1),
          at: Date.parse(url.searchParams.get("datePlayed") ?? ""),
        };
      });
    expect(marked.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    expect(marked[0].at).toBeLessThan(marked[1].at);
    expect(marked[1].at).toBeLessThan(marked[2].at);
  });

  // Found reviewing the D12 fix: the load went on and played the book.
  test("marked finished while it loads, it does not play", async () => {
    await mount();
    let release = () => {};
    mockStreams.held = new Promise((resolve) => {
      release = resolve;
    });
    let loading: unknown;
    await act(async () => {
      loading = player.playBook(book);
    });
    await settle();

    await run((p) => p.markFinished(book));
    release();
    await act(async () => {
      await loading;
    });
    await settle();
    await fire("playback-progress-updated", { position: 5, track: 0 });

    expect(mockNative.calls).not.toContain("play");
    expect(player.isLive).toBe(false);
    expect(player.isLoading).toBe(false);
    expect(saved()).toMatchObject({ finished: true, partPosition: HOUR });
  });

  test("played to its end, it stays finished once closed", async () => {
    await playing();
    await fire("playback-queue-ended", { track: 0, position: HOUR });

    await run((p) => p.stop());

    expect(saved()?.finished).toBe(true);
  });

  // Reported on #2532 (E3): the page, the player and the menu showed the
  // loaded book, finished, as one still in progress.
  test.each([
    ["marked finished", () => run((p) => p.markFinished(book))],
    [
      "played to its end",
      () => fire("playback-queue-ended", { track: 0, position: HOUR }),
    ],
  ])("%s, it shows as finished until it plays again", async (_label, end) => {
    await playing();

    await end();
    expect(player.isFinished).toBe(true);
    await run((p) => p.play());

    expect(player.isFinished).toBe(false);
  });

  test("brought back after a restart, it still shows as finished", async () => {
    saveSession({
      account: "server:user",
      book,
      partIndex: 0,
      partPosition: HOUR,
      queue: [],
    });
    setLocalProgress("server:user", {
      bookId: "a1",
      partIndex: 0,
      partPosition: HOUR,
      updatedAt: Date.now(),
      finished: true,
    });

    await mount();

    expect(player.isFinished).toBe(true);
  });

  test("marked unfinished after its end, it starts from the beginning", async () => {
    await playing();
    await fire("playback-queue-ended", { track: 0, position: HOUR });

    await run((p) => p.markUnfinished(book));
    expect(player.isFinished).toBe(false);
    // Found reviewing the D12 fix: until the next save, the session kept
    // the end, where a restart brought the book back.
    expect(loadSession()).toMatchObject({ partIndex: 0, partPosition: 0 });
    await run((p) => p.stop());

    expect(saved()).toMatchObject({ finished: false, partPosition: 0 });
  });
});

// Reported on #2532 by CodeRabbit: a part whose cached file failed to go in
// was left out of the native queue, the parts after it moved up a place, and
// the player played one part while the book showed and saved another.
describe("a part cached while the book plays", () => {
  const book = bookFromParts([part("p1"), part("p2"), part("p3")]);
  const ids = () => mockNative.queue.map((track) => track.id);
  const cachedP2 = async () => {
    await act(async () => {
      audioStorageEvents.emit("complete", {
        itemId: "p2",
        localPath: "/cache/p2.m4b",
        permanent: false,
      });
    });
    await settle();
  };

  test("goes in as a file in its own place", async () => {
    await mount();
    await run((p) => p.playBook(book));

    await cachedP2();

    expect(ids()).toEqual(["p1", "p2", "p3"]);
    expect(mockNative.queue[1].url).toBe("file:///cache/p2.m4b");
  });

  // Reported reviewing #2532: the swap waited for its turn on the native
  // queue while the book went on into that part, then took it out from under
  // the player.
  // Reported on #2532 by CodeRabbit: the player can be on the part before
  // its track change reaches the provider.
  test.each([
    ["the provider heard it got there", true],
    ["the player got there before the provider heard it", false],
  ])(
    "a part the book reached while its swap waited plays on untouched, %s",
    async (_label, heardFirst) => {
      await mount();
      await run((p) => p.playBook(book));
      let release = () => {};
      const busy = editNativeQueue(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      const reach = () =>
        fire("playback-active-track-changed", {
          index: 1,
          lastPosition: HOUR,
        });

      await cachedP2();
      if (heardFirst) await reach();
      else mockNative.active.index = 1;
      mockNative.calls = [];
      await act(async () => {
        release();
        await busy;
      });
      await settle();
      if (!heardFirst) await reach();

      expect(mockNative.calls).not.toContain("remove(1)");
      expect(mockNative.queue[1].url).toContain("/Audio/p2/stream");
    },
  );

  test("keeps its stream when the file cannot go in", async () => {
    await mount();
    await run((p) => p.playBook(book));
    mockNative.failing.add("add(file:///cache/p2.m4b)");

    await cachedP2();

    expect(ids()).toEqual(["p1", "p2", "p3"]);
    expect(mockNative.queue[1].url).toContain("/Audio/p2/stream");
  });

  test("when neither goes back in, the queue ends before it and loads on from it", async () => {
    await mount();
    await run((p) => p.playBook(book));
    mockNative.failing.add("add");

    await cachedP2();
    expect(ids()).toEqual(["p1"]);

    mockNative.failing.clear();
    await fire("playback-queue-ended", { track: 0, position: HOUR });
    expect(ids()).toEqual(["p2", "p3"]);
    expect(player.partIndex).toBe(1);
  });

  test("a part still on its way when the queue ends before it stays out", async () => {
    let release = () => {};
    mockStreams.heldPart = {
      itemId: "p3",
      until: new Promise<void>((resolve) => {
        release = resolve;
      }),
    };
    await mount();
    await run((p) => p.playBook(book));
    mockNative.failing.add("add");
    await cachedP2();
    mockNative.failing.clear();

    await act(async () => release());
    await settle();

    expect(ids()).toEqual(["p1"]);
  });
});

describe("sharing the native player with music", () => {
  test("music taking over lets the book go and keeps its place", async () => {
    const book = bookFromParts([part("p1")]);
    await mount();
    await run((p) => p.playBook(book));
    await fire("playback-progress-updated", { position: 900, track: 0 });
    mockNative.calls = [];

    await act(async () => {
      claimAudioOwner("music");
    });
    await settle();

    expect(player.book).toBe(null);
    expect(getLocalProgress("server:user", "p1")?.partPosition).toBe(900);
    // The player is music's now: nothing of the book touches it.
    expect(mockNative.calls).toEqual([]);
  });
});

// The server knows one session for the whole app: a film's start report sent
// before the book's pause was answered left the book listed over the film
// (Native player, 16/12).
describe("a video coming on screen", () => {
  test("a book's unanswered pause does not hold new videos after unmount", async () => {
    await mount();
    await run((p) => p.playBook(bookFromParts([part("p1")])));
    await fire("playback-state", { state: "playing" });
    let answer = () => {};
    api.mock.resetHandlers();
    api.mock.onPost(PROGRESS_URL).replyOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve([204]);
        }),
    );
    await run((p) => p.pause());
    await screen.unmount();
    const start = watchVideoStart();
    try {
      await settle();
      expect(start.went).toBe(true);
    } finally {
      answer();
      start.leave();
    }
  });

  test("leaves a book still loading paused without reporting it over the video", async () => {
    await mount();
    let release = () => {};
    mockStreams.held = new Promise((resolve) => {
      release = resolve;
    });
    await act(async () => {
      void player.playBook(bookFromParts([part("p1")]));
    });
    await settle();
    expect(player.isLoading).toBe(true);
    const video = watchVideoStart();
    try {
      await act(async () => release());
      await settle();
      expect(mockNative.calls).not.toContain("play");
      expect(player.isLoading).toBe(false);
      expect(reported(START_URL)).toEqual([]);
    } finally {
      video.leave();
    }
    await run((p) => p.play());
    expect(reported(START_URL)).toEqual(["p1"]);
  });

  test("while the book plays, its start waits for the book's pause to reach the server", async () => {
    await mount();
    await run((p) => p.playBook(bookFromParts([part("p1")])));
    await fire("playback-state", { state: "playing" });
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
      const told = (api.mock.history.post ?? [])
        .filter((request) => request.url === PROGRESS_URL)
        .map((request) => JSON.parse(request.data));
      expect(told.at(-1)).toMatchObject({ ItemId: "p1", IsPaused: true });
      expect(start.went).toBe(false);

      await act(async () => answerPause());
      await settle();
      expect(start.went).toBe(true);
    } finally {
      start.leave();
    }
  });

  // A pause of the book before it played again is not the one the video
  // waits for (review of 2731d4d66).
  test("its start waits for the book's own pause, not one reported before it played again", async () => {
    await mount();
    await run((p) => p.playBook(bookFromParts([part("p1")])));
    await fire("playback-state", { state: "playing" });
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
    await run((p) => p.pause());
    await run((p) => p.play());
    await fire("playback-state", { state: "playing" });
    const start = watchVideoStart();
    try {
      await act(async () => answers.shift()?.());
      await settle();
      expect(start.went).toBe(false);

      await run((p) => p.pause());
      await act(async () => answers.shift()?.());
      await settle();
      expect(start.went).toBe(true);
    } finally {
      start.leave();
    }
  });

  test("with the book paused, its start waits for nothing", async () => {
    await mount();
    await run((p) => p.playBook(bookFromParts([part("p1")])));
    await fire("playback-state", { state: "playing" });
    await run((p) => p.pause());
    const start = watchVideoStart();
    try {
      await settle();
      expect(start.went).toBe(true);
    } finally {
      start.leave();
    }
  });
});

// Found reviewing the D14 fix, which sends the bar through the provider.
describe("the lock screen's bar", () => {
  test("moves the player when the book it plays is not loaded here", async () => {
    saveSession({
      account: "server:user",
      book: bookFromParts([part("p1"), part("p2")]),
      partIndex: 1,
      partPosition: 300,
      queue: [],
    });
    await mount();
    // The playback service still plays the book.
    claimAudioOwner("audiobook");

    await act(async () => handleAudiobookRemoteSeek(120));
    await settle();

    expect(mockNative.calls).toEqual(["seekTo(120)"]);
  });

  test("stays in the part when its file runs past the server's length", async () => {
    await mount();
    await run((p) => p.playBook(bookFromParts([part("p1"), part("p2")])));
    await fire("playback-progress-updated", { position: HOUR - 10, track: 0 });
    mockNative.calls = [];

    await act(async () => handleAudiobookRemoteSeek(HOUR + 5));
    await settle();

    expect(mockNative.calls).toEqual([`seekTo(${HOUR - 1})`]);
    expect(player.partIndex).toBe(0);
  });
});

// Reported on #2532 (E1): a book still loaded here resumed from this device's
// point, over a later listen on another device, and sent the server back.
// Reported on #2532 by CodeRabbit: the lock screen's stop emptied the native
// queue under a book still loaded, and its jumps moved a book only restored
// here instead of the player.
describe("the lock screen's buttons", () => {
  const book = bookFromParts([part("p1"), part("p2")]);

  test("stop saves the book and lets the player go; it plays again from there", async () => {
    await mount();
    await run((p) => p.playBook(book));
    await fire("playback-progress-updated", { position: 200, track: 0 });

    await act(async () => handleAudiobookRemoteStop());
    await settle();

    expect(mockNative.calls).toContain("reset");
    expect(reported(STOP_URL)).toEqual(["p1"]);
    expect(player.book).toBe(null);
    expect(getAudioOwner()).toBe(null);

    mockNative.calls = [];
    await run((p) => p.playBook(book));
    expect(mockNative.calls).toEqual(
      expect.arrayContaining(["add(p1)", "seekTo(200)", "play"]),
    );
  });

  test("a jump on a book only restored here moves the player", async () => {
    saveSession({
      account: "server:user",
      book,
      partIndex: 0,
      partPosition: 300,
      queue: [],
    });
    await mount();
    claimAudioOwner("audiobook");

    await act(async () => handleAudiobookRemoteJump(30));
    await settle();

    expect(mockNative.calls).toEqual(["seekBy(30)"]);
    expect(position).toBe(300);
  });
});

describe("resuming where another device listened", () => {
  const ITEMS = /^https:\/\/jellyfin\.example\.com\/Items\?/;
  const book = bookFromParts(
    ["p1", "p2", "p3"].map((id) => ({ ...part(id), Chapters: [] })),
  );
  const serverHas = (id: string, seconds: number, msAfterNow: number) =>
    api.mock.onGet(ITEMS).reply(200, {
      Items: book.parts.map((item) =>
        item.Id === id
          ? {
              ...item,
              UserData: {
                PlaybackPositionTicks: ticks(seconds),
                LastPlayedDate: new Date(Date.now() + msAfterNow).toISOString(),
              },
            }
          : item,
      ),
    });
  /** Time passes while this device stays paused: another one can listen. */
  const later = (minutes: number) =>
    jest.spyOn(Date, "now").mockReturnValue(Date.now() + minutes * 60_000);
  afterEach(() => jest.restoreAllMocks());

  test.each([
    [
      "loaded and paused here",
      async () => {
        await mount();
        await run((p) => p.playBook(book));
        await run((p) => p.pause());
        later(15);
      },
    ],
    [
      "back after a restart",
      async () => {
        saveSession({
          account: "server:user",
          book,
          partIndex: 0,
          partPosition: 300,
          queue: [],
        });
        setLocalProgress("server:user", {
          bookId: book.id,
          partIndex: 0,
          partPosition: 300,
          updatedAt: Date.now(),
        });
        await mount();
      },
    ],
  ])("a book %s goes on from there", async (_label, setUp) => {
    await setUp();
    serverHas("p3", 900, 10 * 60_000);
    mockNative.calls = [];
    api.mock.resetHistory();

    await run((p) => p.play());

    expect(mockNative.calls).toEqual(
      expect.arrayContaining(["add(p3)", "seekTo(900)", "play"]),
    );
    expect(player.partIndex).toBe(2);
    expect(reported(START_URL)).toEqual(["p3"]);
  });

  test("its own pause, heard a moment later, does not send it back", async () => {
    await mount();
    await run((p) => p.playBook(book));
    await fire("playback-progress-updated", { position: 200, track: 0 });
    await run((p) => p.pause());
    later(15);
    // The server keeps no position under five minutes into a part.
    serverHas("p1", 0, 1_000 - 15 * 60_000);
    mockNative.calls = [];

    await run((p) => p.play());

    expect(mockNative.calls).not.toContain("reset");
    expect(mockNative.calls).toContain("play");
    // Where it paused, less the rewind after a quarter of an hour.
    expect(position).toBe(200 - autoRewindSeconds(15 * 60_000));
    // The rewind is no place the listener picked.
    expect(getLocalProgress("server:user", book.id)?.pickedAt ?? null).toBe(
      null,
    );
  });

  // Reported on #2532 by CodeRabbit: Jellyfin 10.11 dates a part when its
  // playback starts only.
  test("another device listening on in a part it started earlier wins", async () => {
    await mount();
    await run((p) => p.playBook(book));
    await run((p) => p.pause());
    later(15);
    // Dated before this device's pause: 10.11 dates the start only.
    serverHas("p1", 1800, -25 * 60_000);
    mockNative.calls = [];

    await run((p) => p.play());

    expect(mockNative.calls).toEqual(
      expect.arrayContaining(["add(p1)", "seekTo(1800)", "play"]),
    );
  });

  // Reported reviewing #2532: every resume waited for the server, up to two
  // seconds, even after a pause of a moment.
  test("a book paused a moment ago plays on at once", async () => {
    await mount();
    await run((p) => p.playBook(book));
    await run((p) => p.pause());
    serverHas("p3", 900, 10 * 60_000);
    mockNative.calls = [];
    api.mock.resetHistory();

    await run((p) => p.play());

    const asked = (api.mock.history.get ?? []).filter((request) =>
      ITEMS.test(request.url ?? ""),
    );
    expect(asked).toHaveLength(0);
    expect(mockNative.calls).toContain("play");
    expect(mockNative.calls).not.toContain("add(p3)");
  });

  // Reported on #2532 by CodeRabbit: a local write that is not listening
  // made this device's old place look newer than another device's.
  describe("paused here half an hour ago, another device listened since", () => {
    let now: jest.SpyInstance;
    beforeEach(async () => {
      await mount();
      await run((p) => p.playBook(book));
      await run((p) => p.pause());
      const pausedAt = Date.now();
      now = jest.spyOn(Date, "now").mockReturnValue(pausedAt + 30 * 60_000);
      mockNative.calls = [];
    });
    afterEach(() => now.mockRestore());

    test.each([
      ["the server", (p: Player) => p.play()],
      ["a seek", (p: Player) => p.playBook(book, { position: 600 })],
    ])(
      "a film's pending pause cannot cancel a newer Play waiting for %s",
      async (_, resume) => {
        // Load the service as the native player does to register its video listener.
        require("@/services/PlaybackService");
        serverHas("p1", 0, 0);
        mockNative.active.state = "buffering";
        const video = watchVideoStart();
        try {
          await run(resume);
          expect(mockNative.calls).not.toContain("pause");
          expect(player.isPlaying).toBe(true);
        } finally {
          video.leave();
        }
      },
    );

    // Reported on #2532 by CodeRabbit: a Pause while Play waited for the
    // server was undone by that Play once the server answered.
    test.each([
      ["the screen's", () => player.pause()],
      ["the lock screen's", () => handleAudiobookRemotePause()],
    ])(
      "%s Pause while Play asks the server keeps the book paused",
      async (_label, pauseNow) => {
        let asked = false;
        let answer = () => {};
        api.mock.onGet(ITEMS).reply(
          () =>
            new Promise((resolve) => {
              asked = true;
              answer = () => resolve([200, { Items: book.parts }]);
            }),
        );
        let playing: Promise<void> = Promise.resolve();
        await act(async () => {
          playing = player.play();
        });
        // The Pause has to land while Play still waits for the server.
        expect(asked).toBe(true);
        expect(mockNative.calls).not.toContain("play");
        await act(async () => {
          await pauseNow();
        });
        mockNative.calls = [];

        await act(async () => {
          answer();
          await playing;
        });
        await settle();

        expect(mockNative.calls).not.toContain("play");
        expect(player.isPlaying).toBe(false);
      },
    );

    // Reported on #2532 by CodeRabbit: a place picked near the one this
    // device last told the server lost to another device's older place.
    test("a place picked near the last one told wins over another device's", async () => {
      serverHas("p1", 2100, -10 * 60_000);
      await run((p) => p.seekTo(120));
      mockNative.calls = [];

      await run((p) => p.play());

      expect(mockNative.calls).not.toContain("seekTo(2100)");
      expect(mockNative.calls).toContain("play");
      expect(position).toBe(120);
    });

    test("a place picked here is no longer kept once the server hears it", async () => {
      await run((p) => p.seekTo(120));
      expect(getLocalProgress("server:user", book.id)?.pickedAt).toEqual(
        expect.any(Number),
      );

      await run((p) => p.pause());

      expect(getLocalProgress("server:user", book.id)).toMatchObject({
        pickedAt: null,
        told: { partIndex: 0, partPosition: 120 },
      });
    });

    test("queueing a book keeps the other device's place the newer", async () => {
      serverHas("p3", 900, -10 * 60_000);
      await run((p) => p.addToQueue(bookFromParts([part("other")])));

      await run((p) => p.play());

      expect(mockNative.calls).toEqual(
        expect.arrayContaining(["add(p3)", "seekTo(900)"]),
      );
    });

    test("a seek made while the server is asked wins over its answer", async () => {
      let answer = () => {};
      api.mock.onGet(ITEMS).reply(
        () =>
          new Promise((resolve) => {
            answer = () =>
              resolve([
                200,
                {
                  Items: book.parts.map((item) =>
                    item.Id === "p3"
                      ? {
                          ...item,
                          UserData: {
                            PlaybackPositionTicks: ticks(900),
                            LastPlayedDate: new Date(
                              Date.now() - 10 * 60_000,
                            ).toISOString(),
                          },
                        }
                      : item,
                  ),
                },
              ]);
          }),
      );
      let playing: Promise<void> = Promise.resolve();
      await act(async () => {
        playing = player.play();
      });
      await run((p) => p.seekTo(HOUR + 120));
      mockNative.calls = [];

      await act(async () => {
        answer();
        await playing;
      });
      await settle();

      expect(mockNative.calls).not.toContain("add(p3)");
      expect(mockNative.calls).toContain("play");
      expect(position).toBe(HOUR + 120);
    });
  });
});

describe("after a restart", () => {
  test("the book comes back paused and plays from where it was", async () => {
    const book = bookFromParts([part("p1"), part("p2")]);
    saveSession({
      account: "server:user",
      book,
      partIndex: 1,
      partPosition: 300,
      queue: [],
    });
    await mount();

    expect(player.book?.id).toBe("p1");
    expect(player.isLive).toBe(false);
    expect(mockNative.calls).toEqual([]);

    await run((p) => p.play());

    expect(mockNative.calls).toEqual(
      expect.arrayContaining(["reset", "add(p2)", "seekTo(300)", "play"]),
    );
  });

  // Found reviewing the fix for a Pause while Play waits for the server: a
  // Pause while Play loads the book was undone by that load.
  test.each([
    ["the screen's", () => player.pause()],
    ["the lock screen's", () => handleAudiobookRemotePause()],
  ])(
    "%s Pause while Play loads the book leaves it loaded and paused",
    async (_label, pauseNow) => {
      const book = bookFromParts([part("p1"), part("p2")]);
      saveSession({
        account: "server:user",
        book,
        partIndex: 1,
        partPosition: 300,
        queue: [],
      });
      await mount();
      // Another edit holds the native queue: the load waits its turn.
      let release = () => {};
      const busy = editNativeQueue(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      let playing: Promise<void> = Promise.resolve();
      await act(async () => {
        playing = player.play();
      });
      await act(async () => {
        await pauseNow();
      });
      mockNative.calls = [];

      await act(async () => {
        release();
        await busy;
        await playing;
      });
      await settle();

      expect(mockNative.calls).toEqual(
        expect.arrayContaining(["reset", "add(p2)", "seekTo(300)"]),
      );
      expect(mockNative.calls).not.toContain("play");
      expect(player.isLive).toBe(true);
      expect(player.isPlaying).toBe(false);
    },
  );

  // Reported on #2532 by CodeRabbit: Android's service plays on past the app,
  // which came back paused, ignored the player, and restarted it on Play.
  describe("with the book still playing in Android's service", () => {
    const book = bookFromParts([part("p1"), part("p2"), part("p3")]);
    const inPlayer = (ids: string[], audiobookId = book.id) =>
      ids.map((id) => ({ id, url: id, audiobookId }));

    beforeEach(() => {
      // The playback service's module outlives a test: no pause heard yet.
      resetAudiobookPlaybackForTests();
      jest.replaceProperty(Platform, "OS", "android");
      releaseAudioOwner("music");
      saveSession({
        account: "server:user",
        book,
        partIndex: 0,
        partPosition: 300,
        queue: [],
      });
      mockNative.active = { index: 1, position: 120, state: "playing" };
    });
    afterEach(() => {
      jest.restoreAllMocks();
    });

    test("the app joins it where it plays", async () => {
      mockNative.queue = inPlayer(["p1", "p2"]);

      await mount();

      expect(player.isLive).toBe(true);
      expect(player.isPlaying).toBe(true);
      expect(player.partIndex).toBe(1);
      expect(position).toBe(HOUR + 120);
      expect(getAudioOwner()).toBe("audiobook");
      expect(mockNative.calls).not.toContain("reset");

      await fire("playback-progress-updated", { position: 200, track: 1 });
      expect(position).toBe(HOUR + 200);
      mockNative.calls = [];
      await run((p) => p.pause());
      expect(mockNative.calls).toContain("pause");
      expect(mockNative.calls).not.toContain("reset");
    });

    // Reported reviewing #2532: Play pressed while the app was joining the
    // service's queue loaded the book, and the join then took over from that
    // load: a load that failed left the book live on an empty player.
    test("a Play pressed while the app joins it leaves the book to that load", async () => {
      mockNative.queue = inPlayer(["p1", "p2"]);
      let release = () => {};
      mockNative.heldState = new Promise<void>((resolve) => {
        release = resolve;
      });
      mockUnavailable.add("p1");
      await mount();

      await run((p) => p.play());
      await act(async () => release());
      await settle();

      expect(player.isLive).toBe(false);
    });

    // Reported on #2532 by CodeRabbit: the join dated the pause from the
    // moment the app came back, so Play skipped asking the server.
    test.each([
      ["half an hour ago", 30, ["add(p3)", "seekTo(900)", "play"], 1],
      ["a moment ago", 0, ["play"], 0],
    ])(
      "a book paused in it %s, Play asks the server as for a pause here",
      async (_label, minutesAgo, expected, asks) => {
        const ITEMS = /^https:\/\/jellyfin\.example\.com\/Items\?/;
        mockNative.queue = inPlayer(["p1", "p2"]);
        mockNative.active = { index: 1, position: 120, state: "paused" };
        setLocalProgress("server:user", {
          bookId: book.id,
          partIndex: 1,
          partPosition: 120,
          updatedAt: Date.now() - minutesAgo * 60_000,
        });
        // Another device went on to p3 ten minutes ago.
        api.mock.onGet(ITEMS).reply(200, {
          Items: book.parts.map((item) =>
            item.Id === "p3"
              ? {
                  ...item,
                  UserData: {
                    PlaybackPositionTicks: ticks(900),
                    LastPlayedDate: new Date(
                      Date.now() - 10 * 60_000,
                    ).toISOString(),
                  },
                }
              : item,
          ),
        });
        await mount();
        expect(player.isLive).toBe(true);
        mockNative.calls = [];
        api.mock.resetHistory();

        await run((p) => p.play());

        const asked = (api.mock.history.get ?? []).filter((request) =>
          ITEMS.test(request.url ?? ""),
        );
        expect(asked).toHaveLength(asks);
        expect(mockNative.calls).toEqual(expect.arrayContaining(expected));
        if (!asks) expect(mockNative.calls).not.toContain("add(p3)");
      },
    );

    // Found reviewing the fix above: dated from the last save, a pause made
    // in the notification after the book played on without the app counted
    // from before all that listening, with the longest rewind.
    test("a book its player paused a moment ago plays on at once", async () => {
      mockNative.queue = inPlayer(["p1", "p2"]);
      mockNative.active = { index: 1, position: 120, state: "paused" };
      setLocalProgress("server:user", {
        bookId: book.id,
        partIndex: 1,
        partPosition: 120,
        updatedAt: Date.now() - 40 * 60_000,
      });
      // The playback service heard it play on, then pause.
      handleAudiobookPlaybackState(true);
      handleAudiobookPlaybackState(false);
      await mount();
      mockNative.calls = [];
      api.mock.resetHistory();

      await run((p) => p.play());

      expect(api.mock.history.get ?? []).toHaveLength(0);
      expect(mockNative.calls).toEqual(["play", "setRate(1)"]);
    });

    test("another book in the player leaves this one paused", async () => {
      mockNative.queue = inPlayer(["x1", "x2"], "other");

      await mount();

      expect(player.isLive).toBe(false);
      expect(player.partIndex).toBe(0);
      expect(position).toBe(300);
      expect(getAudioOwner()).toBe(null);
    });
  });

  test("another account's book does not come back", async () => {
    saveSession({
      account: "server:someone-else",
      book: bookFromParts([part("p1")]),
      partIndex: 0,
      partPosition: 300,
      queue: [],
    });
    await mount();

    expect(player.book).toBe(null);
  });
});

// Reported on #2532 (D16): the sync of positions saved offline overwrote a
// newer save, and could tell the server one part's position for another.
describe("positions saved offline", () => {
  /** A position the server has not heard, in the book's first part. */
  const savedOffline = {
    bookId: "p1",
    partIndex: 0,
    partPosition: 300,
    updatedAt: 1,
    finished: false,
    pendingSyncItemId: "p1",
  };
  const saved = () => getLocalProgress("server:user", "p1");
  /** How the server answers stop reports; anything else it takes. */
  const answerStops = (
    answer: (handler: ReturnType<typeof api.mock.onPost>) => void,
  ) => {
    api.mock.resetHandlers();
    answer(api.mock.onPost(STOP_URL));
    api.mock.onPost().reply(204);
  };

  // Kept since D16; found reviewing it: left pending online, it went to the
  // server at the next reconnection, over what another device had played.
  test("a save made while the sync is on its way is kept, and told in turn", async () => {
    setLocalProgress("server:user", savedOffline);
    let answer = () => {};
    answerStops((stops) =>
      stops.replyOnce(
        () => new Promise((resolve) => (answer = () => resolve([204]))),
      ),
    );
    await mount();

    setLocalProgress("server:user", {
      ...savedOffline,
      partPosition: 900,
      updatedAt: 2,
    });
    await act(async () => answer());
    await settle();

    const told = (api.mock.history.post ?? [])
      .filter((request) => request.url === STOP_URL)
      .map((request) => JSON.parse(request.data));
    expect(told).toEqual([
      expect.objectContaining({ ItemId: "p1", PositionTicks: ticks(300) }),
      expect.objectContaining({ ItemId: "p1", PositionTicks: ticks(900) }),
    ]);
    expect(saved()).toMatchObject({
      partPosition: 900,
      pendingSyncItemId: null,
    });
  });

  // A place picked offline goes out with its save: the server has it then.
  test("a place picked offline is heard once its save is sent", async () => {
    setLocalProgress("server:user", { ...savedOffline, pickedAt: 1 });

    await mount();

    expect(saved()).toMatchObject({ pendingSyncItemId: null, pickedAt: null });
  });

  // Reported on #2532 by CodeRabbit: the loop sent the copy it read before
  // the sync began, older than what was saved while a request was out.
  test("a book saved again while another one is sent goes out as it is now", async () => {
    setLocalProgress("server:user", savedOffline);
    setLocalProgress("server:user", {
      ...savedOffline,
      bookId: "p2",
      pendingSyncItemId: "p2",
    });
    let answer = () => {};
    answerStops((stops) =>
      stops.replyOnce(
        () => new Promise((resolve) => (answer = () => resolve([204]))),
      ),
    );
    await mount();

    setLocalProgress("server:user", {
      ...savedOffline,
      bookId: "p2",
      pendingSyncItemId: "p2",
      partPosition: 900,
      updatedAt: 2,
    });
    await act(async () => answer());
    await settle();

    const told = (api.mock.history.post ?? [])
      .filter((request) => request.url === STOP_URL)
      .map((request) => JSON.parse(request.data));
    expect(told).toEqual([
      expect.objectContaining({ ItemId: "p1", PositionTicks: ticks(300) }),
      expect.objectContaining({ ItemId: "p2", PositionTicks: ticks(900) }),
    ]);
  });

  test("saves that keep coming during the sync wait for the next one", async () => {
    setLocalProgress("server:user", savedOffline);
    let updatedAt = 1;
    answerStops((stops) =>
      stops.reply(() => {
        updatedAt += 1;
        setLocalProgress("server:user", { ...savedOffline, updatedAt });
        return [204];
      }),
    );
    await mount();

    expect(reported(STOP_URL)).toEqual(["p1", "p1", "p1"]);
    expect(saved()?.pendingSyncItemId).toBe("p1");
  });

  test("a sync that failed does not follow the book to another part", async () => {
    setLocalProgress("server:user", savedOffline);
    answerStops((stops) => stops.networkError());
    await mount();
    await run((p) => p.playBook(bookFromParts([part("p1"), part("p2")])));

    await fire("playback-active-track-changed", {
      index: 1,
      lastPosition: HOUR,
    });

    expect(saved()?.partIndex).toBe(1);
    expect(saved()?.pendingSyncItemId ?? null).toBe(null);
  });
});

describe("the sleep timer", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    handleAudiobookPlaybackState(false);
  });

  /** One file of two chapters, the second at ten minutes. */
  const twoChapters = () =>
    bookFromParts([
      {
        ...part("p1"),
        Chapters: [
          { Name: "One", StartPositionTicks: 0 },
          { Name: "Two", StartPositionTicks: ticks(600) },
        ],
      },
    ]);

  test("the end of chapter timer waits for the chapter playing", async () => {
    const book = twoChapters();
    await mount();
    await run((p) => p.playBook(book));
    await fire("playback-progress-updated", { position: 30, track: 0 });
    await run((p) => p.setSleepTimer({ mode: "chapter" }));

    expect(player.sleepTimer).toEqual({ mode: "chapter" });
    await run((p) => p.setSleepTimer({ mode: "off" }));
    expect(player.sleepTimer).toEqual({ mode: "off" });
  });

  // Reported on #2532: a book of mp3 files played on past the timer. Here
  // only the provider hears the track change, as when it hears it first.
  test("the end of chapter timer pauses when a file of its own ends", async () => {
    const book = bookFromParts([part("p1"), part("p2")]);
    await mount();
    await run((p) => p.playBook(book));
    await run((p) => p.setSleepTimer({ mode: "chapter" }));
    mockNative.calls = [];

    await fire("playback-active-track-changed", {
      index: 1,
      lastPosition: HOUR,
    });

    expect(mockNative.calls).toContain("pause");
    expect(player.sleepTimer).toEqual({ mode: "off" });
  });

  test("the end of chapter timer pauses as playback leaves the chapter", async () => {
    const book = twoChapters();
    await mount();
    await run((p) => p.playBook(book));
    await fire("playback-progress-updated", { position: 30, track: 0 });
    await run((p) => p.setSleepTimer({ mode: "chapter" }));
    mockNative.calls = [];

    await fire("playback-progress-updated", { position: 600.4, track: 0 });

    expect(mockNative.calls).toContain("pause");
    expect(player.sleepTimer).toEqual({ mode: "off" });
  });

  // Reported on #2532 (D5): the server went on showing the book as playing.
  test("the timer's pause is told to the server", async () => {
    await mount();
    await run((p) => p.playBook(twoChapters()));
    await fire("playback-progress-updated", { position: 30, track: 0 });
    await run((p) => p.setSleepTimer({ mode: "chapter" }));
    api.mock.resetHistory();

    await fire("playback-progress-updated", { position: 600.4, track: 0 });
    // The native player tells of the pause the timer asked for.
    await fire("playback-state", { state: "paused" });

    const paused = (api.mock.history.post ?? [])
      .filter((request) => request.url === PROGRESS_URL)
      .map((request) => JSON.parse(request.data))
      .filter((report) => report.IsPaused);
    expect(paused).toEqual([
      expect.objectContaining({ ItemId: "p1", PositionTicks: ticks(600.4) }),
    ]);
  });

  // Reported on #2532 (D14): dragging past the chapter ran the timer out.
  test("a lock screen seek past the chapter moves the timer on with it", async () => {
    await mount();
    await run((p) => p.playBook(twoChapters()));
    await fire("playback-progress-updated", { position: 30, track: 0 });
    await run((p) => p.setSleepTimer({ mode: "chapter" }));
    mockNative.calls = [];

    await act(async () => handleAudiobookRemoteSeek(900));
    await settle();
    // The next report, as the playback service and the provider hear it.
    handleAudiobookProgress({ position: 900.5, track: 0 });
    await fire("playback-progress-updated", { position: 900.5, track: 0 });

    expect(mockNative.calls).toEqual(["seekTo(900)"]);
    expect(player.sleepTimer).toEqual({ mode: "chapter" });
  });

  // Reported on #2532 (D13): the chapter end was placed by the queue being
  // replaced, and that queue's next report ran the timer out.
  test("the end of chapter timer stays on while a part before loads", async () => {
    const book = bookFromParts([
      part("p1"),
      part("p2", {
        PlaybackPositionTicks: ticks(60),
        LastPlayedDate: "2026-11-02T10:00:00Z",
      }),
    ]);
    await mount();
    await run((p) => p.playBook(book));
    await run((p) => p.setSleepTimer({ mode: "chapter" }));
    let release = () => {};
    mockStreams.held = new Promise((resolve) => {
      release = resolve;
    });
    mockNative.calls = [];

    // Seeking back into the first part reloads the book from there.
    let seeking: unknown;
    await act(async () => {
      seeking = player.seekTo(120);
    });
    await settle();
    // The queue still playing reports, as the playback service hears it.
    handleAudiobookProgress({ position: 61, track: 0 });
    release();
    await act(async () => {
      await seeking;
    });
    await settle();

    expect(mockNative.calls).not.toContain("pause");
    expect(player.sleepTimer).toEqual({ mode: "chapter" });
  });

  // Reported on #2532 by CodeRabbit: the book before, still playing while the
  // next one loaded, ran a duration timer out against it, and the next one
  // then played with no timer.
  test("a duration timer waits while another book loads, then counts on it", async () => {
    let now = 1_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    await mount();
    await run((p) => p.playBook(bookFromParts([part("a1")])));
    handleAudiobookPlaybackState(true);
    await run((p) =>
      p.setSleepTimer({ mode: "duration", remainingMs: 2000, totalMs: 60_000 }),
    );
    let release = () => {};
    mockStreams.held = new Promise((resolve) => {
      release = resolve;
    });
    mockNative.calls = [];

    let loading: unknown;
    await act(async () => {
      loading = player.playBook(bookFromParts([part("b1")]));
    });
    await settle();
    // The book before plays on and reports, as the playback service hears it.
    now += 5000;
    handleAudiobookProgress({ position: 30, track: 0 });
    expect(mockNative.calls).not.toContain("pause");
    release();
    await act(async () => {
      await loading;
    });
    await settle();
    expect(player.sleepTimer).toMatchObject({ mode: "duration" });

    now += 3000;
    handleAudiobookProgress({ position: 3, track: 0 });
    await settle();

    expect(mockNative.calls).toContain("pause");
    expect(player.sleepTimer).toEqual({ mode: "off" });
  });

  test("skipping to the next chapter moves the timer on with it", async () => {
    const book = bookFromParts([part("p1"), part("p2"), part("p3")]);
    await mount();
    await run((p) => p.playBook(book));
    await run((p) => p.setSleepTimer({ mode: "chapter" }));
    mockNative.calls = [];

    api.mock.resetHistory();
    await run((p) => p.nextChapter());
    // The skip's own track change comes after.
    await fire("playback-active-track-changed", { index: 1, lastPosition: 5 });

    expect(mockNative.calls).toContain("skip(1,0)");
    expect(mockNative.calls).not.toContain("pause");
    expect(player.sleepTimer).toEqual({ mode: "chapter" });
    // The part change is told to the server once.
    expect(reported(STOP_URL)).toEqual(["p1"]);
    expect(reported(START_URL)).toEqual(["p2"]);
  });
});
