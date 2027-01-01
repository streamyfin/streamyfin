import { act, render, waitFor } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import {
  AUDIO_PLAYER_BOOKMARK_SHOWN_MS,
  AUDIO_PLAYER_PLAYLIST_ADDED_SHOWN_MS,
} from "@/constants/AudioPlayer";
import type {
  AudioPlayerAction,
  AudioPlayerPresentConfig,
} from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import { NO_REMOTE_PLAYBACK } from "@/modules/mpv-player/src/cast/Cast.types";
import { NativePlayerNativeModule } from "@/modules/mpv-player/src/NativePlayerModule";
import type { NativePlayerDismissReason } from "@/modules/mpv-player/src/NativePlayerPresentation.types";
import { deleteTrack, isPermanentlyDownloaded } from "@/providers/AudioStorage";
import {
  AudiobookPlayerContext,
  type AudiobookPlayerContextType,
} from "@/providers/audiobooks/AudiobookPlayerContext";
import { audioSession } from "@/services/audio/AudioSession";
import { musicContent } from "@/services/audio/musicContent";
import {
  makeAudiobook,
  makeAudiobookPlayer,
  makeBookmark,
  placeAt,
  tenMinuteChapters,
} from "@/test-utils/audiobooks";
import {
  type CastDoubleState,
  castDoubleTarget,
  createCastDoubleState,
  emitCastEvent,
  emitRemoteTarget,
  playOnDoubleTarget,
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
import {
  audioPanelUpAtom,
  playerPanelExpandedAtom,
  playerPanelFitsAtom,
  playerPanelPinnedAtom,
} from "@/utils/atoms/playerPanel";
import { sleepTimerForMinutes } from "@/utils/audiobooks/sleepTimer";
import { downloadTrackPermanently } from "@/utils/music/trackDownloads";
import type { PlayerScreenPlace } from "@/utils/player/playerPanel";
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
    elapsedSleepMs: () => 0,
  },
}));
const mockBookPosition = jest.fn();
jest.mock("@/services/audio/bookContent", () => ({
  bookContent: { bookPosition: () => mockBookPosition() },
}));
// The values with the key: a book's note and its chapter's number are told by them.
jest.mock("react-i18next", () => {
  const t = (key: string, values?: object) =>
    values ? `${key} ${JSON.stringify(values)}` : key;
  return { useTranslation: () => ({ t }) };
});
jest.mock(
  "@/hooks/useAppRouter",
  () => require("@/test-utils/stubModules").appRouterModule,
);
// The phone's storage: what it says of a track, and what it tells of a download.
const mockStorageListeners = new Map<string, (event: object) => void>();
jest.mock("@/providers/AudioStorage", () => ({
  deleteTrack: jest.fn(async () => {}),
  getStoredSize: jest.fn(),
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
  media: {
    "key-1": {
      url: "https://server.example/audio",
      mediaSource: { Size: 1024 },
    },
  },
};
const readOnly = { ...playing, features: { ...features, queueEdit: false } };
const empty = { ...playing, kind: null, entries: [], index: 0 };

let store: ReturnType<typeof createStore>;
/** The books' player: it holds none until a test gives it one. */
let bookPlayer: AudiobookPlayerContextType;
const isOpen = () => store.get(audioPlayerOpenAtom);
const setOpen = (open: boolean) =>
  act(async () => store.set(audioPlayerOpenAtom, open));
const setSession = (snapshot: object) =>
  act(async () => session.setSnapshot(snapshot));
const tree = () => (
  <Provider store={store}>
    <AudiobookPlayerContext.Provider value={bookPlayer}>
      <AudioPlayerController />
    </AudiobookPlayerContext.Provider>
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
      barSec: 448.9,
      ...action,
      audio: true,
    }),
  );
const dismissed = (
  audio: boolean,
  reason: NativePlayerDismissReason = "closeButton",
) =>
  act(async () =>
    emitNativePlayerEvent(mockPlayer, "onDismiss", {
      positionSec: 0,
      durationSec: 0,
      reason,
      ...(audio ? { audio } : {}),
    }),
  );
const askPlace = (place: PlayerScreenPlace) =>
  act(async () =>
    emitNativePlayerEvent(mockPlayer, "onPlaceRequested", {
      place,
      audio: true,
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
  bookPlayer = makeAudiobookPlayer();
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

  // iOS keeps a screen until its closing animation ends, after onDismiss, and refuses another one until then.
  test("asked again as its closing by hand ends, it comes back", async () => {
    await openOn();
    mockPlayer.presentedAnswer = true;
    await dismissed(true);
    await setOpen(true);
    expect(presented()).toHaveLength(1);

    mockPlayer.presentedAnswer = false;
    await waitFor(() => expect(presented()).toHaveLength(2));
    expect(isOpen()).toBe(true);
  });

  test("not wanted any more by the time the last one is gone, it stays down", async () => {
    mockPlayer.presentedAnswer = true;
    await openOn();
    await setOpen(false);
    mockPlayer.presentedAnswer = false;
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));

    expect(presented()).toEqual([]);
    await setOpen(true);
    expect(presented()).toHaveLength(1);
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
    ["a book no player holds", { ...playing, kind: "book" }],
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

describe("the panel of a couched iPad", () => {
  const panelUp = () => store.get(audioPanelUpAtom);
  const pinned = () => store.get(playerPanelPinnedAtom);
  const setFits = (fits: boolean) =>
    act(async () => store.set(playerPanelFitsAtom, fits));
  const openPanel = async () => {
    store.set(playerPanelFitsAtom, true);
    return openOn();
  };

  beforeEach(() => store.set(playerPanelPinnedAtom, true));

  test("where it fits, the screen opens in it", async () => {
    await openPanel();

    expect(presented()[0]).toMatchObject({
      place: "panel",
      closesToPanel: false,
    });
    expect(panelUp()).toBe(true);
  });

  test("elsewhere, it opens full screen", async () => {
    await openOn();

    expect(presented()[0]).toMatchObject({
      place: "fullScreen",
      closesToPanel: false,
    });
    expect(panelUp()).toBe(false);
  });

  test("it goes full screen, and its chevron brings the panel back", async () => {
    await openPanel();
    await askPlace("fullScreen");
    expect(lastUpdate()).toMatchObject({
      place: "fullScreen",
      closesToPanel: true,
    });
    expect(panelUp()).toBe(false);

    await askPlace("panel");
    expect(lastUpdate()).toMatchObject({
      place: "panel",
      closesToPanel: false,
    });
    expect(panelUp()).toBe(true);
    expect(presented()).toHaveLength(1);
  });

  test("the panel asked back where it no longer fits closes the screen", async () => {
    await openPanel();
    await askPlace("fullScreen");
    await setFits(false);
    await askPlace("panel");
    await dismissed(true, "programmatic");

    expect(mockPlayer.audioDismissals).toBe(1);
    expect(isOpen()).toBe(false);
    expect(store.get(playerPanelExpandedAtom)).toBe(false);
    expect(pinned()).toBe(true);
    expect(updates().filter(({ place }) => place === "panel")).toEqual([]);
  });

  test.each([
    [true, "panel"],
    [false, "fullScreen"],
  ])(
    "fitting %s as it opened, it keeps its place through a rotation",
    async (fits, place) => {
      store.set(playerPanelFitsAtom, fits);
      await openOn();
      await setFits(!fits);
      await setSession({ ...playing, shuffled: true });

      expect(lastUpdate()).toMatchObject({ place });
    },
  );

  test("closed by hand, the panel stays closed", async () => {
    await openPanel();
    await dismissed(true);

    expect(pinned()).toBe(false);
    expect(panelUp()).toBe(false);
  });

  test.each(["programmatic", "playbackEnded", "remoteEnded"] as const)(
    "closed on %s, it may open again by itself",
    async (reason) => {
      await openPanel();
      await dismissed(true, reason);

      expect(pinned()).toBe(true);
      expect(panelUp()).toBe(false);
    },
  );

  test("full screen closed by hand says nothing of the panel", async () => {
    await openOn();
    await dismissed(true);

    expect(pinned()).toBe(true);
  });

  test("the session emptied closes the panel, and leaves it to open again", async () => {
    await openPanel();
    await setSession(empty);
    await dismissed(true, "programmatic");

    expect(mockPlayer.audioDismissals).toBe(1);
    expect(panelUp()).toBe(false);
    expect(pinned()).toBe(true);
  });

  test("the album opens beside the panel, which stays", async () => {
    await openPanel();
    await press({ type: "menu", id: "track.album" });

    expect(appRouter.push).toHaveBeenCalledTimes(1);
    expect(isOpen()).toBe(true);
    expect(mockPlayer.audioDismissals).toBe(0);
  });

  test("unmounted, no panel is left", async () => {
    const view = await openPanel();
    await view.unmount();

    expect(panelUp()).toBe(false);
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

  // It has no session to lose: only what it is known to play says that it is out of reach.
  test("a Play On device that no longer answers", async () => {
    mockCast.remoteTarget = playOnDoubleTarget();
    await openOn({ ...playing, output: "playon" });
    expect(presented()[0]).toMatchObject({ reconnecting: false });

    await act(async () =>
      emitCastEvent(mockCast, "onRemotePlaybackChanged", {
        ...NO_REMOTE_PLAYBACK,
        connected: true,
        phase: "playing",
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
  const busy = () =>
    list()?.rows.flatMap(({ id, busy }) => (busy ? [[id, busy]] : []));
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

  test.each<[string, Error | null]>([
    ["added", null],
    ["refused", new Error("Network Error")],
  ])(
    "the row pressed alone is busy, from the press until it is %s",
    async (_, failure) => {
      const add = held();
      mockAdd.mockReturnValueOnce(
        add.promise.then(() => {
          if (failure) throw failure;
        }) as Promise<never>,
      );
      expect(busy()).toEqual([]);
      await pick("p2");
      expect(busy()).toEqual([["p2", "common.loading"]]);

      await add.answer();
      expect(busy()).toEqual([]);
      expect(checked()).toEqual(failure ? [] : ["p2"]);
    },
  );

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
    expect(list()?.prompt).toMatchObject({ value: "Track 1", busy: null });

    const create = held();
    mockCreate.mockReturnValueOnce(create.promise);
    await submit(" Road trip ");
    expect(list()?.prompt?.busy).toBe("common.loading");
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
      prompt: { error: "music.playlists.failed_to_create", busy: null },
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

describe("a book", () => {
  const book = makeAudiobook("1");
  const queue = [makeAudiobook("2"), makeAudiobook("3")];
  const bookmark = makeBookmark("m1", 1_234);
  const bookInSession = { ...playing, kind: "book" };
  type View = Awaited<ReturnType<typeof openOn>>;

  const holdBook = (overrides: Partial<AudiobookPlayerContextType> = {}) => {
    bookPlayer = makeAudiobookPlayer({
      book,
      chapters: tenMinuteChapters(),
      isPlaying: true,
      rate: 1.25,
      queue,
      addBookmark: jest.fn(() => bookmark),
      getBookmarks: jest.fn(() => [bookmark]),
      ...overrides,
    });
  };
  /** The player's value changes, its commands kept. */
  const change = async (
    view: View,
    overrides: Partial<AudiobookPlayerContextType>,
  ) => {
    bookPlayer = { ...bookPlayer, ...overrides };
    await view.rerender(tree());
  };
  /** The book moves to `position`, and the session says so. */
  const moveTo = (position: number) =>
    act(async () => {
      mockBookPosition.mockReturnValue(placeAt(position));
      session.movePosition(position);
    });
  const asked = () =>
    Object.entries(bookPlayer).flatMap(([name, command]) =>
      jest.isMockFunction(command) && name !== "getBookmarks"
        ? command.mock.calls.map((args) => [name, ...args])
        : [],
    );

  beforeEach(() => {
    // The sixth chapter, 7:27 in.
    mockBookPosition.mockReturnValue(placeAt(3_447));
    holdBook();
  });

  test("goes up on the audio screen", async () => {
    await openOn(bookInSession);

    expect(presented()).toEqual([
      expect.objectContaining({ kind: "book", positionSec: 447 }),
    ]);
  });

  // Kept from the last launch, over the queue of music the session kept too.
  test("the tint is its cover's, not the kept track's", async () => {
    await openOn({ ...playing, live: false });
    const { metadata } = presented()[0];

    expect(metadata.artworkUri).toContain("cover-1");
    expect(mockUseTint).toHaveBeenLastCalledWith(
      metadata.artworkUri,
      metadata.artworkHeaders,
      null,
    );
  });

  /** What waits while the book loads: the load has its own place, one picked meanwhile is lost. */
  const moves: [AudioPlayerAction, unknown[]][] = [
    [{ type: "skip", direction: "back" }, ["skipBackward"]],
    [{ type: "skip", direction: "forward" }, ["skipForward"]],
    [{ type: "next" }, ["nextChapter"]],
    [{ type: "previous" }, ["previousChapter"]],
    [{ type: "seek", positionSec: 300 }, ["seekTo", 3_300]],
    [{ type: "listPlay", list: "chapters", id: "7" }, ["jumpToChapter", 7]],
    [{ type: "listPlay", list: "bookmarks", id: "m1" }, ["seekTo", 1_234]],
  ];
  const others: [AudioPlayerAction, unknown[]][] = [
    [{ type: "play" }, ["play"]],
    [{ type: "pause" }, ["pause"]],
    // Where the bar was at the press: it moves on by itself between two places.
    [{ type: "bookmark" }, ["addBookmark", 3_448.9]],
    [{ type: "rate", rate: 1.5 }, ["setRate", 1.5]],
    [{ type: "menu", id: "speed.1.5" }, ["setRate", 1.5]],
    [{ type: "menu", id: "sleep.end" }, ["setSleepTimer", { mode: "chapter" }]],
    [
      { type: "listPlay", list: "bookmarks", id: "bookmark.add" },
      ["addBookmark", 3_448.9],
    ],
    [
      { type: "listRemove", list: "bookmarks", id: "m1" },
      ["removeBookmark", "1", "m1"],
    ],
    [{ type: "listPlay", list: "upNext", id: "3" }, ["playFromQueue", 1]],
    [{ type: "listRemove", list: "upNext", id: "3" }, ["removeFromQueue", 1]],
    [
      { type: "listMove", list: "upNext", from: 2, to: 1 },
      ["moveInQueue", 1, 0],
    ],
    // Above the book playing, which stays first: the first of those waiting.
    [
      { type: "listMove", list: "upNext", from: 2, to: 0 },
      ["moveInQueue", 1, 0],
    ],
  ];

  test.each([...moves, ...others])(
    "%j is one command of the book's",
    async (action, command) => {
      await openOn(bookInSession);
      await press(action);

      expect(asked()).toEqual([command]);
      expect(called()).toEqual([]);
    },
  );

  test.each<AudioPlayerAction>([
    { type: "shuffle" },
    { type: "repeat" },
    { type: "favorite" },
    { type: "menu", id: "track.playNext" },
    { type: "menu", id: "speed.title" },
    { type: "listSubmit", list: "playlists", text: "Mix" },
    { type: "listMove", list: "upNext", from: 0, to: 2 },
    { type: "listPlay", list: "upNext", id: "1" },
    { type: "listRemove", list: "upNext", id: "1" },
    { type: "listPlay", list: "upNext", id: "gone" },
    { type: "listRemove", list: "upNext", id: "gone" },
    { type: "listPlay", list: "bookmarks", id: "gone" },
    { type: "listPlay", list: "queue", id: "key-2" },
    { type: "listRemove", list: "queue", id: "key-2" },
    { type: "listMove", list: "queue", from: 2, to: 1 },
  ])("%j asks nothing", async (action) => {
    await openOn(bookInSession);
    await press(action);

    expect(asked()).toEqual([]);
    expect(called()).toEqual([]);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  describe("while it loads", () => {
    test.each(moves)("%j waits", async (action, command) => {
      holdBook({ isLoading: true });
      const view = await openOn(bookInSession);
      await press(action);
      expect(asked()).toEqual([]);

      await change(view, { isLoading: false });
      await press(action);
      expect(asked()).toEqual([command]);
    });

    test.each(others)("%j does not", async (action, command) => {
      holdBook({ isLoading: true });
      await openOn(bookInSession);
      await press(action);

      expect(asked()).toEqual([command]);
    });
  });

  describe("its place", () => {
    test("goes alone, in the chapter, with no render", async () => {
      await openOn(bookInSession);
      const renders = mockUseTint.mock.calls.length;
      for (const position of [3_447, 3_448, 3_449]) await moveTo(position);

      expect(mockPlayer.audioPositions).toEqual([
        [447, 600],
        [448, 600],
        [449, 600],
      ]);
      expect(updates()).toEqual([]);
      expect(mockUseTint).toHaveBeenCalledTimes(renders);
    });

    test("the next chapter, in the same file, is a new screen", async () => {
      await openOn(bookInSession);
      await moveTo(3_600);

      expect(mockPlayer.audioPositions).toEqual([[0, 600]]);
      expect(updates()).toHaveLength(1);
      expect(lastUpdate()).toMatchObject({
        positionSec: 0,
        durationSec: 600,
        book: {
          chapterCount: 'audiobooks.chapter_of {"current":7,"total":12}',
        },
      });
    });

    test("a seek after it lands in that chapter", async () => {
      await openOn(bookInSession);
      await moveTo(3_600);
      await press({ type: "seek", positionSec: 300 });

      expect(asked()).toEqual([["seekTo", 3_900]]);
    });

    test("the note goes again only when it reads otherwise", async () => {
      await openOn(bookInSession);
      const note = presented()[0].book?.note;
      await moveTo(3_500);

      expect(updates()).toHaveLength(1);
      expect(lastUpdate().book?.note).not.toBe(note);
      await moveTo(3_501);
      expect(updates()).toHaveLength(1);
    });
  });

  describe("a bookmark added", () => {
    const wait = (ms: number) =>
      act(async () => {
        jest.advanceTimersByTime(ms);
      });
    const shown = () => lastUpdate().book?.bookmarked;

    beforeEach(() => {
      jest.useFakeTimers();
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    test("fills the button, for a while", async () => {
      await openOn(bookInSession);
      await press({ type: "bookmark" });
      expect(shown()).toBe(true);

      await wait(AUDIO_PLAYER_BOOKMARK_SHOWN_MS - 1);
      expect(shown()).toBe(true);
      await wait(1);
      expect(shown()).toBe(false);
      expect(updates()).toHaveLength(2);
    });

    test("a second one counts from its own press", async () => {
      await openOn(bookInSession);
      await press({ type: "bookmark" });
      await wait(2_000);
      await press({ type: "bookmark" });
      expect(asked()).toHaveLength(2);

      await wait(AUDIO_PLAYER_BOOKMARK_SHOWN_MS - 1);
      expect(shown()).toBe(true);
      await wait(1);
      expect(shown()).toBe(false);
    });

    test.each<[string, AudioPlayerAction, () => null | typeof bookmark]>([
      ["not added", { type: "bookmark" }, () => null],
      // Its row in the panel says it.
      [
        "added from the panel",
        { type: "listPlay", list: "bookmarks", id: "bookmark.add" },
        () => bookmark,
      ],
    ])("%s, it fills nothing", async (_, action, addBookmark) => {
      holdBook({ addBookmark });
      await openOn(bookInSession);
      await press(action);

      expect(updates()).toEqual([]);
    });

    test("the screen closed meanwhile, nothing goes out, and it opens again empty", async () => {
      await openOn(bookInSession);
      await press({ type: "bookmark" });
      await setOpen(false);
      const sent = updates().length;
      await wait(AUDIO_PLAYER_BOOKMARK_SHOWN_MS);
      expect(updates()).toHaveLength(sent);

      await setOpen(true);
      expect(presented()[1].book?.bookmarked).toBe(false);
    });

    test("another book starts with it empty", async () => {
      const view = await openOn(bookInSession);
      await press({ type: "bookmark" });
      await change(view, { book: queue[0] });

      expect(lastUpdate().metadata.title).toBe("Book 2");
      expect(shown()).toBe(false);
    });
  });

  test("the bookmarks are read while their pane is open, and again when they change", async () => {
    const view = await openOn(bookInSession);
    await press({ type: "listOpen", list: "chapters" });
    expect(lastUpdate().list?.id).toBe("chapters");
    expect(bookPlayer.getBookmarks).not.toHaveBeenCalled();

    await press({ type: "listOpen", list: "bookmarks" });
    expect(bookPlayer.getBookmarks).toHaveBeenCalledWith("1");
    expect(lastUpdate().list?.rows.map(({ id }) => id)).toEqual(["m1"]);
    const sent = updates().length;

    jest
      .mocked(bookPlayer.getBookmarks)
      .mockReturnValue([bookmark, makeBookmark("m2", 60)]);
    await change(view, { bookmarksRevision: 1 });
    expect(updates()).toHaveLength(sent + 1);
    expect(lastUpdate().list?.rows).toHaveLength(2);
  });

  test.each<[string, Partial<AudiobookPlayerContextType>]>([
    ["its speed", { rate: 1.5 }],
    ["its timer", { sleepTimer: { mode: "chapter" } }],
    ["the books waiting", { queue: [] }],
  ])("%s changed goes out", async (_, overrides) => {
    const view = await openOn(bookInSession);
    await change(view, overrides);

    expect(updates()).toHaveLength(1);
  });

  test("let go for a track, the screen stays and shows it", async () => {
    const view = await openOn(bookInSession);
    await setSession(playing);
    await change(view, { book: null });

    expect(lastUpdate()).toMatchObject({
      kind: "music",
      metadata: { title: "Track 1" },
    });
    expect(isOpen()).toBe(true);
    expect(mockPlayer.audioDismissals).toBe(0);
  });

  // A track has no chapters, nor a book a queue of tracks: the panel closes on screen, and must not come back by itself.
  // In the order the books' player has it: a book is there before the session plays it, and goes once music has it.
  test("its pane left open for a track does not come back with the next book", async () => {
    const view = await openOn(bookInSession);
    await press({ type: "listOpen", list: "chapters" });
    expect(lastUpdate().list?.id).toBe("chapters");

    await setSession(playing);
    await change(view, { book: null });
    expect(lastUpdate()).toMatchObject({ kind: "music", list: null });

    await change(view, { book });
    await setSession(bookInSession);
    expect(lastUpdate()).toMatchObject({ kind: "book", list: null });
    expect(isOpen()).toBe(true);
  });

  test("the queue left open for a book does not come back with the next track", async () => {
    bookPlayer = makeAudiobookPlayer();
    const view = await openOn();
    await press({ type: "listOpen", list: "queue" });
    expect(lastUpdate().list?.id).toBe("queue");

    await change(view, { book, chapters: tenMinuteChapters() });
    await setSession(bookInSession);
    expect(lastUpdate()).toMatchObject({ kind: "book", list: null });

    await setSession(playing);
    await change(view, { book: null });
    expect(lastUpdate()).toMatchObject({ kind: "music", list: null });
  });

  test("its pane stays open on the next book", async () => {
    const view = await openOn(bookInSession);
    await press({ type: "listOpen", list: "upNext" });
    await change(view, { book: queue[0], queue: queue.slice(1) });

    expect(lastUpdate().metadata.title).toBe("Book 2");
    expect(lastUpdate().list?.id).toBe("upNext");
  });

  // To native, another chapter is another item: what JS holds open is not its.
  test("its pane stays open, and its bookmark filled, on the next chapter", async () => {
    await openOn(bookInSession);
    await press({ type: "listOpen", list: "chapters" });
    await press({ type: "bookmark" });
    const { itemId } = lastUpdate().metadata;
    await moveTo(3_600);

    expect(lastUpdate()).toMatchObject({
      list: { id: "chapters" },
      book: { bookmarked: true },
    });
    expect(lastUpdate().metadata.itemId).not.toBe(itemId);
    await moveTo(3_601);
    expect(lastUpdate().metadata.itemId).toBe("1#6");
  });

  test("let go with nothing after it, the screen closes", async () => {
    const view = await openOn(bookInSession);
    await setSession(empty);
    await change(view, { book: null });

    expect(mockPlayer.audioDismissals).toBe(1);
    expect(isOpen()).toBe(false);
  });

  // The provider's value changes for the books' lists too.
  test("with no book, the books' player changes nothing on the track's screen", async () => {
    bookPlayer = makeAudiobookPlayer();
    const view = await openOn();
    await change(view, { progressRevision: 1 });

    expect(updates()).toEqual([]);
  });
});
