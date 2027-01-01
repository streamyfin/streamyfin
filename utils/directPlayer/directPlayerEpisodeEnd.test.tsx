// Spec for app/(auth)/player/direct-player.tsx with the phone's real controls:
// what follows the end of an episode is decided between the two. It lives here
// because Expo Router turns every file under app/ into a route.

import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { AppState } from "react-native";
import DirectPlayerPage from "@/app/(auth)/player/direct-player";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import {
  AUTOPLAY_STARTED_INACTIVE_MS,
  UNREPORTED_END_MS,
} from "@/constants/Playback";
import { StillWatchingPresets } from "@/constants/StillWatching";
import type { MpvPlayerViewProps } from "@/modules";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import { defaultValues, settingsAtom } from "@/utils/atoms/settings";
import {
  markStillWatchingInput,
  recordStillWatchingAutoplay,
  resetStillWatchingSession,
} from "@/utils/stillWatching";

const RUNTIME_S = 300;
const DAY_MS = 24 * 60 * 60 * 1000;

const episode = (Id: string): BaseItemDto => ({
  Id,
  Name: Id,
  Type: "Episode",
  RunTimeTicks: RUNTIME_S * JELLYFIN_TICKS_PER_SECOND,
  MediaSources: [{ Id: `source-${Id}`, MediaStreams: [] }],
});

/** What the router was asked for, and what it has given the page so far. */
let mockParams: Record<string, string> = {};
let mockRoute = mockParams;
const mockRouteListeners = new Set<() => void>();
const mockSetParams = jest.fn((params: Record<string, string>) => {
  mockParams = { ...mockParams, ...params };
});
const mockRouter = {
  setParams: mockSetParams,
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  canGoBack: () => true,
};
const mockNoop = () => {};
let mockPlayerProps: MpvPlayerViewProps | null = null;
const mockPlayer = {
  destroy: jest.fn(async () => {}),
  startPictureInPicture: jest.fn(async () => {}),
  stopPictureInPicture: jest.fn(async () => {}),
  getAudioTracks: jest.fn(async () => []),
  getSubtitleTracks: jest.fn(async () => []),
  setSpeed: jest.fn(async () => {}),
  pause: jest.fn(async () => {}),
  play: jest.fn(),
  seekTo: jest.fn(),
};

jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  // As the router does it: new params come with a render of their own. Read
  // from a plain variable, a render React drops could take them, and lose them.
  useLocalSearchParams: () =>
    jest.requireActual("react").useSyncExternalStore(
      (listener: () => void) => {
        mockRouteListeners.add(listener);
        return () => mockRouteListeners.delete(listener);
      },
      () => mockRoute,
    ),
  usePreventRemove: () => mockNoop,
  unstable_useIsNavigating: () => false,
  useIsFocused: () => true,
  useNavigation: () => ({
    isFocused: () => true,
    getParent: () => ({ addListener: () => () => {} }),
  }),
}));
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => mockRouter,
}));
jest.mock(
  "expo-router/react-navigation",
  () => jest.requireActual("@/test-utils/expoRouter").reactNavigationModule,
);
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock(
  "react-native-safe-area-context",
  () => jest.requireActual("react-native-safe-area-context/jest/mock").default,
);
jest.mock(
  "@/hooks/useNetworkStatus",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  const { makeApi: make } = jest.requireActual("@/test-utils/jellyfinApi");
  const mockApi = make();
  return { apiAtom: atom(mockApi), userAtom: atom({ Id: "user-1" }), mockApi };
});
jest.mock("@/utils/atoms/api", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
  userAtom: jest.requireActual("jotai").atom(null),
}));
jest.mock(
  "@/providers/DownloadProvider",
  () => jest.requireActual("@/test-utils/appProviders").downloadModule,
);
jest.mock("@/providers/InactivityProvider", () => ({
  useInactivity: () => ({
    pauseInactivityTimer: mockNoop,
    resumeInactivityTimer: mockNoop,
  }),
}));
jest.mock("@/hooks/useOrientation", () => ({
  useOrientation: () => ({
    lockOrientation: mockNoop,
    unlockOrientation: mockNoop,
  }),
}));
let mockNextItems: Record<string, BaseItemDto> = {};
jest.mock("@/hooks/usePlaybackManager", () => ({
  usePlaybackManager: ({ item }: { item?: BaseItemDto | null }) => ({
    saveLocalPlaybackProgress: mockNoop,
    reportRemotePlaybackProgress: async () => {},
    nextItem: mockNextItems[item?.Id ?? ""] ?? null,
    previousItem: null,
  }),
}));
jest.mock("@/hooks/useRevalidatePlaybackProgressCache", () => ({
  useInvalidatePlaybackProgressCache: () => mockNoop,
}));
jest.mock("@/hooks/useWebsockets", () => ({ useWebSocket: () => {} }));
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => "12.0.0",
}));
jest.mock("@/utils/jellyfin/media/getStreamUrl", () => ({
  getStreamUrl: async ({ item }: { item: { Id: string } }) => ({
    mediaSource: { Id: `source-${item.Id}`, MediaStreams: [] },
    sessionId: `session-${item.Id}`,
    url: `https://jellyfin.example.com/Videos/${item.Id}/stream.mkv`,
  }),
}));
jest.mock(
  "expo-key-event",
  () => jest.requireActual("@/test-utils/playerControlsNative").keyEventModule,
);
jest.mock(
  "react-native-awesome-slider",
  () => jest.requireActual("@/test-utils/playerControlsNative").sliderModule,
);
let mockCenterProps: {
  goToNextChapter: () => void;
  goToPreviousChapter: () => void;
  handleSkipForward: () => void;
} | null = null;
jest.mock("@/components/video-player/controls/CenterControls", () => ({
  CenterControls: (props: typeof mockCenterProps) => {
    mockCenterProps = props;
    return null;
  },
}));
// Its menus are native, and its buttons are not what these tests press.
let mockHeaderProps: {
  goToNextItem: (options: { isAutoPlay?: boolean }) => void;
  startPictureInPicture: () => Promise<void>;
} | null = null;
jest.mock("@/components/video-player/controls/HeaderControls", () => ({
  HeaderControls: (props: typeof mockHeaderProps) => {
    mockHeaderProps = props;
    return null;
  },
}));
jest.mock("@/components/video-player/controls/hooks", () => ({
  useAutoSubtitlesOnMute: () => ({ notice: null, clearNotice: mockNoop }),
  useMuteState: () => ({
    isMuted: false,
    toggleMute: mockNoop,
    reapplyPlayerMute: mockNoop,
  }),
}));
jest.mock("@/components/video-player/VideoPlayerView", () => {
  const React = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    VideoPlayerView: React.forwardRef(
      (props: MpvPlayerViewProps, ref: React.Ref<unknown>) => {
        React.useImperativeHandle(ref, () => mockPlayer);
        mockPlayerProps = props;
        return <View testID='mpv-view' />;
      },
    ),
  };
});

const api: ReturnType<typeof makeApi> = jest.requireMock(
  "@/providers/JellyfinProvider",
).mockApi;

/** The episodes the player asked to go to, in order. */
const episodesAskedFor = () =>
  mockSetParams.mock.calls
    .map(([params]) => params.itemId)
    .filter((itemId) => itemId !== undefined);

const tick = async (position: number) => {
  await act(async () => {
    await mockPlayerProps?.onProgress?.({
      nativeEvent: {
        position,
        duration: RUNTIME_S,
        progress: position / RUNTIME_S,
        cacheSeconds: 0,
      },
    } as Parameters<NonNullable<MpvPlayerViewProps["onProgress"]>>[0]);
  });
};

const announce = async (nativeEvent: {
  isPaused?: boolean;
  isPlaying?: boolean;
  isReadyToSeek?: boolean;
}) => {
  await act(async () => {
    await mockPlayerProps?.onPlaybackStateChange?.({
      nativeEvent,
    } as Parameters<
      NonNullable<MpvPlayerViewProps["onPlaybackStateChange"]>
    >[0]);
  });
};

/** mpv on iOS closed the file: no pause and no last position come with it. */
const reachEnd = async (
  isInPictureInPicture = false,
  isPictureInPictureStarting = false,
) => {
  await act(async () => {
    mockPlayerProps?.onPlaybackEnd?.({
      nativeEvent: { isInPictureInPicture, isPictureInPictureStarting },
    });
  });
};

const windowIsOpen = async (isActive: boolean) => {
  await act(async () => {
    mockPlayerProps?.onPictureInPictureChange?.({ nativeEvent: { isActive } });
  });
};

/** Gives the first episode a chapter to seek to. */
const chapterAt = (seconds: number) => {
  api.mock.onGet(/\/Items\/ep1/).reply(200, {
    ...episode("ep1"),
    Chapters: [0, seconds].map((start) => ({
      StartPositionTicks: start * JELLYFIN_TICKS_PER_SECOND,
    })),
  });
};

/** The router gives the page the episode it was asked for. */
const routeMovesOn = () =>
  act(async () => {
    mockRoute = { ...mockParams };
    for (const listener of mockRouteListeners) listener();
  });

/** Plays the first episode up to `last`, the last position mpv reports. */
const playUpTo = async (last: number, before = [120, 292]) => {
  mockRoute = mockParams;
  await render(<DirectPlayerPage />, { wrapper: QueryWrapper });
  await waitFor(() => expect(screen.getByTestId("mpv-view")).toBeTruthy());
  await act(async () => {
    mockPlayerProps?.onLoad?.({ nativeEvent: { url: "" } });
  });
  await announce({ isPaused: false, isPlaying: true });
  for (const position of before) await tick(position);
  await tick(last);
  mockSetParams.mockClear();
};

/** Drags the slider of the controls to `seconds`. */
const dragTo = async (seconds: number) => {
  const slider = screen.getByTestId("slider");
  await fireEvent(slider, "slidingStart");
  await fireEvent(slider, "slidingComplete", seconds * 1000);
};

beforeEach(() => {
  stubReactNative();
  AppState.currentState = "active";
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "debug").mockImplementation(() => {});
  mockParams = {
    itemId: "ep1",
    audioIndex: "",
    subtitleIndex: "",
    mediaSourceId: "source-ep1",
    bitrateValue: "",
    playbackPosition: "0",
  };
  getDefaultStore().set(settingsAtom, defaultValues);
  resetStillWatchingSession();
  mockNextItems = { ep1: episode("ep2"), ep2: episode("ep3") };
  mockHeaderProps = null;
  mockCenterProps = null;
  mockPlayerProps = null;
  api.mock.reset();
  for (const id of ["ep1", "ep2", "ep3"]) {
    api.mock.onGet(new RegExp(`/Items/${id}`)).reply(200, episode(id));
  }
  // Never answered: no test here is about them.
  api.mock.onGet(/\/MediaSegments\//).reply(() => new Promise(() => {}));
  api.mock.onAny().reply(204);
});

afterEach(() => jest.restoreAllMocks());

describe("on an iPhone, when an episode reaches its end", () => {
  // mpv reports its position once a second at most, so the last one falls
  // short of the end. The countdown waited for a position at the end or for a
  // pause there, and mpv on iOS sends neither: the button froze, almost full.
  test("goes on to the next one, once", async () => {
    await playUpTo(299.2);
    expect(screen.getByText("player.next_episode")).toBeTruthy();
    expect(episodesAskedFor()).toEqual([]);

    await reachEnd();

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  test("goes on once when a position at the end comes with it", async () => {
    await playUpTo(299.2);
    await reachEnd();
    await tick(RUNTIME_S);

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  test("goes on once when a position at the end came before it", async () => {
    await playUpTo(299.2);
    await tick(RUNTIME_S);
    await reachEnd();

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  // At 2x the last position can be two seconds short of the end.
  test("goes on from a last position more than a second short", async () => {
    await playUpTo(298.1);
    await reachEnd();

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  // The end belongs to the stream that reached it: kept for the next one, it
  // would run through a whole season.
  test("plays the next one to its own end", async () => {
    await playUpTo(299.2);
    const endOfFirst = mockPlayerProps?.onPlaybackEnd;
    await reachEnd();
    await routeMovesOn();
    await waitFor(() => expect(mockPlayerProps?.source?.url).toContain("ep2"));
    await announce({ isPaused: false, isPlaying: true });
    await tick(120);
    await tick(299.2);
    await act(async () =>
      endOfFirst?.({
        nativeEvent: {
          isInPictureInPicture: false,
          isPictureInPictureStarting: false,
        },
      }),
    );
    expect(episodesAskedFor()).toEqual(["ep2"]);

    await reachEnd();

    expect(episodesAskedFor()).toEqual(["ep2", "ep3"]);
  });

  // mpv takes a stream the network cut short for one that reached its end.
  test("stays on it when the file ended far from the episode's end", async () => {
    await playUpTo(200);
    await reachEnd();

    expect(episodesAskedFor()).toEqual([]);
  });

  // Another quality opens the episode again where it was, paused as it was: the
  // player starts there, and can end before it reports a position.
  test("waits for a paused viewer after another quality near the end", async () => {
    mockParams = {
      ...mockParams,
      paused: "true",
      playbackPosition: String(299.2 * JELLYFIN_TICKS_PER_SECOND),
    };
    mockRoute = mockParams;
    await render(<DirectPlayerPage />, { wrapper: QueryWrapper });
    await waitFor(() => expect(mockPlayerProps?.source?.autoplay).toBe(false));
    await announce({ isPaused: true, isPlaying: false });
    await announce({ isReadyToSeek: true });
    expect(episodesAskedFor()).toEqual([]);

    await announce({ isPaused: false, isPlaying: true });
    expect(episodesAskedFor()).toEqual([]);
    await reachEnd();

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  // The slider still moves over a file that is closed. Dragged to the last
  // seconds, it is not the end of the episode either.
  test("stays on it when a stream cut short is dragged to its end", async () => {
    await playUpTo(200);
    await reachEnd();
    await tick(292);
    expect(screen.getByText("player.next_episode")).toBeTruthy();

    expect(episodesAskedFor()).toEqual([]);
  });

  // A seek moves the position on screen before the player follows. The end of
  // a stream cut short, already on its way, is not where the seek asked to go.
  test("stays on it when a stream cut short ends as a seek is asked for", async () => {
    chapterAt(292);
    await playUpTo(200, [120]);
    await act(async () => mockCenterProps?.goToNextChapter());
    expect(mockPlayer.seekTo).toHaveBeenCalledWith(292);
    await reachEnd();

    expect(episodesAskedFor()).toEqual([]);
  });

  // Paused, the page shows where the seek was asked to go. The player is still
  // on the keyframe before it, and that is where the stream ended.
  test("stays on it when a paused seek lands short of its end and is cut there", async () => {
    chapterAt(291);
    await playUpTo(200, [120]);
    await announce({ isPaused: true, isPlaying: false });
    await act(async () => mockCenterProps?.goToNextChapter());
    expect(mockPlayer.seekTo).toHaveBeenCalledWith(291);
    await tick(280);
    await reachEnd();

    expect(episodesAskedFor()).toEqual([]);
  });

  // The file can end there before the player reports a position again: it
  // plays further between two reports at a higher speed.
  test.each([
    [298.8, 1, ["ep2"]],
    [297.5, 1, []],
    [297.5, 2, ["ep2"]],
  ])(
    "ended by a seek to %s seconds at %sx, asks for %j",
    async (target, speed, asked) => {
      getDefaultStore().set(settingsAtom, {
        ...defaultValues,
        defaultPlaybackSpeed: speed,
      });
      chapterAt(target);
      await playUpTo(200, [120]);
      await act(async () => mockCenterProps?.goToNextChapter());
      await reachEnd();

      expect(episodesAskedFor()).toEqual(asked);
    },
  );

  // Held down, the player runs at the hold's speed and not at the one set.
  test("goes on after a seek 2.5 seconds from its end, held at 2x", async () => {
    getDefaultStore().set(settingsAtom, {
      ...defaultValues,
      enableHoldToSpeed: true,
      holdToSpeedRate: 2,
    });
    chapterAt(297.5);
    await playUpTo(200, [120]);
    await act(async () => mockCenterProps?.goToNextChapter());
    await fireEvent(screen.getByTestId("player-gesture-overlay"), "longPress");
    await waitFor(() => expect(mockPlayer.setSpeed).toHaveBeenCalledWith(2));
    await reachEnd();

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  // A position from before the seek can still be on its way as it is asked for.
  test("goes on after a seek to its end that a late position follows", async () => {
    chapterAt(298.8);
    await playUpTo(200, [120]);
    await act(async () => mockCenterProps?.goToNextChapter());
    await tick(200.9);
    await reachEnd();

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  // The seek never landed: the player has said since that it plays elsewhere.
  test("stays on it when a stream cut short plays on after a seek to its end", async () => {
    chapterAt(298.8);
    await playUpTo(200, [120]);
    await act(async () => mockCenterProps?.goToNextChapter());
    expect(mockPlayer.seekTo).toHaveBeenCalledWith(298.8);
    jest.spyOn(Date, "now").mockReturnValue(Date.now() + UNREPORTED_END_MS);
    await tick(220);
    await reachEnd();

    expect(episodesAskedFor()).toEqual([]);
  });

  // The last position, near the end, is from before the seek: the stream was
  // cut short back where the seek went.
  test.each([
    ["before", []],
    ["before, one of them late", [292.9]],
  ])(
    "stays on it when a seek back is cut short, all positions from %s",
    async (_when, late) => {
      chapterAt(200);
      await playUpTo(292, [120]);
      await act(async () => mockCenterProps?.goToPreviousChapter());
      expect(mockPlayer.seekTo).toHaveBeenLastCalledWith(200);
      for (const position of late) await tick(position);
      await reachEnd();

      expect(episodesAskedFor()).toEqual([]);
    },
  );

  test("goes on when it plays to its end again after a seek back", async () => {
    chapterAt(200);
    await playUpTo(292, [120]);
    await act(async () => mockCenterProps?.goToPreviousChapter());
    expect(mockPlayer.seekTo).toHaveBeenLastCalledWith(200);
    jest.spyOn(Date, "now").mockReturnValue(Date.now() + 99_200);
    await tick(299.2);
    await reachEnd();

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  test("goes on after a drag into its last second", async () => {
    await playUpTo(200, [120]);
    await dragTo(299.5);
    expect(mockPlayer.seekTo).toHaveBeenLastCalledWith(299.5);
    await reachEnd();

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  test("goes on after a drag to five seconds from its end", async () => {
    await playUpTo(200, [120]);
    await dragTo(295);
    expect(mockPlayer.seekTo).toHaveBeenLastCalledWith(295);
    await tick(295.1);
    await tick(299.1);
    await reachEnd();

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  test("goes on after a skip forward past its end", async () => {
    await playUpTo(285, [120]);
    await act(async () => mockCenterProps?.handleSkipForward());
    expect(mockPlayer.seekTo).toHaveBeenLastCalledWith(315);
    await reachEnd();

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  // Nothing tells such an end from a stream the network cut short.
  test.each([
    ["the last position", null],
    ["a seek", 298.8],
  ])(
    "stays on an episode of unknown length, judged by %s",
    async (_by, target) => {
      const { RunTimeTicks: _, ...unknown } = episode("ep1");
      api.mock.onGet(/\/Items\/ep1/).reply(200, {
        ...unknown,
        Chapters: [0, target ?? 0].map((start) => ({
          StartPositionTicks: start * JELLYFIN_TICKS_PER_SECOND,
        })),
      });
      await playUpTo(200, [120]);
      if (target) {
        await act(async () => mockCenterProps?.goToNextChapter());
        expect(mockPlayer.seekTo).toHaveBeenCalledWith(target);
      }
      await reachEnd();

      expect(episodesAskedFor()).toEqual([]);
    },
  );

  test.each([
    [290, ["ep2"]],
    [289.9, []],
  ])("ended at %s seconds, asks for %j", async (last, asked) => {
    await playUpTo(last, [120]);
    await reachEnd();

    expect(episodesAskedFor()).toEqual(asked);
  });

  test("stays on it with autoplay off", async () => {
    getDefaultStore().set(settingsAtom, {
      ...defaultValues,
      autoPlayNextEpisode: false,
    });
    await playUpTo(299.2);
    await reachEnd();

    expect(episodesAskedFor()).toEqual([]);
  });

  test("stays on it with nothing to play next", async () => {
    mockNextItems = {};
    await playUpTo(299.2);
    await reachEnd();

    expect(episodesAskedFor()).toEqual([]);
  });

  test("leaves the answer to a due Still watching? prompt", async () => {
    resetStillWatchingSession(Date.now() - DAY_MS);
    await playUpTo(299.2);
    await reachEnd();
    expect(episodesAskedFor()).toEqual([]);

    await fireEvent.press(screen.getByText("Continue watching"));

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  // At 2x the last position is too far from the end for the prompt to have
  // come up by itself.
  test("asks Still watching? from a last position far from the end", async () => {
    resetStillWatchingSession(Date.now() - DAY_MS);
    await playUpTo(298.1);
    await reachEnd();

    expect(screen.getByText("Continue watching")).toBeTruthy();
    expect(episodesAskedFor()).toEqual([]);
  });

  // Autoplay counts the episode it leaves: the prompt it makes due is the next
  // one's, and a last position can still come in for this one.
  test("does not ask for the episode it has just left", async () => {
    resetStillWatchingSession(Date.now() - DAY_MS);
    markStillWatchingInput();
    const { episodes } = StillWatchingPresets.default;
    for (let played = 1; played < episodes; played++)
      recordStillWatchingAutoplay();
    await playUpTo(299.2);
    await reachEnd();
    expect(episodesAskedFor()).toEqual(["ep2"]);
    mockPlayer.pause.mockClear();
    await tick(RUNTIME_S);

    expect(screen.queryByText("Continue watching")).toBeNull();
    expect(mockPlayer.pause).not.toHaveBeenCalled();
  });

  // The episode list goes to the one that is playing too.
  test("asks Still watching? after going to the episode already on", async () => {
    mockNextItems = { ep1: episode("ep1") };
    await playUpTo(200, [120]);
    await act(async () => mockHeaderProps?.goToNextItem({}));
    resetStillWatchingSession(Date.now() - DAY_MS);
    await tick(298.1);
    await reachEnd();

    expect(screen.getByText("Continue watching")).toBeTruthy();
  });

  // The file can end before the player has let go of it.
  test("does not go on again after a tap on Next", async () => {
    await playUpTo(299.2);
    await act(async () => mockHeaderProps?.goToNextItem({}));
    await reachEnd();

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  // The router shows the switch a few renders later. An end in between would
  // go on again by itself, and count as an autoplay for Still watching?.
  test("does not go on again before the route follows a tap on Next", async () => {
    const recordAutoplay = jest.spyOn(
      jest.requireActual("@/utils/stillWatching"),
      "recordStillWatchingAutoplay",
    );
    await playUpTo(299.2);
    mockSetParams.mockImplementationOnce(() => {});
    await act(async () => mockHeaderProps?.goToNextItem({}));
    expect(mockParams.itemId).toBe("ep1");
    await reachEnd();

    expect(episodesAskedFor()).toEqual(["ep2"]);
    expect(recordAutoplay).not.toHaveBeenCalled();
  });

  test.each([
    ["in its window", true],
    ["just before its window opens", false],
  ])("ends there %s", async (_when, isInPictureInPicture) => {
    await playUpTo(298.1);
    await act(async () => mockHeaderProps?.startPictureInPicture());
    if (isInPictureInPicture) await windowIsOpen(true);
    await reachEnd(isInPictureInPicture);
    if (!isInPictureInPicture) await windowIsOpen(true);
    expect(mockPlayer.destroy).toHaveBeenCalledTimes(1);

    await windowIsOpen(false);

    expect(screen.getByText("player.next_episode")).toBeTruthy();
    expect(episodesAskedFor()).toEqual([]);
  });

  // The controls come back with the last position already in: no other follows.
  test("goes on when it ends on its way back from its window", async () => {
    await playUpTo(292);
    await windowIsOpen(true);
    await tick(299.2);
    await reachEnd();
    expect(episodesAskedFor()).toEqual([]);

    await windowIsOpen(false);

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  // The controls start from the position in the route, seconds behind the
  // player's, and the file ends before the player reports another one.
  test("goes on when it ends just after its way back from its window", async () => {
    await playUpTo(292);
    await windowIsOpen(true);
    await tick(299.2);
    await windowIsOpen(false);
    await reachEnd();

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  // From the position in the route, the end would be minutes away, and the
  // session long enough by then.
  test("does not ask Still watching? ahead of time on its way back", async () => {
    await playUpTo(292);
    await windowIsOpen(true);
    resetStillWatchingSession(
      Date.now() - (StillWatchingPresets.default.minutes - 1) * 60_000,
    );
    await tick(299.2);
    await windowIsOpen(false);
    await reachEnd();

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  // The controls decide on the prompt, and were not up when it became due.
  test("asks Still watching? when it became due in the window", async () => {
    await playUpTo(200, [120]);
    await windowIsOpen(true);
    resetStillWatchingSession(Date.now() - DAY_MS);
    await tick(299.2);
    await reachEnd();
    await windowIsOpen(false);

    expect(episodesAskedFor()).toEqual([]);
    await fireEvent.press(screen.getByText("Continue watching"));
    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  // iOS opens the window by itself as the viewer goes home. The controls are
  // still up then, and the next episode would take the player from under it.
  describe("while iOS opens its window by itself", () => {
    test("ends there once the window is open", async () => {
      await playUpTo(299.2);
      await reachEnd(false, true);
      expect(episodesAskedFor()).toEqual([]);

      await windowIsOpen(true);

      expect(mockPlayer.destroy).toHaveBeenCalledTimes(1);
      expect(episodesAskedFor()).toEqual([]);
    });

    test("goes on when the window does not open", async () => {
      await playUpTo(299.2);
      await reachEnd(false, true);
      expect(episodesAskedFor()).toEqual([]);

      await windowIsOpen(false);

      expect(episodesAskedFor()).toEqual(["ep2"]);
    });
  });
});

// Home touched in the last second: the file ends before iOS opens its window,
// and autoplay is on its way to an episode that has none. That one played behind
// the other app, sound only (4 times out of 11 on an iPhone).
describe("on an iPhone, when the viewer leaves the app as an episode ends", () => {
  const appBecomes = async (state: "active" | "inactive" | "background") => {
    AppState.currentState = state;
    await act(async () => emitAppState(state));
  };
  const nextOneComesIn = async () => {
    await routeMovesOn();
    await nextOneLoads();
  };
  const nextOneLoads = async () => {
    await waitFor(() => expect(mockPlayerProps?.source?.url).toContain("ep2"));
    await act(async () => {
      mockPlayerProps?.onLoad?.({ nativeEvent: { url: "" } });
    });
  };
  /** mpv gives where it opens with the duration, then where it plays. */
  const nextOnePlays = async (position = 0.1, opensAt = 0) => {
    await announce({ isPaused: false, isPlaying: true });
    await tick(opensAt);
    await tick(position);
  };
  /** The items the server was told of, by the end of the report's path. */
  const reported = (path: string) =>
    api.mock.history.post
      .filter(({ url }) => url?.endsWith(path))
      .map(({ data }) => JSON.parse(data).ItemId);
  const expectEndedAsInItsWindow = async () => {
    expect(mockRouter.back).not.toHaveBeenCalled();
    await appBecomes("active");
    await appBecomes("active");
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  };
  const expectNextOneStillThere = async () => {
    expect(screen.getByTestId("mpv-view")).toBeTruthy();
    expect(mockPlayer.destroy).not.toHaveBeenCalled();
    await appBecomes("active");
    expect(mockRouter.back).not.toHaveBeenCalled();
  };

  test.each(["active", "inactive"] as const)(
    "does not play the next one when it leaves while it loads (app %s at the end)",
    async (atTheEnd) => {
      await playUpTo(299.2);
      await appBecomes(atTheEnd);
      await reachEnd();
      expect(episodesAskedFor()).toEqual(["ep2"]);
      await appBecomes("inactive");
      await appBecomes("background");

      await routeMovesOn();
      await waitFor(() => expect(reported("/Stopped")).toEqual(["ep1"]));
      await act(async () => {});

      expect(screen.queryByTestId("mpv-view")).toBeNull();
      expect(reported("/Sessions/Playing")).toEqual(["ep1"]);
      await expectEndedAsInItsWindow();
    },
  );

  // On a fast network it starts before iOS says the app is in the background.
  test("stops the next one when it started on the way out", async () => {
    await playUpTo(299.2);
    await reachEnd();
    await appBecomes("inactive");
    await nextOneComesIn();
    await nextOnePlays();
    expect(mockPlayer.destroy).not.toHaveBeenCalled();

    await appBecomes("background");

    expect(mockPlayer.destroy).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(reported("/Stopped")).toEqual(["ep1", "ep2"]));
    await expectEndedAsInItsWindow();
  });

  // The controls go on a render after the end, and the app can be gone by then.
  test("does not play the next one when it leaves before autoplay runs", async () => {
    await playUpTo(299.2);
    await act(async () => {
      mockPlayerProps?.onPlaybackEnd?.({
        nativeEvent: {
          isInPictureInPicture: false,
          isPictureInPictureStarting: false,
        },
      });
      AppState.currentState = "background";
      emitAppState("background");
    });

    await routeMovesOn();
    await waitFor(() => expect(reported("/Stopped")).toEqual(["ep1"]));
    await act(async () => {});

    expect(screen.queryByTestId("mpv-view")).toBeNull();
    await expectEndedAsInItsWindow();
  });

  // A position of 0 comes with the duration, before the first image: the
  // episode has no window to go to yet.
  test("does not take a position of 0 for a start", async () => {
    await playUpTo(299.2);
    await reachEnd();
    await nextOneComesIn();
    await tick(0);
    await appBecomes("inactive");
    await appBecomes("background");

    expect(mockPlayer.destroy).toHaveBeenCalledTimes(1);
    await expectEndedAsInItsWindow();
  });

  // iOS says "inactive" for these too, and the viewer has not left.
  test("plays the next one under Control Center, a notification or a call", async () => {
    await playUpTo(299.2);
    await appBecomes("inactive");
    await reachEnd();
    await nextOneComesIn();
    await nextOnePlays();
    await expectNextOneStillThere();
  });

  // It plays by then: leaving is a departure like any other, with its window.
  test.each([
    ["in the app", "active", 0.1],
    ["behind Control Center", "inactive", AUTOPLAY_STARTED_INACTIVE_MS / 1000],
  ] as const)(
    "keeps the next one once it has played %s",
    async (_where, state, position) => {
      await playUpTo(299.2);
      await reachEnd();
      await appBecomes(state);
      await nextOneComesIn();
      await nextOnePlays(position);
      await appBecomes("inactive");
      await appBecomes("background");

      await expectNextOneStillThere();
    },
  );

  // Control Center, or a notification, opened and closed again as it goes on.
  test.each(["before its route comes", "while it loads"])(
    "plays the next one when the app comes back to the front %s",
    async (when) => {
      let answer = () => {};
      api.mock.onGet(/\/Items\/ep2/).reply(
        () =>
          new Promise((resolve) => {
            answer = () => resolve([200, episode("ep2")]);
          }),
      );
      await playUpTo(299.2);
      await reachEnd();
      if (when === "while it loads") await routeMovesOn();
      await appBecomes("inactive");
      await appBecomes("active");
      if (when !== "while it loads") await routeMovesOn();
      expect(mockPlayerProps?.source?.url).toContain("ep1");
      await act(async () => answer());
      await nextOneLoads();
      await nextOnePlays();

      expect(reported("/Sessions/Playing")).toEqual(["ep1", "ep2"]);
      await expectNextOneStillThere();
    },
  );

  // It can open on the image before its resume point, seconds ahead of it.
  test("keeps the next one while it plays up to its resume point", async () => {
    await playUpTo(299.2);
    await reachEnd();
    mockParams.playbackPosition = String(200 * JELLYFIN_TICKS_PER_SECOND);
    await nextOneComesIn();
    expect(mockPlayerProps?.source?.startPosition).toBe(200);
    await nextOnePlays(196, 195);
    await appBecomes("inactive");
    await appBecomes("background");

    await expectNextOneStillThere();
  });

  // Its end can come once the app is away, with the window still opening. If
  // iOS gives that up, the controls are back, behind the other app.
  test("does not play the next one when the window it was opening fails", async () => {
    await playUpTo(299.2);
    await appBecomes("inactive");
    await appBecomes("background");
    await reachEnd(false, true);
    await windowIsOpen(false);

    await routeMovesOn();
    await waitFor(() => expect(reported("/Stopped")).toEqual(["ep1"]));
    await act(async () => {});

    expect(screen.queryByTestId("mpv-view")).toBeNull();
    await expectEndedAsInItsWindow();
  });

  test("keeps the episode the viewer asked for with Next", async () => {
    await playUpTo(299.2);
    await act(async () => mockHeaderProps?.goToNextItem({}));
    await appBecomes("inactive");
    await appBecomes("background");
    await nextOneComesIn();
    await nextOnePlays();

    await expectNextOneStillThere();
  });

  test("keeps the episode asked for with Next just after autoplay went on", async () => {
    await playUpTo(299.2);
    await reachEnd();
    await act(async () => mockHeaderProps?.goToNextItem({}));
    await appBecomes("inactive");
    await appBecomes("background");
    await nextOneComesIn();

    await expectNextOneStillThere();
  });

  // Locked well before the end, with no window: not what this is about.
  test("goes on as before when the app was in the background all along", async () => {
    await playUpTo(292);
    await appBecomes("inactive");
    await appBecomes("background");
    await tick(299.2);
    await reachEnd();
    expect(episodesAskedFor()).toEqual(["ep2"]);
    await nextOneComesIn();
    await nextOnePlays();

    await expectNextOneStillThere();
  });

  test("leaves Android as it was", async () => {
    stubReactNative({ OS: "android" });
    await playUpTo(299.2);
    await announce({ isPaused: true, isPlaying: false });
    expect(episodesAskedFor()).toEqual(["ep2"]);
    await appBecomes("background");
    await nextOneComesIn();

    await expectNextOneStillThere();
  });
});

// What the countdown went by already, and still does.
describe("without an end reported by the player", () => {
  test("a position at the end goes on to the next one, once", async () => {
    await playUpTo(299.2);
    await tick(RUNTIME_S);

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });

  // Android keeps the file open at its end and pauses there.
  test("a pause in the last second goes on to the next one, once", async () => {
    await playUpTo(299.2);
    await announce({ isPaused: true, isPlaying: false });

    expect(episodesAskedFor()).toEqual(["ep2"]);
  });
});
