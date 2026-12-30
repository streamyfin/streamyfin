import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { AppState, Platform } from "react-native";
import {
  AUDIO_ENGINE_BUSY,
  MUSIC_SHUFFLE_STORAGE_KEY,
} from "@/constants/Audio";
import { MUSIC_PLAY_QUEUE_MAX_ITEMS } from "@/constants/Music";
import { isNativePlayerPresented } from "@/modules/mpv-player/src/NativePlayerPresentation";
import { fakeAudioOutput } from "@/test-utils/fakeAudioOutput";
import { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { settingsAtom } from "@/utils/atoms/settings";
import { choosePlay, isLatestPlayChoice } from "@/utils/cast/playTarget";
import { storage } from "@/utils/mmkv";
import { store } from "@/utils/store";
import { enterVideoSession } from "@/utils/videoSession";
import { createAudioSession, isPlayingOf } from "./AudioSession";
import { createMusicContent } from "./musicContent";
import { createRemotePlay, receiveRemotePlay } from "./remotePlay";

jest.mock("@/providers/AudioStorage", () => ({
  getLocalPath: () => null,
  isDownloading: () => false,
  downloadTrack: async () => {},
  setMaxCacheSizeMB: () => {},
}));
jest.mock("@/constants/Audio", () => ({
  ...jest.requireActual("@/constants/Audio"),
  REMOTE_PLAY_ITEM_TIMEOUT_MS: 60,
  REMOTE_PLAY_QUEUE_TIMEOUT_MS: 60,
}));
jest.mock("@/utils/jellyfin/audio/getAudioStreamUrl", () => ({
  getAudioStreamUrl: async () => null,
}));
let mockLeaveVideo: (() => void) | undefined;
jest.mock("@/modules/mpv-player/src/NativePlayerPresentation", () => ({
  isNativePlayerPresented: jest.fn(() => mockLeaveVideo !== undefined),
  // The provider leaves the video session as the player closes.
  dismissNativePlayer: jest.fn(async () => {
    mockLeaveVideo?.();
    mockLeaveVideo = undefined;
  }),
}));

/** A server whose library holds `types`, by id; what it does not hold is left out of its answer. */
const serverWith = (types: Record<string, string>) => {
  const api = makeApi();
  const asked: string[][] = [];
  const held: (() => void)[] = [];
  const server = {
    api,
    asked,
    holding: false,
    failing: new Set<string>(),
    stalling: new Set<string>(),
  };
  api.mock.onGet().reply(async (config) => {
    const url = new URL(config.url ?? "", "https://jellyfin.example.com");
    const single = url.pathname.split("/Items/")[1];
    const ids = single ? [single] : url.searchParams.getAll("ids");
    asked.push(ids);
    if (server.holding)
      await new Promise<void>((resolve) => held.push(resolve));
    if (ids.some((id) => server.stalling.has(id)))
      // No answer: only the request's own signal ends it.
      await new Promise((_resolve, reject) =>
        config.signal?.addEventListener?.("abort", () => reject(new Error())),
      );
    if (ids.some((id) => server.failing.has(id))) return [500, {}];
    // Not in the order asked: the server sorts as it likes.
    const Items: BaseItemDto[] = ids
      .filter((id) => types[id])
      .reverse()
      .map((id) => ({ Id: id, Type: types[id] as BaseItemDto["Type"] }));
    if (single) return Items[0] ? [200, Items[0]] : [404, {}];
    return [200, { Items }];
  });
  return Object.assign(server, {
    release: () => {
      server.holding = false;
      for (const answer of held.splice(0)) answer();
    },
  });
};

const SONGS = Object.fromEntries(
  ["a", "b", "c", "d", "e", "x", "y"].map((id) => [id, "Audio"]),
);

const setup = (types: Record<string, string> = SONGS) => {
  const server = serverWith(types);
  store.set(apiAtom, server.api);
  const output = fakeAudioOutput();
  const session = createAudioSession({ output, send: async () => {} });
  session.configure({ api: server.api, userId: "user-a" });
  const content = createMusicContent({ session });
  const receive = createRemotePlay({ session, content });
  const handlers = new Map<string, Set<(data: unknown) => void>>();
  const subscribe = (type: string, handler: (data: unknown) => void) => {
    const listening = handlers.get(type) ?? new Set();
    handlers.set(type, listening.add(handler));
    return () => void listening.delete(handler);
  };
  const onSongs = jest.fn();
  return {
    onSongs,
    server,
    output,
    session,
    content,
    receive: (command: unknown) => receive(command, { subscribe, onSongs }),
    /** A message on the socket, and how many still listen to its type. */
    say: (type: string, data: unknown) => {
      for (const handler of [...(handlers.get(type) ?? [])]) handler(data);
    },
    listening: () =>
      [...handlers.values()].reduce((sum, { size }) => sum + size, 0),
    queue: () => session.getSnapshot().entries.map(({ item }) => item.Id),
    playing: () => {
      const { entries, index, live } = session.getSnapshot();
      return live ? entries[index]?.item.Id : null;
    },
    starts: () => output.argsOf("start").length,
  };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  clearMmkv();
  AppState.currentState = "active";
  store.set(userAtom, { Id: "user-a" });
  store.set(settingsAtom, {});
});
afterEach(() => {
  mockLeaveVideo?.();
  mockLeaveVideo = undefined;
});

describe("PlayNow with songs", () => {
  test("the whole list is the queue, from StartIndex and StartPositionTicks", async () => {
    const phone = setup();
    const before = choosePlay();

    const film = await phone.receive({
      ItemIds: ["a", "b", "c"],
      PlayCommand: "PlayNow",
      StartIndex: 1,
      StartPositionTicks: 300_000_000,
    });

    expect(film).toBeNull();
    expect(phone.queue()).toEqual(["a", "b", "c"]);
    expect(phone.playing()).toBe("b");
    expect(phone.output.argsOf("start")).toEqual([
      expect.objectContaining({ startSeconds: 30, play: true }),
    ]);
    expect(isLatestPlayChoice(before)).toBe(false);
  });

  test("a list sent with no PlayCommand plays now", async () => {
    const phone = setup();
    await phone.receive({ ItemIds: ["a", "b"] });
    expect(phone.queue()).toEqual(["a", "b"]);
  });

  test("a long list is read in batches and keeps its order", async () => {
    const ids = Array.from({ length: 250 }, (_, index) => `song-${index}`);
    const phone = setup(Object.fromEntries(ids.map((id) => [id, "Audio"])));

    await phone.receive({ ItemIds: ids, StartIndex: 249 });

    expect(phone.queue()).toEqual(ids);
    expect(phone.playing()).toBe("song-249");
    expect(
      Math.max(...phone.server.asked.map(({ length }) => length)),
    ).toBeLessThanOrEqual(100);
  });

  test("what is unknown or no music is skipped, the start stays the song asked", async () => {
    const phone = setup({ ...SONGS, film: "Movie", book: "AudioBook" });
    await phone.receive({
      ItemIds: ["film", "gone", "a", "book", "b"],
      StartIndex: 4,
    });
    expect(phone.queue()).toEqual(["a", "b"]);
    expect(phone.playing()).toBe("b");
  });

  test("a song listed twice starts at the copy asked", async () => {
    const phone = setup();
    await phone.receive({ ItemIds: ["a", "b", "a"], StartIndex: 2 });
    expect(phone.queue()).toEqual(["a", "b", "a"]);
    expect(phone.session.getSnapshot().index).toBe(2);
  });

  test("a batch the server fails is skipped, the rest plays", async () => {
    const ids = Array.from({ length: 150 }, (_, index) => `song-${index}`);
    const phone = setup(Object.fromEntries(ids.map((id) => [id, "Audio"])));
    phone.server.failing.add("song-120");
    await phone.receive({ ItemIds: ids });
    expect(phone.queue()).toEqual(ids.slice(0, 100));
  });

  test("a list too long keeps the part around the song asked", async () => {
    const ids = Array.from({ length: 1200 }, (_, index) => `song-${index}`);
    const phone = setup(Object.fromEntries(ids.map((id) => [id, "Audio"])));
    await phone.receive({ ItemIds: ids, StartIndex: 600 });
    expect(phone.queue()).toHaveLength(MUSIC_PLAY_QUEUE_MAX_ITEMS);
    expect(phone.playing()).toBe("song-600");
    expect(phone.server.asked.length).toBeLessThanOrEqual(6);
  });

  test("a batch with no answer does not hold the songs already read", async () => {
    const ids = Array.from({ length: 150 }, (_, index) => `song-${index}`);
    const phone = setup(Object.fromEntries(ids.map((id) => [id, "Audio"])));
    phone.server.stalling.add("song-120");
    await phone.receive({ ItemIds: ids });
    expect(phone.queue()).toEqual(ids.slice(0, 100));
  });

  test("a song or a book tapped here meanwhile wins", async () => {
    const phone = setup();
    phone.server.holding = true;
    const received = phone.receive({ ItemIds: ["a", "b"] });
    await settle();
    await phone.content.start([{ Id: "x", Type: "Audio" }], { index: 0 });
    phone.server.release();
    expect(await received).toBeNull();
    expect(phone.queue()).toEqual(["x"]);
  });

  test("a film on its way gives way to the songs, not to an add", async () => {
    const phone = setup();
    await phone.receive({ ItemIds: ["a"] });
    expect(phone.onSongs).toHaveBeenCalledTimes(1);
    await phone.receive({ ItemIds: ["x"], PlayCommand: "PlayLast" });
    expect(phone.onSongs).toHaveBeenCalledTimes(1);
  });

  // Android: the film's mpv is given back a moment after its player closed.
  test("songs the engine refuses while the film lets go of it start then", async () => {
    const phone = setup();
    mockLeaveVideo = enterVideoSession();
    const start = phone.output.start;
    let refusals = 2;
    phone.output.start = async (request) => {
      await start(request);
      if (refusals-- > 0)
        phone.output.emit({
          type: "error",
          key: request.current.key,
          slot: "current",
          message: AUDIO_ENGINE_BUSY,
        });
      else
        phone.output.emit({
          type: "state",
          key: request.current.key,
          state: "playing",
          playWhenReady: true,
          positionSeconds: 0,
          durationSeconds: 200,
          cause: "app",
        } as Parameters<typeof phone.output.emit>[0]);
    };
    await phone.receive({ ItemIds: ["a", "b"] });
    expect(phone.playing()).toBe("a");
    expect(phone.starts()).toBe(3);
  });

  test("a later play wins over a list still being read", async () => {
    const phone = setup();
    phone.server.holding = true;
    const received = phone.receive({ ItemIds: ["a", "b"] });
    await settle();
    choosePlay();
    phone.server.release();
    expect(await received).toBeNull();
    expect(phone.starts()).toBe(0);
  });

  test("the order sent is kept with shuffle saved on, which stays saved", async () => {
    const phone = setup();
    phone.content.setShuffled(true);
    const ids = ["a", "b", "c", "d", "e", "x", "y"];
    await phone.receive({ ItemIds: ids });
    expect(phone.queue()).toEqual(ids);
    expect(phone.session.getSnapshot().shuffled).toBe(false);
    expect(storage.getBoolean(MUSIC_SHUFFLE_STORAGE_KEY)).toBe(true);
  });

  test("nothing starts once the app went to the background meanwhile", async () => {
    const phone = setup();
    phone.server.holding = true;
    const received = phone.receive({ ItemIds: ["a", "b"] });
    await settle();
    AppState.currentState = "background";
    phone.server.release();
    expect(await received).toBeNull();
    expect(phone.starts()).toBe(0);
  });

  test("nothing starts for another account signed in meanwhile", async () => {
    const phone = setup();
    phone.server.holding = true;
    const received = phone.receive({ ItemIds: ["a", "b"] });
    await settle();
    store.set(userAtom, { Id: "user-b" });
    phone.server.release();
    expect(await received).toBeNull();
    expect(phone.starts()).toBe(0);
  });

  test("the native player closes before the songs start", async () => {
    const phone = setup();
    mockLeaveVideo = enterVideoSession();
    await phone.receive({ ItemIds: ["a", "b"] });
    expect(mockLeaveVideo).toBeUndefined();
    expect(phone.playing()).toBe("a");
  });

  test("the JS player page takes the song as before", async () => {
    const phone = setup();
    mockLeaveVideo = enterVideoSession();
    jest.mocked(isNativePlayerPresented).mockReturnValueOnce(false);
    const request = await phone.receive({ ItemIds: ["a", "b"] });
    expect(request?.req.itemId).toBe("a");
    expect(phone.starts()).toBe(0);
  });
});

describe("songs added to the queue", () => {
  const playingB = async () => {
    const phone = setup();
    await phone.receive({ ItemIds: ["a", "b", "c"], StartIndex: 1 });
    return { phone, choice: choosePlay() };
  };

  test.each([
    ["PlayLast", ["a", "b", "c", "x", "y"]],
    ["PlayNext", ["a", "b", "x", "y", "c"]],
  ])("%s leaves the song that plays alone", async (PlayCommand, queue) => {
    const { phone, choice } = await playingB();

    expect(
      await phone.receive({ ItemIds: ["x", "y"], PlayCommand }),
    ).toBeNull();

    expect(phone.queue()).toEqual(queue);
    expect(phone.playing()).toBe("b");
    expect(phone.starts()).toBe(1);
    // Nothing else plays for it: a play on its way stays the latest.
    expect(isLatestPlayChoice(choice)).toBe(true);
  });

  test("a paused song stays paused", async () => {
    const { phone } = await playingB();
    await phone.session.pause();
    await phone.receive({ ItemIds: ["x"], PlayCommand: "PlayLast" });
    expect(phone.queue()).toEqual(["a", "b", "c", "x"]);
    expect(phone.session.getSnapshot().playWhenReady).toBe(false);
  });

  test.each(["PlayLast", "PlayNext"])(
    "%s starts the list when nothing plays",
    async (PlayCommand) => {
      const phone = setup();
      const before = choosePlay();
      await phone.receive({ ItemIds: ["x", "y"], PlayCommand });
      expect(phone.queue()).toEqual(["x", "y"]);
      expect(phone.playing()).toBe("x");
      expect(isLatestPlayChoice(before)).toBe(false);
    },
  );

  test("a queue at its end counts as nothing playing", async () => {
    const phone = setup();
    await phone.receive({ ItemIds: ["a"] });
    const [{ key }] = phone.session.getSnapshot().entries;
    phone.output.emit({ type: "ended", key, positionSeconds: 200 });
    await phone.receive({ ItemIds: ["x"], PlayCommand: "PlayLast" });
    expect(phone.queue()).toEqual(["a", "x"]);
    expect(phone.playing()).toBe("x");
    expect(isPlayingOf(phone.session.getSnapshot())).toBe(true);
  });

  test.each([
    ["PlayLast", ["a", "b", "x", "y"]],
    ["PlayNext", ["a", "x", "y", "b"]],
  ])(
    "%s keeps a queue left from the last launch, and starts the songs added",
    async (PlayCommand, queue) => {
      const phone = setup();
      phone.session.append([
        { Id: "a", Type: "Audio" },
        { Id: "b", Type: "Audio" },
      ]);
      expect(phone.playing()).toBeNull();
      await phone.receive({ ItemIds: ["x", "y"], PlayCommand });
      expect(phone.queue()).toEqual(queue);
      expect(phone.playing()).toBe("x");
    },
  );

  test("songs added after two lists sent together go behind the last one", async () => {
    const phone = setup();
    phone.server.holding = true;
    const sent = [
      phone.receive({ ItemIds: ["a", "b"] }),
      phone.receive({ ItemIds: ["c", "d"] }),
      phone.receive({ ItemIds: ["x"], PlayCommand: "PlayLast" }),
    ];
    await settle();
    phone.server.release();
    await Promise.all(sent);
    expect(phone.queue()).toEqual(["c", "d", "x"]);
    expect(phone.playing()).toBe("c");
    expect(phone.starts()).toBe(1);
  });

  test("a Stop stops the song, and the add still being read is dropped", async () => {
    const { phone } = await playingB();
    phone.server.holding = true;
    const added = phone.receive({ ItemIds: ["x"], PlayCommand: "PlayLast" });
    await settle();
    const stop = { Command: "Stop" };
    phone.content.handleServerCommand("Playstate", stop);
    phone.say("Playstate", stop);
    phone.server.release();
    await added;
    expect(phone.playing()).toBeNull();
    expect(phone.queue()).not.toContain("x");
    expect(phone.starts()).toBe(1);
  });

  test("songs added after a film wait for it to open, and do not play", async () => {
    const phone = setup({ ...SONGS, film: "Movie" });
    const film = phone.receive({ ItemIds: ["film"] });
    const added = phone.receive({ ItemIds: ["x"], PlayCommand: "PlayLast" });
    const video = await film;
    await settle();
    expect(phone.queue()).toEqual([]);
    mockLeaveVideo = enterVideoSession();
    video?.opened();
    await added;
    expect(phone.queue()).toEqual(["x"]);
    expect(phone.starts()).toBe(0);
  });

  test.each([
    ["a film", "film", []],
    ["a song", "x", ["x"]],
  ])(
    "%s added does not replace a play pressed here meanwhile",
    async (_name, id, queue) => {
      const phone = setup({ ...SONGS, film: "Movie" });
      phone.server.holding = true;
      const added = phone.receive({ ItemIds: [id], PlayCommand: "PlayLast" });
      await settle();
      const pressed = choosePlay();
      phone.server.release();
      expect(await added).toBeNull();
      expect(isLatestPlayChoice(pressed)).toBe(true);
      expect(phone.queue()).toEqual(queue);
      expect(phone.starts()).toBe(0);
    },
  );

  test("songs added right after a list go behind it", async () => {
    const phone = setup();
    phone.server.holding = true;
    const list = phone.receive({ ItemIds: ["a", "b"] });
    const added = phone.receive({ ItemIds: ["x"], PlayCommand: "PlayLast" });
    await settle();
    phone.server.release();
    await Promise.all([list, added]);
    expect(phone.queue()).toEqual(["a", "b", "x"]);
    expect(phone.playing()).toBe("a");
  });

  test("a film on screen plays on, the songs wait in the queue", async () => {
    const phone = setup();
    mockLeaveVideo = enterVideoSession();
    await phone.receive({ ItemIds: ["x"], PlayCommand: "PlayLast" });
    expect(mockLeaveVideo).toBeDefined();
    expect(phone.queue()).toEqual(["x"]);
    expect(phone.starts()).toBe(0);
  });
});

describe("songs added with a book on the session", () => {
  const withBook = async () => {
    const phone = setup();
    await phone.session.playEntries("book", [{ Id: "book" }], { index: 0 });
    return phone;
  };

  test("they take its place, as songs queued here do", async () => {
    const phone = await withBook();
    const before = choosePlay();
    await phone.receive({ ItemIds: ["x", "y"], PlayCommand: "PlayLast" });
    expect(phone.queue()).toEqual(["x", "y"]);
    expect(phone.playing()).toBe("x");
    expect(isLatestPlayChoice(before)).toBe(false);
  });

  test("they do not start under a film", async () => {
    const phone = await withBook();
    mockLeaveVideo = enterVideoSession();
    await phone.receive({ ItemIds: ["x"], PlayCommand: "PlayNext" });
    expect(phone.queue()).toEqual(["book"]);
    expect(phone.starts()).toBe(1);
  });
});

describe("where nothing is read first", () => {
  const isTV = Platform.isTV;
  afterEach(() => {
    Object.defineProperty(Platform, "isTV", { value: isTV, writable: true });
  });

  test.each([
    ["the TV, which has no music player", true, false],
    ["a SyncPlay group", false, true],
  ])("%s takes the first item as before", async (_name, tv, inGroup) => {
    const { server } = setup();
    Object.defineProperty(Platform, "isTV", { value: tv, writable: true });
    const before = choosePlay();
    const video = await receiveRemotePlay(
      { ItemIds: ["a", "b"], PlayCommand: "PlayLast" },
      { subscribe: () => () => {}, inGroup },
    );
    expect(video).toMatchObject({ req: { itemId: "a", offline: false } });
    expect(isLatestPlayChoice(before)).toBe(false);
    expect(server.asked).toEqual([]);
  });
});

describe("a command still being read", () => {
  test.each([
    ["songs", "PlayNow", "Playstate", { Command: "Stop" }],
    ["film", "PlayNow", "Playstate", { Command: "Stop" }],
    ["film", "PlayNow", "GeneralCommand", { Name: "Stop" }],
    ["songs", "PlayLast", "Playstate", { Command: "Stop" }],
  ])(
    "a Stop drops the %s of a %s (%s)",
    async (what, PlayCommand, type, data) => {
      const phone = setup({ ...SONGS, film: "Movie" });
      phone.server.holding = true;
      const received = phone.receive({
        ItemIds: what === "film" ? ["film"] : ["a", "b"],
        PlayCommand,
      });
      await settle();
      phone.say(type, data);
      phone.server.release();
      expect(await received).toBeNull();
      expect(phone.starts()).toBe(0);
      expect(phone.listening()).toBe(0);
    },
  );

  test("a Pause does not", async () => {
    const phone = setup({ film: "Movie" });
    phone.server.holding = true;
    const received = phone.receive({ ItemIds: ["film"] });
    await settle();
    phone.say("Playstate", { Command: "Pause" });
    phone.server.release();
    expect((await received)?.req.itemId).toBe("film");
    expect(phone.listening()).toBe(0);
  });

  test.each(["film", "a"])(
    "a newer PlayNow drops an add of %s sent before it",
    async (id) => {
      const phone = setup({ ...SONGS, film: "Movie" });
      phone.server.holding = true;
      const added = phone.receive({ ItemIds: [id], PlayCommand: "PlayLast" });
      const list = phone.receive({ ItemIds: ["x", "y"] });
      await settle();
      phone.server.release();
      expect(await added).toBeNull();
      await list;
      expect(phone.queue()).toEqual(["x", "y"]);
    },
  );

  test("two adds with nothing playing both land", async () => {
    const phone = setup();
    await Promise.all([
      phone.receive({ ItemIds: ["a"], PlayCommand: "PlayLast" }),
      phone.receive({ ItemIds: ["b"], PlayCommand: "PlayLast" }),
    ]);
    expect(phone.queue()).toEqual(["a", "b"]);
    expect(phone.starts()).toBe(1);
  });
});

describe("films, episodes and audiobooks", () => {
  test.each(["Movie", "Episode", "AudioBook"])(
    "a %s goes to the video player, whatever the PlayCommand",
    async (type) => {
      const phone = setup({ ...SONGS, item: type });
      for (const PlayCommand of ["PlayNow", "PlayNext", "PlayLast"]) {
        const before = choosePlay();
        const request = await phone.receive({
          ItemIds: ["item", "a"],
          PlayCommand,
          AudioStreamIndex: 2,
        });
        request?.opened();
        expect(request).toEqual({
          opened: expect.any(Function),
          req: { itemId: "item", audioIndex: 2, offline: false },
          // Read once: the native player plays from it.
          item: { Id: "item", Type: type },
        });
        expect(isLatestPlayChoice(before)).toBe(false);
      }
      expect(phone.starts()).toBe(0);
    },
  );

  test.each(["failing", "stalling"] as const)(
    "an item the server is %s to give plays as before",
    async (how) => {
      const phone = setup();
      phone.server[how].add("a");
      const request = await phone.receive({ ItemIds: ["a"] });
      expect(request?.req.itemId).toBe("a");
    },
  );

  test("the choice is made as the command arrives, not once it is read", async () => {
    const phone = setup({ film: "Movie" });
    const before = choosePlay();
    const received = phone.receive({ ItemIds: ["film"] });
    expect(isLatestPlayChoice(before)).toBe(false);
    await received;
  });

  test("a command that names nothing changes nothing", async () => {
    const phone = setup();
    const before = choosePlay();
    expect(await phone.receive({ ItemIds: [] })).toBeNull();
    expect(isLatestPlayChoice(before)).toBe(true);
    expect(phone.server.asked).toEqual([]);
  });
});
