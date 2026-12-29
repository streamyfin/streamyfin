import { act, render } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import { Dimensions, Platform } from "react-native";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import {
  loadBook,
  loadFilm,
  loadTrack,
  moveTv,
  players,
  playOnTv,
  resetPlayers,
  tv,
} from "@/test-utils/miniPlayer";
import { clearMmkv } from "@/test-utils/mmkv";
import {
  createNativePlayerDoubleState,
  type NativePlayerDoubleState,
} from "@/test-utils/nativePlayer";
import { stubReactNative } from "@/test-utils/reactNative";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import {
  audioPanelUpAtom,
  playerPanelExpandedAtom,
  playerPanelFitsAtom,
  playerPanelPinnedAtom,
  playerScreenClosedAtom,
  remotePanelUpAtom,
} from "@/utils/atoms/playerPanel";
import { remotePlayAtom } from "@/utils/atoms/remotePlayer";
import { openPlayerScreen } from "@/utils/player/openPlayerScreen";
import { PlayerPanelController } from "./PlayerPanelController";

jest.mock("@/providers/NativePlayerProvider", () => ({
  useNativePlayer: () => ({ closePictureInPicture: async () => {} }),
}));
jest.mock(
  "@/providers/JellyfinProvider",
  () => jest.requireActual("@/test-utils/miniPlayer").jellyfinModule,
);
jest.mock(
  "@/providers/MusicPlayerProvider",
  () => jest.requireActual("@/test-utils/miniPlayer").musicPlayerModule,
);
jest.mock(
  "@/providers/AudiobookPlayerProvider",
  () => jest.requireActual("@/test-utils/miniPlayer").audiobookPlayerModule,
);
jest.mock(
  "@/services/audio/AudioSession",
  () => jest.requireActual("@/test-utils/miniPlayer").audioSessionModule,
);
jest.mock(
  "@/modules/mpv-player/src/cast/CastModule",
  () => jest.requireActual("@/test-utils/miniPlayer").castNativeModule,
);
let mockPlayer: NativePlayerDoubleState = createNativePlayerDoubleState();
jest.mock("@/modules/mpv-player/src/NativePlayerModule", () => ({
  __esModule: true,
  NativePlayerNativeModule:
    require("@/test-utils/nativePlayer").nativePlayerDoubleModule(
      () => mockPlayer,
    ),
}));
jest.mock("@/utils/player/openPlayerScreen", () => ({
  openPlayerScreen: jest.fn(async () => "audio"),
}));

let store = createStore();
const setPad = (value: boolean) =>
  Object.defineProperty(Platform, "isPad", { value, configurable: true });
const turnWindow = (width: number, height: number) => {
  const size = { width, height, scale: 2, fontScale: 1 };
  Dimensions.set({ window: size, screen: size });
};
const couched = () => turnWindow(1210, 834);
const upright = () => turnWindow(834, 1210);

const controller = () => (
  <Provider store={store}>
    <PlayerPanelController />
  </Provider>
);
let view: Awaited<ReturnType<typeof render>>;
const mount = async () => {
  view = await render(controller());
};
/** What plays changes, and the providers say so. */
const plays = async (load: () => void) => {
  load();
  await act(async () => view.rerender(controller()));
};
const opened = () =>
  jest.mocked(openPlayerScreen).mock.calls.map(([, request]) => request);

beforeEach(() => {
  clearMmkv();
  resetPlayers();
  mockPlayer = createNativePlayerDoubleState();
  store = createStore();
  store.set(apiAtom, makeApi());
  store.set(userAtom, { Id: "user-1" });
  stubReactNative({ OS: "ios" });
  setPad(true);
  couched();
  jest.mocked(openPlayerScreen).mockClear();
});
afterAll(() => setPad(false));

describe("what starts playing opens the panel", () => {
  test.each([
    ["a track", loadTrack, "music"],
    ["a book", loadBook, "book"],
  ] as const)("%s, once", async (_label, load, shown) => {
    await mount();
    await plays(() => load());
    await plays(() => {});

    expect(opened()).toEqual([{ shown }]);
  });

  test("a track kept from the last launch", async () => {
    loadTrack();
    await mount();

    expect(opened()).toEqual([{ shown: "music" }]);
  });

  test("a track kept from the last launch, once the account is there", async () => {
    store.set(userAtom, null);
    loadTrack();
    await mount();
    expect(opened()).toEqual([]);

    await act(async () => store.set(userAtom, { Id: "user-1" }));
    expect(opened()).toEqual([{ shown: "music" }]);
  });

  test.each<[string, () => void]>([
    ["the panel was closed", () => store.set(playerPanelPinnedAtom, false)],
    ["the iPad is upright", upright],
    [
      "it is an iPhone",
      () => {
        setPad(false);
        turnWindow(874, 402);
      },
    ],
    [
      "it is a couched Android tablet",
      () => {
        stubReactNative({ OS: "android" });
        setPad(false);
        turnWindow(1280, 800);
      },
    ],
    [
      "a player is up",
      () => {
        mockPlayer.presentedAnswer = true;
      },
    ],
  ])("nothing when %s", async (_label, given) => {
    given();
    await mount();
    await plays(() => loadTrack());

    expect(opened()).toEqual([]);
  });

  // Its send opens the remote itself: a second opening would be refused.
  test("nothing for a film on the TV", async () => {
    await mount();
    await plays(() => loadFilm());

    expect(opened()).toEqual([]);
  });
});

// A film stops the music or the book, and leaves it in the bar: the bar is never empty when it starts again.
describe("after a film played here", () => {
  /** As openPlayerScreen leaves it. */
  const screenOpen = (open: boolean) =>
    act(async () => store.set(audioPlayerOpenAtom, open));
  const starts = () =>
    plays(() => {
      players.live = true;
    });
  const filmOver = async (load: () => void) => {
    await mount();
    await plays(load);
    await screenOpen(true);
    await plays(() => {
      players.live = false;
    });
    await screenOpen(false);
    jest.mocked(openPlayerScreen).mockClear();
  };

  test.each([
    ["a track", loadTrack, "music"],
    ["a book", loadBook, "book"],
  ] as const)(
    "%s opens the panel as it starts again, once",
    async (_label, load, shown) => {
      await filmOver(() => load());
      expect(opened()).toEqual([]);

      await starts();
      await plays(() => {});
      expect(opened()).toEqual([{ shown }]);
    },
  );

  test.each([
    ["a track", loadTrack],
    ["a book", loadBook],
  ] as const)(
    "%s opens nothing when the user closed the panel",
    async (_label, load) => {
      await filmOver(() => load());
      store.set(playerPanelPinnedAtom, false);
      await starts();

      expect(opened()).toEqual([]);
    },
  );

  test.each<[string, () => void]>([
    [
      "a pause and a play",
      () => {
        players.isPlaying = !players.isPlaying;
      },
    ],
    [
      "the next track",
      () => {
        players.track = { Id: "t2", Name: "Next song" };
      },
    ],
    ["another album", () => loadTrack({ Id: "t9", AlbumId: "album-2" })],
  ])("%s opens it no second time", async (_label, change) => {
    await filmOver(() => loadTrack());
    await starts();
    await plays(change);
    await plays(change);

    expect(opened()).toEqual([{ shown: "music" }]);
  });

  // The film is on screen, or closing: native still has it.
  test("nothing opens over a player still up, nor once it is gone", async () => {
    await filmOver(() => loadTrack());
    mockPlayer.presentedAnswer = true;
    await starts();
    mockPlayer.presentedAnswer = false;
    await plays(() => {});

    expect(opened()).toEqual([]);
  });

  test("nothing opens for a queue that starts on the TV", async () => {
    await filmOver(() => loadTrack());
    await plays(() => playOnTv());
    await starts();

    expect(opened()).toEqual([]);
  });

  test.each<[string, () => void]>([
    ["an iPad upright", upright],
    [
      "an iPhone",
      () => {
        setPad(false);
        turnWindow(874, 402);
      },
    ],
    [
      "a couched Android tablet",
      () => {
        stubReactNative({ OS: "android" });
        setPad(false);
        turnWindow(1280, 800);
      },
    ],
  ])("nothing opens on %s", async (_label, given) => {
    given();
    await filmOver(() => loadTrack());
    await starts();

    expect(opened()).toEqual([]);
  });

  test("the queue kept from the last launch opens it once, not again as it plays", async () => {
    loadTrack();
    players.live = false;
    await mount();
    expect(opened()).toEqual([{ shown: "music" }]);

    await screenOpen(true);
    await starts();
    expect(opened()).toEqual([{ shown: "music" }]);
  });
});

// The remote's panel leaves the page free: something else can start there, with no mini player to reach it by.
describe("beside the remote's panel", () => {
  const besideTheFilm = (load: () => void, live: boolean) => () => {
    const { remoteTarget, remotePlayback } = tv;
    load();
    Object.assign(tv, { remoteTarget, remotePlayback });
    players.live = live;
  };
  const remoteUp = async () => {
    loadFilm();
    await mount();
    await act(async () => store.set(remotePanelUpAtom, true));
  };

  test("a book started here takes the panel", async () => {
    await remoteUp();
    await plays(besideTheFilm(loadBook, true));

    expect(mockPlayer.dismissals).toBe(1);
    expect(opened()).toEqual([{ shown: "book" }]);
  });

  test("the film over, the music kept from before leaves the remote on its next episode", async () => {
    await remoteUp();
    await plays(besideTheFilm(loadTrack, false));
    await plays(() => moveTv({ phase: "ended" }));

    expect(mockPlayer.dismissals).toBe(0);
    expect(opened()).toEqual([]);
  });
});

describe("the iPad turned", () => {
  const turn = async (how: () => void) => act(async () => how());
  const audioPanelUp = async () => {
    loadTrack();
    await mount();
    await act(async () => {
      store.set(audioPlayerOpenAtom, true);
      store.set(audioPanelUpAtom, true);
    });
    jest.mocked(openPlayerScreen).mockClear();
  };
  /** The screen went, as its controller then says. */
  const panelGone = () => act(async () => store.set(audioPanelUpAtom, false));

  test("says whether the window fits the panel", async () => {
    await mount();
    expect(store.get(playerPanelFitsAtom)).toBe(true);

    await turn(upright);
    expect(store.get(playerPanelFitsAtom)).toBe(false);
  });

  test("upright puts the music away and couched again brings it back, once", async () => {
    await audioPanelUp();

    await turn(upright);
    expect(store.get(audioPlayerOpenAtom)).toBe(false);
    expect(mockPlayer.audioDismissals).toBe(1);
    expect(store.get(playerPanelPinnedAtom)).toBe(true);

    await panelGone();
    await turn(couched);
    await turn(upright);
    await turn(couched);
    expect(opened()).toEqual([{ shown: "music" }]);
  });

  test("upright puts the remote away and couched again brings it back", async () => {
    loadFilm();
    await mount();
    await act(async () => store.set(remotePanelUpAtom, true));

    await turn(upright);
    expect(mockPlayer.dismissals).toBe(1);

    await act(async () => store.set(remotePanelUpAtom, false));
    await turn(couched);
    expect(opened()).toEqual([{ shown: "remoteVideo" }]);
  });

  // The bar has nothing to show between two films, with the remote still up: on its next episode, or a film on its way.
  test.each<[string, () => void]>([
    ["nothing", () => loadFilm({ phase: "ended" })],
    [
      "the music kept from before",
      () => {
        loadTrack();
        players.live = false;
      },
    ],
  ])(
    "upright puts the remote away while the bar shows %s",
    async (_label, given) => {
      given();
      await mount();
      await act(async () => store.set(remotePanelUpAtom, true));
      jest.mocked(openPlayerScreen).mockClear();

      await turn(upright);
      expect(mockPlayer.dismissals).toBe(1);

      await act(async () => store.set(remotePanelUpAtom, false));
      await turn(couched);
      // What it showed is over: no other player takes its place.
      expect(opened()).toEqual([]);
    },
  );

  // The TV played the episode out and starts nothing by itself: the card on the remote is the only way on.
  describe("with the next episode offered", () => {
    const offered = async () => {
      loadFilm({ phase: "ended", itemId: "episode-1" });
      await mount();
      await act(async () => {
        store.set(remotePanelUpAtom, true);
        store.set(remotePlayAtom, {
          play: { item: { Id: "episode-1" }, positionTicks: 0 },
          loaded: true,
          list: { itemIds: ["episode-1"], nextUpId: "episode-2" },
        });
      });
    };
    /** The screen went, as its controller then says. */
    const remoteGone = () =>
      act(async () => {
        store.set(playerScreenClosedAtom, "programmatic");
        store.set(remotePanelUpAtom, false);
        store.set(remotePlayAtom, null);
      });

    test("upright keeps the offer, full screen, and couched again gives it the panel back", async () => {
      await offered();

      await turn(upright);
      expect(mockPlayer.dismissals).toBe(0);
      expect(mockPlayer.remotePlaces).toEqual([["fullScreen", true]]);

      await turn(couched);
      expect(mockPlayer.remotePlaces.slice(1)).toEqual([["panel", false]]);
      expect(store.get(remotePanelUpAtom)).toBe(true);
      expect(opened()).toEqual([]);
    });

    test("taken upright then closed, the episode comes back as a panel", async () => {
      await offered();
      await turn(upright);
      await act(async () => moveTv({ phase: "playing", itemId: "episode-2" }));
      await remoteGone();

      await turn(couched);
      expect(opened()).toEqual([{ shown: "remoteVideo" }]);
    });

    test("closed upright, the offer does not come back", async () => {
      await offered();
      await turn(upright);
      await remoteGone();

      await turn(couched);
      expect(mockPlayer.remotePlaces).toEqual([["fullScreen", true]]);
      expect(opened()).toEqual([]);
    });
  });

  // iOS turns the window both ways as the app leaves, for its pictures: the panel is still closing when it is couched again.
  test("turned back while the panel closes, it waits for it to be gone", async () => {
    await audioPanelUp();
    let gone = () => {};
    const { NativePlayerNativeModule } = jest.requireMock(
      "@/modules/mpv-player/src/NativePlayerModule",
    );
    NativePlayerNativeModule.dismissAudioPlayer.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        gone = () => {
          mockPlayer.presentedAnswer = false;
          resolve();
        };
      }),
    );
    mockPlayer.presentedAnswer = true;

    await turn(upright);
    await turn(couched);
    expect(opened()).toEqual([]);

    await act(async () => gone());
    expect(opened()).toEqual([{ shown: "music" }]);
  });

  // Full screen, a rotation moves nothing: its chevron then finds no room for the panel, and closes.
  test("a panel put full screen and closed upright comes back", async () => {
    await audioPanelUp();
    await act(async () => {
      store.set(audioPanelUpAtom, false);
      store.set(playerPanelExpandedAtom, true);
    });

    await turn(upright);
    expect(mockPlayer.audioDismissals).toBe(0);
    expect(store.get(audioPlayerOpenAtom)).toBe(true);

    await act(async () => store.set(playerPanelExpandedAtom, false));
    await turn(couched);
    expect(opened()).toEqual([{ shown: "music" }]);
  });

  test.each<[string, () => Promise<void>]>([
    ["the music was stopped", () => plays(resetPlayers)],
    ["a book took its place", () => plays(() => loadBook())],
    [
      "the panel was closed",
      async () => store.set(playerPanelPinnedAtom, false),
    ],
    [
      "a player is up",
      async () => {
        mockPlayer.presentedAnswer = true;
      },
    ],
  ])("couched again brings nothing back when %s", async (_label, meanwhile) => {
    await audioPanelUp();
    await turn(upright);
    await panelGone();
    await meanwhile();
    await turn(couched);

    expect(opened()).toEqual([]);
  });

  test("couched with nothing put away opens nothing", async () => {
    upright();
    loadTrack();
    await mount();
    await turn(couched);

    expect(opened()).toEqual([]);
  });
});
