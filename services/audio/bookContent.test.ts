import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  AUDIOBOOK_LOCAL_SAVE_INTERVAL_MS,
  AUDIOBOOK_RESUME_CHECK_TIMEOUT_MS,
  AUDIOBOOK_SLEEP_FADE_MS,
  DEFAULT_AUDIOBOOK_SKIP_FORWARD_SECONDS,
} from "@/constants/Audiobooks";
import { downloadTrack } from "@/providers/AudioStorage";
import { setJellyfinHeaders } from "@/test-utils/customHeaders";
import { fakeAudioOutput } from "@/test-utils/fakeAudioOutput";
import { clearMmkv } from "@/test-utils/mmkv";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { pluginSettingsAtom, settingsAtom } from "@/utils/atoms/settings";
import { waitForLocalStarts } from "@/utils/audio/localStarts";
import type { PlaybackReport } from "@/utils/audio/reportQueue";
import { resolveTrackSource } from "@/utils/audio/trackSource";
import type { Audiobook } from "@/utils/audiobooks/books";
import {
  getBookmarks,
  getLocalProgress,
  saveSession,
  setLocalProgress,
} from "@/utils/audiobooks/storage";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";
import { generateAudioProfile } from "@/utils/profiles/audio";
import { store } from "@/utils/store";
import { enterVideoSession } from "@/utils/videoSession";
import { createAudioSession, isPlayingOf } from "./AudioSession";
import { createBookContent } from "./bookContent";
import { createMusicContent } from "./musicContent";
import type { OutputEvent, OutputStart } from "./output";

jest.mock("@/utils/customHeaders", () =>
  jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
);
jest.mock("@/providers/AudioStorage", () => ({
  getLocalPath: jest.fn(() => null),
  isDownloading: jest.fn(() => false),
  downloadTrack: jest.fn(() => Promise.resolve()),
}));
jest.mock("@/utils/jellyfin/audio/getAudioStreamUrl", () => ({
  getAudioStreamUrl: jest.fn(),
}));

const api = { basePath: "https://a.example" } as Api;
const ACCOUNT = "account-a";
const TICKS = 10_000_000;

// Two parts of 1000 s: A (0) and B (600) in the first, C (0) and D (500) in the second.
const part = (
  id: string,
  chapters: [string, number][],
  userData: BaseItemDto["UserData"] = {},
): BaseItemDto => ({
  Id: id,
  Name: id,
  RunTimeTicks: 1000 * TICKS,
  Chapters: chapters.map(([Name, start]) => ({
    Name,
    StartPositionTicks: start * TICKS,
  })),
  UserData: userData,
});
const bookWith = (
  first: BaseItemDto["UserData"] = {},
  second: BaseItemDto["UserData"] = {},
): Audiobook => ({
  id: "p1",
  title: "The book",
  authors: ["An author"],
  narrators: [],
  imageItemId: "p1",
  folderId: "folder",
  parts: [
    part(
      "p1",
      [
        ["A", 0],
        ["B", 600],
      ],
      first,
    ),
    part(
      "p2",
      [
        ["C", 0],
        ["D", 500],
      ],
      second,
    ),
  ],
});

const flush = async () => {
  for (let tick = 0; tick < 30; tick++) await Promise.resolve();
};

const progress = (key: string, positionSeconds: number): OutputEvent => ({
  type: "progress",
  key,
  positionSeconds,
  durationSeconds: 1000,
});

const setup = (
  server: () => Audiobook | null = () => null,
  isOffline: () => boolean = () => false,
  withDetail?: (book: Audiobook) => Promise<Audiobook>,
  owner: string | (() => string | null) = ACCOUNT,
) => {
  const output = fakeAudioOutput();
  const sent: PlaybackReport[] = [];
  let keyCount = 0;
  let now = Date.parse("2026-12-09T10:00:00Z");
  const session = createAudioSession({
    output,
    send: async (_api, report) => {
      sent.push(report);
    },
    nextKey: () => `k${keyCount++}`,
    now: () => now,
  });
  session.configure({ api, userId: "user-a" });
  const readBook = jest.fn(async (_book: Audiobook, _timeoutMs: number) =>
    server(),
  );
  const content = createBookContent({
    session,
    readBook,
    account: typeof owner === "function" ? owner : () => owner,
    now: () => now,
    isOffline,
    withDetail,
  });
  const detach = content.attach();
  return {
    output,
    session,
    content,
    sent,
    readBook,
    detach,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
    starts: () => output.argsOf("start") as OutputStart[],
    reset: () => {
      sent.length = 0;
      output.calls.length = 0;
    },
  };
};

let detachAll: (() => void)[] = [];
const started = (context: ReturnType<typeof setup>) => {
  detachAll.push(context.detach);
  return context;
};

beforeEach(() => {
  clearMmkv();
  setJellyfinHeaders({});
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-a" });
  store.set(settingsAtom, {});
  store.set(pluginSettingsAtom, undefined);
  jest.mocked(downloadTrack).mockClear();
  jest.mocked(getAudioStreamUrl).mockResolvedValue(null);
});

describe("the end of a book", () => {
  const other: Audiobook = {
    id: "q1",
    title: "The next book",
    authors: [],
    narrators: [],
    imageItemId: null,
    folderId: null,
    parts: [part("q1", [["Q", 0]])],
  };
  const toTheEnd = async (context: ReturnType<typeof setup>) => {
    await context.content.resumeBook(bookWith(), { position: 1990 });
    await flush();
    playing(context, "k1", 990);
    await flush();
    context.reset();
    context.output.emit({ type: "ended", key: "k1", positionSeconds: 1000 });
    await flush();
  };

  it.each([
    ["plays the next book in the queue", "off", true],
    [
      "leaves the next book waiting after an end of chapter timer",
      "chapter",
      false,
    ],
  ] as const)("%s", async (_label, timer, plays) => {
    const context = started(setup());
    await context.content.resumeBook(bookWith());
    context.content.addToQueue(other);
    if (timer === "chapter") {
      await context.content.setBookSleepTimer({ mode: "chapter" });
    }
    await toTheEnd(context);

    expect(getLocalProgress(ACCOUNT, "p1")?.finished).toBe(true);
    const start = context.starts().at(-1);
    expect(start?.current.item.Id).toBe("q1");
    expect(start?.play).toBe(plays);
    expect(context.content.getState().queue).toEqual([]);
  });

  it("a queued book started from its page leaves the queue", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith());
    context.content.addToQueue(other);

    await context.content.resumeBook(other);
    await flush();

    expect(context.content.getState().queue).toEqual([]);
  });

  it("play on a finished book starts it over", async () => {
    const context = started(setup());
    await toTheEnd(context);
    context.reset();

    await context.content.play();
    await flush();

    const start = context.starts().at(-1);
    expect(start?.current.item.Id).toBe("p1");
    expect(start?.startSeconds).toBe(0);
    expect(context.content.getState().isFinished).toBe(false);
  });

  it.each(["playNext", "addToQueue"] as const)(
    "a book queued (%s) with none loaded plays at once",
    async (queued) => {
      const context = started(setup());
      context.content[queued](bookWith());
      await flush();
      expect(context.starts().map((start) => start.play)).toEqual([true]);
      expect(context.content.getState()).toMatchObject({
        book: { id: "p1" },
        queue: [],
      });
    },
  );

  it("with nothing queued, the book shows as finished", async () => {
    const context = started(setup());
    await toTheEnd(context);

    expect(context.content.getState().isFinished).toBe(true);
    expect(context.starts()).toEqual([]);
  });
});

describe("finishing the loaded book", () => {
  it("marked finished while it plays, it stops and stays finished; marked unfinished, it starts over", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 1500 });
    await flush();
    playing(context, "k1", 500);
    await flush();

    await context.content.markFinishedHere(bookWith());
    await flush();
    expect(context.output.callNames()).toContain("stop");
    expect(context.content.getState().isFinished).toBe(true);
    expect(getLocalProgress(ACCOUNT, "p1")).toMatchObject({
      partIndex: 1,
      partPosition: 1000,
      finished: true,
    });

    await context.content.markUnfinishedHere(bookWith());
    expect(context.content.getState().isFinished).toBe(false);
    expect(getLocalProgress(ACCOUNT, "p1")).toMatchObject({
      partIndex: 0,
      partPosition: 0,
    });
  });
});

describe("the device's copy", () => {
  it("offline, keeps the part the server has not heard yet; online again in that part, keeps it", async () => {
    let offline = true;
    const context = started(setup(undefined, () => offline));
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    expect(getLocalProgress(ACCOUNT, "p1")?.pendingSyncItemId).toBe("p1");

    offline = false;
    await context.content.seekBook(200);
    expect(getLocalProgress(ACCOUNT, "p1")?.pendingSyncItemId).toBe("p1");
    await context.content.seekBook(1200);
    expect(getLocalProgress(ACCOUNT, "p1")?.pendingSyncItemId).toBeNull();
  });

  it("cut offline in its last part, it keeps its place, for the server too, and is not finished", async () => {
    let offline = false;
    const context = started(
      setup(
        () => null,
        () => offline,
      ),
    );
    await context.content.resumeBook(bookWith(), { position: 1300 });
    await flush();
    playing(context, "k1", 304);
    offline = true;
    const cut = (state: "loading" | "error") =>
      context.output.emit({
        type: "state",
        key: "k1",
        state,
        playWhenReady: state === "loading",
        positionSeconds: 303,
        durationSeconds: 1000,
        cause: "app",
      });
    cut("loading");
    cut("error");
    context.output.emit({
      type: "error",
      key: "k1",
      slot: "current",
      message: "loading failed",
    });
    await flush();

    expect(getLocalProgress(ACCOUNT, "p1")).toMatchObject({
      partIndex: 1,
      partPosition: 303,
      finished: false,
      pendingSyncItemId: "p2",
    });
    expect(context.content.getState()).toMatchObject({
      isFinished: false,
      error: "loading failed",
    });
  });

  it("a place picked in a book only shown since the launch is where Play starts", async () => {
    const at = Date.parse("2026-12-09T08:00:00Z");
    const book = bookWith({
      PlaybackPositionTicks: 100 * TICKS,
      LastPlayedDate: new Date(at).toISOString(),
    });
    saveSession({
      account: ACCOUNT,
      book,
      partIndex: 0,
      partPosition: 100,
      queue: [],
    });
    setLocalProgress(ACCOUNT, {
      bookId: "p1",
      partIndex: 0,
      partPosition: 100,
      updatedAt: at,
      told: { partIndex: 0, partPosition: 100 },
    });
    const context = started(setup(() => book));
    await context.content.seekBook(900);
    await flush();
    context.advance(5_000);
    await context.content.play();
    await flush();

    // Loaded there once, paused, then played from there.
    expect(context.starts().map((start) => start.startSeconds)).toEqual([900]);
    expect(context.output.callNames()).toContain("play");
  });

  it("a finished book started over is no longer finished", async () => {
    setLocalProgress(ACCOUNT, {
      bookId: "p1",
      partIndex: 1,
      partPosition: 1000,
      updatedAt: Date.parse("2026-12-09T09:00:00Z"),
      finished: true,
    });
    const context = started(setup());
    await context.content.resumeBook(bookWith());
    await flush();

    expect(getLocalProgress(ACCOUNT, "p1")).toMatchObject({
      partIndex: 0,
      partPosition: 0,
      finished: false,
    });
  });
});

describe("a book from a library list", () => {
  const bare = (): Audiobook => {
    const book = bookWith();
    return {
      ...book,
      parts: book.parts.map(({ Chapters: _chapters, ...rest }) => rest),
    };
  };

  it.each([
    ["reads its chapters and people before it plays", true, "B"],
    ["plays with what it has when the server cannot tell more", false, "p1"],
  ] as const)("%s", async (_label, answers, title) => {
    const withDetail = jest.fn(async (book: Audiobook) =>
      answers ? bookWith() : book,
    );
    const context = started(setup(undefined, undefined, withDetail));

    await context.content.resumeBook(bare(), { position: 700 });
    await flush();

    expect(withDetail).toHaveBeenCalledTimes(1);
    const titles = context.output
      .argsOf("setNowPlaying")
      .map((info) => (info as { title: string }).title);
    expect(titles.at(-1)).toBe(title);
    expect(context.starts().at(-1)?.startSeconds).toBe(700);
  });

  it("a Pause while its detail is read leaves it loaded and paused", async () => {
    let answer: (book: Audiobook) => void = () => {};
    const withDetail = jest.fn(
      () => new Promise<Audiobook>((resolve) => (answer = resolve)),
    );
    const context = started(setup(undefined, undefined, withDetail));

    const loading = context.content.resumeBook(bare(), { position: 100 });
    await flush();
    await context.content.pause();
    answer(bookWith());
    await loading;
    await flush();

    expect(context.session.getSnapshot().kind).toBe("book");
    expect(context.starts().at(-1)?.play).toBe(false);
  });

  it("songs another client adds wait until it is on the session", async () => {
    let answer: (book: Audiobook) => void = () => {};
    const withDetail = () =>
      new Promise<Audiobook>((resolve) => (answer = resolve));
    const context = started(setup(undefined, undefined, withDetail));

    const loading = context.content.resumeBook(bare(), { position: 100 });
    expect(await waitForLocalStarts(1)).toBe(false);
    answer(bookWith());
    expect(await waitForLocalStarts(1000)).toBe(true);

    expect(context.session.getSnapshot().kind).toBe("book");
    await loading;
  });

  it("songs another client adds wait for the last book pressed only", async () => {
    const answers: ((book: Audiobook) => void)[] = [];
    const withDetail = () =>
      new Promise<Audiobook>((resolve) => answers.push(resolve));
    const context = started(setup(undefined, undefined, withDetail));

    void context.content.resumeBook(bare());
    await new Promise((resolve) => setTimeout(resolve, 120));
    const loading = context.content.resumeBook(bare());
    // The first press is past its time, the second one is not.
    const waiting = waitForLocalStarts(100);
    answers[1](bookWith());
    await loading;
    expect(await waiting).toBe(true);
    answers[0](bookWith());
  });

  it("songs another client adds still wait for it once the book before it is marked finished", async () => {
    let answer: (book: Audiobook) => void = () => {};
    const withDetail = () =>
      new Promise<Audiobook>((resolve) => (answer = resolve));
    const context = started(setup(undefined, undefined, withDetail));
    await context.content.resumeBook(bookWith());

    const loading = context.content.resumeBook({ ...bare(), id: "other" });
    await context.content.markFinishedHere(bookWith());
    expect(await waitForLocalStarts(1)).toBe(false);
    context.session.claimPlay();
    expect(await waitForLocalStarts(1)).toBe(true);
    answer(bookWith());
    await loading;
  });

  it("marked finished while its detail is read, it does not play and stays finished", async () => {
    let answer: (book: Audiobook) => void = () => {};
    const withDetail = jest.fn(
      () => new Promise<Audiobook>((resolve) => (answer = resolve)),
    );
    const context = started(setup(undefined, undefined, withDetail));

    const loading = context.content.resumeBook(bare(), { position: 100 });
    await flush();
    await context.content.markFinishedHere(bookWith());
    answer(bookWith());
    await loading;
    await flush();

    expect(context.starts().filter((start) => start.play)).toEqual([]);
    expect(getLocalProgress(ACCOUNT, "p1")?.finished).toBe(true);
  });

  it("a book read with its chapters is not read again", async () => {
    const withDetail = jest.fn(async (book: Audiobook) => book);
    const context = started(setup(undefined, undefined, withDetail));

    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();

    expect(withDetail).not.toHaveBeenCalled();
  });
});

describe("the lock screen's controls", () => {
  it("carry the book's skips from the settings and ask again after the smallest pause that changes Play", async () => {
    store.set(settingsAtom, {
      audiobookSkipBackSeconds: 15,
      audiobookSkipForwardSeconds: 45,
    } as never);
    const context = started(setup());

    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();

    expect(context.output.argsOf("setRemoteControls").at(-1)).toEqual({
      kind: "book",
      skipBackSeconds: 15,
      skipForwardSeconds: 45,
      askPlayAfterPausedMs: 60_000,
    });
  });

  it("take a skip the admin locked, and the default of a skip never set", async () => {
    store.set(settingsAtom, { audiobookSkipBackSeconds: 15 } as never);
    store.set(pluginSettingsAtom, {
      audiobookSkipBackSeconds: { locked: true, value: 10 },
    } as never);
    const context = started(setup());

    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();

    expect(context.output.argsOf("setRemoteControls").at(-1)).toMatchObject({
      skipBackSeconds: 10,
      skipForwardSeconds: DEFAULT_AUDIOBOOK_SKIP_FORWARD_SECONDS,
    });
  });
});

// The chapter's title replaces all the lock screen shows of the track: sent
// without its cover, the notification lost it as the book loaded.
describe("the cover on the lock screen", () => {
  const proxy = { "X-Proxy-Auth": "proxy-secret" };
  const covered = (item: BaseItemDto): BaseItemDto => ({
    ...item,
    ImageTags: { Primary: `cover-${item.Id}` },
  });
  const coveredBook = (): Audiobook => ({
    ...bookWith(),
    parts: bookWith().parts.map(covered),
  });
  const singleChapter = (): Audiobook => ({
    ...bookWith(),
    parts: [covered(part("p1", []))],
  });

  type Shown = {
    title: string;
    artworkUrl?: string;
    artworkHeaders?: Record<string, string>;
  };
  const shown = (context: ReturnType<typeof setup>) =>
    context.output.argsOf("setNowPlaying") as Shown[];
  const coverOf = ({ artworkUrl, artworkHeaders }: Omit<Shown, "title">) => ({
    artworkUrl,
    artworkHeaders,
  });
  /** What the engine loads a part with: the same address, or it fetches the cover again. */
  const loadedWith = async (item: BaseItemDto) => {
    const { track } = await resolveTrackSource(
      { key: "k", item },
      {
        api,
        userId: "user-a",
        profile: generateAudioProfile(),
        localPath: () => "/book.mp3",
        volumeFor: () => 1,
      },
    );
    return coverOf(track);
  };

  beforeEach(() => setJellyfinHeaders(proxy, api.basePath));

  it.each([
    ["one chapter", singleChapter, false],
    ["several chapters", coveredBook, false],
    ["one chapter, downloaded and offline", singleChapter, true],
  ])("stays as a book of %s loads", async (_label, book, offline) => {
    const context = started(setup(undefined, () => offline));
    await context.content.resumeBook(book());
    await flush();

    const loaded = await loadedWith(book().parts[0]);
    expect(loaded.artworkUrl).toContain("/Items/p1/Images/Primary");
    expect(loaded.artworkHeaders).toEqual(proxy);
    expect(shown(context).length).toBeGreaterThan(0);
    for (const info of shown(context)) expect(coverOf(info)).toEqual(loaded);
  });

  it("stays as the chapter changes, then is the next part's own", async () => {
    const context = started(setup());
    await context.content.resumeBook(coveredBook(), { position: 590 });
    await flush();
    playing(context, "k0", 590);
    context.reset();

    context.output.emit(progress("k0", 601));
    await flush();
    expect(shown(context).at(-1)).toMatchObject({
      title: "B",
      ...(await loadedWith(coveredBook().parts[0])),
    });

    context.output.emit({
      type: "advanced",
      fromKey: "k0",
      fromPositionSeconds: 1000,
      toKey: "k1",
    });
    await flush();
    expect(shown(context).at(-1)).toMatchObject({
      title: "C",
      ...(await loadedWith(coveredBook().parts[1])),
    });
  });

  it("is the book's when the part has none of its own", async () => {
    const context = started(setup());
    await context.content.resumeBook({ ...bookWith(), imageItemId: "folder" });
    await flush();

    const last = shown(context).at(-1);
    expect(last?.artworkUrl).toContain("/Items/folder/Images/Primary");
    expect(last?.artworkHeaders).toEqual(proxy);
  });

  it("a book without a cover shows none", async () => {
    const context = started(setup());
    await context.content.resumeBook({ ...bookWith(), imageItemId: null });
    await flush();

    expect(shown(context).at(-1)).toMatchObject({ title: "A" });
    expect(coverOf(shown(context).at(-1) as Shown)).toEqual({
      artworkUrl: undefined,
      artworkHeaders: undefined,
    });
  });
});

describe("the sleep timer", () => {
  it("its pause at the chapter's end is told to the server, and the timer is off after", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 590 });
    await flush();
    playing(context, "k0", 590);
    await context.content.setBookSleepTimer({ mode: "chapter" });
    await flush();
    context.reset();

    context.output.emit({
      type: "sleepTimer",
      reason: "stopAt",
      positionSeconds: 600,
    });
    paused(context, "k0", 600);
    await flush();

    expect(context.content.getState().sleepTimer.mode).toBe("off");
    expect(context.sent.at(-1)).toMatchObject({ isPaused: true });
    expect(getLocalProgress(ACCOUNT, "p1")?.partPosition).toBe(600);
  });
});

describe("a duration timer the engine lost", () => {
  const TIMER = { mode: "duration", remainingMs: 600_000, totalMs: 600_000 };
  const timed = async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 30 });
    await flush();
    playing(context, "k0", 30);
    await context.content.setBookSleepTimer({ ...TIMER, mode: "duration" });
    context.reset();
    return context;
  };
  const armed = (context: Awaited<ReturnType<typeof timed>>) =>
    context.output.argsOf("setSleepTimer").filter((timer) => timer !== null);

  // The screen went on showing it, and nothing stopped the book.
  it("goes on after a video, with the playing time it had left", async () => {
    const context = await timed();
    context.advance(150_000);
    paused(context, "k0", 180);
    context.advance(500_000);
    playing(context, "k0", 180);
    context.advance(50_000);
    enterVideoSession()();
    context.advance(3_600_000);

    await context.content.play();
    await flush();
    expect(armed(context)).toEqual([
      { durationMs: 400_000, fadeMs: AUDIOBOOK_SLEEP_FADE_MS },
    ]);
    expect(context.session.getSnapshot().sleepTimer.mode).toBe("duration");
    expect(context.content.getState().sleepTimer).toEqual({
      ...TIMER,
      remainingMs: 400_000,
    });
  });

  it("is off when no time was left", async () => {
    const context = await timed();
    context.advance(600_000);
    enterVideoSession()();

    await context.content.play();
    await flush();
    expect(armed(context)).toEqual([]);
    expect(context.content.getState().sleepTimer.mode).toBe("off");
  });

  it("does not come back with a book closed, then opened again", async () => {
    const context = await timed();
    await context.content.stop();
    await context.content.resumeBook(bookWith(), { position: 30 });
    await flush();
    expect(armed(context)).toEqual([]);
    expect(context.content.getState().sleepTimer.mode).toBe("off");
  });

  // The engine keeps its timer from one book to the next.
  it("is not set twice when it still runs", async () => {
    const context = await timed();
    context.advance(50_000);
    await context.content.resumeBook({
      ...bookWith(),
      id: "q1",
      parts: [part("q1", [["Q", 0]])],
    });
    await flush();
    expect(armed(context)).toEqual([]);
    expect(context.content.getState().sleepTimer.mode).toBe("duration");
  });
});

describe("starting a book", () => {
  it("starts where the server has it, the parts after queued", async () => {
    const context = started(setup());

    await context.content.resumeBook(
      bookWith(
        { PlaybackPositionTicks: 0 },
        { PlaybackPositionTicks: 300 * TICKS },
      ),
    );
    await flush();

    const start = context.starts().at(-1);
    expect(start?.current.item.Id).toBe("p2");
    expect(start?.startSeconds).toBe(300);
    expect(start?.play).toBe(true);
  });

  it("from its first part, the parts after are queued behind it", async () => {
    const context = started(setup());

    await context.content.resumeBook(bookWith(), { fromStart: true });
    await flush();

    const start = context.starts().at(-1);
    expect(start?.current.item.Id).toBe("p1");
    expect(start?.upcoming.map((entry) => entry.item.Id)).toEqual(["p2"]);
  });
});

describe("moving in the book", () => {
  it.each([
    ["while the book is paused leaves it paused", false],
    ["right after the load keeps the book playing", true],
  ])("a place picked %s", async (_label, wasPlaying) => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    if (!wasPlaying) {
      await context.content.pause();
      paused(context, "k0", 100);
    }
    await flush();
    context.reset();

    await context.content.seekBook(1300);
    await flush();

    const start = context.starts().at(-1);
    expect(start?.current.item.Id).toBe("p2");
    expect(start?.play).toBe(wasPlaying);
    expect(context.session.getSnapshot().playWhenReady).toBe(wasPlaying);
  });

  it("seekBook back into an earlier part loads that part at the place", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 1200 });
    await flush();
    playing(context, "k1", 200);
    context.reset();

    await context.content.seekBook(300);
    await flush();

    expect(context.starts().at(-1)).toMatchObject({ startSeconds: 300 });
    expect(context.starts().at(-1)?.current.item.Id).toBe("p1");
  });

  it("skipBook within the part only seeks", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    context.reset();

    await context.content.skipBook(30);
    await flush();

    expect(context.starts()).toEqual([]);
    expect(context.output.argsOf("seekTo")).toEqual([130]);
  });
});

describe("resuming after a pause", () => {
  it.each([
    [
      "picked in the list",
      (c: ReturnType<typeof setup>) => c.content.jumpToChapter(1),
    ],
    [
      "reached with next",
      (c: ReturnType<typeof setup>) => c.content.nextChapter(),
    ],
  ])("a chapter %s starts at the chapter", async (_label, pick) => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await context.content.pause();
    paused(context, "k0", 100);
    await flush();
    context.advance(2 * 60 * 60_000);

    await pick(context);
    await flush();
    context.reset();
    await context.content.play();
    await flush();

    expect(context.output.argsOf("seekTo")).toEqual([]);
    expect(context.output.callNames()).toContain("play");
  });
});

describe("play after a pause steps back by the pause's length", () => {
  it.each([
    ["after 30 seconds", 30_000, null],
    ["after 2 minutes", 2 * 60_000, 95],
    ["after 15 minutes", 15 * 60_000, 85],
    ["after 2 hours", 2 * 60 * 60_000, 70],
  ])("%s", async (_label, pause, seek) => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await context.content.pause();
    paused(context, "k0", 100);
    await flush();
    context.advance(pause);
    context.reset();

    await context.content.play();
    await flush();

    expect(context.output.argsOf("seekTo")).toEqual(
      seek === null ? [] : [seek],
    );
  });

  it("not with the auto rewind turned off", async () => {
    store.set(settingsAtom, { audiobookAutoRewind: false } as never);
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await context.content.pause();
    paused(context, "k0", 100);
    await flush();
    context.advance(15 * 60_000);
    context.reset();

    await context.content.play();
    await flush();

    expect(context.output.argsOf("seekTo")).toEqual([]);
  });
});

describe("a part longer than the server says", () => {
  it("stays in that part: the place and the chapter shown are its own", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 990 });
    await flush();
    playing(context, "k0", 990);
    await flush();

    context.output.emit(progress("k0", 1005));
    await flush();

    expect(context.content.bookPosition().position).toBe(1000);
    const titles = context.output
      .argsOf("setNowPlaying")
      .map((info) => (info as { title: string }).title);
    expect(titles.at(-1)).toBe("B");
  });
});

describe("resuming where another device listened", () => {
  const ahead = (now: number) =>
    bookWith(
      {},
      {
        PlaybackPositionTicks: 300 * TICKS,
        LastPlayedDate: new Date(now - 60_000).toISOString(),
      },
    );
  const pausedLongAgo = async (context: ReturnType<typeof setup>) => {
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await context.content.pause();
    paused(context, "k0", 100);
    await flush();
  };

  it("its own pause, heard a moment later, does not send it back", async () => {
    let server: Audiobook | null = null;
    const context = started(setup(() => server));
    await pausedLongAgo(context);
    // The server dates the pause it heard a moment after the save here.
    server = bookWith(
      {
        PlaybackPositionTicks: 100 * TICKS,
        LastPlayedDate: new Date(context.now() + 2_000).toISOString(),
      },
      {},
    );
    context.advance(2 * 60 * 60_000);
    context.reset();

    await context.content.play();
    await flush();

    expect(context.readBook).toHaveBeenCalled();
    expect(context.starts()).toEqual([]);
    expect(context.output.callNames()).toContain("play");
  });

  it("a book paused a moment ago plays on at once", async () => {
    const context = started(setup(() => ahead(Date.now())));
    await pausedLongAgo(context);
    context.advance(10_000);
    context.reset();

    await context.content.play();
    await flush();

    expect(context.readBook).not.toHaveBeenCalled();
    expect(context.output.callNames()).toEqual(["play"]);
  });

  it.each([
    ["keeps a book on the phone paused", false],
    ["does not hold a book on the TV", true],
  ])("a film opened while Play asks the server %s", async (_name, onTv) => {
    let answer: (book: Audiobook | null) => void = () => {};
    const context = started(setup());
    context.readBook.mockImplementation(
      () => new Promise((resolve) => (answer = resolve)),
    );
    const tv = fakeAudioOutput({ id: "cast", reportsItself: true });
    if (onTv) await context.session.setOutput(tv);
    const output = onTv ? tv : context.output;
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    await context.content.pause();
    await flush();
    context.advance(2 * 60 * 60_000);
    output.calls.length = 0;

    const playing = context.content.play();
    await flush();
    const leave = enterVideoSession();
    try {
      answer(null);
      await playing;
      await flush();
      expect(isPlayingOf(context.session.getSnapshot())).toBe(onTv);
      const played = output
        .callNames()
        .some((name) => name === "play" || name === "start");
      expect(played).toBe(onTv);
    } finally {
      leave();
    }
  });

  it("a Pause while Play asks the server keeps the book paused", async () => {
    let answer: (book: Audiobook | null) => void = () => {};
    const context = started(setup());
    context.readBook.mockImplementation(
      () => new Promise((resolve) => (answer = resolve)),
    );
    await pausedLongAgo(context);
    context.advance(2 * 60 * 60_000);
    context.reset();

    const asked = context.content.play();
    await flush();
    await context.content.pause();
    answer(ahead(context.now()));
    await asked;
    await flush();

    expect(context.starts().filter((start) => start.play)).toEqual([]);
    expect(context.output.callNames()).not.toContain("play");
  });

  it("a seek made while the server is asked wins over its answer", async () => {
    let answer: (book: Audiobook | null) => void = () => {};
    const context = started(setup());
    context.readBook.mockImplementation(
      () => new Promise((resolve) => (answer = resolve)),
    );
    await pausedLongAgo(context);
    context.advance(2 * 60 * 60_000);
    context.reset();

    const asked = context.content.play();
    await flush();
    await context.content.seekBook(400);
    answer(ahead(context.now()));
    await asked;
    await flush();

    expect(
      context.starts().filter((start) => start.current.item.Id === "p2"),
    ).toEqual([]);
  });
});

describe("what the server heard from this device", () => {
  // This device paused at 100 half an hour ago; the server's point, at 800,
  // is dated before that pause: Jellyfin 10.11 dates a part when its playback
  // starts only.
  const listenedOnElsewhere = (now: number, partIndex = 0, seconds = 800) =>
    bookWith(
      ...([0, 1].map((index) =>
        index === partIndex
          ? {
              PlaybackPositionTicks: seconds * TICKS,
              LastPlayedDate: new Date(now - 40 * 60_000).toISOString(),
            }
          : {},
      ) as [BaseItemDto["UserData"], BaseItemDto["UserData"]]),
    );
  const pausedHalfAnHourAgo = async (context: ReturnType<typeof setup>) => {
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await context.content.pause();
    paused(context, "k0", 100);
    await flush();
    context.advance(30 * 60_000);
    context.reset();
  };

  it("a place picked here is no longer kept once the server hears it", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await flush();
    await context.content.seekBook(120);
    await flush();
    expect(getLocalProgress(ACCOUNT, "p1")?.pickedAt).toEqual(
      expect.any(Number),
    );

    await context.content.pause();
    paused(context, "k0", 120);
    await flush();

    expect(getLocalProgress(ACCOUNT, "p1")).toMatchObject({
      pickedAt: null,
      told: { partIndex: 0, partPosition: 120 },
    });
  });

  it("another device listening on in a part it started earlier wins", async () => {
    let server: Audiobook | null = null;
    const context = started(setup(() => server));
    await pausedHalfAnHourAgo(context);
    server = listenedOnElsewhere(context.now());

    await context.content.play();
    await flush();

    const start = context.starts().at(-1);
    expect(start?.current.item.Id).toBe("p1");
    expect(start?.startSeconds).toBeGreaterThan(700);
    expect(start?.play).toBe(true);
  });

  it("a place picked near the last one told wins over another device's", async () => {
    let server: Audiobook | null = null;
    const context = started(setup(() => server));
    await pausedHalfAnHourAgo(context);
    server = listenedOnElsewhere(context.now());
    await context.content.seekBook(120);
    await flush();
    context.reset();

    await context.content.play();
    await flush();

    expect(
      context.starts().filter((start) => (start.startSeconds ?? 0) >= 700),
    ).toEqual([]);
    expect(context.content.bookPosition().position).toBeLessThan(700);
  });

  it("queueing a book keeps the other device's place the newer", async () => {
    let server: Audiobook | null = null;
    const context = started(setup(() => server));
    await pausedHalfAnHourAgo(context);
    server = listenedOnElsewhere(context.now(), 1, 300);
    context.content.addToQueue({
      id: "q1",
      title: "Another book",
      authors: [],
      narrators: [],
      imageItemId: null,
      folderId: null,
      parts: [part("q1", [["Q", 0]])],
    });

    await context.content.play();
    await flush();

    expect(context.starts().at(-1)?.current.item.Id).toBe("p2");
  });
});

describe("a Play around a load or a place picked", () => {
  const stateOf = (
    key: string,
    state: "loading" | "buffering" | "paused",
    positionSeconds: number,
    cause: "app" | "interruption" = "app",
  ) =>
    ({
      type: "state",
      key,
      state,
      playWhenReady: state !== "paused",
      positionSeconds,
      durationSeconds: 1000,
      cause,
    }) as OutputEvent;
  /** Plays on from the place, then headphones unplugged: a pause, no Play sent again. */
  const playsThenPausesFromOutside = async (
    context: ReturnType<typeof setup>,
    key: string,
    place: number,
  ) => {
    expect(isPlayingOf(context.session.getSnapshot())).toBe(true);
    expect(context.sent.filter((report) => report.isPaused)).toEqual([]);
    playing(context, key, place + 2);
    await flush();
    context.reset();

    context.output.emit(stateOf(key, "paused", place + 2, "interruption"));
    await flush();

    expect(isPlayingOf(context.session.getSnapshot())).toBe(false);
    expect(context.output.callNames()).not.toContain("play");
  };

  it("a Play asked while the book loads plays once it is loaded", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 1245 });
    await flush();

    context.output.emit(stateOf("k1", "loading", 245));
    context.output.emit(stateOf("k1", "buffering", 245));
    await flush();

    await playsThenPausesFromOutside(context, "k1", 245);
  });

  it.each([
    ["in another part", 1024, "k1", 24],
    ["in the part playing", 742, "k0", 742],
  ] as const)(
    "a Play asked around a place picked %s plays",
    async (_where, place, key, partPosition) => {
      const context = started(setup());
      await context.content.resumeBook(bookWith(), { position: 100 });
      await flush();
      playing(context, "k0", 100);
      await flush();
      context.reset();

      await context.content.seekBook(place);
      context.output.emit(stateOf(key, "buffering", partPosition));
      await flush();

      await playsThenPausesFromOutside(context, key, partPosition);
    },
  );
});

describe("a book restored at launch, not loaded on the output", () => {
  const restoredAt = (partIndex: number, partPosition: number) => {
    saveSession({
      account: ACCOUNT,
      book: bookWith(),
      partIndex,
      partPosition,
      queue: [],
    });
    setLocalProgress(ACCOUNT, {
      bookId: "p1",
      partIndex,
      partPosition,
      updatedAt: Date.parse("2026-12-09T10:00:00Z"),
    });
    return started(setup());
  };

  it("a remote seek on a book restored at launch moves the output", async () => {
    const context = restoredAt(1, 300);

    await context.content.seekBook(120);
    await flush();

    const start = context.starts().at(-1);
    expect(start?.current.item.Id).toBe("p1");
    expect(start?.startSeconds).toBe(120);
    expect(start?.play).toBe(false);
  });

  it("a remote jump on a book only restored here moves the output", async () => {
    const context = restoredAt(0, 300);

    await context.content.skipBook(30);
    await flush();

    const start = context.starts().at(-1);
    expect(start?.current.item.Id).toBe("p1");
    expect(start?.startSeconds).toBe(330);
    expect(start?.play).toBe(false);
  });
});

describe("a book that fails to load", () => {
  const otherBook: Audiobook = {
    id: "a1",
    title: "Another book",
    authors: [],
    narrators: [],
    imageItemId: null,
    folderId: null,
    parts: [part("a1", [["X", 0]])],
  };
  it.each([
    [
      "music",
      (context: ReturnType<typeof setup>) =>
        context.session.playEntries("music", [part("song", [])], {
          index: 0,
          play: true,
        }),
    ],
    [
      "another book",
      (context: ReturnType<typeof setup>) =>
        context.content.resumeBook(otherBook),
    ],
  ])(
    "a book that fails %s stops, and play tries it again",
    async (_label, before) => {
      const context = started(setup());
      await before(context);
      await flush();
      await context.content.resumeBook(bookWith(), { position: 100 });
      await flush();
      const key = context.starts().at(-1)?.current.key ?? "";

      context.output.emit({
        type: "error",
        key,
        slot: "current",
        message: "The file cannot be read",
      });
      await flush();
      expect(isPlayingOf(context.session.getSnapshot())).toBe(false);
      context.reset();
      await context.content.toggle();
      await flush();

      expect(context.starts().at(-1)?.current.item.Id).toBe("p1");
    },
  );
});

describe("more of the end of a book", () => {
  it("a file shorter than the server says still ends the book", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 1900 });
    await flush();
    playing(context, "k1", 900);
    await flush();

    // The file's own length is 20 s short of the server's run time.
    context.output.emit({ type: "ended", key: "k1", positionSeconds: 980 });
    await flush();

    expect(getLocalProgress(ACCOUNT, "p1")?.finished).toBe(true);
    expect(context.content.getState().isFinished).toBe(true);
  });
});

describe("more of resuming after a pause", () => {
  it("the time told by the rewind is not a pause", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 900 });
    await flush();
    playing(context, "k0", 900);
    await context.content.pause();
    paused(context, "k0", 900);
    await flush();
    context.advance(15 * 60_000);
    context.reset();

    await context.content.play();
    context.output.emit({ type: "seeked", key: "k0", positionSeconds: 885 });
    playing(context, "k0", 885);
    context.output.emit(progress("k0", 886));
    await flush();

    expect(context.output.argsOf("seekTo")).toEqual([885]);
    expect(context.sent.filter((report) => report.isPaused)).toEqual([]);
    expect(getLocalProgress(ACCOUNT, "p1")?.pickedAt ?? null).toBeNull();
  });

  // On the session the engine stays paused while Play asks the server, so the
  // lock screen shows Play: its Play is the way in, the Pause is the screen's.
  it("the lock screen's Play, then a Pause while it asks the server, keeps the book paused", async () => {
    let answer: (book: Audiobook | null) => void = () => {};
    const context = started(setup());
    context.readBook.mockImplementation(
      () => new Promise((resolve) => (answer = resolve)),
    );
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await context.content.pause();
    paused(context, "k0", 100);
    await flush();
    context.advance(2 * 60 * 60_000);
    context.reset();

    context.output.emit({ type: "remoteRequest", request: "play" });
    await flush();
    expect(context.readBook).toHaveBeenCalled();
    await context.content.pause();
    answer(null);
    await flush();

    expect(context.output.callNames()).not.toContain("play");
    expect(isPlayingOf(context.session.getSnapshot())).toBe(false);
  });
});

describe("after a restart", () => {
  const leaveBook = async () => {
    const context = setup();
    await context.content.resumeBook(bookWith(), { position: 1200 });
    await flush();
    playing(context, "k1", 200);
    await context.content.pause();
    paused(context, "k1", 200);
    await flush();
    context.detach();
  };

  it("the book comes back paused and plays from where it was", async () => {
    await leaveBook();
    const context = started(setup());
    await flush();

    expect(context.content.getState().book?.id).toBe("p1");
    await context.content.play();
    await flush();
    expect(context.starts().at(-1)).toMatchObject({
      startSeconds: 200,
      play: true,
    });
    expect(context.starts().at(-1)?.current.item.Id).toBe("p2");
  });

  it("a finished book still shows as finished", async () => {
    const first = setup();
    await first.content.resumeBook(bookWith(), { position: 1990 });
    await flush();
    playing(first, "k1", 990);
    await flush();
    first.output.emit({ type: "ended", key: "k1", positionSeconds: 1000 });
    await flush();
    first.detach();

    const context = started(setup());
    await flush();

    expect(context.content.getState().book?.id).toBe("p1");
    expect(context.content.getState().isFinished).toBe(true);
  });

  it.each([
    ["a moment ago, plays on at once", 10_000, false],
    [
      "two hours ago, asks the server as for a pause here",
      2 * 60 * 60_000,
      true,
    ],
  ])("a book restored paused %s", async (_label, since, asks) => {
    await leaveBook();
    const context = started(setup());
    await flush();
    context.advance(since);

    await context.content.play();
    await flush();

    expect(context.readBook).toHaveBeenCalledTimes(asks ? 1 : 0);
  });

  it("another account's book does not come back", async () => {
    await leaveBook();
    const context = started(
      setup(undefined, undefined, undefined, "account-b"),
    );
    await flush();

    expect(context.content.getState().book).toBeNull();
  });
});

describe("remote next and previous, with no screen mounted", () => {
  const remote = async (
    context: ReturnType<typeof setup>,
    request: "next" | "previous",
  ) => {
    context.output.emit({ type: "remoteRequest", request });
    await flush();
  };
  const at = async (position: number) => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position });
    await flush();
    playing(context, position >= 1000 ? "k1" : "k0", position % 1000);
    await flush();
    context.reset();
    return context;
  };

  // A, B, C, D: B is 600 s into the first part, C starts the second, D is 500 s into it.
  it.each([
    ["within the part", 100, "next", 600, null],
    ["to the part after", 700, "next", null, ["p2", 0]],
    ["to the chapter's start", 1100, "previous", 0, null],
    ["to the chapter before", 1001, "previous", null, ["p1", 600]],
  ] as const)(
    "nextChapter and previousChapter %s",
    async (_label, position, request, seek, start) => {
      const context = await at(position);

      await remote(context, request);

      expect(context.output.argsOf("seekTo")).toEqual(
        seek === null ? [] : [seek],
      );
      const started = context.starts().at(-1);
      expect(
        started ? [started.current.item.Id, started.startSeconds] : null,
      ).toEqual(start);
    },
  );

  it("an end of chapter timer stays where it was without a move", async () => {
    const context = await at(1);
    await context.content.setBookSleepTimer({ mode: "chapter" });

    await remote(context, "previous");

    expect(context.content.getState().sleepTimer).toEqual({ mode: "chapter" });
    expect(context.output.argsOf("setStopAt").at(-1)).toBe(600);
  });
});

// Sent by another device through the server: only a film or music answered.
describe("a command another device sends to the book", () => {
  const playingAt = async (position: number) => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position });
    await flush();
    playing(
      context,
      position >= 1000 ? "k1" : "k0",
      position >= 1000 ? position - 1000 : position,
    );
    await flush();
    context.reset();
    return context;
  };
  const isPlayingNow = (context: ReturnType<typeof setup>) =>
    isPlayingOf(context.session.getSnapshot());

  it("Pause pauses it and saves its place, Unpause plays it again", async () => {
    const context = await playingAt(1300);
    context.content.handleServerCommand({ Command: "Pause" });
    await flush();
    expect(isPlayingNow(context)).toBe(false);
    expect(getLocalProgress(ACCOUNT, "p1")).toMatchObject({
      partIndex: 1,
      partPosition: 300,
    });
    context.content.handleServerCommand({ Command: "Unpause" });
    await flush();
    expect(isPlayingNow(context)).toBe(true);
  });

  it("PlayPause goes from one to the other", async () => {
    const context = await playingAt(300);
    context.content.handleServerCommand({ Command: "PlayPause" });
    await flush();
    expect(isPlayingNow(context)).toBe(false);
    context.content.handleServerCommand({ Command: "PlayPause" });
    await flush();
    expect(isPlayingNow(context)).toBe(true);
  });

  it("Stop closes it, its place saved", async () => {
    const context = await playingAt(300);
    context.content.handleServerCommand({ Command: "Stop" });
    await flush();
    expect(context.output.callNames()).toContain("stop");
    expect(context.content.getState().book).toBeNull();
    expect(getLocalProgress(ACCOUNT, "p1")?.partPosition).toBe(300);
  });

  // The server knows the part as the item playing: 0 is the part's start.
  it.each([
    ["the first part", 300, 0],
    ["a later part", 1300, 1000],
  ])(
    "a seek in %s goes to that place of the part",
    async (_label, from, partStart) => {
      const context = await playingAt(from);
      context.content.handleServerCommand({
        Command: "Seek",
        SeekPositionTicks: 0,
      });
      await flush();
      expect(context.output.argsOf("seekTo")).toEqual([0]);
      expect(context.content.bookPosition().position).toBe(partStart);
      context.content.handleServerCommand({
        Command: "Seek",
        SeekPositionTicks: 420 * TICKS,
      });
      await flush();
      expect(context.output.argsOf("seekTo")).toEqual([0, 420]);
      expect(context.output.callNames()).not.toContain("start");
    },
  );

  // The file can run past the length the server says.
  it.each([1000, 1005])(
    "a seek to %i s stays in the file that plays",
    async (place) => {
      const context = await playingAt(300);
      await context.content.setBookSleepTimer({ mode: "chapter" });
      context.reset();
      context.content.handleServerCommand({
        Command: "Seek",
        SeekPositionTicks: place * TICKS,
      });
      await flush();
      expect(context.output.argsOf("seekTo")).toEqual([place]);
      expect(context.starts()).toEqual([]);
      expect(getLocalProgress(ACCOUNT, "p1")).toMatchObject({
        partIndex: 0,
        partPosition: place,
      });
      // The chapter timer waits for the end of this file, not for a chapter of the next one.
      expect(context.output.argsOf("setStopAt").at(-1)).toBeNull();
      expect(context.session.getSnapshot().sleepTimer.mode).toBe("endOfTrack");
    },
  );

  it("a seek without a place is ignored", async () => {
    const context = await playingAt(300);
    context.content.handleServerCommand({ Command: "Seek" });
    context.content.handleServerCommand(null);
    await flush();
    expect(context.output.calls).toEqual([]);
  });

  it("is left to the film while one is on screen", async () => {
    const context = await playingAt(300);
    const leave = enterVideoSession();
    await flush();
    context.reset();
    try {
      context.content.handleServerCommand({ Command: "PlayPause" });
      context.content.handleServerCommand({ Command: "Stop" });
      await flush();
      expect(context.output.calls).toEqual([]);
      expect(context.content.getState().book).not.toBeNull();
    } finally {
      leave();
    }
  });

  it("is not for a book left alone since the launch, nor for music", async () => {
    saveSession({
      account: ACCOUNT,
      book: bookWith(),
      partIndex: 0,
      partPosition: 300,
      queue: [],
    });
    const context = started(setup());
    await flush();
    expect(context.content.getState().book).not.toBeNull();
    context.content.handleServerCommand({ Command: "PlayPause" });
    await flush();
    expect(context.starts()).toEqual([]);

    await context.session.playEntries("music", [part("m1", [])], { index: 0 });
    await flush();
    context.reset();
    context.content.handleServerCommand({ Command: "Pause" });
    await flush();
    expect(context.output.calls).toEqual([]);
  });
});

describe("the end of chapter timer", () => {
  const playingAt = async (position: number) => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position });
    await flush();
    const key = position >= 1000 ? "k1" : "k0";
    playing(context, key, position % 1000);
    await flush();
    return context;
  };

  it("the end of chapter timer waits for the chapter playing", async () => {
    const context = await playingAt(30);

    await context.content.setBookSleepTimer({ mode: "chapter" });
    expect(context.content.getState().sleepTimer).toEqual({ mode: "chapter" });
    expect(context.output.argsOf("setStopAt").at(-1)).toBe(600);
    await context.content.setBookSleepTimer({ mode: "off" });

    expect(context.content.getState().sleepTimer).toEqual({ mode: "off" });
    expect(context.output.argsOf("setStopAt").at(-1)).toBeNull();
  });

  it("the end of chapter timer pauses as playback leaves the chapter", async () => {
    const context = await playingAt(30);
    await context.content.setBookSleepTimer({ mode: "chapter" });
    expect(context.output.argsOf("setStopAt").at(-1)).toBe(600);

    // The engine stops itself at that place and says so.
    context.output.emit({
      type: "sleepTimer",
      reason: "elapsed",
      positionSeconds: 600,
    } as OutputEvent);
    await flush();

    expect(context.content.getState().sleepTimer).toEqual({ mode: "off" });
    expect(getLocalProgress(ACCOUNT, "p1")).toMatchObject({
      partIndex: 0,
      partPosition: 600,
    });
  });

  // Found on the bench of task 13: the file of a part ended 0.6 s before the
  // server's length, the stop point placed there was never reached, and the
  // next part played.
  it("the end of chapter timer pauses when a part of its own ends, where its file ends", async () => {
    const context = await playingAt(700);
    await context.content.setBookSleepTimer({ mode: "chapter" });
    await flush();
    expect(
      context.output.argsOf("setStopAt").filter((at) => at !== null),
    ).toEqual([]);

    // The file is 10 s shorter than the server says.
    context.output.emit({ type: "ended", key: "k0", positionSeconds: 990 });
    await flush();

    expect(isPlayingOf(context.session.getSnapshot())).toBe(false);
    expect(context.starts().filter((start) => start.play)).toHaveLength(1);
    expect(context.content.getState().sleepTimer).toEqual({ mode: "off" });
    expect(getLocalProgress(ACCOUNT, "p1")).toMatchObject({
      partIndex: 1,
      partPosition: 0,
    });
  });

  // The engine drops its stop with the copy that failed: the book went on past the chapter.
  it("the end of chapter timer holds when a part goes on from the server", async () => {
    const context = await playingAt(990);
    context.output.emit({
      type: "resolved",
      key: "k1",
      playSessionId: null,
      mediaSource: null,
      isTranscoding: false,
      url: "file:///downloads/p2.mp3",
    });
    context.output.emit({
      type: "advanced",
      fromKey: "k0",
      fromPositionSeconds: 1000,
      toKey: "k1",
    });
    playing(context, "k1", 30);
    await context.content.setBookSleepTimer({ mode: "chapter" });
    expect(context.output.argsOf("setStopAt").at(-1)).toBe(500);
    context.reset();

    context.output.emit({
      type: "error",
      key: "k1",
      slot: "current",
      message: "The file cannot be read",
    });
    await flush();
    expect(context.starts().map((start) => start.skipLocalCopy)).toEqual([
      true,
    ]);
    playing(context, "k1", 30);
    await flush();

    expect(context.output.argsOf("setStopAt").at(-1)).toBe(500);
    expect(context.output.callNames().lastIndexOf("setStopAt")).toBeGreaterThan(
      context.output.callNames().indexOf("start"),
    );
  });

  it("the end of chapter timer stays on while a part before loads", async () => {
    const context = await playingAt(1060);
    await context.content.setBookSleepTimer({ mode: "chapter" });
    context.reset();

    await context.content.seekBook(120);
    // The part still playing reports once more as the first one loads.
    context.output.emit(progress("k1", 61));
    await flush();

    expect(context.content.getState().sleepTimer).toEqual({ mode: "chapter" });
    expect(context.output.argsOf("setStopAt").at(-1)).toBe(600);
    expect(context.output.callNames()).not.toContain("pause");
  });

  it("a remote seek past the chapter moves the timer on with it", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await context.content.setBookSleepTimer({ mode: "chapter" });
    await flush();
    expect(context.output.argsOf("setStopAt").at(-1)).toBe(600);

    // The lock screen's bar: the engine seeks on its own, then reports.
    context.output.emit({ type: "seeked", key: "k0", positionSeconds: 700 });
    context.output.emit(progress("k0", 700));
    await flush();

    expect(context.session.getSnapshot().sleepTimer.mode).toBe("endOfTrack");
  });

  // A, B and E in one file: A ends inside it, and B too.
  const threeInPart = () => {
    const book = bookWith();
    book.parts[0] = part("p1", [
      ["A", 0],
      ["B", 600],
      ["E", 800],
    ]);
    return book;
  };
  const timedAt = async (book: Audiobook, position: number) => {
    const context = started(setup());
    await context.content.resumeBook(book, { position });
    await flush();
    playing(context, "k0", position);
    await context.content.setBookSleepTimer({ mode: "chapter" });
    await flush();
    context.reset();
    return context;
  };
  const report = async (
    context: ReturnType<typeof setup>,
    ...positions: number[]
  ) => {
    for (const position of positions) {
      context.output.emit(progress("k0", position));
      await flush();
    }
  };
  const seekedOutside = async (
    context: ReturnType<typeof setup>,
    positionSeconds: number,
  ) => {
    context.output.emit({ type: "seeked", key: "k0", positionSeconds });
    await flush();
  };

  // The next chapter shows a hair before it starts: one report a second lands
  // there one time in four, and the stop just ahead has to stay.
  describe.each([
    ["the last of its file", bookWith],
    ["one inside its file", threeInPart],
  ])("before %s", (_label, book) => {
    it.each([0, 0.1, 0.3, 0.5, 0.6, 0.7, 0.75, 0.8, 0.8666, 0.9, 0.9625])(
      "stops once at the chapter's end, reports at +%s",
      async (phase) => {
        const context = await timedAt(book(), 590);

        for (let second = 595; second + phase < 600; second++)
          await report(context, second + phase);
        expect(context.output.argsOf("setStopAt")).toEqual([]);
        // The engine crosses its stop: its pause comes first, then the timer.
        paused(context, "k0", 600.02);
        await flush();
        context.output.emit({
          type: "sleepTimer",
          reason: "stopAt",
          positionSeconds: 600.02,
        });
        await flush();

        expect(context.content.getState().sleepTimer).toEqual({ mode: "off" });
        // Nothing is left to stop the chapter Play goes on with.
        expect(context.session.getSnapshot().sleepTimer.mode).toBe("off");
        expect(context.output.argsOf("setStopAt")).toEqual([]);
      },
    );
  });

  it.each([
    ["further on", 599.9, 700],
    ["just past the chapter's start", 300, 601],
  ])("follows a remote seek %s", async (_label, from, to) => {
    const context = await timedAt(threeInPart(), 590);
    await report(context, from);

    await seekedOutside(context, to);
    await report(context, to + 1, to + 6);

    expect(context.output.argsOf("setStopAt").at(-1)).toBe(800);
  });

  it("keeps the chapter's stop when a remote seek goes back from its last moment", async () => {
    const context = await timedAt(threeInPart(), 590);
    await report(context, 599.9);

    await seekedOutside(context, 300);

    expect(context.session.getSnapshot().sleepTimer.mode).toBe("stopAt");
    expect(
      context.output.argsOf("setStopAt").every((seconds) => seconds === 600),
    ).toBe(true);
  });

  it("stays off when playback moves on to the next chapter", async () => {
    const context = await timedAt(threeInPart(), 590);
    await context.content.setBookSleepTimer({ mode: "off" });
    context.reset();

    await report(context, 599.9, 600.9, 610);

    expect(context.output.argsOf("setStopAt")).toEqual([]);
    expect(context.session.getSnapshot().sleepTimer.mode).toBe("off");
  });
});

describe("a duration timer", () => {
  it("a duration timer goes to the session with its fade", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await flush();

    await context.content.setBookSleepTimer({
      mode: "duration",
      remainingMs: 60_000,
    });

    expect(context.output.argsOf("setSleepTimer").at(-1)).toEqual({
      durationMs: 60_000,
      fadeMs: AUDIOBOOK_SLEEP_FADE_MS,
    });
    expect(context.content.getState().sleepTimer).toEqual({
      mode: "duration",
      remainingMs: 60_000,
    });
  });

  it("cancelling the book's timer clears it on the session", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await context.content.setBookSleepTimer({
      mode: "duration",
      remainingMs: 60_000,
    });
    await flush();

    await context.content.setBookSleepTimer({ mode: "off" });

    expect(context.output.argsOf("setSleepTimer").at(-1)).toBeNull();
    expect(context.content.getState().sleepTimer).toEqual({ mode: "off" });
  });

  it("set while another book loads, counts on that book", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);

    const loading = context.content.resumeBook({
      ...bookWith(),
      id: "q1",
      parts: [part("q1", [["Q", 0]])],
    });
    await context.content.setBookSleepTimer({
      mode: "duration",
      remainingMs: 300_000,
      totalMs: 300_000,
    });
    await loading;
    await flush();

    expect(context.session.getSnapshot().sleepTimer.mode).not.toBe("off");
    expect(context.content.getState().sleepTimer.mode).toBe("duration");
  });
});

describe("bookmarks", () => {
  it("keep the place in the book and the chapter playing, and can be removed", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 1520 });
    await flush();

    const bookmark = context.content.addBookmarkHere();
    expect(bookmark).toMatchObject({ position: 1520, chapterTitle: "D" });
    expect(getBookmarks(ACCOUNT, "p1")).toHaveLength(1);
    const revision = context.content.getState().bookmarksRevision;

    // The place a screen shows can be ahead of the last one heard.
    expect(context.content.addBookmarkHere(1520.9)).toMatchObject({
      position: 1520.9,
      chapterTitle: "D",
    });
    context.content.removeBookmark("p1", getBookmarks(ACCOUNT, "p1")[1].id);

    context.content.removeBookmark("p1", bookmark?.id ?? "");
    expect(getBookmarks(ACCOUNT, "p1")).toEqual([]);
    expect(context.content.getState().bookmarksRevision).toBe(revision + 3);
  });
});

describe("the part after the one playing", () => {
  const stream = (size: number) => ({
    url: "stream:p2",
    isTranscoding: false,
    mediaSource: { Size: size, Container: "m4b" },
  });

  it.each([
    ["is cached ahead when small enough", 50 * 1024 * 1024, ["p2"]],
    ["is not cached past half the cache", 400 * 1024 * 1024, []],
  ])("%s", async (_label, size, cached) => {
    jest
      .mocked(getAudioStreamUrl)
      .mockResolvedValue(
        stream(size) as Awaited<ReturnType<typeof getAudioStreamUrl>>,
      );
    const context = started(setup());
    const rearmNext = jest.spyOn(context.session, "rearmNext");
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();

    expect(
      jest.mocked(downloadTrack).mock.calls.map((call) => call[0]),
    ).toEqual(cached);
    // Armed again, it waits for that copy instead of streaming beside it.
    expect(rearmNext.mock.calls.flat()).toEqual(cached);
  });

  it("is not cached when the setting is off", async () => {
    store.set(settingsAtom, { audiobookCacheNextPart: false } as never);
    jest
      .mocked(getAudioStreamUrl)
      .mockResolvedValue(
        stream(1024) as Awaited<ReturnType<typeof getAudioStreamUrl>>,
      );
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();

    expect(downloadTrack).not.toHaveBeenCalled();
  });
});

afterEach(() => {
  for (const detach of detachAll) detach();
  detachAll = [];
});

/** The output says the entry plays, as the engine does once it loaded. */
const playing = (
  context: ReturnType<typeof setup>,
  key: string,
  positionSeconds: number,
) =>
  context.output.emit({
    type: "state",
    key,
    state: "playing",
    playWhenReady: true,
    positionSeconds,
    durationSeconds: 1000,
    cause: "app",
  } as OutputEvent);

/** The output says the entry paused, as the engine does after a pause. */
const paused = (
  context: ReturnType<typeof setup>,
  key: string,
  positionSeconds: number,
) =>
  context.output.emit({
    type: "state",
    key,
    state: "paused",
    playWhenReady: false,
    positionSeconds,
    durationSeconds: 1000,
    cause: "app",
  } as OutputEvent);

describe("the bench cases of the old book player", () => {
  it("the lock screen title follows the chapter, with no screen mounted", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 590 });
    await flush();
    playing(context, "k0", 590);
    context.reset();

    context.output.emit(progress("k0", 601));
    await flush();

    const titles = context.output
      .argsOf("setNowPlaying")
      .map((info) => (info as { title: string }).title);
    expect(titles.at(-1)).toBe("B");
  });

  it("a part change sends one stop then one start", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 990 });
    await flush();
    playing(context, "k0", 990);
    await flush();
    context.reset();

    context.output.emit({
      type: "advanced",
      fromKey: "k0",
      fromPositionSeconds: 1000,
      toKey: "k1",
    });
    await flush();

    expect(
      context.sent
        .filter((report) => report.kind !== "progress")
        .map((report) => `${report.kind} ${report.itemId}`),
    ).toEqual(["stop p1", "start p2"]);
  });

  it("a play after a pause sends one progress", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await context.content.pause();
    paused(context, "k0", 100);
    await flush();
    context.advance(10_000);
    context.reset();

    await context.content.play();
    await flush();
    playing(context, "k0", 100);
    await flush();

    expect(context.sent.map((report) => report.kind)).toEqual(["progress"]);
    expect(context.sent[0].isPaused).toBe(false);
  });

  it("a slow network never turns into a pause", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await flush();
    context.reset();

    context.output.emit({
      type: "state",
      key: "k0",
      state: "buffering",
      playWhenReady: true,
      positionSeconds: 101,
      durationSeconds: 1000,
      cause: "app",
    } as OutputEvent);
    await flush();

    expect(context.sent.filter((report) => report.isPaused)).toEqual([]);
  });

  it("a chapter in another part starts that part at the chapter, not at 0", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    context.reset();

    // A, B, C, D: D is 500 s into the second part.
    await context.content.jumpToChapter(3);
    await flush();

    const start = context.starts().at(-1);
    expect(start?.current.item.Id).toBe("p2");
    expect(start?.startSeconds).toBe(500);
  });

  describe("every way to resume reads the server point, at most AUDIOBOOK_RESUME_CHECK_TIMEOUT_MS, takes the further of the two, then rewinds by the age of the point", () => {
    // Played here two hours ago at 100 s in the first part; another device
    // listened since, up to 300 s in the second part, half an hour ago.
    const elsewhere = (now: number) =>
      bookWith(
        { PlaybackPositionTicks: 0 },
        {
          PlaybackPositionTicks: 300 * TICKS,
          LastPlayedDate: new Date(now - 30 * 60_000).toISOString(),
        },
      );

    it.each([
      [
        "from the book's page",
        (context: ReturnType<typeof setup>) =>
          context.content.resumeBook(bookWith()),
      ],
      [
        "from the mini player",
        (context: ReturnType<typeof setup>) => context.content.play(),
      ],
      [
        "from the lock screen",
        async (context: ReturnType<typeof setup>) => {
          context.output.emit({ type: "remoteRequest", request: "play" });
        },
      ],
    ])("%s", async (_label, resume) => {
      let server: Audiobook | null = null;
      const context = started(setup(() => server));
      await context.content.resumeBook(bookWith(), { position: 100 });
      await flush();
      playing(context, "k0", 100);
      await context.content.pause();
      await flush();
      context.advance(2 * 60 * 60_000);
      server = elsewhere(context.now());
      context.reset();

      await resume(context);
      await flush();

      expect(context.readBook).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: "p1" }),
        AUDIOBOOK_RESUME_CHECK_TIMEOUT_MS,
      );
      // Half an hour old: 15 s back from 300 s.
      const start = context.starts().at(-1);
      expect(start?.current.item.Id).toBe("p2");
      expect(start?.startSeconds).toBe(285);
      expect(start?.play).toBe(true);
    });
  });

  it("a book played on after a long pause offline does not ask the server", async () => {
    const context = started(setup(undefined, () => true));
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await context.content.pause();
    paused(context, "k0", 100);
    await flush();
    context.advance(2 * 60 * 60_000);

    await context.content.play();
    await flush();

    expect(context.readBook).not.toHaveBeenCalled();
  });

  it("a speed past the output's range plays at the range's end", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    context.reset();

    await context.content.setBookRate(3.5);
    await context.content.setBookRate(0.25);
    await flush();

    expect(context.output.argsOf("setRate")).toEqual([3, 0.5]);
  });

  it("music taking the session saves the book's place and ends its timer", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await context.content.setBookSleepTimer({
      mode: "duration",
      remainingMs: 600_000,
      totalMs: 600_000,
    });
    context.output.emit(progress("k0", 130));
    await flush();

    await context.session.playEntries("music", [{ Id: "m1" }], {
      index: 0,
      play: true,
    });
    await flush();

    expect(getLocalProgress(ACCOUNT, "p1")?.partPosition).toBe(130);
    expect(context.content.getState().sleepTimer.mode).toBe("off");
  });

  it("a book started while music plays takes the one session from it", async () => {
    const context = started(setup());
    await context.session.playEntries("music", [{ Id: "m1" }], {
      index: 0,
      play: true,
    });
    await flush();
    context.reset();

    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();

    expect(context.session.getSnapshot().kind).toBe("book");
    expect(context.starts().at(-1)?.current.item.Id).toBe("p1");
    expect(
      context.sent
        .filter((report) => report.kind === "stop")
        .map((report) => report.itemId),
    ).toEqual(["m1"]);
  });

  it("dragging the bar sends the last position, never 0", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    context.output.emit(progress("k0", 120));
    await flush();
    context.reset();

    await context.content.seekBook(1500);
    await flush();

    const stop = context.sent.find((report) => report.kind === "stop");
    expect(stop?.positionTicks).toBe(120 * TICKS);
    expect(
      context.sent.filter(
        (report) => report.itemId === "p1" && report.positionTicks === 0,
      ),
    ).toEqual([]);
    expect(context.starts().at(-1)?.startSeconds).toBe(500);
  });

  it("sleep at the end of the chapter follows the chapter when next or previous changes it", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    context.reset();

    await context.content.setBookSleepTimer({ mode: "chapter" });
    await flush();
    expect(context.output.argsOf("setStopAt").at(-1)).toBe(600);

    await context.content.nextChapter();
    await flush();
    context.output.emit({ type: "seeked", key: "k0", positionSeconds: 600 });
    await flush();
    expect(context.session.getSnapshot().sleepTimer.mode).toBe("endOfTrack");

    await context.content.previousChapter();
    await flush();
    context.output.emit({ type: "seeked", key: "k0", positionSeconds: 0 });
    await flush();
    expect(context.output.argsOf("setStopAt").at(-1)).toBe(600);
    // The chapter's stop point takes the place of the part's end.
    expect(context.session.getSnapshot().sleepTimer.mode).toBe("stopAt");
  });

  it("the local copy is saved every AUDIOBOOK_LOCAL_SAVE_INTERVAL_MS of progress, with no timer", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask"] });
    try {
      const context = started(setup());
      await context.content.resumeBook(bookWith(), { position: 100 });
      await flush();
      playing(context, "k0", 100);
      context.output.emit(progress("k0", 101));
      await flush();
      const first = getLocalProgress(ACCOUNT, "p1");

      context.advance(AUDIOBOOK_LOCAL_SAVE_INTERVAL_MS - 1);
      context.output.emit(progress("k0", 105));
      await flush();
      expect(getLocalProgress(ACCOUNT, "p1")?.partPosition).toBe(
        first?.partPosition,
      );

      context.advance(1);
      context.output.emit(progress("k0", 106));
      await flush();
      expect(getLocalProgress(ACCOUNT, "p1")?.partPosition).toBe(106);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it("a failing part stops the book with its message", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    context.reset();

    context.output.emit({
      type: "error",
      key: "k0",
      slot: "current",
      message: "The file cannot be read",
    });
    await flush();

    expect(context.content.getState().error).toBe("The file cannot be read");
    expect(context.session.getSnapshot().playWhenReady).toBe(false);
  });

  it("a book that failed plays again from where it was on the next play", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    context.output.emit({
      type: "error",
      key: "k0",
      slot: "current",
      message: "The file cannot be read",
    });
    await flush();
    context.reset();

    await context.content.play();
    await flush();

    const start = context.starts().at(-1);
    expect(start?.current.item.Id).toBe("p1");
    expect(start?.startSeconds).toBe(100);
    expect(start?.play).toBe(true);
    expect(context.content.getState().error).toBeNull();
  });

  // Swiping the mini player down emptied the session and left the book on it.
  it("a stop closes the book: its place is kept, and the next launch does not bring it back", async () => {
    const context = setup();
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    context.output.emit(progress("k0", 140));
    await context.content.setBookSleepTimer({ mode: "chapter" });
    await flush();

    await context.content.stop();
    await flush();
    expect(context.output.callNames()).toContain("stop");
    expect(getLocalProgress(ACCOUNT, "p1")?.partPosition).toBe(140);
    expect(
      context.sent.filter((report) => report.kind === "stop"),
    ).toMatchObject([{ itemId: "p1", positionTicks: 140 * TICKS }]);
    expect(context.content.getState()).toMatchObject({
      book: null,
      sleepTimer: { mode: "off" },
    });
    expect(context.session.getSnapshot().sleepTimer.mode).toBe("off");
    context.detach();

    const relaunched = started(setup());
    await flush();
    expect(relaunched.content.getState().book).toBeNull();
    await relaunched.content.resumeBook(bookWith());
    await flush();
    expect(relaunched.starts().at(-1)).toMatchObject({
      startSeconds: 140,
      play: true,
    });
  });

  it("a play the output refuses leaves Play to tap again", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await context.content.pause();
    paused(context, "k0", 100);
    await flush();
    context.output.play = jest.fn(() => Promise.reject(new Error("gone")));

    await context.content.play().catch(() => {});
    await flush();

    expect(context.session.getSnapshot().playWhenReady).toBe(false);
  });

  it("a book that starts is never reported paused at 0", async () => {
    setLocalProgress(ACCOUNT, {
      bookId: "p1",
      partIndex: 0,
      partPosition: 0,
      updatedAt: Date.parse("2026-12-09T09:00:00Z"),
    });
    const context = started(setup());
    await context.content.resumeBook(bookWith());
    await flush();
    playing(context, "k0", 0);
    context.output.emit(progress("k0", 1));
    await flush();

    expect(
      context.sent.filter(
        (report) => report.isPaused && report.positionTicks === 0,
      ),
    ).toEqual([]);
    expect(context.sent[0]).toMatchObject({ kind: "start", isPaused: false });
  });
});

describe("the review of the book on the session", () => {
  const other = (id: string, chapters: [string, number][] = [["Q", 0]]) =>
    ({
      id,
      title: `Book ${id}`,
      authors: [],
      narrators: [],
      imageItemId: null,
      folderId: null,
      parts: [part(id, chapters)],
    }) as Audiobook;

  it("music taking the session lets the book go: its place is kept, the book is no longer loaded", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    context.output.emit(progress("k0", 130));
    await flush();

    await context.session.playEntries("music", [{ Id: "m1" }], {
      index: 0,
      play: true,
    });
    await flush();

    expect(getLocalProgress(ACCOUNT, "p1")?.partPosition).toBe(130);
    expect(context.content.getState().book).toBeNull();
    expect(context.content.getState().queue).toEqual([]);
    // The next launch brings the music back, not the book.
    context.detach();
    const relaunched = started(setup());
    await flush();
    expect(relaunched.content.getState().book).toBeNull();
  });

  describe("a book on screen whose parts the session no longer has", () => {
    it.each([
      [
        "marked finished",
        (context: ReturnType<typeof setup>) =>
          context.content.markFinishedHere(bookWith()),
      ],
      [
        "that failed to load",
        async (context: ReturnType<typeof setup>) =>
          context.output.emit({
            type: "error",
            key: context.starts().at(-1)?.current.key ?? "",
            slot: "current",
            message: "The file cannot be read",
          }),
      ],
      [
        "kept when the server's address changed",
        async (context: ReturnType<typeof setup>) =>
          context.session.configure({
            api: { basePath: "https://b.example" } as Api,
            userId: "user-a",
          }),
      ],
    ])("%s, goes with a stop, or with music", async (_label, leave) => {
      const left = async () => {
        const context = started(setup());
        await context.content.resumeBook(bookWith(), { position: 100 });
        await flush();
        await leave(context);
        await flush();
        expect(context.session.getSnapshot().kind).toBeNull();
        expect(context.content.getState().book?.id).toBe("p1");
        return context;
      };

      const stopped = await left();
      await stopped.content.stop();
      expect(stopped.content.getState().book).toBeNull();

      const replaced = await left();
      await replaced.session.playEntries("music", [{ Id: "m1" }], {
        index: 0,
        play: true,
      });
      await flush();
      expect(replaced.content.getState().book).toBeNull();
      expect(replaced.session.getSnapshot().kind).toBe("music");
    });
  });

  it("another account: the first one's book goes, and its place stays its own", async () => {
    let owner: string | null = ACCOUNT;
    const context = started(
      setup(undefined, undefined, undefined, () => owner),
    );
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    context.output.emit(progress("k0", 130));
    await flush();

    owner = "account-b";
    context.session.configure({ api, userId: "user-b" });
    context.content.followAccount();
    await flush();

    expect(getLocalProgress("account-b", "p1")).toBeNull();
    expect(getLocalProgress(ACCOUNT, "p1")?.partPosition).toBe(130);
    expect(context.content.getState().book).toBeNull();
  });

  it("signed in after a signed out start, the account's book comes back", async () => {
    saveSession({
      account: ACCOUNT,
      book: bookWith(),
      partIndex: 0,
      partPosition: 50,
      queue: [],
    });
    let owner: string | null = null;
    const context = started(
      setup(undefined, undefined, undefined, () => owner),
    );
    await flush();
    expect(context.content.getState().book).toBeNull();

    owner = ACCOUNT;
    context.content.followAccount();
    await flush();

    expect(context.content.getState().book?.id).toBe("p1");
  });

  it("a pause from outside the app is a pause: saved there, and Play steps back by its length", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    context.output.emit(progress("k0", 400));
    await flush();

    // The lock screen's pause: the engine pauses on its own.
    context.advance(1000);
    paused(context, "k0", 401);
    await flush();
    expect(getLocalProgress(ACCOUNT, "p1")?.partPosition).toBe(401);

    context.advance(10 * 60_000);
    context.reset();
    await context.content.play();
    await flush();

    expect(context.output.argsOf("seekTo").at(-1)).toBeLessThan(401);
  });

  it("another book started while one plays saves the first one where it was", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    context.output.emit(progress("k0", 104));
    await flush();

    await context.content.resumeBook(other("q1"));
    await flush();

    expect(getLocalProgress(ACCOUNT, "p1")?.partPosition).toBe(104);
  });

  it("the stop report of the book left goes to that book", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    context.output.emit(progress("k0", 104));
    await flush();

    await context.content.resumeBook(other("q1"));
    await flush();

    expect(getLocalProgress(ACCOUNT, "p1")?.told).toMatchObject({
      partIndex: 0,
      partPosition: 104,
    });
    expect(
      context.sent.filter(
        (report) => report.kind === "stop" && report.itemId === "p1",
      ),
    ).not.toEqual([]);
  });

  it("the next book in the queue is read with its chapters when it comes from a list", async () => {
    const withDetail = jest.fn(async (book: Audiobook) =>
      book.id === "q1"
        ? other("q1", [
            ["Q1", 0],
            ["Q2", 300],
          ])
        : book,
    );
    const context = started(setup(undefined, undefined, withDetail));
    await context.content.resumeBook(bookWith(), { position: 1990 });
    await flush();
    context.content.addToQueue({
      ...other("q1"),
      parts: [{ ...part("q1", []), Chapters: undefined }],
    });
    playing(context, "k1", 990);
    await flush();
    context.output.emit({ type: "ended", key: "k1", positionSeconds: 1000 });
    await flush();

    expect(withDetail).toHaveBeenCalled();
    expect(
      context.content.getState().chapters.map((chapter) => chapter.title),
    ).toEqual(["Q1", "Q2"]);
  });

  it("offline, a book from a list is not read again: it plays at once", async () => {
    const withDetail = jest.fn(() => new Promise<Audiobook>(() => {}));
    const context = started(setup(undefined, () => true, withDetail));

    await context.content.resumeBook({
      ...other("q1"),
      parts: [{ ...part("q1", []), Chapters: undefined }],
    });
    await flush();

    expect(withDetail).not.toHaveBeenCalled();
    expect(context.starts().filter((start) => start.play)).toHaveLength(1);
  });

  it("marked finished mid book, Play starts it over, and the screen shows its end until then", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 1500 });
    await flush();
    playing(context, "k1", 500);
    await flush();

    await context.content.markFinishedHere(bookWith());
    await flush();
    expect(context.content.bookPosition().position).toBe(2000);

    context.reset();
    await context.content.play();
    await flush();
    expect(context.starts().at(-1)).toMatchObject({ startSeconds: 0 });
    expect(context.session.getSnapshot().index).toBe(0);
  });
});

// Task 24: the TV plays the book and reports to the server itself; the phone keeps its own copy of the place.
describe("a book on the TV", () => {
  const onTv = async () => {
    const context = started(setup());
    const tv = fakeAudioOutput({ id: "cast", reportsItself: true });
    await context.session.setOutput(tv);
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    tv.emit({
      type: "state",
      key: "k0",
      state: "playing",
      playWhenReady: true,
      positionSeconds: 100,
      durationSeconds: 1000,
      cause: "app",
    });
    await flush();
    return { ...context, tv };
  };

  // Review: the session drops its timer on a change of output; the book showed one that no longer ran.
  it("a timer set on the phone ends when the book moves to the TV", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await context.content.setBookSleepTimer({ mode: "chapter" });
    await flush();
    expect(context.content.getState().sleepTimer.mode).toBe("chapter");

    await context.session.setOutput(
      fakeAudioOutput({ id: "cast", reportsItself: true }),
    );
    await flush();
    expect(context.content.getState().sleepTimer.mode).toBe("off");
  });

  // The TV cannot play the file, or never got to it: the book comes back here, where the timer was set.
  it("a duration timer comes back with a book the TV did not play", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await context.content.setBookSleepTimer({
      mode: "duration",
      remainingMs: 600_000,
      totalMs: 600_000,
    });
    context.advance(100_000);
    const tv = fakeAudioOutput({ id: "cast", reportsItself: true });
    await context.session.setOutput(tv);
    context.advance(5_000);
    context.reset();
    tv.emit({
      type: "lost",
      key: "k0",
      positionSeconds: 100,
      playing: true,
      handedBack: true,
    });
    await context.session.setOutput(context.output);
    expect(context.content.getState().sleepTimer.mode).toBe("duration");
    await context.session.play();
    playing(context, "k0", 100);
    await flush();
    expect(
      context.output.argsOf("setSleepTimer").filter((timer) => timer !== null),
    ).toEqual([{ durationMs: 500_000, fadeMs: AUDIOBOOK_SLEEP_FADE_MS }]);
    expect(context.content.getState().sleepTimer).toEqual({
      mode: "duration",
      remainingMs: 500_000,
      totalMs: 600_000,
    });
  });

  it("the end of chapter timer comes back with a book the TV did not play", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await context.content.setBookSleepTimer({ mode: "chapter" });
    await flush();
    const armed = context.output.argsOf("setStopAt").at(-1);
    expect(armed).toEqual(expect.any(Number));
    const tv = fakeAudioOutput({ id: "cast", reportsItself: true });
    await context.session.setOutput(tv);
    context.reset();
    tv.emit({
      type: "lost",
      key: "k0",
      positionSeconds: 100,
      playing: true,
      handedBack: true,
    });
    await context.session.setOutput(context.output);
    await context.session.play();
    playing(context, "k0", 100);
    await flush();
    expect(context.content.getState().sleepTimer.mode).toBe("chapter");
    expect(context.output.argsOf("setStopAt").at(-1)).toBe(armed);
  });

  it("a timer left behind stays off once the TV played the book", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    await context.content.setBookSleepTimer({ mode: "chapter" });
    const tv = fakeAudioOutput({ id: "cast", reportsItself: true });
    await context.session.setOutput(tv);
    tv.emit({
      type: "state",
      key: "k0",
      state: "playing",
      playWhenReady: true,
      positionSeconds: 100,
      durationSeconds: 1000,
      cause: "app",
    });
    tv.emit({ type: "lost", key: "k0", positionSeconds: 200, playing: true });
    await context.session.setOutput(context.output);
    await flush();
    expect(context.content.getState().sleepTimer.mode).toBe("off");
  });

  it("the local copy follows the TV's position", async () => {
    const context = await onTv();
    expect(context.tv.argsOf("start")).toHaveLength(1);
    context.advance(6_000);
    context.tv.emit(progress("k0", 400));
    await flush();
    expect(getLocalProgress(ACCOUNT, "p1")).toMatchObject({
      partIndex: 0,
      partPosition: 400,
    });
  });

  it("losing the TV brings the book back paused, and the next play rewinds as usual", async () => {
    const context = await onTv();
    context.advance(6_000);
    context.tv.emit(progress("k0", 300));
    await flush();
    // What the output switch does when the TV goes away.
    context.tv.emit({
      type: "lost",
      key: "k0",
      positionSeconds: 300,
      playing: true,
    });
    await context.session.setOutput(context.output);
    await flush();
    expect(isPlayingOf(context.session.getSnapshot())).toBe(false);
    expect(context.starts()).toEqual([]);

    context.advance(15 * 60_000);
    await context.content.play();
    await flush();
    expect(context.starts()).toEqual([
      expect.objectContaining({ startSeconds: 285, play: true }),
    ]);
  });
});

describe("a book asked for while something else happens", () => {
  const listed = (id: string): Audiobook => ({
    ...bookWith(),
    id,
    title: id,
    parts: [{ ...part(id, []), Chapters: undefined }],
  });
  /** Books whose detail answers when the spec says. */
  const slowDetail = () => {
    const answers = new Map<string, () => void>();
    return {
      withDetail: (book: Audiobook) =>
        new Promise<Audiobook>((resolve) =>
          answers.set(book.id, () =>
            resolve({ ...book, parts: [part(book.id, [["One", 0]])] }),
          ),
        ),
      answer: async (id: string) => {
        answers.get(id)?.();
        await flush();
      },
    };
  };

  it("the last book asked for plays, whichever detail comes first", async () => {
    const { withDetail, answer } = slowDetail();
    const context = started(setup(undefined, undefined, withDetail));
    void context.content.resumeBook(listed("slow"));
    void context.content.resumeBook(listed("fast"));
    await answer("fast");
    await answer("slow");

    expect(context.content.getState().book?.id).toBe("fast");
    expect(context.starts().map((start) => start.current.item.Id)).toEqual([
      "fast",
    ]);
  });

  it.each([
    ["addToQueue", ["second", "third"]],
    ["playNext", ["third", "second"]],
  ] as const)(
    "books queued (%s) in a row on nothing: the first plays, the others wait",
    async (queued, waiting) => {
      const { withDetail, answer } = slowDetail();
      const context = started(setup(undefined, undefined, withDetail));
      for (const id of ["first", "second", "first", "third"]) {
        context.content[queued](listed(id));
      }
      await answer("first");

      const { book, queue } = context.content.getState();
      expect(book?.id).toBe("first");
      expect(queue.map((one) => one.id)).toEqual(waiting);
      expect(context.starts().map((start) => start.play)).toEqual([true]);
    },
  );

  it.each(["addToQueue", "playNext", "resumeBook"] as const)(
    "music asked for while a book is read (%s): the music plays on, the books behind it go",
    async (asked) => {
      const { withDetail, answer } = slowDetail();
      const context = started(setup(undefined, undefined, withDetail));
      void context.content[asked](listed("slow"));
      context.content.addToQueue(listed("behind"));
      context.session.claimPlay();
      await context.session.playEntries("music", [{ Id: "song" }], {
        index: 0,
      });
      await answer("slow");

      expect(context.starts().map((start) => start.current.item.Id)).toEqual([
        "song",
      ]);
      expect(context.content.getState()).toMatchObject({
        book: null,
        queue: [],
      });
    },
  );

  // A Play on an album claims its turn, then asks the server for the songs.
  it("a Play on an album still read by the server is not dropped by a book asked for before", async () => {
    const { withDetail, answer } = slowDetail();
    const context = started(setup(undefined, undefined, withDetail));
    context.content.addToQueue(listed("slow"));
    const isLatestPlay = context.session.claimPlay();
    await answer("slow");

    expect(isLatestPlay()).toBe(true);
    expect(context.starts()).toEqual([]);
  });

  it.each([
    ["fails", "error"],
    ["is marked finished", "finished"],
  ] as const)(
    "the book playing %s while another is read: the other one still loads",
    async (_name, how) => {
      const { withDetail, answer } = slowDetail();
      const context = started(setup(undefined, undefined, withDetail));
      await context.content.resumeBook(bookWith(), { position: 100 });
      await flush();
      playing(context, "k0", 100);
      void context.content.resumeBook(listed("slow"));
      if (how === "error") {
        context.output.emit({
          type: "error",
          key: "k0",
          slot: "current",
          message: "gone",
        });
      } else await context.content.markFinishedHere(bookWith());
      await flush();
      await answer("slow");

      expect(context.starts().at(-1)?.current.item.Id).toBe("slow");
    },
  );

  describe("the book playing ends, and the next of its queue starts by itself", () => {
    const next = (): Audiobook => ({
      ...bookWith(),
      id: "next",
      parts: [part("next", [["N", 0]])],
    });
    /** The book playing, a book behind it, up to its last second. */
    const nearTheEnd = async () => {
      const { withDetail, answer } = slowDetail();
      const context = started(setup(undefined, undefined, withDetail));
      await context.content.resumeBook(bookWith(), { position: 1990 });
      await flush();
      context.content.addToQueue(next());
      playing(context, "k1", 990);
      const end = () =>
        context.output.emit({
          type: "ended",
          key: "k1",
          positionSeconds: 1000,
        });
      const last = () => context.starts().at(-1)?.current.item.Id;
      return { ...context, answer, end, last };
    };

    it("a book asked for before, still read, plays over it", async () => {
      const { content, answer, end, last } = await nearTheEnd();
      void content.resumeBook(listed("slow"));
      end();
      await flush();
      expect(last()).toBe("next");
      await answer("slow");

      expect(last()).toBe("slow");
      expect(content.getState().book?.id).toBe("slow");
    });

    it("music asked for before plays over it, with its own controls", async () => {
      const { session, output, end, last } = await nearTheEnd();
      const music = createMusicContent({ session });
      const starting = music.start([{ Id: "song" }], { index: 0 });
      const [controls] = output.argsOf("setRemoteControls").slice(-1);
      end();
      expect(last()).toBe("next");
      await starting;
      await flush();

      expect(last()).toBe("song");
      expect(session.getSnapshot().kind).toBe("music");
      expect(output.argsOf("setRemoteControls").at(-1)).toEqual(controls);
    });

    it("music whose controls take longer than that book's start keeps its own", async () => {
      const { session, output, end, last } = await nearTheEnd();
      const music = createMusicContent({ session });
      const { setRemoteControls } = output;
      let controlsSet = () => {};
      output.setRemoteControls = async (controls) => {
        output.setRemoteControls = setRemoteControls;
        void setRemoteControls(controls);
        await new Promise<void>((resolve) => {
          controlsSet = resolve;
        });
      };
      const starting = music.start([{ Id: "song" }], { index: 0 });
      const [controls] = output.argsOf("setRemoteControls").slice(-1);
      end();
      await flush();
      expect(last()).toBe("next");
      controlsSet();
      await starting;
      await flush();

      expect(last()).toBe("song");
      expect(output.argsOf("setRemoteControls").at(-1)).toEqual(controls);
    });

    it("a Play on an album still read by the server is not dropped", async () => {
      const { session, end, last } = await nearTheEnd();
      const isLatestPlay = session.claimPlay();
      end();
      await flush();

      expect(last()).toBe("next");
      expect(isLatestPlay()).toBe(true);
    });
  });

  it("another account signed in meanwhile: the book does not load", async () => {
    let owner = ACCOUNT;
    const { withDetail, answer } = slowDetail();
    const context = started(
      setup(undefined, undefined, withDetail, () => owner),
    );
    void context.content.resumeBook(listed("slow"));
    owner = "account-b";
    context.content.followAccount();
    await answer("slow");

    expect(context.content.getState().book).toBeNull();
    expect(context.starts()).toEqual([]);
  });

  it("another account signed in while a book is read: the books queued behind it go too", async () => {
    let owner = ACCOUNT;
    const { withDetail, answer } = slowDetail();
    const context = started(
      setup(undefined, undefined, withDetail, () => owner),
    );
    context.content.addToQueue(listed("first"));
    context.content.addToQueue(listed("second"));
    owner = "account-b";
    context.content.followAccount();
    await answer("first");

    expect(context.content.getState()).toMatchObject({ book: null, queue: [] });
  });

  it("a Pause while the next queued book is read leaves it loaded and paused", async () => {
    const { withDetail, answer } = slowDetail();
    const context = started(setup(undefined, undefined, withDetail));
    await context.content.resumeBook(bookWith(), { position: 1990 });
    await flush();
    context.content.addToQueue(listed("next"));
    playing(context, "k1", 990);
    context.output.emit({ type: "ended", key: "k1", positionSeconds: 1000 });
    await context.content.pause();
    await answer("next");

    const start = context.starts().at(-1);
    expect(start?.current.item.Id).toBe("next");
    expect(start?.play).toBe(false);
  });

  it("marked finished as another account signs in, it is finished for the account that asked", async () => {
    let owner = ACCOUNT;
    const context = started(
      setup(undefined, undefined, undefined, () => owner),
    );
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    const marking = context.content.markFinishedHere(bookWith());
    owner = "account-b";
    await marking;

    expect(getLocalProgress(ACCOUNT, "p1")?.finished).toBe(true);
    expect(getLocalProgress("account-b", "p1")).toBeNull();
  });
});

describe("a part whose copy on the phone is gone", () => {
  it("plays on from the stream, and stops the book only when that fails too", async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    context.output.emit({
      type: "resolved",
      key: "k1",
      playSessionId: "ps",
      mediaSource: null,
      isTranscoding: false,
      url: "file:///cache/p2.mp3",
    } as unknown as OutputEvent);
    context.output.emit({
      type: "advanced",
      fromKey: "k0",
      toKey: "k1",
      fromPositionSeconds: 1000,
    } as OutputEvent);
    context.reset();
    const fails = async () => {
      context.output.emit({
        type: "error",
        key: "k1",
        slot: "current",
        message: "gone",
      });
      await flush();
    };

    await fails();
    expect(context.starts().map((start) => start.current.item.Id)).toEqual([
      "p2",
    ]);
    expect(context.output.callNames()).not.toContain("stop");
    expect(context.content.getState().error).toBeNull();
    expect(isPlayingOf(context.session.getSnapshot())).toBe(true);

    await fails();
    expect(context.content.getState().error).toBe("gone");
    expect(isPlayingOf(context.session.getSnapshot())).toBe(false);
  });
});

describe("a part the server has not heard", () => {
  it("music taking the session offline leaves the place and its own part to send", async () => {
    const context = started(setup(undefined, () => true));
    await context.content.resumeBook(bookWith(), { position: 990 });
    await flush();
    playing(context, "k0", 990);
    expect(getLocalProgress(ACCOUNT, "p1")?.pendingSyncItemId).toBe("p1");
    context.output.emit({
      type: "advanced",
      fromKey: "k0",
      toKey: "k1",
      fromPositionSeconds: 1000,
    } as OutputEvent);
    context.output.emit(progress("k1", 5));

    await context.session.playEntries("music", [{ Id: "m1" }], {
      index: 0,
      play: true,
    });
    await flush();

    expect(getLocalProgress(ACCOUNT, "p1")).toMatchObject({
      partIndex: 1,
      partPosition: 5,
      pendingSyncItemId: "p2",
    });
  });
});

describe("skips changed while a book plays", () => {
  it("reach the lock screen at once, and other settings send nothing", async () => {
    store.set(settingsAtom, { audiobookSkipBackSeconds: 15 } as never);
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    context.reset();

    store.set(settingsAtom, {
      audiobookSkipBackSeconds: 15,
      audiobookCacheNextPart: false,
    } as never);
    expect(context.output.argsOf("setRemoteControls")).toEqual([]);
    store.set(settingsAtom, { audiobookSkipBackSeconds: 30 } as never);

    expect(context.output.argsOf("setRemoteControls")).toEqual([
      expect.objectContaining({ kind: "book", skipBackSeconds: 30 }),
    ]);
    expect(context.starts()).toEqual([]);
  });

  it("leave the controls of music alone", async () => {
    const context = started(setup());
    await context.session.playEntries("music", [{ Id: "m1" }], {
      index: 0,
      play: true,
    });
    context.reset();

    store.set(settingsAtom, { audiobookSkipBackSeconds: 30 } as never);

    expect(context.output.argsOf("setRemoteControls")).toEqual([]);
  });
});

describe("the speed changed in the settings while a book plays", () => {
  const rateSetting = (audiobookPlaybackRate: number) =>
    store.set(settingsAtom, { audiobookPlaybackRate } as never);

  it("is the speed the book plays at, at once, and other settings send nothing", async () => {
    rateSetting(1);
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);
    context.reset();

    store.set(settingsAtom, {
      audiobookPlaybackRate: 1,
      audiobookCacheNextPart: false,
    } as never);
    expect(context.output.argsOf("setRate")).toEqual([]);
    rateSetting(1.5);
    await flush();

    expect(context.output.argsOf("setRate")).toEqual([1.5]);
    expect(context.session.getSnapshot().rate).toBe(1.5);
  });

  it("follows the one the admin locks", async () => {
    rateSetting(1);
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    playing(context, "k0", 100);

    store.set(pluginSettingsAtom, {
      audiobookPlaybackRate: { value: 2, locked: true },
    } as never);
    await flush();

    expect(context.output.argsOf("setRate")).toEqual([2]);
  });

  it("leaves the speed of music alone", async () => {
    rateSetting(1);
    const context = started(setup());
    await context.session.playEntries("music", [{ Id: "m1" }], { index: 0 });

    rateSetting(1.5);
    await flush();

    expect(context.output.argsOf("setRate")).toEqual([]);
    expect(context.session.getSnapshot().rate).toBe(1);
  });

  it("past what the TV plays, it is whole again back on the phone", async () => {
    rateSetting(1);
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 100 });
    await flush();
    const tv = fakeAudioOutput({
      id: "cast",
      reportsItself: true,
      features: {
        rate: { min: 0.5, max: 2 },
        queueEdit: true,
        sleepTimer: true,
      },
    });
    await context.session.setOutput(tv);

    rateSetting(3);
    await flush();
    expect(tv.argsOf("setRate")).toEqual([2]);

    await context.session.setOutput(context.output);
    await flush();
    expect(context.session.getSnapshot().rate).toBe(3);
  });
});

describe("the library's places, told when one is saved for good", () => {
  const revision = (context: ReturnType<typeof setup>) =>
    context.content.getState().progressRevision;
  const listening = async () => {
    const context = started(setup());
    await context.content.resumeBook(bookWith(), { position: 1990 });
    await flush();
    playing(context, "k1", 990);
    return context;
  };

  it.each([
    [
      "the player's button",
      (context: ReturnType<typeof setup>) => context.content.toggle(),
    ],
    [
      "the lock screen",
      async (context: ReturnType<typeof setup>) => paused(context, "k1", 991),
    ],
    [
      "the book's end",
      async (context: ReturnType<typeof setup>) =>
        context.output.emit({
          type: "ended",
          key: "k1",
          positionSeconds: 1000,
        }),
    ],
    ["a stop", (context: ReturnType<typeof setup>) => context.content.stop()],
    [
      "a mark",
      (context: ReturnType<typeof setup>) =>
        context.content.markFinishedHere(bookWith()),
    ],
  ])("after %s", async (_label, act) => {
    const context = await listening();
    const before = revision(context);

    await act(context);
    await flush();

    expect(revision(context)).toBeGreaterThan(before);
  });

  it("not at each second of the book", async () => {
    const context = await listening();
    const before = revision(context);

    for (const second of [991, 992, 993]) {
      context.advance(AUDIOBOOK_LOCAL_SAVE_INTERVAL_MS);
      context.output.emit(progress("k1", second));
    }

    expect(revision(context)).toBe(before);
  });
});
