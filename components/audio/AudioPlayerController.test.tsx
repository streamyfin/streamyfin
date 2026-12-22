import { act, render } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import { AUDIO_PLAYER_PLAYLIST_ADDED_SHOWN_MS } from "@/constants/AudioPlayer";
import type {
  AudioPlayerAction,
  AudioPlayerPresentConfig,
} from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import { NativePlayerNativeModule } from "@/modules/mpv-player/src/NativePlayerModule";
import { deleteTrack, isPermanentlyDownloaded } from "@/providers/AudioStorage";
import { audioSession } from "@/services/audio/AudioSession";
import { musicContent } from "@/services/audio/musicContent";
import {
  type CastDoubleState,
  castDoubleTarget,
  createCastDoubleState,
  emitRemoteTarget,
} from "@/test-utils/cast";
import { makeApi } from "@/test-utils/jellyfinApi";
import {
  createNativePlayerDoubleState,
  emitNativePlayerEvent,
  type NativePlayerDoubleState,
} from "@/test-utils/nativePlayer";
import { appRouter } from "@/test-utils/stubModules";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import { sleepTimerForMinutes } from "@/utils/audiobooks/sleepTimer";
import { downloadTrackPermanently } from "@/utils/music/trackDownloads";
import { AudioPlayerController } from "./AudioPlayerController";

let mockPlayer: NativePlayerDoubleState = createNativePlayerDoubleState();
jest.mock("@/modules/mpv-player/src/NativePlayerModule", () => ({
  __esModule: true,
  NativePlayerNativeModule:
    require("@/test-utils/nativePlayer").nativePlayerDoubleModule(
      () => mockPlayer,
    ),
}));
let mockCast: CastDoubleState = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));
type MockPositionListener = (seconds: number) => void;
// The session as the controller reads it: a snapshot the test sets, and its commands recorded.
jest.mock("@/services/audio/AudioSession", () => {
  const listeners = new Set<() => void>();
  const positionListeners = new Set<MockPositionListener>();
  let snapshot = {};
  return {
    isPlayingOf: jest.requireActual("@/services/audio/AudioSession")
      .isPlayingOf,
    setSnapshot: (next: object) => {
      snapshot = next;
      for (const listener of listeners) listener();
    },
    movePosition: (seconds: number) => {
      for (const listener of positionListeners) listener(seconds);
    },
    audioSession: {
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getPosition: () => 42,
      subscribePosition: (listener: MockPositionListener) => {
        positionListeners.add(listener);
        return () => positionListeners.delete(listener);
      },
      ...Object.fromEntries(
        [
          "pause",
          "seekTo",
          "setRate",
          "move",
          "removeAt",
          "insertNext",
          "append",
        ].map((name) => [name, jest.fn(async () => {})]),
      ),
    },
  };
});
jest.mock("@/services/audio/musicContent", () => ({
  musicContent: {
    ...Object.fromEntries(
      [
        "play",
        "next",
        "previous",
        "jumpToIndex",
        "setSleepTimer",
        "setRepeat",
        "setShuffled",
      ].map((name) => [name, jest.fn(async () => {})]),
    ),
    sleepTimerOf: () => ({ mode: "off" }),
    sleepGeneration: () => 0,
  },
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => require("@/test-utils/stubModules").appRouterModule,
);
// The phone's storage: what it says of a track, and what it tells of a download.
const mockStorageListeners = new Map<string, (event: object) => void>();
jest.mock("@/providers/AudioStorage", () => ({
  deleteTrack: jest.fn(async () => {}),
  isCached: jest.fn(() => false),
  isPermanentDownloading: jest.fn(() => false),
  isPermanentlyDownloaded: jest.fn(() => false),
  audioStorageEvents: {
    on: (type: string, listener: (event: object) => void) =>
      mockStorageListeners.set(type, listener),
    off: (type: string) => mockStorageListeners.delete(type),
  },
}));
jest.mock("@/utils/music/trackDownloads", () => ({
  ...jest.requireActual("@/utils/music/trackDownloads"),
  downloadTrackPermanently: jest.fn(async () => {}),
}));
const mockAdd = jest.fn(async (..._args: unknown[]) => {});
const mockCreate = jest.fn(
  async (..._args: unknown[]): Promise<string | undefined> => "p3",
);
jest.mock("@/hooks/usePlaylistMutations", () => ({
  ...jest.requireActual("@/hooks/usePlaylistMutations"),
  useAddToPlaylist: () => ({ mutateAsync: mockAdd }),
  useCreatePlaylist: () => ({ mutateAsync: mockCreate }),
}));
const mockPlaylists = [
  { Id: "p1", Name: "Calm", ChildCount: 12 },
  { Id: "p2", Name: "Road trip", ChildCount: 3 },
];
jest.mock("@/hooks/useMusicPlaylists", () => ({
  useMusicPlaylists: (enabled: boolean) => ({
    data: enabled ? mockPlaylists : undefined,
  }),
}));
const mockFavorite = { isFavorite: false, toggleFavorite: jest.fn() };
jest.mock("@/hooks/useFavorite", () => ({
  useFavorite: () => mockFavorite,
}));
const mockTint = { top: "#111111", bottom: "#222222", accent: "#333333" };
// Called once a render, so its calls count them too.
const mockUseTint = jest.fn((..._args: unknown[]) => mockTint);
jest.mock("@/hooks/useMiniPlayerTint", () => ({
  useMiniPlayerTint: (...args: unknown[]) => mockUseTint(...args),
}));

const session = jest.requireMock("@/services/audio/AudioSession") as {
  setSnapshot: (snapshot: object) => void;
  movePosition: (seconds: number) => void;
};
const commands = {
  ...(musicContent as unknown as Record<string, jest.Mock>),
  ...(audioSession as unknown as Record<string, jest.Mock>),
  toggleFavorite: mockFavorite.toggleFavorite,
};
const called = () =>
  Object.entries(commands).flatMap(([name, command]) =>
    (command.mock?.calls ?? []).map((args) => [name, ...args]),
  );

const entries = [0, 1, 2].map((index) => ({
  key: `key-${index}`,
  item: {
    Id: `item-${index}`,
    Name: `Track ${index}`,
    AlbumId: "album-1",
    AlbumPrimaryImageTag: "tag-1",
    ArtistItems: [{ Id: "artist-1" }],
  },
}));
const features = { rate: null, queueEdit: true, sleepTimer: true };
const playing = {
  kind: "music",
  entries,
  originalEntries: entries,
  index: 1,
  repeat: "one",
  shuffled: false,
  state: "playing",
  playWhenReady: true,
  loadingKey: null,
  durationSeconds: 215,
  rate: 1,
  sleepTimer: { mode: "off", remainingMs: null },
  output: "phone",
  live: true,
  features,
  media: { "key-1": { mediaSource: { Size: 1024 } } },
};
const readOnly = { ...playing, features: { ...features, queueEdit: false } };
const empty = { ...playing, kind: null, entries: [], index: 0 };

let store: ReturnType<typeof createStore>;
const isOpen = () => store.get(audioPlayerOpenAtom);
const setOpen = (open: boolean) =>
  act(async () => store.set(audioPlayerOpenAtom, open));
const setSession = (snapshot: object) =>
  act(async () => session.setSnapshot(snapshot));
const tree = () => (
  <Provider store={store}>
    <AudioPlayerController />
  </Provider>
);
const mount = async (snapshot: object = playing) => {
  session.setSnapshot(snapshot);
  return render(tree());
};
const openOn = async (snapshot: object = playing) => {
  const view = await mount(snapshot);
  await setOpen(true);
  return view;
};
const press = (action: AudioPlayerAction) =>
  act(async () =>
    emitNativePlayerEvent(mockPlayer, "onAudioPlayerAction", {
      ...action,
      audio: true,
    }),
  );
const dismissed = (audio: boolean) =>
  act(async () =>
    emitNativePlayerEvent(mockPlayer, "onDismiss", {
      positionSec: 0,
      durationSec: 0,
      reason: "closeButton",
      ...(audio ? { audio } : {}),
    }),
  );
const presented = () => mockPlayer.audioPresented as AudioPlayerPresentConfig[];
const updates = () => mockPlayer.audioUpdates as AudioPlayerPresentConfig[];
const lastUpdate = () => updates()[updates().length - 1];

beforeEach(() => {
  jest.clearAllMocks();
  mockPlayer = createNativePlayerDoubleState();
  mockCast = createCastDoubleState();
  mockFavorite.isFavorite = false;
  store = createStore();
  store.set(apiAtom, makeApi());
  store.set(userAtom, { Id: "user-1" });
});

describe("the screen goes up and down with its atom", () => {
  test("nothing is up until it is asked for", async () => {
    await mount();
    expect(presented()).toEqual([]);

    await setOpen(true);
    expect(presented().map(({ metadata }) => metadata.title)).toEqual([
      "Track 1",
    ]);
    expect(updates()).toEqual([]);
  });

  test("the atom back to false takes it down", async () => {
    await openOn();
    await setOpen(false);

    expect(mockPlayer.audioDismissals).toBe(1);
  });

  test("closed by hand, it is not wanted any more and nothing dismisses it again", async () => {
    await openOn();
    await dismissed(true);

    expect(isOpen()).toBe(false);
    expect(mockPlayer.audioDismissals).toBe(0);
  });

  test("another player closing leaves it", async () => {
    await openOn();
    await dismissed(false);

    expect(isOpen()).toBe(true);
  });

  test("the session emptied closes it", async () => {
    await openOn();
    await setSession(empty);

    expect(mockPlayer.audioDismissals).toBe(1);
    expect(isOpen()).toBe(false);
  });

  test("a refusal gives up", async () => {
    mockPlayer.audioRefusal = new Error("Already presented");
    await openOn();
    await setSession({ ...playing, index: 2 });

    expect(isOpen()).toBe(false);
    expect(updates()).toEqual([]);
    expect(mockPlayer.audioDismissals).toBe(0);
  });

  test("an update nobody shows gives up", async () => {
    await openOn();
    mockPlayer.audioUpdateAnswer = false;
    await setSession({ ...playing, index: 2 });

    expect(isOpen()).toBe(false);
  });

  // Left true, the screen would come up by itself at the next track played.
  test.each([
    ["an empty session", empty],
    ["a book", { ...playing, kind: "book" }],
  ])("asked over %s, it does not wait for a track", async (_, snapshot) => {
    await openOn(snapshot);
    expect(isOpen()).toBe(false);

    await setSession(playing);
    expect(presented()).toEqual([]);
  });

  test("a change made while it goes up reaches it once it is up", async () => {
    let up = () => {};
    jest
      .mocked(NativePlayerNativeModule!.presentAudioPlayer)
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            up = resolve;
          }),
      );
    await openOn();
    await setSession({ ...playing, index: 2 });
    expect(updates()).toEqual([]);

    await act(async () => up());
    expect(updates().map(({ metadata }) => metadata.title)).toEqual([
      "Track 2",
    ]);
  });

  test("asked again while it goes down, it comes back once it is gone", async () => {
    let down = () => {};
    jest
      .mocked(NativePlayerNativeModule!.dismissAudioPlayer)
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            down = resolve;
          }),
      );
    await openOn();
    await setOpen(false);
    await setOpen(true);
    // Native says it closes before the screen is gone.
    await dismissed(true);
    expect(presented()).toHaveLength(1);

    await act(async () => down());
    expect(presented()).toHaveLength(2);
    expect(isOpen()).toBe(true);
  });

  test("unmounted, it goes and is not wanted any more", async () => {
    const view = await openOn();
    await view.unmount();

    expect(mockPlayer.audioDismissals).toBe(1);
    expect(isOpen()).toBe(false);
  });
});

describe("what it shows follows the session", () => {
  test("a change of the session, its buttons included", async () => {
    await openOn();
    await setSession(readOnly);

    expect(updates()).toHaveLength(1);
    expect(lastUpdate().capabilities.queueEdit).toBe(false);
  });

  test("the position goes alone, with no render", async () => {
    await openOn();
    const renders = mockUseTint.mock.calls.length;
    await act(async () => {
      for (const seconds of [1, 2, 3]) session.movePosition(seconds);
    });

    expect(mockPlayer.audioPositions).toEqual([
      [1, 215],
      [2, 215],
      [3, 215],
    ]);
    expect(updates()).toEqual([]);
    expect(mockUseTint).toHaveBeenCalledTimes(renders);
  });

  test("the tint of the artwork it shows", async () => {
    await openOn();
    const { metadata, tint } = presented()[0];

    expect(metadata.artworkUri).toContain("album-1");
    expect(mockUseTint).toHaveBeenLastCalledWith(
      metadata.artworkUri,
      metadata.artworkHeaders,
      null,
    );
    expect(tint).toEqual(mockTint);
  });

  // The bar reads a small image; this one is asked of the server for the screen alone.
  test("no artwork is read while it is closed", async () => {
    await mount();

    expect(mockUseTint).toHaveBeenLastCalledWith(null, undefined, null);
  });

  test("the favorite", async () => {
    const view = await openOn();
    mockFavorite.isFavorite = true;
    await view.rerender(tree());

    expect(lastUpdate().favorite).toBe(true);
  });

  test("the TV it plays on, coming back", async () => {
    mockCast.remoteTarget = castDoubleTarget("connected");
    await openOn({ ...playing, output: "cast" });
    expect(presented()[0]).toMatchObject({
      outputName: castDoubleTarget("connected").target?.name,
      reconnecting: false,
    });

    await act(async () =>
      emitRemoteTarget(mockCast, {
        ...castDoubleTarget("connected"),
        reconnecting: true,
      }),
    );
    expect(lastUpdate().reconnecting).toBe(true);
  });

  test("the technical info, while its panel is open", async () => {
    await openOn();
    await act(async () =>
      emitNativePlayerEvent(mockPlayer, "onTechnicalInfoRequested", {
        audio: true,
      }),
    );
    expect(lastUpdate().technicalLines).not.toHaveLength(0);

    await act(async () =>
      emitNativePlayerEvent(mockPlayer, "onTechnicalInfoClosed", {
        audio: true,
      }),
    );
    expect(lastUpdate()).not.toHaveProperty("technicalLines");
  });

  test("the queue, from its opening to its closing", async () => {
    await openOn();
    await press({ type: "listOpen", list: "queue" });
    expect(lastUpdate().list?.currentId).toBe("key-1");

    await setSession({ ...playing, index: 2 });
    expect(lastUpdate().list?.currentId).toBe("key-2");

    await press({ type: "listClose", list: "queue" });
    expect(lastUpdate().list).toBeNull();
  });

  test("a list left open is closed the next time", async () => {
    await openOn();
    await press({ type: "listOpen", list: "queue" });
    await dismissed(true);
    await setOpen(true);

    expect(presented()[1].list).toBeNull();
  });
});

describe("each press is one command", () => {
  test.each<[AudioPlayerAction, unknown[]]>([
    [{ type: "play" }, ["play"]],
    [{ type: "pause" }, ["pause"]],
    [{ type: "next" }, ["next"]],
    [{ type: "previous" }, ["previous"]],
    [{ type: "seek", positionSec: 90 }, ["seekTo", 90]],
    [{ type: "shuffle" }, ["setShuffled", true]],
    [{ type: "repeat" }, ["setRepeat", "off"]],
    [{ type: "favorite" }, ["toggleFavorite"]],
    [
      { type: "menu", id: "sleep.30" },
      ["setSleepTimer", sleepTimerForMinutes(30)],
    ],
    [{ type: "listPlay", list: "queue", id: "key-2" }, ["jumpToIndex", 2]],
    [{ type: "listMove", list: "queue", from: 2, to: 0 }, ["move", 2, 0]],
    [{ type: "listRemove", list: "queue", id: "key-2" }, ["removeAt", 2]],
  ])("%j", async (action, command) => {
    await openOn();
    await press(action);

    expect(called()).toEqual([command]);
  });

  test("a row of the queue plays on a TV that edits nothing", async () => {
    await openOn(readOnly);
    await press({ type: "listPlay", list: "queue", id: "key-2" });

    expect(called()).toEqual([["jumpToIndex", 2]]);
  });

  test.each<[string, AudioPlayerAction, object]>([
    ["a bookmark", { type: "bookmark" }, playing],
    ["a book's jump", { type: "skip", direction: "back" }, playing],
    ["a speed", { type: "rate", rate: 1.25 }, playing],
    ["a line of the speed menu", { type: "menu", id: "speed.1.25" }, playing],
    ["a line of no menu", { type: "menu", id: "sleep.title" }, playing],
    ["a name", { type: "listSubmit", list: "queue", text: "Mix" }, playing],
    [
      "a row that is gone",
      { type: "listPlay", list: "queue", id: "gone" },
      playing,
    ],
    [
      "removing a row that is gone",
      { type: "listRemove", list: "queue", id: "gone" },
      playing,
    ],
    [
      "a row of another list",
      { type: "listPlay", list: "other", id: "key-2" },
      playing,
    ],
    ["shuffle on a TV that edits nothing", { type: "shuffle" }, readOnly],
    [
      "a move there",
      { type: "listMove", list: "queue", from: 2, to: 1 },
      readOnly,
    ],
    [
      "a removal there",
      { type: "listRemove", list: "queue", id: "key-2" },
      readOnly,
    ],
  ])("%s asks nothing of the session", async (_, action, snapshot) => {
    await openOn(snapshot);
    await press(action);

    expect(called()).toEqual([]);
  });
});

const menuIds = () => (lastUpdate().menu ?? []).map(({ id }) => id);
const choose = (id: string) => press({ type: "menu", id });

describe("the options of the track playing", () => {
  const { item } = entries[1];

  test.each<[string, object, unknown[]]>([
    ["track.playNext", playing, ["insertNext", [item]]],
    // The TV adds at the end whatever it is sent: so does the queue shown.
    ["track.playNext", readOnly, ["append", [item]]],
    ["track.addToQueue", playing, ["append", [item]]],
  ])("%s", async (id, snapshot, command) => {
    await openOn(snapshot);
    await choose(id);

    expect(called()).toEqual([command]);
  });

  test("a download, said as soon as it is on its way, then once it is there", async () => {
    await openOn();
    await choose("track.download");
    expect(downloadTrackPermanently).toHaveBeenCalledWith(
      expect.anything(),
      "user-1",
      "item-1",
    );
    const sent = updates().length;
    expect(sent).toBeGreaterThan(0);

    jest.mocked(isPermanentlyDownloaded).mockReturnValue(true);
    await act(async () =>
      mockStorageListeners.get("complete")?.({ itemId: "item-0" }),
    );
    expect(updates()).toHaveLength(sent);
    await act(async () =>
      mockStorageListeners.get("complete")?.({ itemId: "item-1" }),
    );
    expect(menuIds()).toContain("track.downloaded");

    jest.mocked(isPermanentlyDownloaded).mockReturnValue(false);
    await choose("track.delete");
    expect(deleteTrack).toHaveBeenCalledWith("item-1");
    expect(menuIds()).toContain("track.download");
  });

  test.each([
    [
      "track.album",
      {
        pathname: "/music/album/[albumId]",
        params: { albumId: "album-1" },
      },
    ],
    [
      "track.artist",
      {
        pathname: "/music/artist/[artistId]",
        params: { artistId: "artist-1" },
      },
    ],
  ])("%s closes the screen and goes there", async (id, href) => {
    await openOn();
    let openAtPush: boolean | undefined;
    appRouter.push.mockImplementationOnce(() => {
      openAtPush = isOpen();
    });
    await choose(id);

    expect(openAtPush).toBe(false);
    expect(appRouter.push.mock.calls).toEqual([[href]]);
    expect(mockPlayer.audioDismissals).toBe(1);
  });
});

describe("adding the track to a playlist", () => {
  const pick = (id: string) =>
    press({ type: "listPlay", list: "playlists", id });
  const submit = (text: string) =>
    press({ type: "listSubmit", list: "playlists", text });
  const list = () => lastUpdate().list;
  const checked = () =>
    list()
      ?.rows.filter(({ check }) => check)
      .map(({ id }) => id);
  const wait = (ms: number) =>
    act(async () => {
      jest.advanceTimersByTime(ms);
    });
  /** An answer the test gives when it wants. */
  const held = () => {
    let answer = () => {};
    const promise = new Promise<undefined>((resolve) => {
      answer = () => resolve(undefined);
    });
    return { promise, answer: () => act(async () => answer()) };
  };

  beforeEach(async () => {
    jest.useFakeTimers();
    await openOn();
    await choose("track.addToPlaylist");
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test("the panel opens on the playlists", () => {
    expect(list()).toMatchObject({ id: "playlists", total: 2 });
  });

  // The track may end while the panel is open: the one it was opened on is added.
  test("the track it was opened on is added, checked, then the panel closes", async () => {
    await setSession({ ...playing, index: 2 });
    await pick("p2");

    expect(mockAdd.mock.calls).toEqual([
      [{ playlistId: "p2", trackIds: ["item-1"], playlistName: "Road trip" }],
    ]);
    expect(checked()).toEqual(["p2"]);

    await wait(AUDIO_PLAYER_PLAYLIST_ADDED_SHOWN_MS - 1);
    expect(list()?.id).toBe("playlists");
    await wait(1);
    expect(list()).toBeNull();
    expect(isOpen()).toBe(true);
  });

  test("a second press adds nothing more, on its way or just added", async () => {
    const add = held();
    mockAdd.mockReturnValueOnce(add.promise as Promise<never>);
    await pick("p2");
    expect(checked()).toEqual([]);
    await pick("p1");
    await pick("playlist.new");
    expect(list()).not.toHaveProperty("prompt");

    await add.answer();
    await pick("p1");
    expect(mockAdd).toHaveBeenCalledTimes(1);
  });

  test("closed by hand on the check, nothing is sent once the time is up", async () => {
    await pick("p2");
    await press({ type: "listClose", list: "playlists" });
    expect(list()).toBeNull();
    const sent = updates().length;

    await wait(AUDIO_PLAYER_PLAYLIST_ADDED_SHOWN_MS);
    expect(updates()).toHaveLength(sent);
  });

  test("closed before the answer, it does not come back with it", async () => {
    const add = held();
    mockAdd.mockReturnValueOnce(add.promise as Promise<never>);
    await pick("p2");
    await press({ type: "listClose", list: "playlists" });
    await choose("track.addToPlaylist");
    await add.answer();

    expect(checked()).toEqual([]);
  });

  test("a refused add says so and can be tried again", async () => {
    mockAdd.mockRejectedValueOnce(new Error("Network Error"));
    await pick("p2");
    expect(list()).toMatchObject({
      id: "playlists",
      error: "music.playlists.failed_to_add",
    });
    expect(checked()).toEqual([]);

    await pick("p2");
    expect(mockAdd).toHaveBeenCalledTimes(2);
    expect(list()?.error).toBeNull();
  });

  test("the name field takes the failure away", async () => {
    mockAdd.mockRejectedValueOnce(new Error("boom"));
    await pick("p2");
    await pick("playlist.new");

    expect(list()).toMatchObject({ error: null, prompt: { value: "Track 1" } });
  });

  test("a new playlist is made with the track, then the panel closes", async () => {
    await setSession({ ...playing, index: 2 });
    await pick("playlist.new");
    expect(list()?.prompt).toMatchObject({ value: "Track 1", busy: false });

    const create = held();
    mockCreate.mockReturnValueOnce(create.promise);
    await submit(" Road trip ");
    expect(list()?.prompt?.busy).toBe(true);
    await submit("Road trip");
    expect(mockCreate.mock.calls).toEqual([
      [{ name: "Road trip", trackIds: ["item-1"] }],
    ]);

    await create.answer();
    expect(list()).toBeNull();
    expect(isOpen()).toBe(true);
  });

  test("a blank name makes nothing, nor does one with no field", async () => {
    await submit("Road trip");
    await pick("playlist.new");
    await submit("   ");

    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("a refused playlist keeps the field and says so", async () => {
    mockCreate.mockRejectedValueOnce(new Error("Network Error"));
    await pick("playlist.new");
    await submit("Road trip");

    expect(list()).toMatchObject({
      id: "playlists",
      prompt: { error: "music.playlists.failed_to_create", busy: false },
    });
  });

  test("the field's cross goes back to the playlists", async () => {
    await pick("playlist.new");
    await press({ type: "listOpen", list: "playlists" });

    expect(list()?.id).toBe("playlists");
    expect(list()).not.toHaveProperty("prompt");
  });

  test("the queue opened instead forgets the playlists", async () => {
    await pick("playlist.new");
    await press({ type: "listOpen", list: "queue" });
    expect(list()?.id).toBe("queue");

    await submit("Road trip");
    expect(mockCreate).not.toHaveBeenCalled();
  });
});
