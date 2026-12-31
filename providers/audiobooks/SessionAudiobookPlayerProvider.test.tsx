import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook } from "@testing-library/react-native";
import { Provider } from "jotai";
import type React from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner-native";
import type { AudioPlayerMenuLine } from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import type { createAudioSession } from "@/services/audio/AudioSession";
import type { OutputEvent } from "@/services/audio/output";
import {
  type FakeAudioOutput,
  fakeAudioOutput,
} from "@/test-utils/fakeAudioOutput";
import { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { settingsAtom } from "@/utils/atoms/settings";
import type { PlaybackReport } from "@/utils/audio/reportQueue";
import type { Audiobook } from "@/utils/audiobooks/books";
import type { SleepTimer } from "@/utils/audiobooks/sleepTimer";
import {
  getLocalProgress,
  loadSession,
  saveSession,
  setLocalProgress,
} from "@/utils/audiobooks/storage";
import {
  sleepTimerLabel,
  sleepTimerLines,
  speedLines,
} from "@/utils/audioPlayer/audioPlayerMenu";
import { store } from "@/utils/store";
import { enterVideoSession } from "@/utils/videoSession";
import { useAudiobookPlayer } from "./AudiobookPlayerContext";
import { SessionAudiobookPlayerProvider } from "./SessionAudiobookPlayerProvider";

interface TestSession {
  output: FakeAudioOutput;
  sent: PlaybackReport[];
  session: ReturnType<typeof createAudioSession>;
}

// A new session over a fake output for every test, read by the provider and
// by the book content through `audioSession`: the app's singletons would
// carry a book from one test to the next.
jest.mock("@/services/audio/AudioSession", () => {
  const actual = jest.requireActual("@/services/audio/AudioSession");
  const { fakeAudioOutput } = jest.requireActual(
    "@/test-utils/fakeAudioOutput",
  );
  const mockSession: { current: TestSession; fresh: () => void } = {
    current: undefined as unknown as TestSession,
    fresh: () => {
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
    },
  };
  mockSession.fresh();
  const audioSession = new Proxy(
    {},
    {
      get: (_target, name) => Reflect.get(mockSession.current.session, name),
    },
  );
  return { ...actual, audioSession, mockSession };
});
const mockSession = (
  jest.requireMock("@/services/audio/AudioSession") as {
    mockSession: { current: TestSession; fresh: () => void };
  }
).mockSession;

/** The detail of a book from a list, held until the test lets it go. */
const mockDetail: { held: Promise<void> | null } = { held: null };
// The book content of each test's session; the server is never asked for the
// book's point here (its rules are proven in bookContent.test.ts).
jest.mock("@/services/audio/bookContent", () => {
  const actual = jest.requireActual("@/services/audio/bookContent");
  const { store } = jest.requireActual("@/utils/store");
  const { userAtom } = jest.requireActual("@/utils/atoms/api");
  const { accountKeyFor } = jest.requireActual("@/utils/accountKey");
  const { mockSession } = jest.requireMock("@/services/audio/AudioSession");
  let offline = false;
  let content: ReturnType<typeof actual.createBookContent>;
  let builtFor: unknown = null;
  const current = () => {
    if (builtFor !== mockSession.current.session) {
      builtFor = mockSession.current.session;
      content = actual.createBookContent({
        session: mockSession.current.session,
        readBook: async () => null,
        account: () => accountKeyFor(store.get(userAtom)),
        now: () => Date.now(),
        isOffline: () => offline,
        withDetail: async (book: unknown) => {
          await mockDetail.held;
          return book;
        },
      });
    }
    return content;
  };
  return {
    ...actual,
    bookContent: new Proxy(
      {},
      { get: (_target, name) => current()[name as keyof typeof content] },
    ),
    setBooksOffline: (next: boolean) => {
      offline = next;
    },
  };
});

/** The speed menu's lines, as the audio screen draws them. */
let speedMenu: AudioPlayerMenuLine[] = [];
/** What the audio screen says of the sleep timer: the time left, or the line checked in its menu. */
let shownTimer: string | undefined;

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
  getLocalPath: jest.fn(() => null),
  isDownloading: jest.fn(() => false),
  downloadTrack: jest.fn(() => Promise.resolve()),
}));
const mockMarkPlayed = jest.fn((_request: { datePlayed?: string }) =>
  Promise.resolve(),
);
jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  ...jest.requireActual("@jellyfin/sdk/lib/utils/api"),
  getUserDataApi: () => ({
    markPlayedItem: mockMarkPlayed,
    markUnplayedItem: jest.fn(() => Promise.resolve()),
  }),
}));
jest.mock("@/utils/jellyfin/audio/getAudioStreamUrl", () => ({
  getAudioStreamUrl: jest.fn(() => Promise.resolve(null)),
}));

const api = makeApi();
const TICKS = 10_000_000;
const part = (id: string): BaseItemDto => ({
  Id: id,
  Name: id,
  RunTimeTicks: 1000 * TICKS,
});
const book: Audiobook = {
  id: "p1",
  title: "The book",
  authors: [],
  narrators: [],
  imageItemId: null,
  folderId: "folder",
  parts: [part("p1"), part("p2"), part("p3")],
};

const flush = async () => {
  await act(async () => {
    for (let tick = 0; tick < 30; tick++) await Promise.resolve();
  });
};

const queryClient = new QueryClient();
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={queryClient}>
    <Provider store={store}>
      <SessionAudiobookPlayerProvider>
        {children}
      </SessionAudiobookPlayerProvider>
    </Provider>
  </QueryClientProvider>
);

beforeEach(() => {
  clearMmkv();
  mockSession.fresh();
  mockDetail.held = null;
  mockNetwork.isConnected = true;
  api.mock.reset();
  api.mock.resetHistory();
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-a", ServerId: "server" });
  store.set(settingsAtom, {} as never);
  mockSession.current.session.configure({ api, userId: "user-a" });
  mockMarkPlayed.mockClear();
});

test("marked finished while it plays, it stops, stays finished, and each part is marked played later than the one before", async () => {
  const hook = await renderHook(() => useAudiobookPlayer(), { wrapper });
  await act(async () => {
    await hook.result.current.playBook(book, { position: 1500 });
  });
  await flush();
  await act(async () => {
    mockSession.current.output.emit({
      type: "state",
      key: "k1",
      state: "playing",
      playWhenReady: true,
      positionSeconds: 500,
      durationSeconds: 1000,
      cause: "app",
    } as OutputEvent);
  });
  await flush();

  await act(async () => {
    await hook.result.current.markFinished(book);
  });
  await flush();

  expect(hook.result.current.isFinished).toBe(true);
  expect(hook.result.current.isPlaying).toBe(false);
  expect(getLocalProgress("server:user-a", "p1")?.finished).toBe(true);
  const dates = mockMarkPlayed.mock.calls.map((call) =>
    Date.parse(call[0].datePlayed ?? ""),
  );
  expect(dates).toHaveLength(3);
  expect(dates[0]).toBeLessThan(dates[1]);
  expect(dates[1]).toBeLessThan(dates[2]);
});

const mount = () => renderHook(() => useAudiobookPlayer(), { wrapper });
type Hook = Awaited<ReturnType<typeof mount>>;
const run = async (
  hook: Hook,
  gesture: (player: Hook["result"]["current"]) => Promise<unknown> | unknown,
) => {
  await act(async () => {
    await gesture(hook.result.current);
  });
  await flush();
};
const emit = async (event: OutputEvent) => {
  await act(async () => {
    mockSession.current.output.emit(event);
  });
  await flush();
};
const playingAt = (key: string, positionSeconds: number) =>
  emit({
    type: "state",
    key,
    state: "playing",
    playWhenReady: true,
    positionSeconds,
    durationSeconds: 1000,
    cause: "app",
  } as OutputEvent);
/** The book playing in its last part, then played to its end. */
const playedToItsEnd = async (hook: Hook) => {
  await run(hook, (player) => player.playBook(book, { position: 2990 }));
  await playingAt("k2", 990);
  await emit({ type: "ended", key: "k2", positionSeconds: 1000 });
};
const saved = () => getLocalProgress("server:user-a", "p1");

test("marked finished while it loads, it does not play", async () => {
  const hook = await mount();
  let release = () => {};
  mockDetail.held = new Promise((resolve) => {
    release = resolve;
  });
  let loading: Promise<void> | undefined;
  await act(async () => {
    loading = hook.result.current.playBook(book);
  });
  await flush();

  await run(hook, (player) => player.markFinished(book));
  release();
  await act(async () => {
    await loading;
  });
  await flush();

  expect(mockSession.current.output.callNames()).not.toContain("start");
  expect(hook.result.current.isPlaying).toBe(false);
  expect(hook.result.current.isLoading).toBe(false);
  expect(saved()).toMatchObject({ finished: true, partIndex: 2 });
  expect(mockMarkPlayed).toHaveBeenCalledTimes(3);
});

test("played to its end, it stays finished once closed", async () => {
  const hook = await mount();
  await playedToItsEnd(hook);

  await run(hook, (player) => player.stop());

  expect(saved()?.finished).toBe(true);
});

test.each([
  ["marked finished", (hook: Hook) => run(hook, (p) => p.markFinished(book))],
  [
    "played to its end",
    (_hook: Hook) => emit({ type: "ended", key: "k2", positionSeconds: 1000 }),
  ],
])("%s, it shows as finished until it plays again", async (_label, end) => {
  const hook = await mount();
  await run(hook, (player) => player.playBook(book, { position: 2990 }));
  await playingAt("k2", 990);

  await end(hook);
  expect(hook.result.current.isFinished).toBe(true);
  await run(hook, (player) => player.play());

  expect(hook.result.current.isFinished).toBe(false);
});

test("brought back after a restart, it still shows as finished", async () => {
  saveSession({
    account: "server:user-a",
    book,
    partIndex: 2,
    partPosition: 1000,
    queue: [],
  });
  setLocalProgress("server:user-a", {
    bookId: "p1",
    partIndex: 2,
    partPosition: 1000,
    updatedAt: Date.now(),
    finished: true,
  });

  const hook = await mount();

  expect(hook.result.current.book?.id).toBe("p1");
  expect(hook.result.current.isFinished).toBe(true);
});

test("marked unfinished after its end, it starts from the beginning", async () => {
  const hook = await mount();
  await playedToItsEnd(hook);

  await run(hook, (player) => player.markUnfinished(book));
  expect(hook.result.current.isFinished).toBe(false);
  // Until the next save, the session kept the end, where a restart brought the book back.
  expect(loadSession()).toMatchObject({ partIndex: 0, partPosition: 0 });
  await run(hook, (player) => player.stop());

  expect(saved()).toMatchObject({ finished: false, partPosition: 0 });
  await run(hook, (player) => player.playBook(book));
  const start = mockSession.current.output.argsOf("start").at(-1) as {
    current: { item: { Id: string } };
    startSeconds: number;
  };
  expect(start.current.item.Id).toBe("p1");
  expect(start.startSeconds).toBe(0);
});

test("the position stays unset while the book loads", async () => {
  const hook = await mount();

  await run(hook, (player) => player.playBook(book, { position: 1500 }));
  expect(hook.result.current.isLoading).toBe(true);
  await playingAt("k1", 500);

  expect(hook.result.current.isLoading).toBe(false);
});

test("a position saved offline goes to the server once the network is back", async () => {
  api.mock.onPost(/\/Sessions\/Playing\/Stopped$/).reply(204);
  mockNetwork.isConnected = false;
  setLocalProgress("server:user-a", {
    bookId: "p1",
    partIndex: 1,
    partPosition: 120,
    updatedAt: 1,
    pendingSyncItemId: "p2",
  });
  const hook = await mount();
  await flush();
  expect(api.mock.history.post ?? []).toEqual([]);

  mockNetwork.isConnected = true;
  await hook.rerender({});
  await flush();

  const sent = (api.mock.history.post ?? []).map((request) =>
    JSON.parse(request.data),
  );
  expect(sent).toEqual([{ ItemId: "p2", PositionTicks: 1_200_000_000 }]);
  expect(saved()?.pendingSyncItemId).toBeNull();
});

test("each part reports its own play method, the next one once it plays", async () => {
  const hook = await mount();
  await run(hook, (player) => player.playBook(book, { position: 0 }));
  expect(hook.result.current.partMedia).toEqual({
    mediaSource: { Id: "source-p1" },
    method: "DirectPlay",
  });

  await emit({
    type: "advanced",
    fromKey: "k0",
    fromPositionSeconds: 1000,
    toKey: "k1",
  });

  expect(hook.result.current.partMedia?.mediaSource?.Id).toBe("source-p2");
});

// Found on the bench of task 13: swiping the app away unmounts the React tree
// while the session plays on, and the book content stopped hearing it.
test("once the screens are gone, the lock screen title still follows the chapter", async () => {
  const chaptered: Audiobook = {
    ...book,
    parts: [
      {
        ...part("p1"),
        Chapters: [
          { Name: "One", StartPositionTicks: 0 },
          { Name: "Two", StartPositionTicks: 600 * TICKS },
        ],
      },
      part("p2"),
    ],
  };
  const hook = await mount();
  await run(hook, (player) => player.playBook(chaptered, { position: 590 }));
  await playingAt("k0", 590);
  await hook.unmount();
  mockSession.current.output.calls.length = 0;

  await act(async () => {
    mockSession.current.output.emit({
      type: "progress",
      key: "k0",
      positionSeconds: 601,
      durationSeconds: 1000,
    } as OutputEvent);
  });
  await flush();

  expect(
    mockSession.current.output.argsOf("setNowPlaying").at(-1),
  ).toMatchObject({ title: "Two" });
});

// Found on the bench: "3:34" stayed on screen for a minute while the book played.
describe("the sleep timer on screen", () => {
  const FIVE_MINUTES = {
    mode: "duration",
    remainingMs: 300_000,
    totalMs: 300_000,
  } as const;
  let clock = 0;
  let clockSpy: jest.SpyInstance;
  beforeEach(() => {
    clock = 1_000_000;
    clockSpy = jest.spyOn(Date, "now").mockImplementation(() => clock);
  });
  afterEach(() => clockSpy.mockRestore());

  const SleepMenu = () => {
    const { sleepTimer } = useAudiobookPlayer();
    const { t } = useTranslation();
    if (sleepTimer) {
      shownTimer =
        sleepTimer.mode === "duration"
          ? (sleepTimerLabel(sleepTimer, "chapter", t) ?? undefined)
          : sleepTimerLines(sleepTimer, "chapter", t).find(
              ({ checked }) => checked,
            )?.label;
    }
    return null;
  };
  const mountWithMenu = () =>
    renderHook(() => useAudiobookPlayer(), {
      wrapper: ({ children }: { children: React.ReactNode }) =>
        wrapper({
          children: (
            <>
              <SleepMenu />
              {children}
            </>
          ),
        }),
    });
  /** `seconds` later, the engine tells where the book is. */
  const later = async (
    seconds: number,
    positionSeconds: number,
    key = "k0",
  ) => {
    clock += seconds * 1000;
    await emit({
      type: "progress",
      key,
      positionSeconds,
      durationSeconds: 1000,
    });
  };
  const pausedAt = (positionSeconds: number) =>
    emit({
      type: "state",
      key: "k0",
      state: "paused",
      playWhenReady: false,
      positionSeconds,
      durationSeconds: 1000,
      cause: "app",
    } as OutputEvent);
  const playingWith = async (timer: SleepTimer) => {
    const hook = await mountWithMenu();
    await run(hook, (player) => player.playBook(book, { position: 100 }));
    await playingAt("k0", 100);
    await run(hook, (player) => player.setSleepTimer(timer));
    return hook;
  };

  test("counts down while the book plays, stands still while it is paused", async () => {
    await playingWith(FIVE_MINUTES);
    expect(shownTimer).toBe("5:00");

    await later(1, 101);
    expect(shownTimer).toBe("4:59");
    await later(29, 130);
    expect(shownTimer).toBe("4:30");

    await pausedAt(130);
    // A move of the bar while paused tells a place too.
    await later(60, 200);
    expect(shownTimer).toBe("4:30");

    await playingAt("k0", 200);
    await later(10, 210);
    expect(shownTimer).toBe("4:20");
  });

  test("starts over when the same time is picked again", async () => {
    const hook = await playingWith(FIVE_MINUTES);
    await later(30, 130);
    expect(shownTimer).toBe("4:30");

    await run(hook, (player) => player.setSleepTimer(FIVE_MINUTES));
    expect(shownTimer).toBe("5:00");
    await later(5, 135);
    expect(shownTimer).toBe("4:55");
  });

  test("its seconds do not read the bookmarks again, another account does", async () => {
    const hook = await playingWith(FIVE_MINUTES);
    const { getBookmarks } = hook.result.current;

    await later(30, 130);
    expect(shownTimer).toBe("4:30");
    expect(hook.result.current.getBookmarks).toBe(getBookmarks);

    await act(async () => {
      store.set(userAtom, { Id: "user-b", ServerId: "server" });
    });
    expect(hook.result.current.getBookmarks).not.toBe(getBookmarks);
  });

  test("after a video, goes on from what was left", async () => {
    const hook = await playingWith(FIVE_MINUTES);
    clock += 86_000;
    await act(async () => enterVideoSession()());
    await flush();
    clock += 3_600_000;

    await run(hook, (player) => player.play());
    expect(shownTimer).toBe("3:34");
    // Loaded again, the parts have new keys.
    await playingAt("k3", 186);
    await later(56, 242, "k3");
    expect(shownTimer).toBe("2:38");
  });

  test("never shows less than zero, then is off once the engine stopped the book", async () => {
    await playingWith(FIVE_MINUTES);
    await later(301, 401);
    expect(shownTimer).toBe("0:00");

    await emit({
      type: "sleepTimer",
      reason: "elapsed",
      positionSeconds: 401,
    });
    expect(shownTimer).toBe("audiobooks.sleep.off");
  });

  test("to the end of the chapter, names the chapter and no time", async () => {
    await playingWith({ mode: "chapter" });
    await later(30, 130);
    expect(shownTimer).toBe("audiobooks.sleep.end_of_chapter");
  });

  test("is right when the screens come back on a book that played on", async () => {
    const hook = await playingWith(FIVE_MINUTES);
    await hook.unmount();
    await later(30, 130);

    await mountWithMenu();
    expect(shownTimer).toBe("4:30");
  });
});

describe("the review of the book provider", () => {
  test("a book that fails to load says so", async () => {
    jest.mocked(toast.error).mockClear();
    const hook = await mount();
    await run(hook, (player) => player.playBook(book, { position: 100 }));

    await emit({
      type: "error",
      key: "k0",
      slot: "current",
      message: "no stream",
    });

    expect(jest.mocked(toast.error)).toHaveBeenCalledTimes(1);
  });

  // Offline, a book cut while it played was said not to be downloaded (27/12).
  test.each([
    ["that never played is said not downloaded", false, "not_downloaded"],
    ["cut while it played is said not loaded", true, "failed_to_load"],
  ])("offline, a book %s", async (_name, played, message) => {
    jest.mocked(toast.error).mockClear();
    const hook = await mount();
    await run(hook, (player) => player.playBook(book, { position: 100 }));
    if (played) await playingAt("k0", 100);
    mockNetwork.isConnected = false;
    await hook.rerender({});

    await emit({
      type: "error",
      key: "k0",
      slot: "current",
      message: "no stream",
    });

    expect(jest.mocked(toast.error).mock.calls).toEqual([
      [`audiobooks.${message}`],
    ]);
  });

  // The engine opens a cut part again by itself, and fails only then.
  test.each([
    ["the part cut", "k0", "failed_to_load"],
    ["another part", "k1", "not_downloaded"],
  ])(
    "offline, a book that played, then could not open %s",
    async (_name, key, message) => {
      jest.mocked(toast.error).mockClear();
      const hook = await mount();
      await run(hook, (player) => player.playBook(book, { position: 100 }));
      await playingAt("k0", 100);
      mockNetwork.isConnected = false;
      await hook.rerender({});
      if (key !== "k0") await run(hook, (player) => player.seekTo(1500));

      await emit({
        type: "state",
        key,
        state: "loading",
        positionSeconds: 99,
        durationSeconds: 1000,
        playWhenReady: true,
        cause: "app",
      });
      await emit({ type: "error", key, slot: "current", message: "no stream" });

      expect(jest.mocked(toast.error).mock.calls).toEqual([
        [`audiobooks.${message}`],
      ]);
    },
  );

  test("the screens reading the player do not draw again at each second of the book", async () => {
    let renders = 0;
    const hook = await renderHook(
      () => {
        renders++;
        return useAudiobookPlayer();
      },
      { wrapper },
    );
    await run(hook, (player) => player.playBook(book, { position: 100 }));
    await playingAt("k0", 100);
    const before = renders;

    for (const second of [101, 102, 103]) {
      await emit({
        type: "progress",
        key: "k0",
        positionSeconds: second,
        durationSeconds: 1000,
      });
    }

    expect(renders).toBe(before);
  });

  test("another account signed in: the previous account's book is no longer shown", async () => {
    const hook = await mount();
    await run(hook, (player) => player.playBook(book, { position: 100 }));
    await playingAt("k0", 100);
    expect(hook.result.current.book?.id).toBe("p1");

    await act(async () => {
      store.set(userAtom, { Id: "user-b", ServerId: "server" });
      mockSession.current.session.configure({ api, userId: "user-b" });
    });
    await flush();

    expect(hook.result.current.book).toBeNull();
  });
});

describe("the speed of a book on the TV", () => {
  const tv = (rate: { min: number; max: number } | null) =>
    fakeAudioOutput({
      id: "cast",
      reportsItself: true,
      features: { rate, queueEdit: true, sleepTimer: true },
    });
  let player: ReturnType<typeof useAudiobookPlayer>;
  /** The speed control of the book player, on the player's values. */
  const SpeedControl = () => {
    player = useAudiobookPlayer();
    const { t } = useTranslation();
    speedMenu = speedLines(player.rate, player.rateRange ?? null, t);
    return null;
  };
  const playedOn = async (output: FakeAudioOutput) => {
    await act(async () => {
      await mockSession.current.session.setOutput(output, { play: true });
    });
    await flush();
  };
  const offered = () =>
    speedMenu.filter(({ role }) => role !== "title").map(({ label }) => label);

  beforeEach(async () => {
    speedMenu = [];
    await render(<SpeedControl />, { wrapper });
    await act(async () => {
      await player.playBook(book);
    });
    await flush();
  });

  test("the rates outside the TV's range are not offered during a cast", async () => {
    expect(offered()).toContain("3.0×");
    await playedOn(tv({ min: 0.5, max: 2 }));
    expect(offered()).toContain("2.0×");
    expect(offered()).not.toContain("2.5×");
    expect(offered()).not.toContain("3.0×");
  });

  test("the rate control is hidden without the feature", async () => {
    expect(speedMenu.map(({ id }) => id)).toContain("speed.title");
    await playedOn(tv(null));
    expect(player.rateRange).toBeNull();
    expect(speedMenu).toEqual([]);
  });

  test("during a cast the speed shown is the one the TV plays, and the book's own back on the phone", async () => {
    const phone = mockSession.current.output;
    await act(async () => {
      await player.setRate(3);
    });
    const onTv = tv({ min: 0.5, max: 2 });
    await playedOn(onTv);
    expect(onTv.argsOf("start")).toEqual([
      expect.objectContaining({ rate: 3 }),
    ]);
    // What the TV output says once the TV shows the speed it plays.
    await act(async () => {
      onTv.emit({ type: "rate", rate: 2 } as OutputEvent);
    });
    await flush();
    expect(player.rate).toBe(2);

    await playedOn(phone);
    expect(phone.argsOf("start").at(-1)).toEqual(
      expect.objectContaining({ rate: 3 }),
    );
    expect(player.rate).toBe(3);
    expect(store.get(settingsAtom)?.audiobookPlaybackRate).toBe(3);
  });
});

describe("the sleep timer entry", () => {
  const playing = async () => {
    const hook = await mount();
    await run(hook, (player) => player.playBook(book, { position: 100 }));
    await playingAt("k0", 100);
    return hook;
  };

  test("shows on the phone", async () => {
    const hook = await playing();
    expect(hook.result.current.sleepTimer).toEqual({ mode: "off" });
  });

  // Cast bench of 21/12: on a TV without the timer, "End of chapter" was
  // taken and the book went on into the next part.
  test.each([
    ["hidden on a TV without it", false, null],
    ["shown on a TV that keeps it", true, { mode: "off" }],
  ])("is %s", async (_name, sleepTimer, shown) => {
    const hook = await playing();
    await act(async () =>
      mockSession.current.session.setOutput(
        fakeAudioOutput({
          id: "cast",
          reportsItself: true,
          features: { rate: null, queueEdit: false, sleepTimer },
        }),
      ),
    );
    await flush();
    expect(hook.result.current.sleepTimer).toEqual(shown);
  });
});

test("a Pause sent from another device pauses the book, a Stop closes it", async () => {
  const hook = await mount();
  await run(hook, (player) => player.playBook(book, { position: 1500 }));
  await playingAt("k1", 500);
  expect(hook.result.current.isPlaying).toBe(true);

  await run(hook, () =>
    mockSubscribers.get("Playstate")?.({ Command: "Pause" }),
  );
  expect(hook.result.current.isPlaying).toBe(false);

  await run(hook, () =>
    mockSubscribers.get("Playstate")?.({ Command: "Stop" }),
  );
  expect(hook.result.current.book).toBeNull();
});
