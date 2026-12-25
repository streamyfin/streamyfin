import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type {
  AudioEngineTrack,
  AudioLoadOptions,
  AudioNowPlaying,
} from "@/modules/mpv-player/src/audio/Audio.types";
import {
  type AudioDoubleState,
  createAudioDoubleState,
  emitAudioEvent,
} from "@/test-utils/audioEngine";
import { fakeAudioOutput } from "@/test-utils/fakeAudioOutput";
import { clearMmkv } from "@/test-utils/mmkv";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { settingsAtom } from "@/utils/atoms/settings";
import { resolveTrackSource } from "@/utils/audio/trackSource";
import type { Audiobook } from "@/utils/audiobooks/books";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";
import { generateAudioProfile } from "@/utils/profiles/audio";
import { store } from "@/utils/store";
import { createAudioSession } from "./AudioSession";
import { createBookContent } from "./bookContent";
import type { SessionEntry } from "./output";
import { createPhoneOutput } from "./phoneOutput";

let mockAudio: AudioDoubleState;
jest.mock("@/modules/mpv-player/src/audio/AudioModule", () => ({
  __esModule: true,
  // The app's own session listens as it is imported, before a test sets the state.
  AudioNative: require("@/test-utils/audioEngine").audioDoubleModule(
    () =>
      mockAudio ?? require("@/test-utils/audioEngine").createAudioDoubleState(),
  ),
}));
jest.mock("@/providers/AudioStorage", () => ({
  getLocalPath: jest.fn(() => null),
  isDownloading: jest.fn(() => false),
  downloadTrack: jest.fn(() => Promise.resolve()),
}));
jest.mock("@/utils/jellyfin/audio/getAudioStreamUrl", () => ({
  getAudioStreamUrl: jest.fn(),
}));

const api = { basePath: "https://a.example" } as Api;
const TICKS = 10_000_000;

// Three files of 1000 s with no image of their own, two chapters each, none named as its file.
const file = (id: string, first: string, second: string): BaseItemDto => ({
  Id: id,
  Name: `${id}.mp3`,
  RunTimeTicks: 1000 * TICKS,
  Chapters: [
    { Name: first, StartPositionTicks: 0 },
    { Name: second, StartPositionTicks: 500 * TICKS },
  ],
});
const book: Audiobook = {
  id: "f1",
  title: "The book",
  authors: ["An author"],
  narrators: [],
  imageItemId: "folder",
  folderId: "folder",
  parts: [
    file("f1", "One", "Two"),
    file("f2", "Three", "Four"),
    file("f3", "Five", "Six"),
  ],
};

const flush = async () => {
  for (let tick = 0; tick < 60; tick++) await Promise.resolve();
};

/**
 * What the lock screen shows after the calls the engine got, by its own rule
 * (AudioEngine.swift, AudioEngine.kt): what the app set belongs to the track
 * loaded at that moment, and goes with it.
 */
const createEngine = () => {
  let read = 0;
  let trackId: string | null = null;
  let startSeconds = 0;
  let tracks: Record<string, AudioEngineTrack> = {};
  let set: { trackId: string | null; info: AudioNowPlaying } | null = null;
  const catchUp = () => {
    for (const { name, args } of mockAudio.calls.slice(read)) {
      if (name === "load") {
        const track = args[0] as AudioEngineTrack;
        tracks = { [track.id]: track };
        trackId = track.id;
        ({ startSeconds } = args[1] as AudioLoadOptions);
        if (set?.trackId !== trackId) set = null;
      } else if (name === "setNext" && args[0]) {
        const track = args[0] as AudioEngineTrack;
        tracks[track.id] = track;
      } else if (name === "setNowPlaying") {
        set = { trackId, info: args[0] as AudioNowPlaying };
      }
    }
    read = mockAudio.calls.length;
  };
  const loadedFile = () => {
    catchUp();
    return trackId === null ? undefined : tracks[trackId];
  };
  return {
    loadedFile,
    lockScreen: () => {
      const track = loadedFile();
      const shown = set?.trackId === trackId ? set?.info : track;
      return {
        file: track?.url.match(/f\d/)?.[0],
        title: shown?.title,
        cover: shown?.artworkUrl?.match(/Items\/(\w+)\/Images/)?.[1],
      };
    },
    /** The file loaded plays, from where it was asked to start. */
    plays: () => {
      const id = loadedFile()?.id ?? null;
      emitAudioEvent(mockAudio, "onAudioState", {
        trackId: id,
        state: "playing",
        playWhenReady: true,
        positionSeconds: startSeconds,
        durationSeconds: 1000,
        cause: "app",
      });
    },
    /** The file plays out, and the one armed after it goes on. */
    advances: () => {
      const from = loadedFile()?.id ?? "";
      const to = Object.keys(tracks).find((id) => id !== from) ?? "";
      trackId = to;
      startSeconds = 0;
      if (set?.trackId !== to) set = null;
      emitAudioEvent(mockAudio, "onAudioAdvanced", {
        fromTrackId: from,
        fromPositionSeconds: 1000,
        toTrackId: to,
      });
    },
    ends: () =>
      emitAudioEvent(mockAudio, "onAudioEnded", {
        trackId: loadedFile()?.id ?? "",
        positionSeconds: 1000,
      }),
    fails: () =>
      emitAudioEvent(mockAudio, "onAudioError", {
        trackId: loadedFile()?.id ?? null,
        message: "loading failed",
        positionSeconds: 0,
      }),
  };
};

let detach = () => {};
const setup = (
  opens: (entry: SessionEntry) => Promise<void> = async () => {},
) => {
  const engine = createEngine();
  let keys = 0;
  const phone = createPhoneOutput({
    resolve: async (entry) => {
      await opens(entry);
      return resolveTrackSource(entry, {
        api,
        userId: "user-a",
        profile: generateAudioProfile(),
        localPath: () => null,
        volumeFor: () => 1,
      });
    },
  });
  const session = createAudioSession({
    output: phone,
    send: async () => {},
    nextKey: () => `k${keys++}`,
  });
  session.configure({ api, userId: "user-a" });
  const content = createBookContent({
    session,
    readBook: async () => null,
    account: () => "account-a",
    now: () => Date.parse("2026-12-09T10:00:00Z"),
  });
  detach = content.attach();
  /** The book plays from a place in it. */
  const playFrom = async (position: number) => {
    await content.resumeBook(book, { position });
    await flush();
    engine.plays();
    await flush();
  };
  return { engine, session, content, phone, playFrom };
};

beforeEach(() => {
  mockAudio = createAudioDoubleState();
  clearMmkv();
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-a" });
  store.set(settingsAtom, {});
  jest.mocked(getAudioStreamUrl).mockImplementation(
    async (_api, _userId, itemId) =>
      ({
        url: `https://a.example/${itemId}`,
        sessionId: null,
        mediaSource: null,
        isTranscoding: false,
      }) as unknown as Awaited<ReturnType<typeof getAudioStreamUrl>>,
  );
});
afterEach(() => detach());

// The title goes out with the place, before the file it is about is loaded:
// the engine took it for the file before, and dropped it with that one.
describe("the lock screen of a book of several files, in another file", () => {
  type Context = ReturnType<typeof setup>;
  it.each<[string, number, (context: Context) => unknown, string, string]>([
    [
      "next chapter",
      600,
      ({ content }) => content.nextChapter(),
      "f2",
      "Three",
    ],
    [
      "previous chapter",
      1001,
      ({ content }) => content.previousChapter(),
      "f1",
      "Two",
    ],
    [
      "a chapter far down the list",
      100,
      ({ content }) => content.jumpToChapter(5),
      "f3",
      "Six",
    ],
    [
      "a place picked in the book",
      100,
      ({ content }) => content.seekBook(1700),
      "f2",
      "Four",
    ],
    [
      "next asked from the lock screen",
      600,
      () =>
        emitAudioEvent(mockAudio, "onAudioRemoteRequest", { request: "next" }),
      "f2",
      "Three",
    ],
    [
      "next twice in a row",
      600,
      ({ content }) => {
        void content.nextChapter();
        void content.seekBook(2000);
      },
      "f3",
      "Five",
    ],
    [
      "next, then back before it loaded",
      600,
      ({ content }) => {
        void content.nextChapter();
        void content.previousChapter();
      },
      "f1",
      "Two",
    ],
    [
      "the file played out",
      900,
      ({ engine }) => engine.advances(),
      "f2",
      "Three",
    ],
  ])(
    "%s: the chapter's title and the book's cover",
    async (_label, from, move, inFile, title) => {
      const context = setup();
      await context.playFrom(from);

      await move(context);
      await flush();
      context.engine.plays();
      await flush();

      expect(context.engine.lockScreen()).toEqual({
        file: inFile,
        title,
        cover: "folder",
      });
    },
  );

  it("the file played out before the next one was ready", async () => {
    let ready = () => {};
    let asked = 0;
    const { engine, playFrom } = setup((entry) =>
      entry.item.Id === "f3" && asked++ === 0
        ? new Promise((resolve) => {
            ready = resolve;
          })
        : Promise.resolve(),
    );
    await playFrom(900);
    engine.advances();
    await flush();
    engine.ends();
    ready();
    await flush();

    expect(engine.lockScreen()).toEqual({
      file: "f3",
      title: "Five",
      cover: "folder",
    });
  });

  it("the phone takes the book back from a TV, a chapter further", async () => {
    const { engine, session, phone, playFrom } = setup();
    await playFrom(400);
    const tv = fakeAudioOutput({ id: "cast", reportsItself: true });
    await session.setOutput(tv);
    tv.emit({
      type: "progress",
      key: "k0",
      positionSeconds: 600,
      durationSeconds: 1000,
    });

    await session.setOutput(phone);
    await flush();

    expect(engine.lockScreen()).toEqual({
      file: "f1",
      title: "Two",
      cover: "folder",
    });
  });

  it("a chapter reached while the file loads is the one shown", async () => {
    const { engine, content, playFrom } = setup();
    await playFrom(600);

    void content.seekBook(1100);
    void content.seekBook(1700);
    await flush();

    expect(engine.lockScreen()).toEqual({
      file: "f2",
      title: "Four",
      cover: "folder",
    });
  });

  it("the file loads with them, never bare: the cover does not blink", async () => {
    const { engine, content, playFrom } = setup();
    await playFrom(600);

    await content.nextChapter();
    await flush();

    expect(engine.loadedFile()).toMatchObject({
      title: "Three",
      album: "The book",
      artist: "An author",
      artworkUrl: expect.stringContaining("/Items/folder/Images/Primary"),
    });
  });
});
