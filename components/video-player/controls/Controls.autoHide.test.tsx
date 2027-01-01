// When the Classic player's controls leave the screen on their own, on an
// Android phone: the menu is the app's one sheet, only gorhom's is stood in for.
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { type ComponentProps, useState } from "react";
import { AccessibilityInfo } from "react-native";
import type { TestInstance } from "test-renderer";
import { GlobalModal } from "@/components/GlobalModal";
import type { Controls as ControlsComponent } from "@/components/video-player/controls/Controls";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { GlobalModalProvider } from "@/providers/GlobalModalProvider";
import { JotaiQueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { makeSharedValue } from "@/test-utils/reanimated";
import { sheetClosed, sheetGone } from "@/test-utils/reportingSheet";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock(
  "@gorhom/bottom-sheet",
  () => jest.requireActual("@/test-utils/reportingSheet").reportingSheetModule,
);
jest.mock(
  "react-native-awesome-slider",
  () => jest.requireActual("@/test-utils/playerControlsNative").sliderModule,
);
jest.mock(
  "expo-key-event",
  () => jest.requireActual("@/test-utils/playerControlsNative").keyEventModule,
);
jest.mock(
  "expo-router/react-navigation",
  () => jest.requireActual("@/test-utils/expoRouter").reactNavigationModule,
);
const mockVibrate = jest.fn();
jest.mock("@/hooks/useHaptic", () => ({ useHaptic: () => mockVibrate }));
// The buttons are icons with no name of their own.
jest.mock("@expo/vector-icons", () => {
  const Icon = ({ name }: { name: string }) => {
    const { Text } = jest.requireActual("react-native");
    return <Text>{name}</Text>;
  };
  return { Ionicons: Icon, MaterialIcons: Icon };
});
jest.mock("@/modules/system-volume", () => ({
  addSystemVolumeListener: () => ({ remove: () => {} }),
  getSystemVolumeAsync: async () => 0.5,
  hideSystemVolumeIndicator: () => () => {},
  setSystemVolume: () => {},
}));
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock(
  "@/utils/atoms/api",
  () => jest.requireActual("@/test-utils/jellyfinProvider").apiAtomsModule,
);
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock(
  "@/providers/NetworkStatusProvider",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock(
  "@/providers/DownloadProvider",
  () => jest.requireActual("@/test-utils/appProviders").downloadModule,
);
jest.mock("@/hooks/usePlaybackManager", () => ({
  usePlaybackManager: () => ({ nextItem: null, previousItem: null }),
}));
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => undefined,
}));
jest.mock("@/hooks/useOrientation", () => ({
  useOrientation: () => ({ orientation: 1, lockOrientation: jest.fn() }),
}));
jest.mock("@/components/video-player/controls/contexts/VideoContext", () => ({
  useVideoContext: () => ({
    subtitleTracks: [
      { name: "Disable", index: -1, setTrack: () => {} },
      { name: "English", index: 2, setTrack: () => {} },
    ],
    audioTracks: [],
    getSessionPositionTicks: () => 0,
  }),
}));
jest.mock("@/components/video-player/controls/contexts/PlayerContext", () => ({
  usePlayerContext: () => ({
    item: { Id: "film" },
    mediaSource: null,
    downloadedItem: null,
  }),
}));

// Required after the platform is set: the settings read it as they load.
stubReactNative({ OS: "android", isTV: false });
const { Controls } =
  require("@/components/video-player/controls/Controls") as typeof import("@/components/video-player/controls/Controls");

const DELAY = 4000;
const LONG = 20_000;
const RUNTIME = 1440 * JELLYFIN_TICKS_PER_SECOND;

let controlsShown = true;
let showPlayerControls: () => void;
let setPlayer: (
  props: Partial<ComponentProps<typeof ControlsComponent>>,
) => void;

const progress = makeSharedValue(60_000);
const isSeeking = makeSharedValue(false);
const cacheProgress = makeSharedValue(0);

const Player = () => {
  const [showControls, setShowControls] = useState(true);
  const [showTechnicalInfo, setShowTechnicalInfo] = useState(false);
  const [props, setProps] = useState<
    Partial<ComponentProps<typeof ControlsComponent>>
  >({});
  controlsShown = showControls;
  showPlayerControls = () => setShowControls(true);
  setPlayer = (next) => setProps((current) => ({ ...current, ...next }));
  return (
    <GlobalModalProvider>
      <Controls
        {...({
          item: {
            Id: "film",
            Name: "Film",
            Type: "Movie",
            RunTimeTicks: RUNTIME,
            Chapters: [
              { Name: "First", StartPositionTicks: 0 },
              { Name: "Second", StartPositionTicks: RUNTIME / 2 },
            ],
          },
          mediaSource: { Id: "source", RunTimeTicks: RUNTIME },
          isPlaying: true,
          isBuffering: false,
          togglePlay: () => {},
          play: () => {},
          pause: () => {},
          seek: () => {},
          progress,
          isSeeking,
          cacheProgress,
          getTechnicalInfo: async () => ({}),
        } as unknown as ComponentProps<typeof ControlsComponent>)}
        showControls={showControls}
        setShowControls={setShowControls}
        showTechnicalInfo={showTechnicalInfo}
        onToggleTechnicalInfo={() => setShowTechnicalInfo((shown) => !shown)}
        {...props}
      />
      <GlobalModal />
    </GlobalModalProvider>
  );
};

const pass = (ms: number) => act(async () => jest.advanceTimersByTime(ms));
const open = () => render(<Player />, { wrapper: JotaiQueryWrapper });

/** Nothing is open any more: the controls stay for the whole delay, then go. */
const expectWholeDelay = async () => {
  await pass(DELAY - 1);
  expect(controlsShown).toBe(true);
  await pass(1);
  expect(controlsShown).toBe(false);
};
const expectHeld = async () => {
  await pass(LONG);
  expect(controlsShown).toBe(true);
};

const openMenu = () => fireEvent.press(screen.getByText("ellipsis-horizontal"));

/** Told to every view up from the touched one, where fireEvent stops at the first that listens. */
const touch = async (
  touched: TestInstance,
  phase: "Start" | "End" | "Cancel",
  touches: object[] = [],
) => {
  for (let view: TestInstance | null = touched; view; view = view.parent) {
    const listener = view.props[`onTouch${phase}`];
    if (listener) await act(async () => listener({ nativeEvent: { touches } }));
  }
};

beforeEach(() => {
  jest.useFakeTimers();
  mockVibrate.mockClear();
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe("the Classic player's controls", () => {
  // Since the KSPlayer change (#1266) they stayed until a tap on the picture.
  test("leave on their own when nothing is touched", async () => {
    await open();
    await expectWholeDelay();
  });

  test("stay while paused, and get the whole delay once it plays", async () => {
    await open();
    await pass(DELAY - 1);
    await act(async () => setPlayer({ isPlaying: false }));
    await expectHeld();

    await act(async () => setPlayer({ isPlaying: true }));
    await expectWholeDelay();
  });

  test("stay while the film loads", async () => {
    await open();
    await act(async () => setPlayer({ isBuffering: true }));
    await expectHeld();

    await act(async () => setPlayer({ isBuffering: false }));
    await expectWholeDelay();
  });

  test("a touch on a button gives the whole delay again", async () => {
    await open();
    await pass(DELAY - 1);

    // How React Native asks each view on the way down to a touched one.
    await fireEvent(screen.getByText("Film"), "startShouldSetResponderCapture");

    await expectWholeDelay();
  });

  test("stay while the menu is open, until a line is picked", async () => {
    await open();
    await openMenu();
    await expectHeld();
    expect(screen.getByText("English")).toBeTruthy();

    await fireEvent.press(screen.getByText("English"));
    await sheetGone();
    await expectWholeDelay();
  });

  test("stay while the menu is open, until it is swiped away", async () => {
    await open();
    await openMenu();
    await expectHeld();

    await sheetClosed();
    await expectWholeDelay();
  });

  test("stay while the subtitle size panel is open, which stays too", async () => {
    await open();
    await openMenu();
    await fireEvent.press(screen.getByText("1.0×"));
    await sheetGone();

    await expectHeld();
    await fireEvent.press(screen.getByLabelText("common.close"));

    expect(screen.queryByLabelText("common.close")).toBeNull();
    await expectWholeDelay();
  });

  test("stay while the chapter list is open", async () => {
    await open();
    await fireEvent.press(screen.getByLabelText("chapters.open"));
    await expectHeld();

    await fireEvent.press(screen.getByText("Second"));
    await expectWholeDelay();
  });

  test("stay while the technical info is shown, as in the Native player", async () => {
    await open();
    await openMenu();
    await fireEvent.press(screen.getByText("player.menu.show_technical_info"));
    await sheetGone();
    await expectHeld();

    await openMenu();
    await fireEvent.press(screen.getByText("player.menu.hide_technical_info"));
    await sheetGone();
    await expectWholeDelay();
  });

  // The slider says nothing before the finger moves, then takes the touch over:
  // React Native hears it as cancelled.
  test.each([
    ["brightness", 0],
    ["volume", 1],
    ["position", 2],
  ])("stay while a finger holds the %s slider", async (_, index) => {
    await open();
    const slider = screen.getAllByTestId("slider")[index];
    await touch(slider, "Start");
    await expectHeld();

    await fireEvent(slider, "slidingStart");
    await touch(slider, "Cancel");
    await expectHeld();

    await fireEvent(slider, "slidingComplete", 40);
    await expectWholeDelay();
  });

  // The controls leaving under the finger put the normal speed back.
  test("stay while a finger holds the picture to speed the film up", async () => {
    const onHoldSpeedStart = jest.fn();
    const onHoldSpeedEnd = jest.fn();
    await open();
    await act(async () => setPlayer({ onHoldSpeedStart, onHoldSpeedEnd }));
    const picture = screen.getByTestId("player-gesture-overlay");
    // A press with no target never ends.
    const finger = {
      nativeEvent: {},
      currentTarget: { measure: () => {} },
      persist: () => {},
    };
    await touch(picture, "Start");
    await fireEvent(picture, "responderGrant", finger);
    await expectHeld();
    expect(onHoldSpeedStart).toHaveBeenCalledTimes(1);
    expect(onHoldSpeedEnd).not.toHaveBeenCalled();

    await fireEvent(picture, "responderRelease", finger);
    await touch(picture, "End");
    await expectWholeDelay();
    expect(onHoldSpeedEnd).toHaveBeenCalledTimes(1);
  });

  test("stay until the last finger is lifted", async () => {
    await open();
    const picture = screen.getByTestId("player-gesture-overlay");
    await touch(picture, "Start");
    await touch(picture, "Start");
    await touch(picture, "End", [{}]);
    await expectHeld();

    await touch(picture, "End");
    await expectWholeDelay();
  });

  // Issue #1922: they came up with the next episode and never left.
  test("leave on their own once the next episode plays", async () => {
    await open();
    await expectWholeDelay();

    await act(async () => {
      showPlayerControls();
      setPlayer({
        item: { Id: "next", Name: "Next", Type: "Episode" },
        isBuffering: true,
      });
    });
    await expectHeld();

    await act(async () => setPlayer({ isBuffering: false }));
    await expectWholeDelay();
  });

  test("vibrate under a tap, not when they leave on their own", async () => {
    await open();
    await expectWholeDelay();
    expect(mockVibrate).not.toHaveBeenCalled();

    const surface = screen.getByTestId("player-gesture-surface");
    const tap = { nativeEvent: { pageX: 100, pageY: 600, touches: [] } };
    await fireEvent(surface, "touchStart", tap);
    await fireEvent(surface, "touchEnd", tap);
    expect(controlsShown).toBe(true);
    expect(mockVibrate).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByTestId("player-gesture-overlay"));
    expect(controlsShown).toBe(false);
    expect(mockVibrate).toHaveBeenCalledTimes(2);
  });

  // A screen reader moves through the buttons one by one: under it they would
  // leave in the middle of being read.
  test("stay with a screen reader on, and leave again once it is off", async () => {
    let changed: (enabled: boolean) => void = () => {};
    jest
      .spyOn(AccessibilityInfo, "isScreenReaderEnabled")
      .mockResolvedValueOnce(true);
    jest
      .spyOn(AccessibilityInfo, "addEventListener")
      .mockImplementation((event, listener) => {
        if (event === "screenReaderChanged") {
          changed = listener as typeof changed;
        }
        return { remove: () => {} } as ReturnType<
          typeof AccessibilityInfo.addEventListener
        >;
      });
    await open();
    await expectHeld();

    await act(async () => changed(false));
    await expectWholeDelay();
    jest.restoreAllMocks();
  });
});
