import {
  act,
  fireEvent,
  render,
  screen,
  userEvent,
} from "@testing-library/react-native";
import i18next from "i18next";
import { getDefaultStore } from "jotai";
import { Alert, StyleSheet } from "react-native";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import {
  PLAY_ITEM_WAIT_LIMIT,
  PLAY_STARTING_DELAY,
} from "@/constants/Playback";
import { loadOnReceiver } from "@/modules/mpv-player/src/cast";
import {
  NO_REMOTE_PLAYBACK,
  type RemotePlaybackState,
} from "@/modules/mpv-player/src/cast/Cast.types";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import {
  createNativePlayerDoubleState,
  type NativePlayerDoubleState,
} from "@/test-utils/nativePlayer";
import { remotePlayAtom } from "@/utils/atoms/remotePlayer";
import { effectiveSettingsAtom, settingsAtom } from "@/utils/atoms/settings";
import { choosePlay, isPressForTargetHeld } from "@/utils/cast/playTarget";
import { resolveMaxStreamingBitrate } from "@/utils/jellyfin/maxStreamingBitrate";
import en from "../translations/en.json";
import { PlayButton } from "./PlayButton";

const mockSalon = {
  kind: "cast",
  id: "device-a",
  name: "Salon",
  capabilities: { volume: true },
};
const mockNoTarget = {
  state: "none",
  target: null,
  reconnecting: false,
  error: null,
  volume: null,
  muted: false,
  errorCode: null,
  failedTarget: null,
};
let mockTarget: object = mockNoTarget;
let mockInGroup = false;
const mockTargetListeners = new Set<(state: object) => void>();
// The module's target changes, as onRemoteTargetChanged reports them.
const emitTarget = (state: object) => {
  mockTarget = state;
  for (const listener of [...mockTargetListeners]) listener(state);
};
// The receiver's Cast session, which a switch replaces.
let mockSession: { id: string } | null = { id: "session-1" };
// What the remote engine says the TV plays.
let mockRemotePlayback: RemotePlaybackState = NO_REMOTE_PLAYBACK;
let mockOffline = false;
let mockDownloaded: object | undefined;
const mockShowModal = jest.fn();
const mockPlayMedia = jest.fn(async () => undefined);
// The film of the native player's picture in picture window, when it has one.
let mockFilmInWindow: string | null = null;
const mockReturnToPlayer = jest.fn((id?: string) => id === mockFilmInWindow);
const mockClosePictureInPicture = jest.fn(async () => {});
const mockShowActionSheet = jest.fn();
const connectedTo = (target: object) => ({
  ...mockNoTarget,
  state: "connected",
  target,
});

jest.mock("@expo/vector-icons", () => {
  const { View } = jest.requireActual("react-native");
  const Glyph = ({ name }: { name: string }) => (
    <View testID={`glyph-${name}`} />
  );
  return { Feather: Glyph, Ionicons: Glyph, MaterialIcons: Glyph };
});
jest.mock("@expo/react-native-action-sheet", () => ({
  useActionSheet: () => ({ showActionSheetWithOptions: mockShowActionSheet }),
}));
jest.mock("react-native-reanimated", () => {
  const { View, Text } = jest.requireActual("react-native");
  return {
    ...jest.requireActual("@/test-utils/reanimated").reanimatedModule,
    __esModule: true,
    default: { View, Text },
    Easing: { out: () => undefined, quad: undefined },
    interpolate: (value: number) => value,
    interpolateColor: (_value: number, _input: number[], output: string[]) =>
      output[0],
    useAnimatedReaction: () => undefined,
    useAnimatedStyle: (style: () => object) => style(),
    useDerivedValue: (compute: () => unknown) => ({ value: compute() }),
    withTiming: (value: number) => value,
  };
});
jest.mock("@/hooks/useHaptic", () => ({ useHaptic: () => jest.fn() }));
jest.mock("@/hooks/usePlayMedia", () => ({
  usePlayMedia: () => mockPlayMedia,
}));
jest.mock("@/providers/NativePlayerProvider", () => ({
  useNativePlayer: () => ({
    returnToPlayer: mockReturnToPlayer,
    closePictureInPicture: mockClosePictureInPicture,
  }),
}));
jest.mock("@/modules/mpv-player/src/cast", () => {
  return {
    castClientFor: (session: { id: string }) => ({
      id: `client-of-${session.id}`,
    }),
    currentRemoteSession: () =>
      mockSession && { ...mockSession, castSessionId: mockSession.id },
    onRemoteTargetChanged: (listener: (state: object) => void) => {
      mockTargetListeners.add(listener);
      return { remove: () => mockTargetListeners.delete(listener) };
    },
    remoteTarget: () => mockTarget,
    loadOnReceiver: jest.fn(async () => ({ outcome: "loaded" })),
    remotePlayback: () => mockRemotePlayback,
    useRemotePlayback: () => mockRemotePlayback,
    useRemoteTarget: () => mockTarget,
  };
});
jest.mock("@/providers/Downloads/database", () => ({
  getDownloadedItemById: () => mockDownloaded,
}));
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({ showModal: mockShowModal, hideModal: jest.fn() }),
}));
jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/utils/atoms/api"),
);
jest.mock("@/providers/OfflineModeProvider", () => ({
  useOfflineMode: () => mockOffline,
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ enabled: mockInGroup }),
}));
jest.mock("@/utils/atoms/primaryColor", () => ({
  itemThemeColorAtom: jest
    .requireActual("jotai")
    .atom({ primary: "#FFFFFF", text: "#000000" }),
}));
// The stored settings: Bedroom has a quality of its own, so a load shows which receiver it was made for.
const mockSettings = {
  showResumeDialog: true,
  remotePlaybackQuality: {
    byKind: { cast: "4 Mb/s" },
    byTarget: { "device-b": "2 Mb/s" },
    known: [],
  },
};
// The user's own settings, and the effective ones with the admin's locks: two values, so a test can tell them apart.
jest.mock("@/utils/atoms/settings", () => ({
  settingsAtom: jest.requireActual("jotai").atom(null),
  effectiveSettingsAtom: jest.requireActual("jotai").atom(null),
  useSettings: () => ({ settings: mockSettings }),
}));

jest.mock("@/utils/log", () => ({
  logAndCaptureError: jest.fn(),
  writeErrorLog: jest.fn(),
}));
// The artwork's color is read natively; the remote screen stays on its neutral here.
jest.mock("@/utils/imageColors", () => ({
  extractImageColor: jest.fn(async () => null),
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => require("@/test-utils/stubModules").appRouterModule,
);
// The remote quality's measure, which the load waits on: a spec acts while it runs.
jest.mock("@/utils/jellyfin/maxStreamingBitrate", () => {
  const actual = jest.requireActual("@/utils/jellyfin/maxStreamingBitrate");
  return {
    resolveMaxStreamingBitrate: jest.fn(actual.resolveMaxStreamingBitrate),
  };
});
let mockPlayer: NativePlayerDoubleState = createNativePlayerDoubleState();
jest.mock("@/modules/mpv-player/src/NativePlayerModule", () => ({
  __esModule: true,
  NativePlayerNativeModule:
    require("@/test-utils/nativePlayer").nativePlayerDoubleModule(
      () => mockPlayer,
    ),
}));

const item = {
  Id: "item-1",
  Name: "Film",
  Type: "Movie",
  RunTimeTicks: 60 * JELLYFIN_TICKS_PER_SECOND,
  UserData: { PlaybackPositionTicks: 0 },
} as never;
// The item page always has a quality: Auto, the default, unless one is picked.
const selectedOptions = { bitrate: { key: "Auto", value: undefined } } as never;

// The server the TV was handed with the load: a cast takes its turn while Auto may still measure.
const castSession = async (call = 0) =>
  jest.mocked(loadOnReceiver).mock.calls[call][0];

beforeEach(() => {
  mockTarget = connectedTo(mockSalon);
  mockSession = { id: "session-1" };
  mockRemotePlayback = NO_REMOTE_PLAYBACK;
  getDefaultStore().set(
    apiAtom as never,
    { basePath: "https://jellyfin.example.com" } as never,
  );
  mockOffline = false;
  mockDownloaded = undefined;
  mockShowModal.mockClear();
  jest.spyOn(Alert, "alert").mockClear();
  mockPlayMedia.mockClear();
  mockFilmInWindow = null;
  mockReturnToPlayer.mockClear();
  mockClosePictureInPicture.mockClear();
  mockShowActionSheet.mockClear();
  mockInGroup = false;
  mockTargetListeners.clear();
  getDefaultStore().set(userAtom as never, { Id: "user-1" } as never);
  getDefaultStore().set(settingsAtom as never, mockSettings as never);
  getDefaultStore().set(effectiveSettingsAtom as never, mockSettings as never);
  mockPlayer = createNativePlayerDoubleState();
  mockPlayer.remoteUpdateAnswer = false;
  // A send the TV did not take stays in the store as one on its way, which the next spec's remote would wait for.
  getDefaultStore().set(remotePlayAtom, null);
});

// The refetch of the item put a server round trip between the tap and the player; a complete item goes over as it is.
test("Play here hands a complete item to the player as complete", async () => {
  mockTarget = mockNoTarget;
  await render(
    <PlayButton item={item} selectedOptions={selectedOptions} itemIsComplete />,
  );
  await act(async () => fireEvent.press(screen.getByLabelText("common.play")));
  expect(mockPlayMedia).toHaveBeenCalledWith(expect.anything(), {
    item,
    itemIsComplete: true,
  });
});

// The page is online, so its item is the server's: the download plays with the item it was saved with.
test("playing the downloaded copy does not hand it the server's item as complete", async () => {
  mockTarget = mockNoTarget;
  mockDownloaded = { item };
  await render(
    <PlayButton item={item} selectedOptions={selectedOptions} itemIsComplete />,
  );
  await act(async () => fireEvent.press(screen.getByLabelText("common.play")));
  const buttons = jest.mocked(Alert.alert).mock.calls[0][2];
  await act(async () => buttons?.[0].onPress?.());
  expect(mockPlayMedia).toHaveBeenCalledWith(
    expect.objectContaining({ offline: true }),
    { item },
  );
});

describe("Play before the complete item arrived", () => {
  const complete = { ...(item as object), Overview: "complete" };
  let resolveLoad: (value: typeof complete | null) => void;
  let rejectLoad: (error: Error) => void;
  const loadCompleteItem = jest.fn(
    () =>
      new Promise<typeof complete | null>((resolve, reject) => {
        resolveLoad = resolve;
        rejectLoad = reject;
      }),
  );
  const press = () =>
    act(async () => fireEvent.press(screen.getByLabelText("common.play")));
  const renderWaiting = () =>
    render(
      <PlayButton
        item={item}
        selectedOptions={selectedOptions}
        loadCompleteItem={loadCompleteItem}
      />,
    );
  beforeEach(() => {
    mockTarget = mockNoTarget;
    loadCompleteItem.mockClear();
  });

  test("waits, then plays with the complete item", async () => {
    await renderWaiting();
    await press();
    expect(mockPlayMedia).not.toHaveBeenCalled();
    await act(async () => resolveLoad(complete));
    expect(mockPlayMedia).toHaveBeenCalledWith(expect.anything(), {
      item: complete,
      itemIsComplete: true,
    });
  });

  test("plays without the item when the wait fails, so the player fetches it", async () => {
    await renderWaiting();
    await press();
    await act(async () => rejectLoad(new Error("offline")));
    expect(mockPlayMedia).toHaveBeenCalledTimes(1);
    expect(mockPlayMedia).toHaveBeenCalledWith(expect.anything(), { item });
  });

  test("a newer play choice while waiting keeps its place: nothing plays afterwards", async () => {
    await renderWaiting();
    await press();
    choosePlay();
    await act(async () => resolveLoad(complete));
    expect(mockPlayMedia).not.toHaveBeenCalled();
  });

  test("leaving the page while waiting plays nothing once the item arrives", async () => {
    const { unmount } = await renderWaiting();
    await press();
    await act(async () => unmount());
    await act(async () => {
      resolveLoad(complete);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockPlayMedia).not.toHaveBeenCalled();
  });

  test("stops waiting after a while and leaves the item to the player", async () => {
    jest.useFakeTimers();
    try {
      await renderWaiting();
      await press();
      await act(async () => {
        jest.advanceTimersByTime(PLAY_ITEM_WAIT_LIMIT - 1);
      });
      expect(mockPlayMedia).not.toHaveBeenCalled();
      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(mockPlayMedia).toHaveBeenCalledWith(expect.anything(), { item });
      await act(async () => resolveLoad(complete));
      expect(mockPlayMedia).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  // The season carousel and the next episode button swap the page's item under the same button.
  test("another episode picked while waiting drops the press and can be played", async () => {
    const { rerender } = await renderWaiting();
    await press();
    const next = { ...(item as object), Id: "item-2" } as never;
    await rerender(
      <PlayButton
        item={next}
        selectedOptions={selectedOptions}
        itemIsComplete
      />,
    );
    await press();
    await act(async () => resolveLoad(complete));
    expect(mockPlayMedia).toHaveBeenCalledTimes(1);
    expect(mockPlayMedia).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: "item-2" }),
      { item: next, itemIsComplete: true },
    );
  });

  test("a second tap while waiting does not play twice", async () => {
    await renderWaiting();
    await press();
    await press();
    await act(async () => resolveLoad(complete));
    expect(loadCompleteItem).toHaveBeenCalledTimes(1);
    expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  });

  // The remote player fetches no item, and the TV gets the item's id: there is nothing to wait for.
  test("with a TV connected the remote player opens without the wait", async () => {
    mockTarget = connectedTo(mockSalon);
    await renderWaiting();
    await press();
    expect(loadCompleteItem).not.toHaveBeenCalled();
    expect(mockPlayer.remotePresented).toHaveLength(1);
    expect(loadOnReceiver).toHaveBeenCalledTimes(1);
  });
});

// A press took 1 to 8 s to show anything: the speed test, the server's PlaybackInfo and the player's present run with
// no sign. The button holds a busy state, after a short delay, until the player is on screen or the press is over.
describe("Play button while its press is starting", () => {
  let finishPlay: (value?: unknown) => void;
  const pendingPlay = () =>
    mockPlayMedia.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishPlay = resolve;
        }) as never,
    );
  const button = () => screen.getByLabelText("common.play");
  const press = () => act(async () => fireEvent.press(button()));
  const wait = (ms: number) =>
    act(async () => {
      jest.advanceTimersByTime(ms);
    });
  const isBusy = () => !!button().props.accessibilityState?.busy;
  const renderButton = (props = {}) =>
    render(
      <PlayButton
        item={item}
        selectedOptions={selectedOptions}
        itemIsComplete
        {...props}
      />,
    );

  beforeEach(() => {
    jest.useFakeTimers();
    mockTarget = mockNoTarget;
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test("shows busy after the delay and not before", async () => {
    pendingPlay();
    await renderButton();
    expect(isBusy()).toBe(false);
    await press();
    await wait(PLAY_STARTING_DELAY - 1);
    expect(isBusy()).toBe(false);
    await wait(1);
    expect(isBusy()).toBe(true);
    // The label and the play icon stay, with the band over them.
    expect(screen.getByTestId("glyph-play")).toBeTruthy();
    expect(screen.getByTestId("play-button-starting-sweep")).toBeTruthy();
  });

  test("a start faster than the delay never shows it", async () => {
    await renderButton();
    await press();
    await wait(PLAY_STARTING_DELAY * 2);
    expect(isBusy()).toBe(false);
    expect(screen.queryByTestId("play-button-starting-sweep")).toBeNull();
  });

  test("clears once the play resolved", async () => {
    pendingPlay();
    await renderButton();
    await press();
    await wait(PLAY_STARTING_DELAY);
    await act(async () => finishPlay(true));
    expect(isBusy()).toBe(false);
    expect(screen.queryByTestId("play-button-starting-sweep")).toBeNull();
  });

  /** Holds the press at its first step towards the TV, closing the phone's picture in picture window. */
  const holdBeforeRemote = () => {
    let release: () => void = () => undefined;
    mockClosePictureInPicture.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    return () => act(async () => release());
  };
  /** Holds the TV's answer to the load. */
  const holdLoad = () => {
    let answer: (result: object) => void = () => undefined;
    (loadOnReceiver as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    return (result: object) => act(async () => answer(result));
  };

  // A rejected play is left to the player's own error report, as before: a spec cannot await it, so the failure
  // here is the one the button says itself, an Alert: the remote player did not open.
  test("clears once the remote player could not open and said so", async () => {
    mockTarget = connectedTo(mockSalon);
    mockPlayer.remoteRefusal = new Error("A player is already presented");
    const release = holdBeforeRemote();
    await renderButton();
    await press();
    await wait(PLAY_STARTING_DELAY);
    expect(isBusy()).toBe(true);
    await release();
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(loadOnReceiver).not.toHaveBeenCalled();
    expect(isBusy()).toBe(false);
  });

  // The remote player is up by then and says it, with Play here: the button only stops being busy.
  test("clears once the TV did not start the load", async () => {
    mockTarget = connectedTo(mockSalon);
    const answer = holdLoad();
    await renderButton();
    await press();
    await wait(PLAY_STARTING_DELAY);
    expect(isBusy()).toBe(true);
    await answer({ outcome: "timedOut" });
    expect(mockPlayer.remoteFailures).toEqual([
      { message: "player.remote_did_not_start", canPlayHere: true },
    ]);
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(isBusy()).toBe(false);
  });

  test("a second tap while starting plays nothing more", async () => {
    pendingPlay();
    await renderButton();
    await press();
    await wait(PLAY_STARTING_DELAY);
    await press();
    expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  });

  test("a second tap before the busy state shows plays nothing more either", async () => {
    pendingPlay();
    await renderButton();
    await press();
    await press();
    expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  });

  test("a newer play choice clears it once the superseded play settles", async () => {
    let resolveLoad: (value: null) => void = () => undefined;
    const loadCompleteItem = jest.fn(
      () =>
        new Promise<null>((resolve) => {
          resolveLoad = resolve;
        }),
    );
    await renderButton({ itemIsComplete: false, loadCompleteItem });
    await press();
    await wait(PLAY_STARTING_DELAY);
    expect(isBusy()).toBe(true);
    await act(async () => {
      choosePlay();
    });
    await act(async () => resolveLoad(null));
    expect(mockPlayMedia).not.toHaveBeenCalled();
    expect(isBusy()).toBe(false);
  });

  test("the wait for the complete item shows the same state, with no spinner", async () => {
    let resolveLoad: (value: null) => void = () => undefined;
    const loadCompleteItem = jest.fn(
      () =>
        new Promise<null>((resolve) => {
          resolveLoad = resolve;
        }),
    );
    await renderButton({ itemIsComplete: false, loadCompleteItem });
    await press();
    await wait(PLAY_STARTING_DELAY);
    expect(isBusy()).toBe(true);
    expect(screen.getByTestId("glyph-play")).toBeTruthy();
    expect(JSON.stringify(screen.toJSON())).not.toContain("ActivityIndicator");
    // It lasts through the play that follows the wait.
    pendingPlay();
    await act(async () => resolveLoad(null));
    expect(isBusy()).toBe(true);
    await act(async () => finishPlay(true));
    expect(isBusy()).toBe(false);
  });

  // The remote player opens at once, over the page: back on it, a press would load the item on the TV again.
  test("a play on the TV holds it until the TV answers", async () => {
    mockTarget = connectedTo(mockSalon);
    const answer = holdLoad();
    await renderButton();
    await press();
    await wait(PLAY_STARTING_DELAY);
    expect(mockPlayer.remotePresented).toHaveLength(1);
    expect(isBusy()).toBe(true);
    await press();
    expect(loadOnReceiver).toHaveBeenCalledTimes(1);
    await answer({ outcome: "loaded" });
    expect(isBusy()).toBe(false);
  });

  // Nothing loads, but the server is asked for the item the TV plays before its remote opens.
  test("opening the remote of what the TV plays holds it until it is up", async () => {
    mockTarget = connectedTo(mockSalon);
    tvPlaysItem();
    const release = holdBeforeRemote();
    await renderButton();
    await press();
    await press();
    await wait(PLAY_STARTING_DELAY);
    expect(isBusy()).toBe(true);
    await press();
    await release();
    expect(mockClosePictureInPicture).toHaveBeenCalledTimes(1);
    expect(mockPlayer.remotePresented).toHaveLength(1);
    expect(loadOnReceiver).not.toHaveBeenCalled();
    expect(isBusy()).toBe(false);
  });

  test("clears once the remote of what the TV plays was refused", async () => {
    mockTarget = connectedTo(mockSalon);
    tvPlaysItem();
    mockPlayer.remoteRefusal = new Error("A player is already presented");
    const release = holdBeforeRemote();
    await renderButton();
    await press();
    await wait(PLAY_STARTING_DELAY);
    expect(isBusy()).toBe(true);
    await release();
    expect(mockPlayer.remotePresented).toEqual([]);
    expect(isBusy()).toBe(false);
  });

  // A stuck TV keeps the send going for up to 30 s: Play here is the way out of it.
  test("Play here takes over a send still on its way", async () => {
    mockTarget = connectedTo(mockSalon);
    const answer = holdLoad();
    await renderButton();
    await press();
    await wait(PLAY_STARTING_DELAY);
    expect(button().props.accessibilityState?.disabled).toBe(false);
    await act(async () => fireEvent(button(), "longPress"));
    const [, choose] = mockShowActionSheet.mock.calls[0];
    pendingPlay();
    await act(async () => choose(0));
    expect(mockPlayMedia).toHaveBeenCalledTimes(1);
    // The send that ends late does not end the play that took over.
    await answer({ outcome: "loaded" });
    expect(isBusy()).toBe(true);
    await act(async () => finishPlay(true));
    expect(isBusy()).toBe(false);
  });
});

// Every build: our remote player opens over the item and the TV loads through the session's engine.
test("Play with a TV connected opens the remote player", async () => {
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () => fireEvent.press(screen.getByLabelText("common.play")));
  expect(mockPlayer.remotePresented).toHaveLength(1);
  expect(jest.mocked(loadOnReceiver).mock.calls[0][1]).toMatchObject({
    items: [{ id: "item-1" }],
  });
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

// The item page loads its item without media sources and keeps the chosen one apart: the remote menus come from it.
test("the remote player offers the tracks of the chosen source", async () => {
  const mediaSource = {
    Id: "source-1",
    MediaStreams: [
      { Type: "Audio", Index: 1, Codec: "aac", Language: "eng" },
      { Type: "Audio", Index: 2, Codec: "aac", Language: "fra" },
      { Type: "Subtitle", Index: 3, Codec: "subrip", Language: "eng" },
    ],
  };
  await render(
    <PlayButton
      item={item}
      selectedOptions={
        {
          bitrate: { key: "Auto", value: undefined },
          mediaSource,
          audioIndex: 2,
          subtitleIndex: 3,
        } as never
      }
    />,
  );
  await act(async () => fireEvent.press(screen.getByLabelText("common.play")));
  const config = mockPlayer.remotePresented[0] as {
    tracks?: { audio: unknown[]; subtitles: unknown[] };
  };
  expect(config.tracks?.audio).toHaveLength(2);
  expect(config.tracks?.subtitles.length).toBeGreaterThan(1);
});

// The glyph is the whole cue: the pill used to also mount the library's Cast
// button, transparent, as the Android discovery workaround. The module's
// discovery needs no mounted button, and an invisible tap target in the pill
// would open the Cast dialog instead of playing.
test("a connected receiver shows the cast glyph and no native Cast button", async () => {
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  // The glyph's id is what the bench's flows wait for after picking a receiver.
  expect(screen.getByTestId("play-button-cast")).toBeTruthy();
  expect(screen.getByTestId("glyph-cast")).toBeTruthy();
  expect(screen.queryByTestId("native-cast-button")).toBeNull();
});

test("a Play On device shows the devices glyph in its place", async () => {
  mockTarget = connectedTo({ kind: "playon", id: "playon:web", name: "Web" });
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  expect(screen.getByTestId("play-button-cast")).toBeTruthy();
  expect(screen.getByTestId("glyph-devices")).toBeTruthy();
  expect(screen.queryByTestId("glyph-cast")).toBeNull();
});

test("without a receiver the pill carries the play glyph only", async () => {
  mockTarget = mockNoTarget;
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  expect(screen.getByTestId("glyph-play")).toBeTruthy();
  expect(screen.queryByTestId("play-button-cast")).toBeNull();
});

test("a connected target names itself on the button", async () => {
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  expect(screen.getByText("player.play_on")).toBeTruthy();
});

// A receiver's name is the user's: a long one stays on one line inside the pill, cut short, the glyphs beside it.
test("the target's name stays on one line inside the button", async () => {
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  const label = screen.getByText("player.play_on");
  expect(label.props.numberOfLines).toBe(1);
  expect(StyleSheet.flatten(label.props.style).flexShrink).toBe(1);
});

// "Resume · 1h 3…" on a phone of 360 dp: the time is what the label is there to say.
test("the time left is said, and gets smaller before it is cut", async () => {
  mockTarget = mockNoTarget;
  const english = i18next.createInstance();
  await english.init({ lng: "en", resources: { en: { translation: en } } });
  const useTranslation = jest
    .spyOn(jest.requireActual("react-i18next"), "useTranslation")
    .mockReturnValue({ t: english.t, i18n: english } as never);
  const minutes = (count: number) => count * 60 * JELLYFIN_TICKS_PER_SECOND;
  await render(
    <PlayButton
      item={{
        ...(item as object),
        RunTimeTicks: minutes(112),
        UserData: { Key: "item-1", PlaybackPositionTicks: minutes(20) },
      }}
      selectedOptions={selectedOptions}
    />,
  );
  useTranslation.mockRestore();
  const label = screen.getByText("Resume · 1h 32m left");
  expect(label.props.adjustsFontSizeToFit).toBe(true);
  expect(label.props.minimumFontScale).toBeLessThan(1);
});

/** What the TV plays, as native publishes it. */
const receiverPlays = (
  itemId: string,
  phase: RemotePlaybackState["phase"] = "playing",
): RemotePlaybackState => ({
  ...NO_REMOTE_PLAYBACK,
  connected: true,
  phase,
  itemId,
  title: "Film",
});

/** The TV plays item-1, which the server knows: the remote player opens on it as it plays there. */
const tvPlaysItem = () => {
  mockRemotePlayback = receiverPlays("item-1");
  const api = makeApi();
  api.mock
    .onGet(/\/Items\/item-1/)
    .reply(200, { Id: "item-1", Name: "Film", Type: "Movie" });
  api.mock.onGet(/\/MediaSegments\//).reply(200, { Items: [] });
  getDefaultStore().set(apiAtom as never, api as never);
};

// Seen on an iPhone simulator (15/11): Play on the film the TV played loaded it again from the saved position, half a
// minute behind the TV, and opened no remote.
test("Play on the item the receiver plays opens its remote and loads nothing", async () => {
  tvPlaysItem();
  const inProgress = {
    ...(item as object),
    UserData: { PlaybackPositionTicks: 1_818_000_000 },
  } as never;
  await render(
    <PlayButton item={inProgress} selectedOptions={selectedOptions} />,
  );
  await act(async () =>
    fireEvent.press(screen.getByLabelText("item_card.resume_time_left")),
  );
  expect(loadOnReceiver).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(mockPlayer.remotePresented).toHaveLength(1);
  expect(mockPlayer.remotePresented[0]).toMatchObject({
    metadata: { itemId: "item-1" },
  });
  expect(mockPlayer.remotePresented[0]).not.toMatchObject({ reduced: true });
});

test("Play from the start on the item the receiver plays loads nothing either", async () => {
  tvPlaysItem();
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () => fireEvent.press(screen.getByLabelText("common.play")));
  expect(loadOnReceiver).not.toHaveBeenCalled();
  expect(mockPlayer.remotePresented).toHaveLength(1);
});

// Another film left in the window holds the one player native presents: the remote was refused over it, silently.
test("Play on the item the receiver plays closes the picture in picture window first", async () => {
  tvPlaysItem();
  mockFilmInWindow = "item-2";
  mockPlayer.remoteRefusal = new Error("A player is already presented");
  mockClosePictureInPicture.mockImplementationOnce(async () => {
    mockPlayer.remoteRefusal = null;
  });
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () => fireEvent.press(screen.getByLabelText("common.play")));
  expect(mockPlayer.remotePresented).toHaveLength(1);
  expect(loadOnReceiver).not.toHaveBeenCalled();
});

// The title is not the item: another one of the same name loads, and its remote opens.
test("an item of the same title as the receiver's loads and opens the remote", async () => {
  mockRemotePlayback = receiverPlays("item-2");
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () => fireEvent.press(screen.getByLabelText("common.play")));
  expect(loadOnReceiver).toHaveBeenCalledTimes(1);
  expect(mockPlayer.remotePresented).toHaveLength(1);
});

// Finished on the TV, the item is not playing there any more: Play loads it again.
test("an item the receiver finished loads again and opens the remote", async () => {
  mockRemotePlayback = receiverPlays("item-1", "ended");
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () => fireEvent.press(screen.getByLabelText("common.play")));
  expect(loadOnReceiver).toHaveBeenCalledTimes(1);
  expect(mockPlayer.remotePresented).toHaveLength(1);
});

// A long press plays on this device, whatever the TV plays.
test("a long press on the item the receiver plays plays it here", async () => {
  mockRemotePlayback = receiverPlays("item-1");
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent(screen.getByLabelText("common.play"), "longPress"),
  );
  const [, choose] = mockShowActionSheet.mock.calls[0];
  await act(async () => choose(0));
  expect(loadOnReceiver).not.toHaveBeenCalled();
  expect(mockPlayer.remotePresented).toEqual([]);
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
});

// Nothing shows a press until the receiver's first status, a second or so later: a second press then would send the
// item again, and the TV would restart it in a new play session.
test("a second press while the receiver loads sends nothing more", async () => {
  let answer: (outcome: { outcome: string }) => void = () => {};
  (loadOnReceiver as jest.Mock).mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve)),
  );
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  const button = screen.getByLabelText("common.play");
  await act(async () => fireEvent.press(button));
  await act(async () => fireEvent.press(button));
  expect(loadOnReceiver).toHaveBeenCalledTimes(1);

  // Once it answered, the next press is a new send.
  await act(async () => answer({ outcome: "loaded" }));
  await act(async () => fireEvent.press(button));
  expect(loadOnReceiver).toHaveBeenCalledTimes(2);
});

// Another episode picked on the page keeps this button, and the send still out was for the one before it.
test("another episode picked while the receiver loads can be sent, once", async () => {
  const answers: ((outcome: { outcome: string }) => void)[] = [];
  const load = jest.mocked(loadOnReceiver as jest.Mock);
  for (let send = 0; send < 2; send++) {
    load.mockImplementationOnce(
      () => new Promise((resolve) => answers.push(resolve)),
    );
  }
  const view = await render(
    <PlayButton item={item} selectedOptions={selectedOptions} />,
  );
  const button = () => screen.getByLabelText("common.play");
  await act(async () => fireEvent.press(button()));
  await view.rerender(
    <PlayButton
      item={{ ...(item as object), Id: "item-2" } as never}
      selectedOptions={selectedOptions}
    />,
  );
  await act(async () => fireEvent.press(button()));
  expect(load).toHaveBeenCalledTimes(2);
  expect(load.mock.calls[1][1]).toMatchObject({ items: [{ id: "item-2" }] });

  // The first send's answer does not open the way for a second one of this episode.
  await act(async () => answers[0]({ outcome: "loaded" }));
  await act(async () => fireEvent.press(button()));
  expect(load).toHaveBeenCalledTimes(2);
  await act(async () => answers[1]({ outcome: "loaded" }));
});

// One Play action: no "Chromecast / Device" choice any more.
test("a press plays on the connected target", async () => {
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () => fireEvent.press(screen.getByLabelText("common.play")));
  expect(loadOnReceiver).toHaveBeenCalledTimes(1);
  expect(mockShowActionSheet).not.toHaveBeenCalled();
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

// The item page's quality is this device's: a cast plays at the remote quality.
test("PlayButton sends the remote quality", async () => {
  const localQuality = {
    bitrate: { key: "1 Mb/s", value: 1_000_000 },
  } as never;
  await render(<PlayButton item={item} selectedOptions={localQuality} />);
  await act(async () => fireEvent.press(screen.getByLabelText("common.play")));
  expect(await castSession()).toMatchObject({ maxBitrate: 4_000_000 });
});

test("a long press offers to play here", async () => {
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent(screen.getByLabelText("common.play"), "longPress"),
  );
  const [options, choose] = mockShowActionSheet.mock.calls[0];
  expect(options.options).toEqual(["player.play_here", "common.cancel"]);
  expect(options.options).not.toContain("Chromecast");
  await act(async () => choose(0));
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  expect(loadOnReceiver).not.toHaveBeenCalled();
});

test("without a target a press plays here and a long press offers nothing", async () => {
  mockTarget = mockNoTarget;
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent(screen.getByLabelText("common.play"), "longPress"),
  );
  await act(async () => fireEvent.press(screen.getByLabelText("common.play")));
  expect(mockShowActionSheet).not.toHaveBeenCalled();
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  expect(loadOnReceiver).not.toHaveBeenCalled();
});

// A press held long is a press when there is nothing else to offer: with a long press handler, the touchable
// would hand it to that handler instead, and nothing would play.
test("without a target a held press plays, as a tap does", async () => {
  mockTarget = mockNoTarget;
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await userEvent.setup().longPress(screen.getByLabelText("common.play"));
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
});

// The page's position is the one saved before the film: asking where to resume, or loading it again, would take the
// viewer back there.
test("Play on the film in the picture in picture window goes back to it as it is", async () => {
  mockTarget = mockNoTarget;
  mockFilmInWindow = "item-1";
  const inProgress = {
    ...(item as object),
    UserData: { PlaybackPositionTicks: 1_818_000_000 },
  } as never;
  await render(
    <PlayButton item={inProgress} selectedOptions={selectedOptions} />,
  );
  await act(async () =>
    fireEvent.press(screen.getByLabelText("item_card.resume_time_left")),
  );
  expect(mockReturnToPlayer).toHaveBeenCalledWith("item-1");
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

test("Play on another film than the window's plays it", async () => {
  mockTarget = mockNoTarget;
  mockFilmInWindow = "item-2";
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () => fireEvent.press(screen.getByLabelText("common.play")));
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
});

// The phone's window would play on beside the TV.
test("a press that plays on the TV closes the picture in picture window first", async () => {
  mockFilmInWindow = "item-1";
  mockClosePictureInPicture.mockImplementationOnce(async () => {
    expect(loadOnReceiver).not.toHaveBeenCalled();
  });
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () => fireEvent.press(screen.getByLabelText("common.play")));
  expect(mockReturnToPlayer).not.toHaveBeenCalled();
  expect(mockClosePictureInPicture).toHaveBeenCalledTimes(1);
  expect(loadOnReceiver).toHaveBeenCalledTimes(1);
});

test("while connecting the button says so", async () => {
  mockTarget = { ...connectedTo(mockSalon), state: "connecting" };
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  expect(screen.getByText("player.connecting_to")).toBeTruthy();
});

// A download cannot be cast: it plays here, and the button says why.
test("a download with a target plays here and says why", async () => {
  mockOffline = true;
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  expect(screen.getByText("player.download_plays_here")).toBeTruthy();
});

// The button announces the target, so the phone's copy of the item does not
// turn the press into a question: only a play here can use it.
test("a downloaded item opened online plays on the target without asking", async () => {
  mockDownloaded = { item };
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () => fireEvent.press(screen.getByLabelText("common.play")));
  expect(loadOnReceiver).toHaveBeenCalledTimes(1);
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(mockShowModal).not.toHaveBeenCalled();
});

test("a play here of a downloaded item still asks which copy to play", async () => {
  mockDownloaded = { item };
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent(screen.getByLabelText("common.play"), "longPress"),
  );
  const [, choose] = mockShowActionSheet.mock.calls[0];
  await act(async () => choose(0));
  expect(Alert.alert).toHaveBeenCalledWith(
    "player.downloaded_file_title",
    "player.downloaded_file_message",
    expect.anything(),
  );
  expect(loadOnReceiver).not.toHaveBeenCalled();
});

// With a TV connected the page has the progress of the version chosen for it, which is not the download's.
test("a play here of a downloaded item starts where the download was left", async () => {
  const minutes = (count: number) =>
    ({
      ...(item as object),
      UserData: { PlaybackPositionTicks: count * 600_000_000, Key: "" },
    }) as typeof item;
  mockDownloaded = { item: minutes(5) };
  await render(
    <PlayButton item={minutes(20)} selectedOptions={selectedOptions} />,
  );
  await act(async () =>
    fireEvent(screen.getByLabelText("item_card.resume_time_left"), "longPress"),
  );
  const [, choose] = mockShowActionSheet.mock.calls[0];
  await act(async () => choose(0));
  // Go on from there, then the downloaded file.
  const alerts = jest.mocked(Alert.alert).mock.calls;
  await act(async () => alerts[0][2]?.[2].onPress?.());
  await act(async () => alerts[1][2]?.[0].onPress?.());
  const [request] = mockPlayMedia.mock.calls[0] as unknown[];
  expect(request).toMatchObject({
    offline: true,
    playbackPositionTicks: 5 * 600_000_000,
  });
});

const connectingTo = (target: object) => ({
  ...connectedTo(target),
  state: "connecting",
});
const press = () =>
  act(async () => fireEvent.press(screen.getByLabelText("common.play")));

test("a press while connecting casts once connected", async () => {
  mockTarget = connectingTo(mockSalon);
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  expect(loadOnReceiver).not.toHaveBeenCalled();
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(loadOnReceiver).toHaveBeenCalledTimes(1);
});

// The connection would move the phone's music to the receiver: a press held from its wait to its send keeps it off.
test("a press while connecting is held until its send went out", async () => {
  let answer: (outcome: { outcome: string }) => void = () => {};
  (loadOnReceiver as jest.Mock).mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve)),
  );
  mockTarget = connectingTo(mockSalon);
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  expect(isPressForTargetHeld()).toBe(true);
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(loadOnReceiver).toHaveBeenCalledTimes(1);
  expect(isPressForTargetHeld()).toBe(true);

  await act(async () => answer({ outcome: "loaded" }));
  expect(isPressForTargetHeld()).toBe(false);
});

test("a press that waited in vain is released", async () => {
  mockTarget = connectingTo(mockSalon);
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  expect(isPressForTargetHeld()).toBe(true);
  await act(async () => emitTarget(mockNoTarget));
  expect(isPressForTargetHeld()).toBe(false);
});

// The quality is read when the load goes: one saved while the press waited is the one the receiver gets.
test("a press waiting for the receiver plays at the quality saved meanwhile", async () => {
  mockTarget = connectingTo(mockSalon);
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  await act(async () =>
    getDefaultStore().set(
      effectiveSettingsAtom as never,
      {
        ...mockSettings,
        remotePlaybackQuality: {
          ...mockSettings.remotePlaybackQuality,
          byTarget: { "device-a": "1 Mb/s" },
        },
      } as never,
    ),
  );
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(await castSession()).toMatchObject({ maxBitrate: 1_000_000 });
});

// The settings page shows the admin's quality: the receiver gets that one, whatever the user had saved.
test("a remote quality the admin locked is the one the receiver gets", async () => {
  getDefaultStore().set(
    effectiveSettingsAtom as never,
    {
      ...mockSettings,
      remotePlaybackQuality: {
        byKind: { cast: "1 Mb/s" },
        byTarget: {},
        known: [],
      },
    } as never,
  );
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  expect(await castSession()).toMatchObject({ maxBitrate: 1_000_000 });
});

// A switch while the press waits is the user's own choice of output: the press plays there, which the
// button names by then, as YouTube and Spotify follow the output.
test("a press waiting for one receiver plays on the one the output switched to", async () => {
  const bedroom = { ...mockSalon, id: "device-b", name: "Bedroom" };
  mockTarget = connectingTo(mockSalon);
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  // A switch ends the old session first, then connects the asked receiver.
  await act(async () =>
    emitTarget({ ...connectingTo(mockSalon), state: "ending" }),
  );
  await act(async () => emitTarget(connectingTo(bedroom)));
  expect(loadOnReceiver).not.toHaveBeenCalled();
  mockSession = { id: "session-bedroom" };
  await act(async () => emitTarget(connectedTo(bedroom)));
  // Bedroom's session, at Bedroom's own quality.
  expect(loadOnReceiver).toHaveBeenCalledTimes(1);
  expect(await castSession()).toMatchObject({
    receiverName: "Bedroom",
    maxBitrate: 2_000_000,
  });
});

// One wait at a time: a second press while it runs adds no second load.
test("a second press while waiting starts nothing more", async () => {
  mockTarget = connectingTo(mockSalon);
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  await press();
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(loadOnReceiver).toHaveBeenCalledTimes(1);
});

// Gone back from the item page: the connection that lands later casts nothing from it.
test("a wait dropped with its button casts nothing", async () => {
  mockTarget = connectingTo(mockSalon);
  const view = await render(
    <PlayButton item={item} selectedOptions={selectedOptions} />,
  );
  await press();
  await act(async () => view.unmount());
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(loadOnReceiver).not.toHaveBeenCalled();
});

// Another episode picked on the page keeps this button: the press was for the one before it.
test("a wait dropped by picking another episode casts nothing, and the new one can be played", async () => {
  mockTarget = connectingTo(mockSalon);
  const view = await render(
    <PlayButton item={item} selectedOptions={selectedOptions} />,
  );
  await press();
  await view.rerender(
    <PlayButton
      item={{ ...(item as object), Id: "item-2" } as never}
      selectedOptions={selectedOptions}
    />,
  );
  await press();
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(loadOnReceiver).toHaveBeenCalledTimes(1);
  expect(jest.mocked(loadOnReceiver).mock.calls[0][1]).toMatchObject({
    items: [{ id: "item-2" }],
  });
});

// Cancel from the sheet ends the connection without an error: nothing plays, and nothing to say.
test("a connection cancelled from the sheet plays nothing and says nothing", async () => {
  mockTarget = connectingTo(mockSalon);
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  await act(async () =>
    emitTarget({ ...connectingTo(mockSalon), state: "ending" }),
  );
  await act(async () => emitTarget(mockNoTarget));
  expect(loadOnReceiver).not.toHaveBeenCalled();
  expect(mockPlayMedia).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
});

test("a connection that fails says so", async () => {
  mockTarget = connectingTo(mockSalon);
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  await act(async () =>
    emitTarget({ ...mockNoTarget, error: "lost", failedTarget: mockSalon }),
  );
  expect(Alert.alert).toHaveBeenCalledWith(
    "player.client_error",
    "cast.output.failed",
  );
  expect(loadOnReceiver).not.toHaveBeenCalled();
});

// The account that pressed Play is the one whose item and token the receiver gets.
test("a sign-out while waiting plays nothing on the receiver", async () => {
  mockTarget = connectingTo(mockSalon);
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  await act(async () =>
    getDefaultStore().set(userAtom as never, null as never),
  );
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(loadOnReceiver).not.toHaveBeenCalled();
});

// Two servers can hold a user of the same Id: a press on one must not alert
// or cast on the other, or the failure of a connection the next account never
// asked for lands on its screen.
test("a server switch while waiting suppresses the failure alert", async () => {
  getDefaultStore().set(
    userAtom as never,
    { Id: "user-1", ServerId: "server-1" } as never,
  );
  mockTarget = connectingTo(mockSalon);
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  await act(async () =>
    getDefaultStore().set(
      userAtom as never,
      { Id: "user-1", ServerId: "server-2" } as never,
    ),
  );
  await act(async () =>
    emitTarget({ ...mockNoTarget, error: "lost", failedTarget: mockSalon }),
  );
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(loadOnReceiver).not.toHaveBeenCalled();
});

// "Play button" left out which episode, and that it goes on where it was left.
test("a screen reader hears what Play starts", async () => {
  const begun = {
    ...(item as object),
    UserData: { PlaybackPositionTicks: 10 * JELLYFIN_TICKS_PER_SECOND },
  } as never;
  const { rerender } = await render(
    <PlayButton
      item={begun}
      selectedOptions={selectedOptions}
      label='Resume S1 E2'
    />,
  );
  expect(screen.getByRole("button", { name: "Resume S1 E2" })).toBeTruthy();
  await rerender(<PlayButton item={begun} selectedOptions={selectedOptions} />);
  expect(
    screen.getByRole("button", { name: "item_card.resume_time_left" }),
  ).toBeTruthy();
});

// The label stays the button's; its value says where a press plays.
test("a target names itself to screen readers", async () => {
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  expect(screen.getByLabelText("common.play").props.accessibilityValue).toEqual(
    { text: "player.play_on" },
  );
});

test("a screen reader reaches Play here", async () => {
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent(screen.getByLabelText("common.play"), "accessibilityAction", {
      nativeEvent: { actionName: "longpress" },
    }),
  );
  expect(mockShowActionSheet.mock.calls[0][0].options).toEqual([
    "player.play_here",
    "common.cancel",
  ]);
});

// The system still offers the action on a button that takes no touch. Called as it does: fireEvent leaves a disabled
// button alone.
test("a screen reader does not reach Play here while the button is off", async () => {
  await render(
    <PlayButton item={item} selectedOptions={selectedOptions} disabled />,
  );
  const { onAccessibilityAction } = screen.getByLabelText("common.play").props;
  await act(async () =>
    onAccessibilityAction({ nativeEvent: { actionName: "longpress" } }),
  );
  expect(mockShowActionSheet).not.toHaveBeenCalled();
});

// A press that goes to the target leaves the group alone: the group's glyph is for a play here.
test("in a group, a press for the target shows no group glyph", async () => {
  mockInGroup = true;
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  expect(screen.queryByTestId("play-button-syncplay")).toBeNull();
  mockTarget = mockNoTarget;
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  expect(screen.getByTestId("play-button-syncplay")).toBeTruthy();
});

test("a download played from the downloads never casts", async () => {
  mockOffline = true;
  mockDownloaded = { item };
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  expect(mockPlayMedia).toHaveBeenCalledWith(
    expect.objectContaining({ offline: true }),
    expect.anything(),
  );
  expect(loadOnReceiver).not.toHaveBeenCalled();
});

// The load waits for the remote quality's measure: a sign-out by then, or the same user Id on another server, sends
// nothing, or the next account's TV would get the item and token of the one that pressed.
test.each([
  ["a sign-out", null],
  ["a server switch", { Id: "user-1", ServerId: "server-2" }],
])("the load to the receiver goes stale with %s", async (_label, next) => {
  getDefaultStore().set(
    userAtom as never,
    { Id: "user-1", ServerId: "server-1" } as never,
  );
  jest.mocked(resolveMaxStreamingBitrate).mockImplementationOnce(async () => {
    getDefaultStore().set(userAtom as never, next as never);
    return 4_000_000;
  });
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  expect(mockPlayer.remotePresented).toHaveLength(1);
  expect(loadOnReceiver).not.toHaveBeenCalled();
});

// The last choice wins: a play here while a press still waits for the receiver plays here only.
test("a play here while a press waits plays here only", async () => {
  mockTarget = connectingTo(mockSalon);
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  await act(async () =>
    fireEvent(screen.getByLabelText("common.play"), "longPress"),
  );
  const [, choose] = mockShowActionSheet.mock.calls[0];
  await act(async () => choose(0));
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  expect(loadOnReceiver).not.toHaveBeenCalled();
});

test("returning to the film in PiP cancels a press waiting for the receiver", async () => {
  mockTarget = connectingTo(mockSalon);
  mockFilmInWindow = "item-1";
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  expect(isPressForTargetHeld()).toBe(true);
  await act(async () =>
    fireEvent(screen.getByLabelText("common.play"), "longPress"),
  );
  const [, choose] = mockShowActionSheet.mock.calls[0];
  await act(async () => choose(0));
  expect(mockReturnToPlayer).toHaveBeenCalledWith("item-1");
  expect(mockPlayMedia).not.toHaveBeenCalled();
  expect(isPressForTargetHeld()).toBe(false);
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(loadOnReceiver).not.toHaveBeenCalled();
});

// Past the wait, the load still reads the last choice before it sends: a play here by then makes one.
test("a play here while a load to the receiver is on its way keeps it from sending", async () => {
  jest.mocked(resolveMaxStreamingBitrate).mockImplementationOnce(async () => {
    choosePlay();
    return 4_000_000;
  });
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  expect(loadOnReceiver).not.toHaveBeenCalled();
});

// An item page left under another stays mounted, its press still waiting: the choice made on top is the last one.
const other = { ...(item as object), Id: "item-2", Name: "Other" } as never;
const twoPages = () =>
  render(
    <>
      <PlayButton item={item} selectedOptions={selectedOptions} />
      <PlayButton item={other} selectedOptions={selectedOptions} />
    </>,
  );
const playButtons = () => screen.getAllByLabelText("common.play");

test("a play here on another item's page keeps a press waiting here from casting", async () => {
  mockTarget = connectingTo(mockSalon);
  await twoPages();
  await act(async () => fireEvent.press(playButtons()[0]));
  await act(async () => fireEvent(playButtons()[1], "longPress"));
  const [, choose] = mockShowActionSheet.mock.calls[0];
  await act(async () => choose(0));
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  expect(loadOnReceiver).not.toHaveBeenCalled();
});

test("of two pages waiting for the receiver, the last press plays", async () => {
  mockTarget = connectingTo(mockSalon);
  await twoPages();
  await act(async () => fireEvent.press(playButtons()[0]));
  await act(async () => fireEvent.press(playButtons()[1]));
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(loadOnReceiver).toHaveBeenCalledTimes(1);
  expect(jest.mocked(loadOnReceiver).mock.calls[0][1]).toMatchObject({
    items: [{ id: "item-2" }],
  });
});

// Naming no quality would play at the default one: Auto and Max reach the player as themselves.
test.each([
  ["Auto", "auto"],
  ["Max", "max"],
])("a play here hands the player %s as %s", async (key, value) => {
  mockTarget = mockNoTarget;
  await render(
    <PlayButton
      item={item}
      selectedOptions={{ bitrate: { key, value: undefined } } as never}
    />,
  );
  await act(async () => fireEvent.press(screen.getByLabelText("common.play")));
  expect(mockPlayMedia).toHaveBeenCalledWith(
    expect.objectContaining({ itemId: "item-1", bitrateValue: value }),
    { item },
  );
});

// Its name follows what it plays, so the bench's Cast flow finds it by this.
test("keeps one id whatever its name", async () => {
  const { rerender } = await render(
    <PlayButton item={item} selectedOptions={selectedOptions} itemIsComplete />,
  );
  expect(screen.getByTestId("play-button").props.accessibilityLabel).toBe(
    "common.play",
  );
  await rerender(
    <PlayButton
      item={item}
      selectedOptions={selectedOptions}
      itemIsComplete
      label='Resume S1 E2'
    />,
  );
  expect(screen.getByTestId("play-button").props.accessibilityLabel).toBe(
    "Resume S1 E2",
  );
});
