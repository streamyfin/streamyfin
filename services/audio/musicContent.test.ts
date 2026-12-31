import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  AUDIO_REPORT_INTERVAL_SECONDS,
  MUSIC_REPEAT_STORAGE_KEY,
  MUSIC_SHUFFLE_STORAGE_KEY,
} from "@/constants/Audio";
import { AUDIOBOOK_SLEEP_FADE_MS } from "@/constants/Audiobooks";
import {
  audioStorageEvents,
  downloadTrack,
  getLocalPath,
  getStoredSize,
  isDownloading,
  isPermanentDownloading,
  isPermanentlyDownloaded,
  setMaxCacheSizeMB,
} from "@/providers/AudioStorage";
import { fakeAudioOutput } from "@/test-utils/fakeAudioOutput";
import { clearMmkv } from "@/test-utils/mmkv";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { pluginSettingsAtom, settingsAtom } from "@/utils/atoms/settings";
import type { PlaybackReport } from "@/utils/audio/reportQueue";
import type { Audiobook } from "@/utils/audiobooks/books";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";
import { storage } from "@/utils/mmkv";
import { store } from "@/utils/store";
import { enterVideoSession } from "@/utils/videoSession";
import { createAudioSession, isPlayingOf } from "./AudioSession";
import { createBookContent } from "./bookContent";
import { createMusicContent } from "./musicContent";
import type { OutputEvent, OutputStart } from "./output";

jest.mock("@/providers/AudioStorage", () => ({
  audioStorageEvents: new (jest.requireActual("eventemitter3").EventEmitter)(),
  getLocalPath: jest.fn(() => null),
  getStoredSize: jest.fn(() => undefined),
  isDownloading: jest.fn(() => false),
  isPermanentDownloading: jest.fn(() => false),
  isPermanentlyDownloaded: jest.fn(() => false),
  downloadTrack: jest.fn(() => Promise.resolve()),
  setMaxCacheSizeMB: jest.fn(),
}));
jest.mock("@/utils/jellyfin/audio/getAudioStreamUrl", () => ({
  getAudioStreamUrl: jest.fn(),
}));

const api = { basePath: "https://a.example" } as Api;

const item = (id: string, gains: Partial<BaseItemDto> = {}): BaseItemDto => ({
  Id: id,
  Name: `Track ${id}`,
  RunTimeTicks: 2_000_000_000,
  ...gains,
});
const items = (...ids: string[]) => ids.map((id) => item(id));

const flush = async () => {
  for (let tick = 0; tick < 20; tick++) await Promise.resolve();
};

const progress = (key: string, positionSeconds: number): OutputEvent => ({
  type: "progress",
  key,
  positionSeconds,
  durationSeconds: 200,
});

const setup = () => {
  const output = fakeAudioOutput();
  const sent: PlaybackReport[] = [];
  let keyCount = 0;
  const session = createAudioSession({
    output,
    send: async (_api, report) => {
      sent.push(report);
    },
    nextKey: () => `k${keyCount++}`,
  });
  session.configure({ api, userId: "user-a" });
  const content = createMusicContent({ session });
  const detach = content.attach();
  return {
    output,
    session,
    content,
    sent,
    detach,
    /** Forgets what was sent and called so far. */
    reset: () => {
      sent.length = 0;
      output.calls.length = 0;
    },
  };
};

const repeatCommand = (mode: "RepeatAll" | "RepeatOne" | "RepeatNone") => ({
  Name: "SetRepeatMode",
  Arguments: { RepeatMode: mode },
});
const shuffleCommand = (mode: "Shuffle" | "Sorted") => ({
  Name: "SetShuffleQueue",
  Arguments: { ShuffleMode: mode },
});

let detachAll: (() => void)[] = [];
const started = (context: ReturnType<typeof setup>) => {
  detachAll.push(context.detach);
  return context;
};

beforeEach(() => {
  clearMmkv();
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-a" });
  store.set(settingsAtom, {});
  store.set(pluginSettingsAtom, undefined);
  jest.mocked(setMaxCacheSizeMB).mockClear();
  jest.mocked(getLocalPath).mockReturnValue(null);
  jest.mocked(getStoredSize).mockReturnValue(undefined);
  jest.mocked(isDownloading).mockReturnValue(false);
  jest.mocked(isPermanentDownloading).mockReturnValue(false);
  jest.mocked(isPermanentlyDownloaded).mockReturnValue(false);
  jest.mocked(downloadTrack).mockClear();
  jest.mocked(getAudioStreamUrl).mockReset();
});

afterEach(() => {
  for (const detach of detachAll) detach();
  detachAll = [];
});

describe("music on the audio session", () => {
  it("the start report carries the modes saved from before", async () => {
    const { content, sent } = started(setup());
    content.setRepeat("all");
    content.setShuffled(true);
    expect(storage.getString(MUSIC_REPEAT_STORAGE_KEY)).toBe("all");
    expect(storage.getBoolean(MUSIC_SHUFFLE_STORAGE_KEY)).toBe(true);
    // Nothing played: no report for the mode changes.
    expect(sent).toEqual([]);

    await content.start(items("a", "b", "c"), { index: 0 });
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      kind: "start",
      repeat: "all",
      shuffled: true,
    });
  });

  // #2531: a Play on a list that goes to the TV opens the music player once the TV took it.
  it("a start is one the user pressed for", async () => {
    const { content, output } = started(setup());
    await content.start(items("a", "b"), { index: 0 });
    await flush();
    expect(
      (output.argsOf("start") as { reveal?: boolean }[]).map(
        (start) => start.reveal,
      ),
    ).toEqual([true]);
  });

  it.each(["playNext", "addToQueue"] as const)(
    "a song queued (%s) while a book is loaded starts a queue of its own",
    async (queued) => {
      const { content, session, output } = started(setup());
      await session.playEntries("book", items("p1", "p2"), { index: 0 });
      await flush();

      content[queued](items("song"));
      await flush();
      const { kind, entries } = session.getSnapshot();
      expect(kind).toBe("music");
      expect(entries.map((entry) => entry.item.Id)).toEqual(["song"]);
      expect(output.argsOf("start").at(-1)).toMatchObject({ play: true });

      content[queued](items("other"));
      expect(
        session.getSnapshot().entries.map((entry) => entry.item.Id),
      ).toEqual(["song", "other"]);
    },
  );

  it.each([
    ["a book", "book"],
    ["other music", "music"],
  ] as const)(
    "songs queued while a start over %s waits on the buttons follow it",
    async (_label, before) => {
      const { content, session } = started(setup());
      await session.playEntries(before, items("p1", "p2"), { index: 0 });
      await flush();

      if (before === "book") content.addToQueue(items("song"));
      else void content.start(items("song"), { index: 0 });
      content.addToQueue(items("second"));
      content.playNext(items("third"));
      await flush();
      const { kind, entries, index } = session.getSnapshot();
      expect(kind).toBe("music");
      expect(entries.map((entry) => entry.item.Id)).toEqual([
        "song",
        "third",
        "second",
      ]);
      expect(index).toBe(0);
    },
  );

  it("songs queued behind a start that is stopped are dropped with it", async () => {
    const { content, session } = started(setup());
    await session.playEntries("book", items("p1"), { index: 0 });
    content.addToQueue(items("song"));
    content.addToQueue(items("second"));
    await content.stop();
    await flush();
    expect(session.getSnapshot().entries).toEqual([]);
    content.addToQueue(items("later"));
    await flush();
    expect(session.getSnapshot().entries.map((entry) => entry.item.Id)).toEqual(
      ["later"],
    );
  });

  it("a shuffle asked by the screen wins over the saved one", async () => {
    const { content, session } = started(setup());
    content.setShuffled(true);
    await content.start(items("a", "b"), { index: 0, shuffled: false });
    expect(session.getSnapshot().shuffled).toBe(false);
  });

  it.each([
    ["repeat", repeatCommand("RepeatAll"), { repeat: "all" }],
    ["shuffle", shuffleCommand("Shuffle"), { shuffled: true }],
  ])(
    "a %s command from the server is applied and reported at once",
    async (_, command, expected) => {
      const { content, session, sent, reset } = started(setup());
      await content.start(items("a", "b", "c"), { index: 0 });
      await flush();
      reset();
      content.handleServerCommand("GeneralCommand", command);
      await flush();
      expect(session.getSnapshot()).toMatchObject(expected);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ kind: "progress", ...expected });
    },
  );

  it("a command for the mode already in effect changes nothing", async () => {
    const { content, session, sent, reset } = started(setup());
    content.setShuffled(true);
    await content.start(items("a", "b", "c"), { index: 0 });
    await flush();
    const order = session.getSnapshot().entries;
    reset();
    content.handleServerCommand("GeneralCommand", shuffleCommand("Shuffle"));
    content.handleServerCommand("GeneralCommand", repeatCommand("RepeatNone"));
    await flush();
    // Not reshuffled, nothing reported.
    expect(session.getSnapshot().entries).toBe(order);
    expect(sent).toEqual([]);
  });

  it("a mode report does not hold back the next heartbeat", async () => {
    const { content, output, sent, reset } = started(setup());
    await content.start(items("a", "b"), { index: 0 });
    await flush();
    output.emit({
      type: "state",
      key: "k0",
      state: "playing",
      playWhenReady: true,
      positionSeconds: 0,
      durationSeconds: 200,
      cause: "app",
    });
    await flush();
    reset();
    for (let second = 1; second < AUDIO_REPORT_INTERVAL_SECONDS; second++) {
      output.emit(progress("k0", second));
    }
    content.handleServerCommand("GeneralCommand", repeatCommand("RepeatOne"));
    output.emit(progress("k0", AUDIO_REPORT_INTERVAL_SECONDS));
    await flush();
    // The mode's report, then the heartbeat on its usual count.
    expect(sent.map((report) => report.kind)).toEqual(["progress", "progress"]);
    expect(sent[1].positionTicks).toBe(AUDIO_REPORT_INTERVAL_SECONDS * 1e7);
  });

  it("a command is left alone while no music plays", async () => {
    const { content, session } = started(setup());
    content.handleServerCommand("GeneralCommand", repeatCommand("RepeatAll"));
    expect(session.getSnapshot().repeat).toBe("off");
    // A book plays: its modes are not music's.
    await session.playEntries("book", items("p1"), { index: 0 });
    content.handleServerCommand("GeneralCommand", repeatCommand("RepeatAll"));
    expect(session.getSnapshot().repeat).toBe("off");
  });

  it("a command is left to the video while one is on screen", async () => {
    const { content, session, sent, reset } = started(setup());
    await content.start(items("a", "b"), { index: 0 });
    await flush();
    await session.pause();
    // The video stops the music with its report (#1727); what follows is the video's.
    const leave = enterVideoSession();
    await flush();
    reset();
    try {
      content.handleServerCommand("GeneralCommand", repeatCommand("RepeatAll"));
      content.handleServerCommand("Playstate", { Command: "PlayPause" });
      await flush();
      expect(session.getSnapshot().repeat).toBe("off");
      expect(sent).toEqual([]);
    } finally {
      leave();
    }
  });

  it.each([
    ["PlayPause", "pause"],
    ["Pause", "pause"],
    ["NextTrack", "start"],
  ])("a %s from the server drives the music", async (command, call) => {
    const { content, output, reset } = started(setup());
    await content.start(items("a", "b"), { index: 0 });
    await flush();
    reset();
    content.handleServerCommand("Playstate", { Command: command });
    await flush();
    expect(output.callNames()).toContain(call);
  });

  it("a seek from the server moves the music to its position", async () => {
    const { content, output, reset } = started(setup());
    await content.start(items("a"), { index: 0 });
    await flush();
    reset();
    content.handleServerCommand("Playstate", {
      Command: "Seek",
      SeekPositionTicks: 300_000_000,
    });
    await flush();
    expect(output.argsOf("seekTo")).toEqual([30]);
  });

  it("a start puts music's lock screen buttons and normal speed back, each time", async () => {
    const { content, session, output } = started(setup());
    // A book left its speed.
    await session.playEntries("book", items("p1"), { index: 0, rate: 1.5 });
    await content.start(items("a", "b"), { index: 0 });
    await content.start(items("c"), { index: 0 });
    await flush();
    const controls = output.argsOf("setRemoteControls");
    expect(controls).toHaveLength(2);
    // Next and previous on the lock screen, never the book's jumps or rewind.
    expect(controls[1]).toMatchObject({
      kind: "music",
      askPlayAfterPausedMs: null,
    });
    const starts = output.argsOf("start") as { rate: number }[];
    expect(starts.at(-1)?.rate).toBe(1);
  });

  it("a start still on its way when a book starts leaves the book playing", async () => {
    const { content, session, output } = started(setup());
    // Another book was there before: the music tapped replaces that one only.
    await session.playEntries("book", items("p0"), { index: 0 });
    const starting = content.start(items("a", "b"), { index: 0 });
    await session.playEntries("book", items("p1"), { index: 0 });
    await starting;
    await flush();
    expect(session.getSnapshot().entries[0].item.Id).toBe("p1");
    expect(output.argsOf("start")).toHaveLength(2);

    await content.start(items("a", "b"), { index: 0 });
    expect(session.getSnapshot().kind).toBe("music");
  });

  describe("music asked for over a book, its buttons not set yet", () => {
    const book = (
      id: string,
      Chapters?: BaseItemDto["Chapters"],
    ): Audiobook => ({
      id,
      title: id,
      authors: [],
      narrators: [],
      imageItemId: null,
      folderId: null,
      parts: [{ ...item(id), Chapters }],
    });
    /** A book that plays, then music asked for: `buttonsSet` lets its start go on, `detailRead` the other book's. */
    const overABook = async (asked: "start" | "addToQueue") => {
      const context = started(setup());
      const { content, output, session } = context;
      let detailRead = () => {};
      const books = createBookContent({
        session,
        readBook: async () => null,
        account: () => "account-a",
        now: Date.now,
        isOffline: () => false,
        withDetail: (listed) =>
          new Promise((resolve) => {
            detailRead = () => resolve(book(listed.id, []));
          }),
      });
      detachAll.push(books.attach());
      await books.resumeBook(book("p1", []));
      await flush();

      const { setRemoteControls } = output;
      let buttonsSet = () => {};
      output.setRemoteControls = (controls) => {
        output.setRemoteControls = setRemoteControls;
        void setRemoteControls(controls);
        return new Promise((resolve) => {
          buttonsSet = resolve;
        });
      };
      if (asked === "start") void content.start(items("song"), { index: 0 });
      else content.addToQueue(items("song"));
      return {
        ...context,
        books,
        buttonsSet: () => {
          buttonsSet();
          return flush();
        },
        detailRead: () => {
          detailRead();
          return flush();
        },
        startedIds: () =>
          (output.argsOf("start") as OutputStart[]).map(
            (start) => start.current.item.Id,
          ),
      };
    };

    it.each(["start", "addToQueue"] as const)(
      "another book asked for since then plays (%s)",
      async (asked) => {
        const context = await overABook(asked);
        void context.books.resumeBook(book("p2"));
        await context.buttonsSet();
        await context.detailRead();

        expect(context.startedIds()).toEqual(["p1", "p2"]);
        expect(context.books.getState().book?.id).toBe("p2");
      },
    );

    it("the book that plays has its buttons while another one is read", async () => {
      const context = await overABook("start");
      void context.books.resumeBook(book("p2"));
      await context.buttonsSet();

      expect(context.startedIds()).toEqual(["p1"]);
      expect(context.output.argsOf("setRemoteControls").at(-1)).toMatchObject({
        kind: "book",
      });
    });

    it("the same book played again gets its buttons back", async () => {
      const context = await overABook("start");
      void context.books.resumeBook(book("p1", []));
      await context.buttonsSet();

      expect(context.startedIds()).toEqual(["p1"]);
      expect(context.output.argsOf("setRemoteControls").at(-1)).toMatchObject({
        kind: "book",
      });
    });

    it("the music has its buttons when the book fails, another one asked for since", async () => {
      const context = await overABook("start");
      void context.books.resumeBook(book("p2"));
      context.output.emit({
        type: "error",
        key: "k0",
        slot: "current",
        message: "gone",
      });
      await context.buttonsSet();

      expect(context.startedIds()).toEqual(["p1", "song"]);
      expect(context.output.argsOf("setRemoteControls").at(-1)).toMatchObject({
        kind: "music",
      });
    });

    it.each([
      ["fails", "error"],
      ["is marked finished", "finished"],
    ] as const)(
      "the music still plays when the book %s",
      async (_name, how) => {
        const context = await overABook("start");
        if (how === "error") {
          context.output.emit({
            type: "error",
            key: "k0",
            slot: "current",
            message: "gone",
          });
        } else await context.books.markFinishedHere(book("p1", []));
        await flush();
        expect(context.session.getSnapshot().kind).toBeNull();
        await context.buttonsSet();

        expect(context.startedIds()).toEqual(["p1", "song"]);
      },
    );
  });

  it.each([
    ["another account signs in", { Id: "user-b" }],
    ["the account signs out", null],
  ])("a start still on its way when %s does not play", async (_name, user) => {
    const { content, session, output } = started(setup());
    const starting = content.start(items("a", "b"), { index: 0 });
    content.addToQueue(items("c"));
    store.set(userAtom, user);
    session.configure(user && { api, userId: user.Id });
    await starting;
    await flush();
    expect(output.callNames()).not.toContain("start");
    expect(session.getSnapshot().entries).toEqual([]);
  });

  it("an advance does not set the buttons again", async () => {
    const { content, output, reset } = started(setup());
    await content.start(items("a", "b"), { index: 0 });
    await flush();
    reset();
    output.emit({
      type: "advanced",
      fromKey: "k0",
      fromPositionSeconds: 200,
      toKey: "k1",
    });
    await flush();
    expect(output.argsOf("setRemoteControls")).toEqual([]);
  });

  it.each([
    [5, "seekTo"],
    [2, "start"],
  ])("previous from the lock screen at %is: %s", async (position, call) => {
    const { content, session, output, reset } = started(setup());
    await content.start(items("a", "b"), { index: 1 });
    await flush();
    output.emit(progress("k1", position));
    reset();
    content.handleRemoteRequest("previous");
    await flush();
    expect(output.callNames()).toEqual([call]);
    if (call === "start") expect(session.getSnapshot().index).toBe(0);
  });

  it("next and play from the lock screen reach the session", async () => {
    const { content, session, output, reset } = started(setup());
    await content.start(items("a", "b"), { index: 0 });
    await flush();
    reset();
    content.handleRemoteRequest("next");
    await flush();
    expect(session.getSnapshot().index).toBe(1);
    await session.pause();
    reset();
    content.handleRemoteRequest("play");
    await flush();
    expect(output.callNames()).toContain("play");
  });

  // Two taps can reach the screen in one batch: the second toggle must see
  // the play the first one asked, or Play then Pause after the end plays on.
  it("Play then Pause in one go after the end leaves the music paused", async () => {
    const { content, session, output } = started(setup());
    await content.start(items("a"), { index: 0 });
    await flush();
    output.emit({ type: "ended", key: "k0", positionSeconds: 150 });
    await flush();
    output.calls.length = 0;

    void content.toggle();
    void content.toggle();
    await flush();

    expect(isPlayingOf(session.getSnapshot())).toBe(false);
    expect(output.callNames()).toEqual(["start", "pause"]);
  });

  it("the lock screen's requests during a book are left to the book", async () => {
    const { session, output, reset } = started(setup());
    await session.playEntries("book", items("p1", "p2"), { index: 0 });
    await flush();
    reset();
    output.emit({ type: "remoteRequest", request: "next" });
    await flush();
    expect(session.getSnapshot().index).toBe(0);
  });

  describe("volume normalization", () => {
    const loud = item("loud", { NormalizationGain: -6 } as BaseItemDto);

    it("a mode change applies to the track that plays", async () => {
      const { content, output, reset } = started(setup());
      store.set(settingsAtom, { musicNormalizationMode: "off" });
      await content.start([loud], { index: 0 });
      await flush();
      reset();
      store.set(settingsAtom, { musicNormalizationMode: "track" });
      await flush();
      const [volume] = output.argsOf("setVolume") as number[];
      expect(volume).toBeLessThan(1);
      store.set(settingsAtom, { musicNormalizationMode: "off" });
      await flush();
      expect(output.argsOf("setVolume").at(-1)).toBe(1);
    });

    it("follows the admin's lock while it plays, then the phone's mode once unlocked", async () => {
      const { content, output, reset } = started(setup());
      store.set(settingsAtom, { musicNormalizationMode: "off" });
      await content.start([loud], { index: 0 });
      await flush();
      reset();
      store.set(pluginSettingsAtom, {
        musicNormalizationMode: { value: "track", locked: true },
      });
      await flush();
      const [volume] = output.argsOf("setVolume") as number[];
      expect(volume).toBeLessThan(1);

      // The phone's own mode does not play over the lock.
      store.set(settingsAtom, { musicNormalizationMode: "album" });
      store.set(settingsAtom, { musicNormalizationMode: "off" });
      await flush();
      expect(output.argsOf("setVolume")).toEqual([volume]);

      store.set(pluginSettingsAtom, undefined);
      await flush();
      expect(output.argsOf("setVolume")).toEqual([volume, 1]);
    });

    it("a track the server has no gain for plays at full volume", async () => {
      const { content, output, reset } = started(setup());
      await content.start(items("plain"), { index: 0 });
      await flush();
      reset();
      store.set(settingsAtom, { musicNormalizationMode: "track" });
      await flush();
      expect(output.argsOf("setVolume")).toEqual([1]);
    });

    it("a mode change with nothing playing touches nothing", async () => {
      const { output } = started(setup());
      store.set(settingsAtom, { musicNormalizationMode: "track" });
      await flush();
      expect(output.argsOf("setVolume")).toEqual([]);
    });
  });

  describe("the look-ahead cache", () => {
    const MB = 1024 * 1024;
    const direct = (itemId: string, size: number | null = 30 * MB) => ({
      url: `https://a.example/Audio/${itemId}`,
      sessionId: null,
      mediaSource: { Container: "flac", Size: size },
      isTranscoding: false,
    });
    /** The server's answer for each song: its size, in megabytes. */
    const serve = (sizesMB: Record<string, number | null>) =>
      jest
        .mocked(getAudioStreamUrl)
        .mockImplementation(async (_api, _user, itemId) => {
          const size = sizesMB[itemId];
          return direct(itemId, size && size * MB);
        });
    const cachedIds = () =>
      jest.mocked(downloadTrack).mock.calls.map(([id]) => id);

    it("caches the next track at the start and at each advance", async () => {
      jest
        .mocked(getAudioStreamUrl)
        .mockImplementation(async (_api, _user, itemId) => direct(itemId));
      const { content, output } = started(setup());
      await content.start(items("a", "b", "c"), { index: 0 });
      await flush();
      expect(jest.mocked(downloadTrack).mock.calls.map(([id]) => id)).toEqual([
        "b",
      ]);
      output.emit({
        type: "advanced",
        fromKey: "k0",
        fromPositionSeconds: 200,
        toKey: "k1",
      });
      await flush();
      expect(jest.mocked(downloadTrack).mock.calls.map(([id]) => id)).toEqual([
        "b",
        "c",
      ]);
      expect(jest.mocked(downloadTrack).mock.calls[0][2]).toMatchObject({
        permanent: false,
        container: "flac",
      });
    });

    // The TV fetches its own tracks: a copy on the phone is data spent for nothing.
    it("caches nothing while the queue is on a TV, and again once it is back on the phone", async () => {
      jest
        .mocked(getAudioStreamUrl)
        .mockImplementation(async (_api, _user, itemId) => direct(itemId));
      const { content, session } = started(setup());
      await content.start(items("a", "b", "c", "d"), { index: 0 });
      await flush();
      jest.mocked(downloadTrack).mockClear();

      const tv = fakeAudioOutput({ id: "cast", reportsItself: true });
      await session.setOutput(tv);
      tv.emit({
        type: "advanced",
        fromKey: "k0",
        fromPositionSeconds: 200,
        toKey: "k1",
      });
      await flush();
      await content.start(items("e", "f"), { index: 0 });
      await flush();
      expect(downloadTrack).not.toHaveBeenCalled();

      const phone = fakeAudioOutput();
      await session.setOutput(phone);
      phone.emit({
        type: "advanced",
        fromKey: "k4",
        fromPositionSeconds: 200,
        toKey: "k5",
      });
      await flush();
      await content.start(items("g", "h"), { index: 0 });
      await flush();
      expect(jest.mocked(downloadTrack).mock.calls.map(([id]) => id)).toEqual([
        "h",
      ]);
    });

    // CodeRabbit on #2695: the queue moved on by the TV had nothing kept ahead.
    it("caches the next track again when a queue the TV gave back plays on", async () => {
      jest
        .mocked(getAudioStreamUrl)
        .mockImplementation(async (_api, _user, itemId) => direct(itemId));
      const { content, session } = started(setup());
      await content.start(items("a", "b", "c", "d"), { index: 0 });
      await flush();
      const tv = fakeAudioOutput({ id: "cast", reportsItself: true });
      await session.setOutput(tv);
      tv.emit({ type: "lost", key: "k2", positionSeconds: 12, playing: true });
      await session.setOutput(fakeAudioOutput());
      await flush();
      jest.mocked(downloadTrack).mockClear();

      await content.play();
      await flush();
      expect(jest.mocked(downloadTrack).mock.calls.map(([id]) => id)).toEqual([
        "d",
      ]);

      // A pause and a play of what plays here ask for nothing more.
      jest.mocked(getAudioStreamUrl).mockClear();
      await session.pause();
      await content.play();
      await flush();
      expect(getAudioStreamUrl).not.toHaveBeenCalled();
    });

    it.each([
      ["caches its next track", {}, ["c"]],
      [
        "caches nothing with the look-ahead off",
        { audioLookaheadEnabled: false },
        [],
      ],
      ["caches as many as set", { audioLookaheadCount: 2 }, ["c", "d"]],
    ])(
      "a queue restored at launch and played %s",
      async (_name, chosen, cached) => {
        jest
          .mocked(getAudioStreamUrl)
          .mockImplementation(async (_api, _user, itemId) => direct(itemId));
        const before = started(setup());
        await before.session.playEntries("music", items("a", "b", "c", "d"), {
          index: 1,
        });
        await before.session.pause();
        await flush();
        before.detach();

        const { content, session } = started(setup());
        expect(session.getSnapshot().index).toBe(1);
        expect(session.getSnapshot().live).toBe(false);
        expect(downloadTrack).not.toHaveBeenCalled();
        store.set(settingsAtom, chosen);
        await content.play();
        await flush();
        expect(jest.mocked(downloadTrack).mock.calls.map(([id]) => id)).toEqual(
          cached,
        );
      },
    );

    it("arms the next track again once its copy is on its way, unless songs are streamed", async () => {
      jest
        .mocked(getAudioStreamUrl)
        .mockImplementation(async (_api, _user, itemId) => direct(itemId));
      const { content, session } = started(setup());
      const rearmNext = jest.spyOn(session, "rearmNext");
      await content.start(items("a", "b"), { index: 0 });
      await flush();
      expect(rearmNext.mock.calls).toEqual([["b"]]);

      store.set(settingsAtom, { preferLocalAudio: false });
      rearmNext.mockClear();
      // The copy is not what plays: the next track armed is already the right one.
      await content.start(items("c", "d"), { index: 0 });
      await flush();
      expect(downloadTrack).toHaveBeenCalledTimes(2);
      expect(rearmNext).not.toHaveBeenCalled();
    });

    it.each([
      [
        "off, over a phone that has it on",
        { audioLookaheadEnabled: true },
        { audioLookaheadEnabled: { value: false, locked: true } },
        [],
        ["b"],
      ],
      [
        "on, over a phone that has it off",
        { audioLookaheadEnabled: false },
        { audioLookaheadEnabled: { value: true, locked: true } },
        ["b"],
        [],
      ],
      [
        "to a number of tracks",
        { audioLookaheadCount: 1 },
        { audioLookaheadCount: { value: 3, locked: true } },
        ["b", "c", "d"],
        ["b"],
      ],
    ])(
      "follows the admin's lock %s, then the phone once unlocked",
      async (_name, chosen, locks, whileLocked, onceUnlocked) => {
        jest
          .mocked(getAudioStreamUrl)
          .mockImplementation(async (_api, _user, itemId) => direct(itemId));
        const cachedIds = () =>
          jest.mocked(downloadTrack).mock.calls.map(([id]) => id);
        const { content } = started(setup());
        store.set(settingsAtom, chosen);
        store.set(pluginSettingsAtom, locks);
        await content.start(items("a", "b", "c", "d"), { index: 0 });
        await flush();
        expect(cachedIds()).toEqual(whileLocked);

        jest.mocked(downloadTrack).mockClear();
        store.set(pluginSettingsAtom, undefined);
        await flush();
        expect(cachedIds()).toEqual(onceUnlocked);
      },
    );

    it.each([
      [
        "turned off",
        { audioLookaheadEnabled: false },
        { audioLookaheadEnabled: { value: true, locked: true } },
        { audioLookaheadEnabled: { value: false, locked: true } },
        [],
      ],
      [
        "cut to fewer tracks",
        { audioLookaheadCount: 3 },
        undefined,
        { audioLookaheadCount: { value: 1, locked: true } },
        ["b"],
      ],
    ])(
      "a look-ahead %s by a lock while an address is asked keeps to it",
      async (_name, chosen, locksBefore, locksAfter, cached) => {
        const answers: (() => void)[] = [];
        jest.mocked(getAudioStreamUrl).mockImplementation(
          (_api, _user, itemId) =>
            new Promise((resolve) => {
              answers.push(() => resolve(direct(itemId)));
            }),
        );
        const { content } = started(setup());
        store.set(settingsAtom, chosen);
        store.set(pluginSettingsAtom, locksBefore);
        await content.start(items("a", "b", "c", "d"), { index: 0 });
        await flush();
        expect(answers).toHaveLength(1);

        store.set(pluginSettingsAtom, locksAfter);
        for (let asked = 0; asked < answers.length; asked++) {
          answers[asked]();
          await flush();
        }
        expect(jest.mocked(downloadTrack).mock.calls.map(([id]) => id)).toEqual(
          cached,
        );
      },
    );

    it("a look-ahead setting changed with nothing played since launch caches nothing", async () => {
      const before = started(setup());
      await before.session.playEntries("music", items("a", "b"), { index: 0 });
      await flush();
      before.detach();

      const { session } = started(setup());
      expect(session.getSnapshot().entries).toHaveLength(2);
      store.set(settingsAtom, { audioLookaheadCount: 3 });
      await flush();
      expect(getAudioStreamUrl).not.toHaveBeenCalled();
    });

    // A download replaces the cached copy: the engine held the path of a file that is gone,
    // and skipped the song.
    it("arms the next track again once its copy is removed, unless songs are streamed", async () => {
      const { content, session, detach } = started(setup());
      await content.start(items("a", "b"), { index: 0 });
      await flush();
      const rearmNext = jest.spyOn(session, "rearmNext");
      audioStorageEvents.emit("removed", { itemId: "b" });
      expect(rearmNext.mock.calls).toEqual([["b"]]);

      store.set(settingsAtom, { preferLocalAudio: false });
      audioStorageEvents.emit("removed", { itemId: "b" });
      store.set(settingsAtom, {});
      detach();
      audioStorageEvents.emit("removed", { itemId: "b" });
      // Each change of the setting arms it again too, whichever it is: no other call for b.
      expect(rearmNext.mock.calls).toEqual([["b"], [], []]);
    });

    it("stops caching when the queue goes to a TV while an address is asked", async () => {
      const answers: (() => void)[] = [];
      jest.mocked(getAudioStreamUrl).mockImplementation(
        (_api, _user, itemId) =>
          new Promise((resolve) => {
            answers.push(() => resolve(direct(itemId)));
          }),
      );
      const { content, session } = started(setup());
      store.set(settingsAtom, { audioLookaheadCount: 3 });
      await content.start(items("a", "b", "c", "d"), { index: 0 });
      await flush();
      await session.setOutput(
        fakeAudioOutput({ id: "cast", reportsItself: true }),
      );
      for (const answer of answers) answer();
      await flush();
      expect(downloadTrack).not.toHaveBeenCalled();
      expect(getAudioStreamUrl).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["the music is stopped", "stop"],
      ["a book takes over", "book"],
    ] as const)(
      "stops caching when %s while an address is asked",
      async (_label, how) => {
        const answers: (() => void)[] = [];
        jest.mocked(getAudioStreamUrl).mockImplementation(
          (_api, _user, itemId) =>
            new Promise((resolve) => {
              answers.push(() => resolve(direct(itemId)));
            }),
        );
        const { content, session } = started(setup());
        store.set(settingsAtom, { audioLookaheadCount: 3 });
        await content.start(items("a", "b", "c", "d"), { index: 0 });
        await flush();
        expect(answers).toHaveLength(1);

        if (how === "stop") await content.stop();
        else await session.playEntries("book", items("p1"), { index: 0 });
        for (const answer of answers) answer();
        await flush();
        expect(downloadTrack).not.toHaveBeenCalled();
        expect(getAudioStreamUrl).toHaveBeenCalledTimes(1);
      },
    );

    it("leaves a transcoded stream, a stored track, and everything when it is off", async () => {
      jest.mocked(getAudioStreamUrl).mockImplementation(async (_a, _u, id) => ({
        ...direct(id),
        isTranscoding: id === "b",
      }));
      jest
        .mocked(getLocalPath)
        .mockImplementation((id) => (id === "c" ? "file:///c" : null));
      const { content } = started(setup());
      store.set(settingsAtom, { audioLookaheadCount: 3 });
      await content.start(items("a", "b", "c", "d"), { index: 0 });
      await flush();
      expect(jest.mocked(downloadTrack).mock.calls.map(([id]) => id)).toEqual([
        "d",
      ]);
      jest.mocked(downloadTrack).mockClear();
      store.set(settingsAtom, { audioLookaheadEnabled: false });
      content.triggerLookahead();
      await flush();
      expect(downloadTrack).not.toHaveBeenCalled();
    });

    // One song past the cache's size pushed every other one out, then itself.
    it.each([
      ["takes a song of half the cache", {}, { b: 250, c: 1 }, ["b"]],
      ["leaves one past it, and tries the next", {}, { b: 251, c: 30 }, ["c"]],
      ["follows the size set", { audioMaxCacheSizeMB: 100 }, { b: 51 }, []],
      ["leaves a song of unknown size", {}, { b: null, c: 30 }, ["c"]],
      ["leaves a song said to be empty", {}, { b: 0, c: 30 }, ["c"]],
      [
        "takes several only while they fit together",
        {},
        { b: 100, c: 100, d: 100, e: 50, f: 1 },
        ["b", "c", "e"],
      ],
    ] as [string, object, Record<string, number | null>, string[]][])(
      "%s",
      async (_name, chosen, sizesMB, cached) => {
        serve(sizesMB);
        const { content } = started(setup());
        store.set(settingsAtom, {
          audioLookaheadCount: Object.keys(sizesMB).length,
          ...chosen,
        });
        await content.start(items("a", ...Object.keys(sizesMB)), { index: 0 });
        await flush();
        expect(cachedIds()).toEqual(cached);
      },
    );

    it("follows the cache size the admin locks, not the phone's", async () => {
      serve({ b: 51, c: 50 });
      const { content } = started(setup());
      store.set(settingsAtom, {
        audioLookaheadCount: 2,
        audioMaxCacheSizeMB: 2000,
      });
      store.set(pluginSettingsAtom, {
        audioMaxCacheSizeMB: { value: 100, locked: true },
      });
      await content.start(items("a", "b", "c"), { index: 0 });
      await flush();
      expect(cachedIds()).toEqual(["c"]);
    });

    it("counts the songs ahead that are already cached, or on their way", async () => {
      serve({ b: 100, c: 100, d: 100, e: 100 });
      const { content } = started(setup());
      store.set(settingsAtom, { audioLookaheadCount: 1 });
      await content.start(items("a", "b", "c", "d", "e"), { index: 0 });
      await flush();
      expect(cachedIds()).toEqual(["b"]);

      // b is still being fetched, c was cached before the app started.
      jest.mocked(isDownloading).mockImplementation((id) => id === "b");
      jest
        .mocked(getLocalPath)
        .mockImplementation((id) => (id === "c" ? "file:///c" : null));
      jest
        .mocked(getStoredSize)
        .mockImplementation((id) => (id === "c" ? 100 * MB : undefined));
      store.set(settingsAtom, { audioLookaheadCount: 4 });
      content.triggerLookahead();
      await flush();
      expect(cachedIds()).toEqual(["b"]);
    });

    // The files still on their way fill the cache too, whichever queue asked for them.
    it("counts the songs a queue before it is still fetching, until they are there", async () => {
      serve({ b: 200, d: 100 });
      const { content } = started(setup());
      await content.start(items("a", "b"), { index: 0 });
      await flush();
      jest.mocked(isDownloading).mockImplementation((id) => id === "b");
      await content.start(items("c", "d"), { index: 0 });
      await flush();
      expect(cachedIds()).toEqual(["b"]);

      jest.mocked(isDownloading).mockReturnValue(false);
      content.triggerLookahead();
      await flush();
      expect(cachedIds()).toEqual(["b", "d"]);
    });

    it("counts one already cached further on before it takes a nearer one", async () => {
      serve({ b: 240 });
      jest
        .mocked(getLocalPath)
        .mockImplementation((id) => (id === "c" ? "file:///c" : null));
      jest
        .mocked(getStoredSize)
        .mockImplementation((id) => (id === "c" ? 240 * MB : undefined));
      const { content } = started(setup());
      store.set(settingsAtom, { audioLookaheadCount: 2 });
      await content.start(items("a", "b", "c"), { index: 0 });
      await flush();
      expect(cachedIds()).toEqual([]);
    });

    it("stops fetching for the place left while an address was asked", async () => {
      const answers: (() => void)[] = [];
      jest.mocked(getAudioStreamUrl).mockImplementation(
        (_api, _user, itemId) =>
          new Promise((resolve) => {
            answers.push(() => resolve(direct(itemId)));
          }),
      );
      const { content } = started(setup());
      store.set(settingsAtom, { audioLookaheadCount: 2 });
      await content.start(items("a", "b", "c", "d", "e", "f"), { index: 0 });
      await flush();
      await content.jumpToIndex(3);
      content.triggerLookahead();
      while (answers.length > 0) {
        answers.shift()?.();
        await flush();
      }
      expect(cachedIds()).toEqual(["e", "f"]);
    });

    it("takes no place for a song the user downloads while its address is asked", async () => {
      serve({ b: 200, c: 100 });
      const { content } = started(setup());
      store.set(settingsAtom, { audioLookaheadCount: 2 });
      const starting = content.start(items("a", "b", "c"), { index: 0 });
      jest.mocked(getAudioStreamUrl).mockImplementationOnce(async () => {
        jest
          .mocked(isPermanentlyDownloaded)
          .mockImplementation((id) => id === "b");
        return direct("b", 200 * MB);
      });
      await starting;
      await flush();
      expect(cachedIds()).toEqual(["c"]);
    });

    it("does not count the songs the user downloaded: they are not in the cache", async () => {
      serve({ d: 200 });
      jest.mocked(isDownloading).mockImplementation((id) => id === "b");
      jest
        .mocked(isPermanentDownloading)
        .mockImplementation((id) => id === "b");
      jest
        .mocked(getLocalPath)
        .mockImplementation((id) => (id === "c" ? "file:///c" : null));
      jest
        .mocked(isPermanentlyDownloaded)
        .mockImplementation((id) => id === "c");
      jest
        .mocked(getStoredSize)
        .mockImplementation((id) => (id === "c" ? 200 * MB : undefined));
      const { content } = started(setup());
      store.set(settingsAtom, { audioLookaheadCount: 3 });
      await content.start(items("a", "b", "c", "d"), { index: 0 });
      await flush();
      expect(cachedIds()).toEqual(["d"]);
    });
  });

  it("a tap on the row that plays leaves it playing; paused or finished, it plays", async () => {
    const { content, output } = started(setup());
    await content.start(items("a"), { index: 0 });
    output.emit({
      type: "state",
      key: "k0",
      state: "playing",
      playWhenReady: true,
      positionSeconds: 90,
      durationSeconds: 200,
      cause: "app",
    });
    await flush();
    output.calls.length = 0;
    await content.jumpToIndex(0);
    expect(output.callNames()).toEqual([]);

    await content.toggle();
    await content.jumpToIndex(0);
    expect(output.callNames()).toEqual(["pause", "play"]);

    output.emit({ type: "ended", key: "k0", positionSeconds: 200 });
    await flush();
    await content.jumpToIndex(0);
    expect(output.callNames()).toContain("start");
  });

  it("a command is left alone for a queue restored at launch and never played", async () => {
    const { session, output } = started(setup());
    await session.playEntries("music", items("a", "b"), { index: 0 });
    output.emit({
      type: "state",
      key: "k0",
      state: "paused",
      playWhenReady: false,
      positionSeconds: 12,
      durationSeconds: 200,
      cause: "app",
    });
    await flush();
    const relaunched = started(setup());
    expect(relaunched.session.getSnapshot().entries).toHaveLength(2);
    relaunched.content.handleServerCommand("Playstate", { Command: "Unpause" });
    relaunched.content.handleServerCommand("Playstate", { Command: "Stop" });
    await flush();
    expect(relaunched.output.callNames()).toEqual([]);
    expect(relaunched.session.getSnapshot().entries).toHaveLength(2);
  });

  it("applies the audio cache size from the settings, and each change of it", async () => {
    store.set(settingsAtom, { audioMaxCacheSizeMB: 300 });
    started(setup());
    expect(setMaxCacheSizeMB).toHaveBeenLastCalledWith(300);
    store.set(settingsAtom, { audioMaxCacheSizeMB: 200 });
    expect(setMaxCacheSizeMB).toHaveBeenLastCalledWith(200);
  });

  it("applies the cache size the admin locks, then the phone's once unlocked", async () => {
    store.set(settingsAtom, { audioMaxCacheSizeMB: 300 });
    started(setup());
    store.set(pluginSettingsAtom, {
      audioMaxCacheSizeMB: { value: 1000, locked: true },
    });
    store.set(settingsAtom, { audioMaxCacheSizeMB: 200 });
    store.set(pluginSettingsAtom, undefined);
    expect(jest.mocked(setMaxCacheSizeMB).mock.calls).toEqual([
      [300],
      [1000],
      [200],
    ]);
  });

  // The default, applied before the phone's own size is read, would empty a larger cache.
  it.each([
    ["the phone's size", undefined, 2000],
    [
      "the locked size",
      { audioMaxCacheSizeMB: { value: 1000, locked: true } },
      1000,
    ],
  ])(
    "leaves the cache size alone until the settings load, then applies %s",
    (_name, locks, size) => {
      store.set(settingsAtom, null);
      started(setup());
      store.set(pluginSettingsAtom, locks);
      expect(setMaxCacheSizeMB).not.toHaveBeenCalled();
      store.set(settingsAtom, { audioMaxCacheSizeMB: 2000 });
      expect(jest.mocked(setMaxCacheSizeMB).mock.calls).toEqual([[size]]);
    },
  );

  describe("the sleep timer", () => {
    it.each([
      [{ mode: "chapter" } as const, "endOfTrack"],
      [
        { mode: "duration", remainingMs: 900_000, totalMs: 900_000 } as const,
        "duration",
      ],
      [{ mode: "off" } as const, "off"],
    ])("%o sets the music's timer to %s", async (timer, mode) => {
      const { content, session, output } = started(setup());
      await content.start(items("a", "b"), { index: 0 });
      await flush();
      await content.setSleepTimer(timer);
      expect(session.getSnapshot().sleepTimer.mode).toBe(mode);
      if (mode === "duration") {
        expect(output.argsOf("setSleepTimer").at(-1)).toEqual({
          durationMs: 900_000,
          fadeMs: AUDIOBOOK_SLEEP_FADE_MS,
        });
        expect(content.sleepTimerOf(session.getSnapshot())).toMatchObject({
          mode: "duration",
          totalMs: 900_000,
        });
      }
    });
  });
});
