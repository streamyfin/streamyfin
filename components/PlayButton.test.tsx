import {
  act,
  fireEvent,
  render,
  screen,
  userEvent,
} from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { Alert } from "react-native";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import {
  PLAY_ITEM_WAIT_LIMIT,
  PLAY_STARTING_DELAY,
} from "@/constants/Playback";
import {
  loadOnReceiver,
  showExpandedControls,
} from "@/modules/mpv-player/src/cast";
import { userAtom } from "@/providers/JellyfinProvider";
import {
  createNativePlayerDoubleState,
  type NativePlayerDoubleState,
} from "@/test-utils/nativePlayer";
import { effectiveSettingsAtom, settingsAtom } from "@/utils/atoms/settings";
import { castToJellyfinReceiver } from "@/utils/cast/jellyfinReceiver";
import { choosePlay, isPressForTargetHeld } from "@/utils/cast/playTarget";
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
// What the receiver plays, as its last status says.
let mockMediaStatus: object | null = null;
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
  return { Feather: Glyph, Ionicons: Glyph };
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
    currentCastSession: () => mockSession,
    onRemoteTargetChanged: (listener: (state: object) => void) => {
      mockTargetListeners.add(listener);
      return { remove: () => mockTargetListeners.delete(listener) };
    },
    remoteTarget: () => mockTarget,
    loadOnReceiver: jest.fn(async () => ({ outcome: "loaded" })),
    showExpandedControls: jest.fn(),
    CastMediaPlayerState: jest.requireActual(
      "@/modules/mpv-player/src/cast/Cast.types",
    ).CastMediaPlayerState,
    useCastMediaStatus: () => mockMediaStatus,
    useRemoteTarget: () => mockTarget,
  };
});
jest.mock("@/providers/Downloads/database", () => ({
  getDownloadedItemById: () => mockDownloaded,
}));
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({ showModal: mockShowModal, hideModal: jest.fn() }),
}));
jest.mock("@/providers/JellyfinProvider", () => ({
  apiAtom: jest
    .requireActual("jotai")
    .atom({ basePath: "https://jellyfin.example.com" }),
  userAtom: jest.requireActual("jotai").atom({ Id: "user-1" }),
}));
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
jest.mock("@/utils/cast/jellyfinReceiver", () => ({
  castToJellyfinReceiver: jest.fn(async () => ({ status: "loaded" })),
  currentReceiverName: async () => "Salon",
  parseReceiverCustomData: jest.requireActual("@/utils/cast/jellyfinReceiver")
    .parseReceiverCustomData,
  receiverNameFor: jest.requireActual("@/utils/cast/jellyfinReceiver")
    .receiverNameFor,
  toReceiverRequest: jest.requireActual("@/utils/cast/jellyfinReceiver")
    .toReceiverRequest,
}));
// The artwork's color is read natively; the remote screen stays on its neutral here.
jest.mock("@/utils/imageColors", () => ({
  extractImageColor: jest.fn(async () => null),
}));
// Closed unless a spec opens it: these specs are of the cast a release build makes, through the SDK's controls.
let mockRouted = false;
jest.mock("@/utils/cast/remotePlayerGate", () => ({
  remotePlayerRouted: () => mockRouted,
}));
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

// The session the receiver was handed: a cast takes its turn while Auto may still measure.
const castSession = async (call = 0) =>
  await jest.mocked(castToJellyfinReceiver).mock.calls[call][1];

beforeEach(() => {
  mockTarget = connectedTo(mockSalon);
  mockSession = { id: "session-1" };
  mockMediaStatus = null;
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
  (castToJellyfinReceiver as jest.Mock).mockClear();
  jest.mocked(showExpandedControls).mockClear();
  mockRouted = false;
  mockPlayer = createNativePlayerDoubleState();
  mockPlayer.remoteUpdateAnswer = false;
});

// The refetch of the item put a server round trip between the tap and the player; a complete item goes over as it is.
test("Play here hands a complete item to the player as complete", async () => {
  mockTarget = mockNoTarget;
  await render(
    <PlayButton item={item} selectedOptions={selectedOptions} itemIsComplete />,
  );
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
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
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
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
    act(async () =>
      fireEvent.press(screen.getByLabelText("accessibility.play_button")),
    );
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
  const button = () => screen.getByLabelText("accessibility.play_button");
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
    expect(screen.getByTestId("glyph-play-circle")).toBeTruthy();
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

  // A rejected play is left to the player's own error report, as before: a spec cannot await it, so the failure
  // here is the one the button says itself, an Alert.
  test("clears once the play failed and said so", async () => {
    mockTarget = connectedTo(mockSalon);
    let failSend: (value: object) => void = () => undefined;
    (castToJellyfinReceiver as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          failSend = resolve;
        }),
    );
    await renderButton();
    await press();
    await wait(PLAY_STARTING_DELAY);
    expect(isBusy()).toBe(true);
    await act(async () => failSend({ status: "failed", message: "no stream" }));
    expect(Alert.alert).toHaveBeenCalledTimes(1);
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
    expect(screen.getByTestId("glyph-play-circle")).toBeTruthy();
    expect(JSON.stringify(screen.toJSON())).not.toContain("ActivityIndicator");
    // It lasts through the play that follows the wait.
    pendingPlay();
    await act(async () => resolveLoad(null));
    expect(isBusy()).toBe(true);
    await act(async () => finishPlay(true));
    expect(isBusy()).toBe(false);
  });

  test("a play on a Cast target holds it until the send resolves", async () => {
    mockTarget = connectedTo(mockSalon);
    let finishSend: (value: object) => void = () => undefined;
    (castToJellyfinReceiver as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSend = resolve;
        }),
    );
    await renderButton();
    await press();
    await wait(PLAY_STARTING_DELAY);
    expect(isBusy()).toBe(true);
    await press();
    expect(castToJellyfinReceiver).toHaveBeenCalledTimes(1);
    await act(async () => finishSend({ status: "loaded" }));
    expect(isBusy()).toBe(false);
  });

  // A stuck TV keeps the send going for up to 30 s: Play here is the way out of it.
  test("Play here takes over a send still on its way", async () => {
    mockTarget = connectedTo(mockSalon);
    let finishSend: (value: object) => void = () => undefined;
    (castToJellyfinReceiver as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSend = resolve;
        }),
    );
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
    await act(async () => finishSend({ status: "loaded" }));
    expect(isBusy()).toBe(true);
    await act(async () => finishPlay(true));
    expect(isBusy()).toBe(false);
  });
});

// A development build: our remote player opens over the item and the TV loads through the session's engine.
test("with the gate open Play goes to the remote player", async () => {
  mockRouted = true;
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
  expect(mockPlayer.remotePresented).toHaveLength(1);
  expect(jest.mocked(loadOnReceiver).mock.calls[0][1]).toMatchObject({
    items: [{ id: "item-1" }],
  });
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
  expect(showExpandedControls).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

// The item page loads its item without media sources and keeps the chosen one apart: the remote menus come from it.
test("the remote player offers the tracks of the chosen source", async () => {
  mockRouted = true;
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
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
  const config = mockPlayer.remotePresented[0] as {
    tracks?: { audio: unknown[]; subtitles: unknown[] };
  };
  expect(config.tracks?.audio).toHaveLength(2);
  expect(config.tracks?.subtitles.length).toBeGreaterThan(1);
});

// A release build: one sender only, the JS one, and the SDK's controls, until every entry opens ours.
test("with the gate closed Play keeps the SDK's controls", async () => {
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
  expect(castToJellyfinReceiver).toHaveBeenCalledTimes(1);
  expect(showExpandedControls).toHaveBeenCalledTimes(1);
  expect(mockPlayer.remotePresented).toEqual([]);
  expect(loadOnReceiver).not.toHaveBeenCalled();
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

test("without a receiver the pill carries the play glyph only", async () => {
  mockTarget = mockNoTarget;
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  expect(screen.getByTestId("glyph-play-circle")).toBeTruthy();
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
  expect(label.props.style).toEqual(
    expect.arrayContaining([expect.objectContaining({ flexShrink: 1 })]),
  );
});

// A Continue here tapped while the load was on its way is the last choice: the expanded controls stay closed, or they
// would open over the player it presents.
test("a load that lands after a later choice opens no remote", async () => {
  (castToJellyfinReceiver as jest.Mock).mockImplementationOnce(async () => {
    choosePlay();
    return { status: "loaded" };
  });
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
  expect(castToJellyfinReceiver).toHaveBeenCalledTimes(1);
  expect(showExpandedControls).not.toHaveBeenCalled();
});

// A Play here chosen after the PlayNow went out: the receiver's refusal comes later, over the player started here.
test.each([
  ["refuses", { status: "failed", error: "playback_failed" }],
  ["does not answer", { status: "timed_out" }],
])(
  "a load the receiver %s after a later choice says nothing",
  async (_label, outcome) => {
    (castToJellyfinReceiver as jest.Mock).mockImplementationOnce(async () => {
      choosePlay();
      return outcome;
    });
    await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
    await act(async () =>
      fireEvent.press(screen.getByLabelText("accessibility.play_button")),
    );
    expect(castToJellyfinReceiver).toHaveBeenCalledTimes(1);
    expect(Alert.alert).not.toHaveBeenCalled();
  },
);

/** The receiver's status for an item it loaded, as the Jellyfin receiver names it in its custom data. */
const receiverPlays = (itemId: string, playerState = "playing") => ({
  playerState,
  mediaInfo: {
    metadata: { title: "Film" },
    customData: { itemId, playSessionId: `ps-${itemId}` },
  },
});

// Seen on an iPhone simulator (15/11): Play on the film the TV played loaded it again from the saved position, half a
// minute behind the TV, and opened no remote.
test("Play on the item the receiver plays opens its remote and loads nothing", async () => {
  mockMediaStatus = receiverPlays("item-1");
  const inProgress = {
    ...(item as object),
    UserData: { PlaybackPositionTicks: 1_818_000_000 },
  } as never;
  await render(
    <PlayButton item={inProgress} selectedOptions={selectedOptions} />,
  );
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(showExpandedControls).toHaveBeenCalledTimes(1);
});

test("Play from the start on the item the receiver plays loads nothing either", async () => {
  mockMediaStatus = receiverPlays("item-1");
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
  expect(showExpandedControls).toHaveBeenCalledTimes(1);
});

// The title is not the item: another one of the same name loads, and its remote opens.
test("an item of the same title as the receiver's loads and opens the remote", async () => {
  mockMediaStatus = receiverPlays("item-2");
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
  expect(castToJellyfinReceiver).toHaveBeenCalledTimes(1);
  expect(showExpandedControls).toHaveBeenCalledTimes(1);
});

// Finished on the TV, the item is not playing there any more: Play loads it again.
test("an item the receiver finished loads again and opens the remote", async () => {
  mockMediaStatus = receiverPlays("item-1", "idle");
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
  expect(castToJellyfinReceiver).toHaveBeenCalledTimes(1);
  expect(showExpandedControls).toHaveBeenCalledTimes(1);
});

// A long press plays on this device, whatever the TV plays.
test("a long press on the item the receiver plays plays it here", async () => {
  mockMediaStatus = receiverPlays("item-1");
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent(screen.getByLabelText("accessibility.play_button"), "longPress"),
  );
  const [, choose] = mockShowActionSheet.mock.calls[0];
  await act(async () => choose(0));
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
  expect(showExpandedControls).not.toHaveBeenCalled();
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
});

// Nothing shows a press until the receiver's first status, a second or so later: a second press then would send the
// item again, and the TV would restart it in a new play session.
test("a second press while the receiver loads sends nothing more", async () => {
  let answer: (outcome: { status: string }) => void = () => {};
  (castToJellyfinReceiver as jest.Mock).mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve)),
  );
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  const button = screen.getByLabelText("accessibility.play_button");
  await act(async () => fireEvent.press(button));
  await act(async () => fireEvent.press(button));
  expect(castToJellyfinReceiver).toHaveBeenCalledTimes(1);

  // Once it answered, the next press is a new send.
  await act(async () => answer({ status: "loaded" }));
  await act(async () => fireEvent.press(button));
  expect(castToJellyfinReceiver).toHaveBeenCalledTimes(2);
});

// One Play action: no "Chromecast / Device" choice any more.
test("a press plays on the connected target", async () => {
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
  expect(castToJellyfinReceiver).toHaveBeenCalledTimes(1);
  expect(mockShowActionSheet).not.toHaveBeenCalled();
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

// The item page's quality is this device's: a cast plays at the remote quality.
test("PlayButton sends the remote quality", async () => {
  const localQuality = {
    bitrate: { key: "1 Mb/s", value: 1_000_000 },
  } as never;
  await render(<PlayButton item={item} selectedOptions={localQuality} />);
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
  expect(await castSession()).toMatchObject({ maxBitrate: 4_000_000 });
});

test("a long press offers to play here", async () => {
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent(screen.getByLabelText("accessibility.play_button"), "longPress"),
  );
  const [options, choose] = mockShowActionSheet.mock.calls[0];
  expect(options.options).toEqual(["player.play_here", "common.cancel"]);
  expect(options.options).not.toContain("Chromecast");
  await act(async () => choose(0));
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
});

test("without a target a press plays here and a long press offers nothing", async () => {
  mockTarget = mockNoTarget;
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent(screen.getByLabelText("accessibility.play_button"), "longPress"),
  );
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
  expect(mockShowActionSheet).not.toHaveBeenCalled();
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
});

// A press held long is a press when there is nothing else to offer: with a long press handler, the touchable
// would hand it to that handler instead, and nothing would play.
test("without a target a held press plays, as a tap does", async () => {
  mockTarget = mockNoTarget;
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await userEvent
    .setup()
    .longPress(screen.getByLabelText("accessibility.play_button"));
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
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
  expect(mockReturnToPlayer).toHaveBeenCalledWith("item-1");
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

test("Play on another film than the window's plays it", async () => {
  mockTarget = mockNoTarget;
  mockFilmInWindow = "item-2";
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
});

// The phone's window would play on beside the TV.
test("a press that plays on the TV closes the picture in picture window first", async () => {
  mockFilmInWindow = "item-1";
  mockClosePictureInPicture.mockImplementationOnce(async () => {
    expect(castToJellyfinReceiver).not.toHaveBeenCalled();
  });
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
  expect(mockReturnToPlayer).not.toHaveBeenCalled();
  expect(mockClosePictureInPicture).toHaveBeenCalledTimes(1);
  expect(castToJellyfinReceiver).toHaveBeenCalledTimes(1);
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
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
  expect(castToJellyfinReceiver).toHaveBeenCalledTimes(1);
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(mockShowModal).not.toHaveBeenCalled();
});

test("a play here of a downloaded item still asks which copy to play", async () => {
  mockDownloaded = { item };
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent(screen.getByLabelText("accessibility.play_button"), "longPress"),
  );
  const [, choose] = mockShowActionSheet.mock.calls[0];
  await act(async () => choose(0));
  expect(Alert.alert).toHaveBeenCalledWith(
    "player.downloaded_file_title",
    "player.downloaded_file_message",
    expect.anything(),
  );
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
});

const connectingTo = (target: object) => ({
  ...connectedTo(target),
  state: "connecting",
});
const press = () =>
  act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );

test("a press while connecting casts once connected", async () => {
  mockTarget = connectingTo(mockSalon);
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(castToJellyfinReceiver).toHaveBeenCalledTimes(1);
});

// The connection would move the phone's music to the receiver: a press held from its wait to its send keeps it off.
test("a press while connecting is held until its send went out", async () => {
  let answer: (outcome: { status: string }) => void = () => {};
  (castToJellyfinReceiver as jest.Mock).mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve)),
  );
  mockTarget = connectingTo(mockSalon);
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  expect(isPressForTargetHeld()).toBe(true);
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(castToJellyfinReceiver).toHaveBeenCalledTimes(1);
  expect(isPressForTargetHeld()).toBe(true);

  await act(async () => answer({ status: "loaded" }));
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
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
  mockSession = { id: "session-bedroom" };
  await act(async () => emitTarget(connectedTo(bedroom)));
  // Bedroom's session, at Bedroom's own quality.
  expect(castToJellyfinReceiver).toHaveBeenCalledTimes(1);
  expect(jest.mocked(castToJellyfinReceiver).mock.calls[0][0]).toEqual({
    id: "client-of-session-bedroom",
  });
  expect(await castSession()).toMatchObject({ maxBitrate: 2_000_000 });
});

// One wait at a time: a second press while it runs adds no second load.
test("a second press while waiting starts nothing more", async () => {
  mockTarget = connectingTo(mockSalon);
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  await press();
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(castToJellyfinReceiver).toHaveBeenCalledTimes(1);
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
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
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
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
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
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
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
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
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
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
});

// The label stays the button's; its value says where a press plays.
test("a target names itself to screen readers", async () => {
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  expect(
    screen.getByLabelText("accessibility.play_button").props.accessibilityValue,
  ).toEqual({ text: "player.play_on" });
});

test("a screen reader reaches Play here", async () => {
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await act(async () =>
    fireEvent(
      screen.getByLabelText("accessibility.play_button"),
      "accessibilityAction",
      { nativeEvent: { actionName: "longpress" } },
    ),
  );
  expect(mockShowActionSheet.mock.calls[0][0].options).toEqual([
    "player.play_here",
    "common.cancel",
  ]);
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
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
});

// The load reads the receiver before it sends: a sign-out in between sends nothing.
test("the load to the receiver goes stale with the account that pressed", async () => {
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  const isStale = (castToJellyfinReceiver as jest.Mock).mock.calls[0][4] as
    | (() => boolean)
    | undefined;
  const before = isStale?.();
  await act(async () =>
    getDefaultStore().set(userAtom as never, null as never),
  );
  expect(before).toBe(false);
  expect(isStale?.()).toBe(true);
});

// Signing out or switching accounts (including to another server with the same user Id)
// while sendToReceiver is pending suppresses both the remote and failure alerts.
test.each([
  ["signed out", "loaded", null, { status: "loaded" }],
  [
    "signed out",
    "failed",
    null,
    { status: "failed", error: "playback_failed" },
  ],
  [
    "switched user",
    "loaded",
    { Id: "user-2", ServerId: "server-1" },
    { status: "loaded" },
  ],
  [
    "switched user",
    "failed",
    { Id: "user-2", ServerId: "server-1" },
    { status: "failed", error: "playback_failed" },
  ],
  [
    "switched server",
    "loaded",
    { Id: "user-1", ServerId: "server-2" },
    { status: "loaded" },
  ],
  [
    "switched server",
    "failed",
    { Id: "user-1", ServerId: "server-2" },
    { status: "failed", error: "playback_failed" },
  ],
])(
  "when %s while the send is pending (%s), neither remote nor alert opens",
  async (_label, _status, nextUser, outcome) => {
    getDefaultStore().set(
      userAtom as never,
      { Id: "user-1", ServerId: "server-1" } as never,
    );
    let resolveCast: (result: unknown) => void = () => {};
    (castToJellyfinReceiver as jest.Mock).mockImplementationOnce(
      () => new Promise((resolve) => (resolveCast = resolve)),
    );
    await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
    await press();

    const isStale = (castToJellyfinReceiver as jest.Mock).mock.calls[0][4] as
      | (() => boolean)
      | undefined;
    await act(async () =>
      getDefaultStore().set(userAtom as never, nextUser as never),
    );
    expect(isStale?.()).toBe(true);

    await act(async () => resolveCast(outcome));
    expect(showExpandedControls).not.toHaveBeenCalled();
    expect(Alert.alert).not.toHaveBeenCalled();
  },
);

// The send follows the current Cast session: a switch while the load reads the receiver would hand the item to
// the next receiver, at the quality and under the name of this one, and its client would never hear it start.
test("the load to the receiver goes stale with the Cast session it was made for", async () => {
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  const isStale = (castToJellyfinReceiver as jest.Mock).mock.calls[0][4] as
    | (() => boolean)
    | undefined;
  const before = isStale?.();
  mockSession = { id: "session-2" };
  expect(before).toBe(false);
  expect(isStale?.()).toBe(true);
});

// The last choice wins: a play here while a press still waits for the receiver plays here only.
test("a play here while a press waits plays here only", async () => {
  mockTarget = connectingTo(mockSalon);
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  await act(async () =>
    fireEvent(screen.getByLabelText("accessibility.play_button"), "longPress"),
  );
  const [, choose] = mockShowActionSheet.mock.calls[0];
  await act(async () => choose(0));
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
});

test("returning to the film in PiP cancels a press waiting for the receiver", async () => {
  mockTarget = connectingTo(mockSalon);
  mockFilmInWindow = "item-1";
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  expect(isPressForTargetHeld()).toBe(true);
  await act(async () =>
    fireEvent(screen.getByLabelText("accessibility.play_button"), "longPress"),
  );
  const [, choose] = mockShowActionSheet.mock.calls[0];
  await act(async () => choose(0));
  expect(mockReturnToPlayer).toHaveBeenCalledWith("item-1");
  expect(mockPlayMedia).not.toHaveBeenCalled();
  expect(isPressForTargetHeld()).toBe(false);
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
});

// Past the wait, the load still reads the receiver before it sends: a play here by then is the last choice too.
test("a play here while a load to the receiver is on its way keeps it from sending", async () => {
  await render(<PlayButton item={item} selectedOptions={selectedOptions} />);
  await press();
  const isStale = (castToJellyfinReceiver as jest.Mock).mock.calls[0][4] as
    | (() => boolean)
    | undefined;
  const before = isStale?.();
  await act(async () =>
    fireEvent(screen.getByLabelText("accessibility.play_button"), "longPress"),
  );
  const [, choose] = mockShowActionSheet.mock.calls[0];
  await act(async () => choose(0));
  expect(before).toBe(false);
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  expect(isStale?.()).toBe(true);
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
const playButtons = () => screen.getAllByLabelText("accessibility.play_button");

test("a play here on another item's page keeps a press waiting here from casting", async () => {
  mockTarget = connectingTo(mockSalon);
  await twoPages();
  await act(async () => fireEvent.press(playButtons()[0]));
  await act(async () => fireEvent(playButtons()[1], "longPress"));
  const [, choose] = mockShowActionSheet.mock.calls[0];
  await act(async () => choose(0));
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  expect(castToJellyfinReceiver).not.toHaveBeenCalled();
});

test("of two pages waiting for the receiver, the last press plays", async () => {
  mockTarget = connectingTo(mockSalon);
  await twoPages();
  await act(async () => fireEvent.press(playButtons()[0]));
  await act(async () => fireEvent.press(playButtons()[1]));
  await act(async () => emitTarget(connectedTo(mockSalon)));
  expect(castToJellyfinReceiver).toHaveBeenCalledTimes(1);
  expect(castToJellyfinReceiver).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    expect.objectContaining({ items: [other] }),
    expect.anything(),
    expect.any(Function),
  );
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
  await act(async () =>
    fireEvent.press(screen.getByLabelText("accessibility.play_button")),
  );
  expect(mockPlayMedia).toHaveBeenCalledWith(
    expect.objectContaining({ itemId: "item-1", bitrateValue: value }),
    { item },
  );
});
