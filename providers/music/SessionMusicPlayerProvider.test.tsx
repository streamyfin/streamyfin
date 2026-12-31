import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook } from "@testing-library/react-native";
import { Provider } from "jotai";
import type React from "react";
import {
  AUDIO_SESSION_STORAGE_KEY,
  MUSIC_REPEAT_STORAGE_KEY,
} from "@/constants/Audio";
import { getLocalPath } from "@/providers/AudioStorage";
import { useMusicPlayer } from "@/providers/music/MusicPlayerContext";
import type { createAudioSession } from "@/services/audio/AudioSession";
import type { OutputEvent } from "@/services/audio/output";
import { watchAudioOutput } from "@/services/audio/outputSwitch";
import {
  type FakeAudioOutput,
  fakeAudioOutput,
} from "@/test-utils/fakeAudioOutput";
import { clearMmkv } from "@/test-utils/mmkv";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import {
  playerPanelFitsAtom,
  playerPanelPinnedAtom,
  remotePanelUpAtom,
} from "@/utils/atoms/playerPanel";
import { settingsAtom } from "@/utils/atoms/settings";
import type { PlaybackReport } from "@/utils/audio/reportQueue";
import { storage } from "@/utils/mmkv";
import { store } from "@/utils/store";
import { SessionMusicPlayerProvider } from "./SessionMusicPlayerProvider";

interface TestSession {
  output: FakeAudioOutput;
  sent: PlaybackReport[];
  session: ReturnType<typeof createAudioSession>;
}

interface SessionHolder {
  current: TestSession | null;
  renew: () => void;
}

// The app's one session, built over a fake output; `renew` builds the next
// one, as a launch does, so a test can restore what MMKV holds.
jest.mock("@/services/audio/AudioSession", () => {
  const actual = jest.requireActual("@/services/audio/AudioSession");
  const { fakeAudioOutput } = jest.requireActual(
    "@/test-utils/fakeAudioOutput",
  );
  const mockSession: SessionHolder = { current: null, renew: () => {} };
  mockSession.renew = () => {
    const output = fakeAudioOutput();
    const sent: PlaybackReport[] = [];
    let keys = 0;
    const session = actual.createAudioSession({
      output,
      send: async (_api: unknown, report: PlaybackReport) => {
        sent.push(report);
      },
      nextKey: () => `k${keys++}`,
    });
    mockSession.current = { output, sent, session };
  };
  mockSession.renew();
  // The TV's word that it took a queue a press sent: the test says it.
  const mockRevealed = new Set<() => void>();
  const onCastRevealed = (listener: () => void) => {
    mockRevealed.add(listener);
    return () => {
      mockRevealed.delete(listener);
    };
  };
  const audioSession = new Proxy(
    {},
    {
      get: (_, name) =>
        (mockSession.current as TestSession).session[
          name as keyof TestSession["session"]
        ],
    },
  );
  return { ...actual, audioSession, mockSession, mockRevealed, onCastRevealed };
});
// Music's rules are attached once for the life of the app: one content per
// test session, so a test's session is the one they listen to.
jest.mock("@/services/audio/musicContent", () => {
  const actual = jest.requireActual("@/services/audio/musicContent");
  const { mockSession } = jest.requireMock("@/services/audio/AudioSession");
  let content: ReturnType<typeof actual.createMusicContent>;
  let builtFor: unknown = null;
  const current = () => {
    if (builtFor !== mockSession.current) {
      builtFor = mockSession.current;
      content = actual.createMusicContent({
        session: mockSession.current.session,
      });
    }
    return content;
  };
  return {
    ...actual,
    musicContent: new Proxy(
      {},
      { get: (_target, name) => current()[name as keyof typeof content] },
    ),
  };
});
const mockSession = (
  jest.requireMock("@/services/audio/AudioSession") as {
    mockSession: SessionHolder;
  }
).mockSession;

const mockRevealed = (
  jest.requireMock("@/services/audio/AudioSession") as {
    mockRevealed: Set<() => void>;
  }
).mockRevealed;
const mockDismissOutputPicker = jest.fn(async () => {});
jest.mock("@/modules/mpv-player/src/cast", () => ({
  ...jest.requireActual("@/modules/mpv-player/src/cast"),
  dismissOutputPicker: () => mockDismissOutputPicker(),
}));
const mockDismissNativePlayer = jest.fn(async () => {});
jest.mock("@/modules/mpv-player/src/NativePlayerPresentation", () => ({
  ...jest.requireActual("@/modules/mpv-player/src/NativePlayerPresentation"),
  dismissNativePlayer: () => mockDismissNativePlayer(),
}));
const mockClosePictureInPicture = jest.fn(async () => {});
jest.mock("@/providers/NativePlayerProvider", () => ({
  useNativePlayer: () => ({ closePictureInPicture: mockClosePictureInPicture }),
}));
const mockUnwatch = jest.fn();
jest.mock("@/services/audio/outputSwitch", () => ({
  watchAudioOutput: jest.fn(() => mockUnwatch),
}));

const mockSubscribers = new Map<string, (data: unknown) => void>();
jest.mock("@/providers/WebSocketProvider", () => ({
  useWebSocketContext: () => ({
    subscribe: (type: string, listener: (data: unknown) => void) => {
      mockSubscribers.set(type, listener);
      return () => mockSubscribers.delete(type);
    },
  }),
}));
const mockNetwork = { isConnected: true, serverConnected: true };
jest.mock("@/providers/NetworkStatusProvider", () => ({
  useNetworkStatus: () => mockNetwork,
}));
jest.mock("@/providers/AudioStorage", () => ({
  audioStorageEvents: { on: () => {}, off: () => {} },
  getLocalPath: jest.fn(() => null),
  isDownloading: jest.fn(() => false),
  downloadTrack: jest.fn(() => Promise.resolve()),
  setMaxCacheSizeMB: jest.fn(),
}));
const mockGetItems = jest.fn();
jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  ...jest.requireActual("@jellyfin/sdk/lib/utils/api"),
  getLibraryApi: () => ({ getItems: mockGetItems }),
}));
jest.mock("@/utils/jellyfin/audio/getAudioStreamUrl", () => ({
  getAudioStreamUrl: jest.fn(() => Promise.resolve(null)),
}));

const api = { basePath: "https://a.example" } as Api;

const item = (id: string): BaseItemDto => ({
  Id: id,
  Name: `Track ${id}`,
  RunTimeTicks: 2_000_000_000,
});
const items = (...ids: string[]) => ids.map(item);
const idsOf = (list: BaseItemDto[]) => list.map((entry) => entry.Id);

const flush = async () => {
  await act(async () => {
    for (let tick = 0; tick < 20; tick++) await Promise.resolve();
  });
};

const test$ = () => mockSession.current as TestSession;
const emit = async (event: OutputEvent) => {
  await act(async () => {
    test$().output.emit(event);
  });
  await flush();
};
const playing = (
  key: string,
  positionSeconds = 0,
): Extract<OutputEvent, { type: "state" }> => ({
  type: "state",
  key,
  state: "playing",
  playWhenReady: true,
  positionSeconds,
  durationSeconds: 200,
  cause: "app",
});
const progress = (key: string, positionSeconds: number): OutputEvent => ({
  type: "progress",
  key,
  positionSeconds,
  durationSeconds: 200,
});

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <Provider store={store}>
    <SessionMusicPlayerProvider>{children}</SessionMusicPlayerProvider>
  </Provider>
);

const render = async () => {
  const hook = await renderHook(() => useMusicPlayer(), { wrapper });
  await flush();
  return hook;
};

/** Leaves a paused queue in storage, as a session that stopped mid-track at the last launch did. */
const leaveQueueFromLastLaunch = async () => {
  const { session, output } = test$();
  session.configure({ api, userId: "user-a" });
  await session.playEntries("music", items("a", "b", "c"), { index: 1 });
  output.emit(playing("k1"));
  output.emit({ ...playing("k1", 42), state: "paused", playWhenReady: false });
  for (let tick = 0; tick < 20; tick++) await Promise.resolve();
  mockSession.renew();
};

beforeEach(() => {
  clearMmkv();
  mockSession.renew();
  mockSubscribers.clear();
  mockNetwork.isConnected = true;
  mockNetwork.serverConnected = true;
  jest.mocked(getLocalPath).mockReturnValue(null);
  mockGetItems.mockReset();
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-a" });
  store.set(settingsAtom, {});
});

describe("SessionMusicPlayerProvider", () => {
  it("a start plays at once, with no player to set up first", async () => {
    const { result } = await render();
    await act(async () => result.current.playQueue(items("a", "b"), 1));
    await flush();
    expect(test$().output.argsOf("start")).toHaveLength(1);
    expect(result.current.currentTrack?.Id).toBe("b");
    expect(idsOf(result.current.queue)).toEqual(["a", "b"]);
  });

  // #2531: the queue a press sent to the TV shows in the app's music player once the TV took it. Moved from the
  // output sheet, the sheet goes first, or the player opens under it (Android) and its discovery runs on (iOS).
  it("music the TV took opens the audio screen, after the output sheet closes", async () => {
    let sheetClosed = () => {};
    mockDismissOutputPicker.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        sheetClosed = resolve;
      }),
    );
    store.set(audioPlayerOpenAtom, false);
    await render();
    await act(async () => {
      for (const listener of mockRevealed) listener();
    });
    await flush();
    expect(store.get(audioPlayerOpenAtom)).toBe(false);

    await act(async () => sheetClosed());
    expect(store.get(audioPlayerOpenAtom)).toBe(true);
  });

  it("music the TV took over a film's panel opens once that panel is gone", async () => {
    let gone = () => {};
    mockDismissNativePlayer.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        gone = resolve;
      }),
    );
    store.set(audioPlayerOpenAtom, false);
    store.set(remotePanelUpAtom, true);
    await render();
    await act(async () => {
      for (const listener of mockRevealed) listener();
    });
    await flush();
    expect(store.get(audioPlayerOpenAtom)).toBe(false);

    await act(async () => gone());
    store.set(remotePanelUpAtom, false);
    expect(store.get(audioPlayerOpenAtom)).toBe(true);
  });

  it.each([
    ["the panel closed on a couched iPad", true, false, false],
    ["the panel kept open there", true, true, true],
    ["a window without room for one", false, false, true],
  ])("music the TV took, %s", async (_label, fits, pinned, opens) => {
    store.set(audioPlayerOpenAtom, false);
    store.set(playerPanelFitsAtom, fits);
    store.set(playerPanelPinnedAtom, pinned);
    await render();
    await act(async () => {
      for (const listener of mockRevealed) listener();
    });
    await flush();

    expect(store.get(audioPlayerOpenAtom)).toBe(opens);
    store.set(playerPanelFitsAtom, false);
  });

  // Heard on an iPhone: the film left in its picture in picture window and the song, both at once.
  describe("a film left in its picture in picture window", () => {
    it.each(["music", "book"] as const)(
      "closes when %s starts here, and when it plays again after a pause",
      async (kind) => {
        await render();
        await act(async () => {
          await test$().session.playEntries(kind, items("a", "b"), {
            index: 0,
          });
        });
        await flush();
        expect(mockClosePictureInPicture).toHaveBeenCalledTimes(1);
        await emit(playing("k0", 1));
        await emit(progress("k0", 2));
        expect(mockClosePictureInPicture).toHaveBeenCalledTimes(1);

        await act(async () => test$().session.pause());
        await flush();
        expect(mockClosePictureInPicture).toHaveBeenCalledTimes(1);
        await act(async () => test$().session.play());
        await flush();
        expect(mockClosePictureInPicture).toHaveBeenCalledTimes(2);
      },
    );

    it("stays for a queue left from the last launch", async () => {
      await leaveQueueFromLastLaunch();
      const { result } = await render();
      expect(result.current.currentTrack?.Id).toBe("b");
      expect(mockClosePictureInPicture).not.toHaveBeenCalled();
    });

    it("stays while the music plays on the TV", async () => {
      await render();
      await act(async () => {
        await test$().session.setOutput(
          fakeAudioOutput({ id: "cast", reportsItself: true }),
        );
        await test$().session.playEntries("music", items("a"), { index: 0 });
      });
      await flush();
      expect(test$().session.getSnapshot().playWhenReady).toBe(true);
      expect(mockClosePictureInPicture).not.toHaveBeenCalled();
    });
  });

  // D-M5: the button showed play while the next track loaded.
  it("the play button shows playing while a track loads", async () => {
    const { result } = await render();
    await act(async () => result.current.playTrack(item("a")));
    await flush();
    expect(result.current.isLoading).toBe(true);
    expect(result.current.isPlaying).toBe(true);
    expect(result.current.loadingTrackId).toBe("a");
    await emit(playing("k0"));
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isPlaying).toBe(true);
  });

  it("two quick starts leave the last tap playing", async () => {
    const { result } = await render();
    await act(async () => {
      result.current.playQueue(items("a", "b"), 0);
      result.current.playQueue(items("c", "d"), 1);
    });
    await flush();
    expect(result.current.currentTrack?.Id).toBe("d");
    const starts = test$().output.argsOf("start") as {
      current: { item: BaseItemDto };
    }[];
    expect(starts.at(-1)?.current.item.Id).toBe("d");
  });

  it("a stop right after a start leaves nothing playing", async () => {
    const { result } = await render();
    await act(async () => {
      result.current.playQueue(items("a"), 0);
      result.current.stop();
    });
    await flush();
    expect(result.current.currentTrack).toBeNull();
    expect(result.current.isPlaying).toBe(false);
    // The start was still on its way: it never reaches the output.
    expect(test$().output.callNames()).not.toContain("start");
  });

  it("an album plays in track order, from the track tapped", async () => {
    mockGetItems.mockResolvedValue({ data: { Items: items("a", "b", "c") } });
    const { result } = await render();
    await act(async () => result.current.playAlbum("album-1", 2));
    await flush();
    expect(mockGetItems).toHaveBeenCalledWith(
      expect.objectContaining({ parentId: "album-1", sortBy: ["IndexNumber"] }),
    );
    expect(result.current.currentTrack?.Id).toBe("c");
  });

  it("an album whose tracks arrive once another account signed in does not play", async () => {
    let answer: (value: unknown) => void = () => {};
    mockGetItems.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const { result } = await render();
    await act(async () => result.current.playAlbum("album-1"));
    await act(async () => store.set(userAtom, { Id: "user-b" }));
    await act(async () => answer({ data: { Items: items("a", "b") } }));
    await flush();
    expect(test$().output.callNames()).not.toContain("start");
    expect(result.current.currentTrack).toBeNull();
  });

  it("offline, only the downloaded tracks play, from the one tapped", async () => {
    mockNetwork.isConnected = false;
    jest
      .mocked(getLocalPath)
      .mockImplementation((id) =>
        id === "b" || id === "c" ? "file:///x" : null,
      );
    const { result } = await render();
    await act(async () => result.current.playQueue(items("a", "b", "c"), 2));
    await flush();
    expect(idsOf(result.current.queue)).toEqual(["b", "c"]);
    expect(result.current.currentTrack?.Id).toBe("c");
  });

  // A playlist is dated as played on this answer.
  it("says whether there was something to play", async () => {
    const { result } = await render();
    let started: boolean | undefined;
    await act(async () => {
      started = result.current.playQueue(items("a"));
    });
    expect(started).toBe(true);

    await act(async () => {
      started = result.current.playQueue([]);
    });
    expect(started).toBe(false);
  });

  it("offline with nothing downloaded, says that nothing plays", async () => {
    mockNetwork.isConnected = false;
    jest.mocked(getLocalPath).mockReturnValue(null);
    const { result } = await render();
    let started: boolean | undefined;
    await act(async () => {
      started = result.current.playTrack(items("a")[0], items("a", "b"));
    });
    expect(started).toBe(false);
  });

  it.each([
    [5, 1, "the start of the same track"],
    [2, 0, "the track before"],
  ])("previous at %is goes to %s (%s)", async (position, index) => {
    const { result } = await render();
    await act(async () => result.current.playQueue(items("a", "b"), 1));
    await flush();
    await emit(playing("k1"));
    await emit(progress("k1", position));
    test$().output.calls.length = 0;
    await act(async () => result.current.previous());
    await flush();
    expect(result.current.queueIndex).toBe(index);
    expect(test$().output.callNames()).toEqual([
      index === 1 ? "seekTo" : "start",
    ]);
  });

  it("previous on the first track with repeat all goes to the last copy of a track queued twice", async () => {
    const { result } = await render();
    await act(async () => {
      result.current.setRepeatMode("all");
      result.current.playQueue([item("a"), item("b"), item("a")], 0);
    });
    await flush();
    await act(async () => result.current.previous());
    await flush();
    expect(result.current.queueIndex).toBe(2);
  });

  it("jumps to the second copy of a track queued twice", async () => {
    const { result } = await render();
    await act(async () =>
      result.current.playQueue([item("a"), item("b"), item("a")], 0),
    );
    await flush();
    await act(async () => result.current.jumpToIndex(2));
    await flush();
    expect(result.current.queueIndex).toBe(2);
    const starts = test$().output.argsOf("start") as {
      current: { key: string };
    }[];
    expect(starts.at(-1)?.current.key).toBe("k2");
  });

  it("a seek reaches the output", async () => {
    const { result } = await render();
    await act(async () => result.current.playQueue(items("a"), 0));
    await flush();
    await act(async () => result.current.seek(30));
    await flush();
    expect(test$().output.argsOf("seekTo")).toEqual([30]);
  });

  it("play next puts the tracks right after the one playing", async () => {
    const { result } = await render();
    await act(async () => result.current.playQueue(items("a", "b", "c"), 1));
    await flush();
    await act(async () => result.current.playNext(items("x", "y")));
    await act(async () => result.current.addToQueue(item("z")));
    expect(idsOf(result.current.queue)).toEqual(["a", "b", "x", "y", "c", "z"]);
  });

  it("removing, moving and reordering edit the queue in place", async () => {
    const { result } = await render();
    await act(async () =>
      result.current.playQueue(items("a", "b", "c", "d"), 0),
    );
    await flush();
    await act(async () => result.current.removeFromQueue(3));
    await act(async () => result.current.moveInQueue(2, 1));
    expect(idsOf(result.current.queue)).toEqual(["a", "c", "b"]);
    // The screen hands the whole list back after one drag.
    const dragged = [...result.current.queue];
    const [moved] = dragged.splice(0, 1);
    dragged.splice(2, 0, moved);
    await act(async () => result.current.reorderQueue(dragged));
    expect(idsOf(result.current.queue)).toEqual(["c", "b", "a"]);
    expect(result.current.currentTrack?.Id).toBe("a");
    expect(result.current.canEditQueue).toBe(true);
  });

  it("clearing the queue keeps only the track that plays", async () => {
    const { result } = await render();
    await act(async () => result.current.playQueue(items("a", "b", "c"), 1));
    await flush();
    await act(async () => result.current.clearQueue());
    expect(idsOf(result.current.queue)).toEqual(["b"]);
    expect(result.current.queueIndex).toBe(0);
  });

  it("the shuffle and repeat buttons report at once while music plays", async () => {
    const { result } = await render();
    await act(async () => result.current.playQueue(items("a", "b", "c"), 0));
    await flush();
    test$().sent.length = 0;
    await act(async () => result.current.setRepeatMode("one"));
    await act(async () => result.current.toggleShuffle());
    await flush();
    expect(test$().sent.map((report) => report.kind)).toEqual([
      "progress",
      "progress",
    ]);
    expect(test$().sent[1]).toMatchObject({ repeat: "one", shuffled: true });
    expect(result.current.repeatMode).toBe("one");
    expect(result.current.shuffleEnabled).toBe(true);
  });

  it("a mode changed with nothing playing reports nothing, and applies to the next queue", async () => {
    const { result } = await render();
    await act(async () => result.current.setRepeatMode("all"));
    await flush();
    expect(test$().sent).toEqual([]);
    expect(storage.getString(MUSIC_REPEAT_STORAGE_KEY)).toBe("all");
    await act(async () => result.current.playQueue(items("a"), 0));
    await act(async () => result.current.stop());
    await act(async () => result.current.playQueue(items("b"), 0));
    await flush();
    expect(result.current.repeatMode).toBe("all");
  });

  it("a mode from the server's socket reaches the music", async () => {
    const { result } = await render();
    await act(async () => result.current.playQueue(items("a", "b"), 0));
    await flush();
    await emit(playing("k0"));
    await act(async () =>
      mockSubscribers.get("GeneralCommand")?.({
        Name: "SetRepeatMode",
        Arguments: { RepeatMode: "RepeatAll" },
      }),
    );
    expect(result.current.repeatMode).toBe("all");
  });

  it("the sleep timer entry sets a timer for the music (#2488)", async () => {
    const { result } = await render();
    await act(async () => result.current.playQueue(items("a", "b"), 0));
    await flush();
    expect(result.current.sleepTimer).toEqual({ mode: "off" });
    await act(async () => result.current.setSleepTimer({ mode: "chapter" }));
    await flush();
    expect(result.current.sleepTimer).toEqual({ mode: "chapter" });
    await act(async () =>
      result.current.setSleepTimer({
        mode: "duration",
        remainingMs: 600_000,
        totalMs: 600_000,
      }),
    );
    await flush();
    expect(result.current.sleepTimer).toMatchObject({
      mode: "duration",
      totalMs: 600_000,
    });
  });

  it("the queue keeps its identity while the position moves", async () => {
    const { result } = await render();
    await act(async () => result.current.playQueue(items("a", "b"), 0));
    await flush();
    await emit(playing("k0"));
    const { queue, originalQueue } = result.current;
    await emit(progress("k0", 5));
    expect(result.current.progress).toBe(5);
    expect(result.current.queue).toBe(queue);
    expect(result.current.originalQueue).toBe(originalQueue);
  });

  it("the sleep countdown runs only while the music plays, and starts over when the same time is picked again", async () => {
    jest.useFakeTimers();
    try {
      const { result } = await render();
      await act(async () => result.current.playQueue(items("a", "b"), 0));
      await flush();
      await emit(playing("k0"));
      const tenMinutes = {
        mode: "duration",
        remainingMs: 600_000,
        totalMs: 600_000,
      } as const;
      await act(async () => result.current.setSleepTimer(tenMinutes));
      await flush();
      await act(async () => jest.advanceTimersByTime(5_000));
      expect(result.current.sleepTimer).toMatchObject({ remainingMs: 595_000 });
      await emit({
        ...playing("k0", 5),
        state: "paused",
        playWhenReady: false,
      });
      await act(async () => jest.advanceTimersByTime(10_000));
      expect(result.current.sleepTimer).toMatchObject({ remainingMs: 595_000 });
      await act(async () => result.current.setSleepTimer(tenMinutes));
      await flush();
      expect(result.current.sleepTimer).toMatchObject({ remainingMs: 600_000 });
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(["loading", "buffering"] as const)(
    "the sleep countdown stands still while the music is %s, as the engine's timer does",
    async (state) => {
      jest.useFakeTimers();
      try {
        const { result } = await render();
        await act(async () => result.current.playQueue(items("a", "b"), 0));
        await flush();
        await emit(playing("k0"));
        await act(async () =>
          result.current.setSleepTimer({
            mode: "duration",
            remainingMs: 600_000,
            totalMs: 600_000,
          }),
        );
        await flush();
        await act(async () => jest.advanceTimersByTime(5_000));
        await emit({ ...playing("k0", 5), state });
        await act(async () => jest.advanceTimersByTime(20_000));
        await emit(playing("k0", 5));
        await act(async () => jest.advanceTimersByTime(2_000));

        expect(result.current.sleepTimer).toMatchObject({
          remainingMs: 593_000,
        });
      } finally {
        jest.useRealTimers();
      }
    },
  );

  // In the background the app's timers stop while the music plays on.
  it("the sleep countdown follows the clock, not the ticks the app missed", async () => {
    jest.useFakeTimers();
    try {
      const { result } = await render();
      await act(async () => result.current.playQueue(items("a", "b"), 0));
      await flush();
      await emit(playing("k0"));
      await act(async () =>
        result.current.setSleepTimer({
          mode: "duration",
          remainingMs: 600_000,
          totalMs: 600_000,
        }),
      );
      await flush();
      await act(async () => jest.advanceTimersByTime(5_000));
      expect(result.current.sleepTimer).toMatchObject({ remainingMs: 595_000 });

      // 25 s go by with no tick, then the app comes back.
      jest.setSystemTime(Date.now() + 25_000);
      await act(async () => jest.advanceTimersByTime(1_000));

      expect(result.current.sleepTimer).toMatchObject({ remainingMs: 569_000 });
    } finally {
      jest.useRealTimers();
    }
  });

  // Android, the app swiped away: the screens go, the music and its timer do not.
  it("the sleep countdown goes on while the screens are gone, and stands still in a pause", async () => {
    jest.useFakeTimers();
    try {
      const first = await render();
      await act(async () => first.result.current.playQueue(items("a", "b"), 0));
      await flush();
      await emit(playing("k0"));
      await act(async () =>
        first.result.current.setSleepTimer({
          mode: "duration",
          remainingMs: 600_000,
          totalMs: 600_000,
        }),
      );
      await flush();
      await act(async () => jest.advanceTimersByTime(120_000));
      await act(async () => first.unmount());
      jest.setSystemTime(Date.now() + 60_000);
      test$().output.emit({
        ...playing("k0", 180),
        state: "paused",
        playWhenReady: false,
      });
      jest.setSystemTime(Date.now() + 30_000);

      const { result } = await render();
      expect(result.current.sleepTimer).toMatchObject({ remainingMs: 420_000 });
    } finally {
      jest.useRealTimers();
    }
  });

  it("another account stops the music and drops its queue", async () => {
    const { result } = await render();
    await act(async () => result.current.playQueue(items("a"), 0));
    await flush();
    await act(async () => {
      store.set(apiAtom, { basePath: "https://b.example" } as Api);
      store.set(userAtom, { Id: "user-b" });
    });
    await flush();
    expect(result.current.currentTrack).toBeNull();
  });

  it("follows the remote target while it is mounted", async () => {
    jest.mocked(watchAudioOutput).mockClear();
    mockUnwatch.mockClear();
    const { unmount } = await render();
    expect(watchAudioOutput).toHaveBeenCalledTimes(1);
    await act(async () => unmount());
    expect(mockUnwatch).toHaveBeenCalledTimes(1);
  });

  describe("while the TV plays the queue", () => {
    const onTv = async (sleepTimer = false) => {
      const hook = await render();
      await act(async () =>
        hook.result.current.playQueue(items("a", "b", "c"), 0),
      );
      await flush();
      await act(async () =>
        test$().session.setOutput(
          fakeAudioOutput({
            id: "cast",
            reportsItself: true,
            features: { rate: null, queueEdit: false, sleepTimer },
          }),
        ),
      );
      await flush();
      return hook;
    };

    // The entry of the sleep timer shows on a TV that keeps the timer itself.
    it.each([
      ["hidden on a TV without it", false, null],
      ["shown on a TV that keeps it", true, { mode: "off" }],
    ])("the sleep timer is %s", async (_name, sleepTimer, shown) => {
      const { result } = await onTv(sleepTimer);
      expect(result.current.sleepTimer).toEqual(shown);
    });

    // The receiver appends what it is sent at the end of its queue, PlayNext included.
    it("play next puts the tracks at the end of the queue, as the TV does", async () => {
      const { result } = await onTv();
      expect(result.current.canEditQueue).toBe(false);
      await act(async () => result.current.playNext(items("x")));
      expect(idsOf(result.current.queue)).toEqual(["a", "b", "c", "x"]);
    });

    it("the queue's order does not change under the TV", async () => {
      const { result } = await onTv();
      await act(async () => result.current.removeFromQueue(2));
      await act(async () => result.current.moveInQueue(2, 1));
      await act(async () =>
        result.current.reorderQueue([...result.current.queue].reverse()),
      );
      await act(async () => result.current.clearQueue());
      await act(async () => result.current.toggleShuffle());
      expect(idsOf(result.current.queue)).toEqual(["a", "b", "c"]);
      expect(result.current.shuffleEnabled).toBe(false);
    });
  });

  describe("a queue restored at launch", () => {
    beforeEach(leaveQueueFromLastLaunch);

    it("shows where it stopped, sets no lock screen buttons and reports nothing before it plays", async () => {
      const { result } = await render();
      expect(result.current.currentTrack?.Id).toBe("b");
      expect(result.current.progress).toBe(42);
      expect(result.current.isPlaying).toBe(false);
      expect(test$().output.callNames()).toEqual([]);
      expect(test$().sent).toEqual([]);
    });

    it("plays its track where it stopped, the next armed, and reports that start", async () => {
      const { result } = await render();
      await act(async () => result.current.resume());
      await flush();
      const [start] = test$().output.argsOf("start") as {
        current: { item: BaseItemDto };
        upcoming: { item: BaseItemDto }[];
        startSeconds: number;
      }[];
      expect(start.current.item.Id).toBe("b");
      expect(start.startSeconds).toBe(42);
      expect(start.upcoming[0].item.Id).toBe("c");
      expect(test$().sent).toEqual([
        expect.objectContaining({ kind: "start", positionTicks: 420_000_000 }),
      ]);
    });

    it("follows the position and the passages once it plays", async () => {
      const { result } = await render();
      await act(async () => result.current.resume());
      await flush();
      await emit(playing("k1", 42));
      await emit(progress("k1", 50));
      expect(result.current.progress).toBe(50);
      expect(result.current.duration).toBe(200);
      await emit({
        type: "advanced",
        fromKey: "k1",
        fromPositionSeconds: 200,
        toKey: "k2",
      });
      expect(result.current.currentTrack?.Id).toBe("c");
    });

    it.each([
      ["jumps to another of its tracks", "jump", "c"],
      ["walks to the next track", "next", "c"],
    ])("%s", async (_, how, expected) => {
      const { result } = await render();
      await act(async () =>
        how === "jump" ? result.current.jumpToIndex(2) : result.current.next(),
      );
      await flush();
      expect(result.current.currentTrack?.Id).toBe(expected);
    });

    it("a seek moves its position without playing it", async () => {
      const { result } = await render();
      await act(async () => result.current.seek(90));
      await flush();
      expect(result.current.progress).toBe(90);
      expect(test$().output.callNames()).toEqual([]);
    });

    it("a stop clears it, for the next launch too", async () => {
      const { result } = await render();
      await act(async () => result.current.stop());
      await flush();
      expect(result.current.queue).toEqual([]);
      expect(storage.getString(AUDIO_SESSION_STORAGE_KEY)).toBeUndefined();
    });

    it("keeps the repeat mode it had", async () => {
      mockSession.current?.session.configure({ api, userId: "user-a" });
      mockSession.current?.session.setRepeat("one");
      mockSession.renew();
      const { result } = await render();
      expect(result.current.repeatMode).toBe("one");
    });
  });
});

// Bench, 22/12: leaving the home Wi-Fi stopped the music and emptied the queue.
test("the signed-in server at its other address keeps the music playing", async () => {
  store.set(userAtom, { Id: "user-a", ServerId: "server-1" });
  const { result } = await render();
  const { session, output } = test$();
  await act(async () => {
    await session.playEntries("music", items("a", "b"), { index: 0 });
  });
  await emit(playing("k0", 10));

  await act(async () =>
    store.set(apiAtom, { basePath: "https://away.example" } as Api),
  );
  await flush();

  expect(output.callNames()).not.toContain("stop");
  expect(idsOf(result.current.queue)).toEqual(["a", "b"]);
  expect(result.current.isPlaying).toBe(true);
});

test("once the screens are gone, the lock screen's next still moves the queue", async () => {
  const hook = await render();
  const { session } = test$();
  session.configure({ api, userId: "user-a" });
  await act(async () => {
    await session.playEntries("music", items("a", "b", "c"), { index: 0 });
  });
  await emit(playing("k0", 10));

  // The app swiped away: the tree unmounts, the session plays on.
  await hook.unmount();
  await flush();
  await emit({ type: "remoteRequest", request: "next" });

  expect(session.getSnapshot().index).toBe(1);
});

// CodeRabbit on #2265: Play all asks the server first, and its late answer
// replaced a song tapped meanwhile.
describe("a play that waits for its queue", () => {
  /** The album on a TV whose answer to a stop, or to a start, the test gives. */
  const onSlowTv = async () => {
    const hook = await render();
    await act(async () => hook.result.current.playQueue(items("a", "b"), 0));
    await flush();
    const tv = fakeAudioOutput({ id: "cast", reportsItself: true });
    let answerStop = () => {};
    tv.stop = () =>
      new Promise<void>((resolve) => {
        answerStop = resolve;
      });
    await act(async () => test$().session.setOutput(tv));
    await flush();
    return { ...hook, tv, answerStop: () => answerStop() };
  };

  it("stays the latest one until something else plays", async () => {
    const { result } = await render();
    let isLatestPlay = result.current.claimPlay();
    expect(isLatestPlay()).toBe(true);

    await act(async () => {
      result.current.playTrack(item("b"), items("a", "b"));
      // At the press, not once the player took the queue.
      expect(isLatestPlay()).toBe(false);
    });
    await flush();

    isLatestPlay = result.current.claimPlay();
    await act(async () => result.current.playQueue(items("a", "b")));
    expect(isLatestPlay()).toBe(false);
  });

  it("gives way to a later press that waits too", async () => {
    const { result } = await render();
    const first = result.current.claimPlay();
    const second = result.current.claimPlay();
    expect(first()).toBe(false);
    expect(second()).toBe(true);
  });

  it("outlives the start of a song tapped just before it", async () => {
    const { result } = await render();
    let isLatestPlay = () => false;
    await act(async () => {
      result.current.playTrack(item("a"));
      isLatestPlay = result.current.claimPlay();
    });
    await flush();
    expect(result.current.currentTrack?.Id).toBe("a");
    expect(isLatestPlay()).toBe(true);
  });

  it("still starts after a pause, a skip and a move to the TV", async () => {
    const { result } = await render();
    await act(async () => result.current.playQueue(items("a", "b", "c"), 1));
    await flush();
    await emit(playing("k1", 1));
    const isLatestPlay = result.current.claimPlay();
    await act(async () => result.current.pause());
    await act(async () => result.current.resume());
    await act(async () => result.current.next());
    await act(async () => result.current.previous());
    await act(async () =>
      test$().session.setOutput(
        fakeAudioOutput({ id: "cast", reportsItself: true }),
      ),
    );
    await flush();
    expect(isLatestPlay()).toBe(true);
  });

  it("does not start once the player was closed", async () => {
    const { result } = await render();
    await act(async () => result.current.playQueue(items("a")));
    await flush();
    const isLatestPlay = result.current.claimPlay();
    await act(async () => result.current.stop());
    expect(isLatestPlay()).toBe(false);
  });

  it("does not start after a stop sent through the server", async () => {
    const { result } = await render();
    await act(async () => result.current.playQueue(items("a")));
    await flush();
    const isLatestPlay = result.current.claimPlay();
    await act(async () =>
      mockSubscribers.get("Playstate")?.({ Command: "Stop" }),
    );
    expect(isLatestPlay()).toBe(false);
  });

  it.each([
    ["signed out", null],
    ["switched account", { Id: "user-b" }],
  ])("does not start in the session that follows, %s", async (_name, next) => {
    const { result } = await render();
    const isLatestPlay = result.current.claimPlay();
    await act(async () => store.set(userAtom, next));
    await flush();
    expect(isLatestPlay()).toBe(false);
  });

  it("survives the same account at its other address", async () => {
    store.set(userAtom, { Id: "user-a", ServerId: "server-1" });
    const { result } = await render();
    const isLatestPlay = result.current.claimPlay();
    await act(async () =>
      store.set(apiAtom, { basePath: "https://away.example" } as Api),
    );
    await flush();
    expect(isLatestPlay()).toBe(true);
  });

  it("does not take the player from an audiobook started meanwhile", async () => {
    const { result } = await render();
    const isLatestPlay = result.current.claimPlay();
    await act(async () =>
      test$().session.playEntries("book", items("part-1"), { index: 0 }),
    );
    expect(isLatestPlay()).toBe(false);
  });

  // The two defects of the old player: the TV's late answer emptied what was
  // pressed since, or left the stopped queue behind.
  it("pressed after a stop the TV answers late, leaves the player empty and still starts", async () => {
    const { result, answerStop } = await onSlowTv();
    let isLatestPlay = () => false;
    await act(async () => result.current.stop());
    await act(async () => {
      isLatestPlay = result.current.claimPlay();
    });
    // Before the answer as after it: nothing of the stopped queue shows.
    expect(result.current.queue).toEqual([]);
    await act(async () => answerStop());
    await flush();
    expect(result.current.currentTrack).toBeNull();
    expect(result.current.queue).toEqual([]);
    expect(storage.getString(AUDIO_SESSION_STORAGE_KEY)).toBeUndefined();
    expect(isLatestPlay()).toBe(true);
  });

  it("a song tapped before the TV answers a stop stays in the player", async () => {
    const { result, answerStop } = await onSlowTv();
    await act(async () => result.current.stop());
    await act(async () => result.current.playTrack(item("x")));
    await act(async () => answerStop());
    await flush();
    expect(result.current.currentTrack?.Id).toBe("x");
    expect(idsOf(result.current.queue)).toEqual(["x"]);
  });

  it("a cast that fails after a stop does not bring the stopped queue back", async () => {
    const { result, tv, answerStop } = await onSlowTv();
    await act(async () => result.current.stop());
    tv.start = () => Promise.reject(new Error("the TV refused"));
    await act(async () => result.current.playTrack(item("x")));
    await act(async () => answerStop());
    await flush();
    expect(idsOf(result.current.queue)).toEqual(["x"]);
    expect(result.current.isPlaying).toBe(false);
  });
});
