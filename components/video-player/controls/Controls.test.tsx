import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { Provider } from "jotai";
import { type ReactNode, useEffect } from "react";
import { Alert, AppState, Platform } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { Controls } from "@/components/video-player/controls/Controls";
import { Controls as TVControls } from "@/components/video-player/controls/Controls.tv";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import type { TVRemoteKeyEvent } from "@/hooks/useTVEventHandler";
import type { DownloadedItem } from "@/providers/Downloads/types";
import { clearMmkv } from "@/test-utils/mmkv";
import { JotaiQueryWrapper, QueryWrapper } from "@/test-utils/queryWrapper";
import { makeSharedValue } from "@/test-utils/reanimated";
import { pressTVBack } from "@/test-utils/tvBackPress";
import {
  defaultValues,
  type Settings,
  settingsAtom,
} from "@/utils/atoms/settings";
import { tvOptionModalAtom } from "@/utils/atoms/tvOptionModal";
import { tvSubtitleModalAtom } from "@/utils/atoms/tvSubtitleModal";
import { rememberSeriesTrack } from "@/utils/seriesTrackMemory";
import {
  isStillWatchingDueAtEnd,
  markStillWatchingInput,
  recordStillWatchingAutoplay,
  resetStillWatchingSession,
} from "@/utils/stillWatching";
import { store } from "@/utils/store";

let mockParams: Record<string, string> = {};
/** Whether the player is the top route: false while a TV sheet is over it. */
let mockIsFocused = true;
let mockRemote: (event: TVRemoteKeyEvent) => void = () => undefined;
const mockSetParams = jest.fn();
const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockBack = jest.fn();
/** Whether an animation is over as soon as it starts: the TV's countdown is one. */
let mockAnimationsFinish = false;
/** Ends the last animation started, as its time running out does. */
let mockEndAnimation: () => void = () => {};
/**
 * The end of an animation runs on the UI thread, on copies made as it starts:
 * a ref it reads there still holds what it held then.
 */
const mockOnTheUIThread = (onEnd: (finished: boolean) => void) => {
  const { __closure } = onEnd as unknown as { __closure: object };
  const copies = Object.values(__closure)
    .filter((held) => held && typeof held === "object" && "current" in held)
    .map((ref) => ({ ref, current: ref.current }));
  return () => {
    const live = copies.map(({ ref }) => ref.current);
    for (const { ref, current } of copies) ref.current = current;
    onEnd(true);
    copies.forEach(({ ref }, index) => {
      ref.current = live[index];
    });
  };
};
/** Whether useAppRouter drops a push: the last one has not come back yet. */
let mockPushLocked = false;
const mockHoldInactivity = jest.fn();
const mockCountInactivity = jest.fn();
let mockNextItem: BaseItemDto | null = null;
let mockHeaderProps: any = null;
let mockOffline = true;
let mockDownloadedItem: {
  userData: {
    audioStreamIndex: number;
    subtitleStreamIndex: number;
    isTranscoded: boolean;
  };
} | null = null;
/** The downloads on disk, by item id: the next episode's own file and tracks. */
let mockDownloads: Record<string, unknown> = {};

// The native-module doubles test-utils/perfSetup.ts registers for the perf
// spec that renders Controls.
jest.mock(
  "react-native-safe-area-context",
  () => jest.requireActual("react-native-safe-area-context/jest/mock").default,
);
jest.mock("react-native-reanimated", () => ({
  ...jest.requireActual("@/test-utils/reanimated").reanimatedModule,
  withTiming: (
    toValue: unknown,
    _config: unknown,
    onEnd?: (finished: boolean) => void,
  ) => {
    if (onEnd) mockEndAnimation = mockOnTheUIThread(onEnd);
    if (mockAnimationsFinish) onEnd?.(true);
    return toValue;
  },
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
  "expo-router/react-navigation",
  () => jest.requireActual("@/test-utils/expoRouter").reactNavigationModule,
);
jest.mock("@/modules", () => {
  const { viewStub } = jest.requireActual("@/test-utils/viewStub");
  return {
    HeroCarouselView: viewStub("hero-carousel"),
    isHeroCarouselAvailable: () => true,
    BackgroundDownloader: {
      addStartedListener: () => ({ remove: () => {} }),
      addProgressListener: () => ({ remove: () => {} }),
      addCompleteListener: () => ({ remove: () => {} }),
      addErrorListener: () => ({ remove: () => {} }),
      setLiveActivityEnabled: () => {},
    },
  };
});
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useLocalSearchParams: () => mockParams,
  useIsFocused: () => mockIsFocused,
}));
jest.mock("@/hooks/useTVEventHandler", () => ({
  useTVEventHandler: (handler: typeof mockRemote) => {
    mockRemote = handler;
  },
}));
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({
    setParams: mockSetParams,
    replace: mockReplace,
    push: (href: string) => {
      if (mockPushLocked) return false;
      mockPush(href);
      return true;
    },
    back: mockBack,
  }),
}));
jest.mock("@/providers/InactivityProvider", () => ({
  useInactivity: () => ({
    pauseInactivityTimer: mockHoldInactivity,
    resumeInactivityTimer: mockCountInactivity,
  }),
}));
jest.mock("@/providers/OfflineModeProvider", () => ({
  useOfflineMode: () => mockOffline,
}));
jest.mock("@/hooks/usePlaybackManager", () => ({
  usePlaybackManager: () => ({
    nextItem: mockNextItem,
    previousItem: null,
    reportPlaybackProgress: jest.fn(),
    reportPlaybackStopped: jest.fn(),
  }),
}));
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => undefined,
}));
// Only to get hold of the next-episode handler Controls builds; the handler
// itself (goToNextItem -> goToItemByUser/goToItemCommon) stays real.
jest.mock("@/components/video-player/controls/HeaderControls", () => ({
  HeaderControls: (props: any) => {
    mockHeaderProps = props;
    return null;
  },
}));
// Same doubles as Controls.perf-test.tsx.
jest.mock(
  "expo-key-event",
  () => jest.requireActual("@/test-utils/playerControlsNative").keyEventModule,
);
jest.mock(
  "react-native-awesome-slider",
  () => jest.requireActual("@/test-utils/playerControlsNative").sliderModule,
);
jest.mock("@/components/video-player/controls/contexts/VideoContext", () => ({
  useVideoContext: () => ({ subtitleTracks: [], audioTracks: [] }),
}));
jest.mock("@/components/video-player/controls/contexts/PlayerContext", () => ({
  usePlayerContext: () => ({
    playerRef: { current: null },
    item: {},
    mediaSource: null,
    isVideoLoaded: true,
    tracksReady: true,
    downloadedItem: mockDownloadedItem,
  }),
  usePlayerControls: () => ({
    getSubtitleTracks: async () => null,
    getAudioTracks: async () => null,
    setSubtitleTrack: () => {},
    setAudioTrack: () => {},
    disableSubtitles: () => {},
  }),
}));
jest.mock(
  "@/providers/NetworkStatusProvider",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({
    ...jest
      .requireActual("@/test-utils/appProviders")
      .downloadModule.useDownload(),
    getDownloadedItemById: (id: string) => mockDownloads[id],
  }),
}));
jest.mock(
  "@/providers/GlobalModalProvider",
  () => jest.requireActual("@/test-utils/appProviders").globalModalModule,
);
jest.mock("@/hooks/useOrientation", () => ({
  useOrientation: () => ({ isLandscape: false, orientation: 1 }),
}));
jest.mock("@expo/vector-icons", () => ({
  Ionicons: ({ name }: { name: string }) =>
    jest
      .requireActual("react")
      .createElement(jest.requireActual("react-native").Text, null, name),
}));

const RUNTIME = 1440 * JELLYFIN_TICKS_PER_SECOND;
const video = { Type: "Video" as const, Index: 0, Codec: "h264" };
const audio = {
  Type: "Audio" as const,
  Index: 1,
  Language: "eng",
  Codec: "aac",
};
const subtitle = (Index: number, Language: string) => ({
  Type: "Subtitle" as const,
  Index,
  Language,
  Codec: "subrip",
  DisplayTitle: `${Language} - SUBRIP`,
});
// One release of a show: every episode has the same tracks, subtitles off by
// default.
const release = (Id: string): MediaSourceInfo => ({
  Id,
  Name: "1080p",
  DefaultAudioStreamIndex: 1,
  DefaultSubtitleStreamIndex: -1,
  MediaStreams: [video, audio, subtitle(2, "eng"), subtitle(3, "fre")],
});
const episode = (Id: string): BaseItemDto => ({
  Id,
  Name: Id,
  Type: "Episode",
  SeriesId: "series-1",
  RunTimeTicks: RUNTIME,
  MediaSources: [release(`${Id}-source`)],
});

const mockGoToItem = jest.fn();

const advanceFrom = async (
  route: Record<string, string>,
  played: MediaSourceInfo = release("ep1-source"),
) => {
  mockParams = {
    itemId: "ep1",
    bitrateValue: "",
    playbackPosition: "",
    ...route,
  };
  mockHeaderProps = null;
  await render(
    <Controls
      item={episode("ep1") as any}
      mediaSource={played as any}
      isPlaying={true}
      isBuffering={false}
      showControls={true}
      setShowControls={() => {}}
      togglePlay={() => {}}
      play={() => {}}
      pause={() => {}}
      seek={() => {}}
      onGoToItem={mockGoToItem}
      progress={makeSharedValue(60_000) as any}
      isSeeking={makeSharedValue(false) as any}
      cacheProgress={makeSharedValue(0) as any}
    />,
    { wrapper: JotaiQueryWrapper },
  );
  await waitFor(() => expect(mockHeaderProps?.nextItem).toBeTruthy());
  mockSetParams.mockClear();
  await act(async () => {
    mockHeaderProps.goToNextItem({ isAutoPlay: true });
  });
  return mockSetParams.mock.calls[0]?.[0] as Record<string, string>;
};

beforeEach(() => {
  mockIsFocused = true;
  mockAnimationsFinish = false;
  mockPushLocked = false;
  mockOffline = true;
  mockDownloadedItem = null;
  mockDownloads = {};
  mockNextItem = episode("ep2");
});

describe("TV arrows with a sheet over the player", () => {
  const seek = jest.fn();
  const player = () => (
    <TVControls
      item={episode("ep1")}
      mediaSource={release("ep1-source")}
      isPlaying={true}
      showControls={false}
      setShowControls={() => {}}
      togglePlay={() => {}}
      play={() => {}}
      pause={() => {}}
      seek={seek}
      progress={makeSharedValue(60_000) as unknown as SharedValue<number>}
      isSeeking={makeSharedValue(false) as unknown as SharedValue<boolean>}
      cacheProgress={makeSharedValue(0) as unknown as SharedValue<number>}
    />
  );
  const press = (eventType: string, eventKeyAction = 1) =>
    act(async () =>
      mockRemote({ eventType, eventKeyAction } as TVRemoteKeyEvent),
    );

  beforeEach(() => seek.mockClear());
  afterEach(() => jest.useRealTimers());

  // The sheets are routes over the player: picking a subtitle with the arrows
  // moved the film 10 seconds at each press as well.
  test("seek only once it closes", async () => {
    mockIsFocused = false;
    const { rerender } = await render(player(), { wrapper: JotaiQueryWrapper });
    await press("left");
    expect(seek).not.toHaveBeenCalled();

    mockIsFocused = true;
    await rerender(player());
    await press("left");
    expect(seek).toHaveBeenCalledTimes(1);
  });

  // Tapping a second arrow during a hold loses its release on Android, so the
  // next hold starts on top of it.
  test.each(["longLeft", "longRight"])(
    "stop seeking when it opens, even after %s began twice",
    async (hold) => {
      const { rerender } = await render(player(), {
        wrapper: JotaiQueryWrapper,
      });
      jest.useFakeTimers();
      await press(hold, 0);
      await press(hold, 0);
      seek.mockClear();
      await act(async () => jest.advanceTimersByTime(1000));
      expect(seek).toHaveBeenCalled();

      mockIsFocused = false;
      await rerender(player());
      seek.mockClear();
      await act(async () => jest.advanceTimersByTime(3000));

      expect(seek).not.toHaveBeenCalled();
    },
  );
});

test("TV hands the remote's Pause and Play keys to the page", async () => {
  const setPlayback = jest.fn();
  await render(
    <TVControls
      item={episode("ep1")}
      mediaSource={release("ep1-source")}
      isPlaying={true}
      showControls={false}
      setShowControls={() => {}}
      togglePlay={() => {}}
      setPlayback={setPlayback}
      play={() => {}}
      pause={() => {}}
      seek={() => {}}
      progress={makeSharedValue(60_000) as unknown as SharedValue<number>}
      isSeeking={makeSharedValue(false) as unknown as SharedValue<boolean>}
      cacheProgress={makeSharedValue(0) as unknown as SharedValue<number>}
    />,
    { wrapper: JotaiQueryWrapper },
  );

  for (const eventType of ["pause", "play"]) {
    await act(async () =>
      mockRemote({ eventType, eventKeyAction: 1 } as TVRemoteKeyEvent),
    );
  }

  expect(setPlayback.mock.calls).toEqual([[false], [true]]);
});

// Android gives a key to the focused view only: with none, a Pause pressed
// while the film loads never reached the page.
test("Android TV focuses the play button as the player opens", async () => {
  const os = jest.replaceProperty(Platform, "OS", "android");
  await render(
    <TVControls
      item={episode("ep1")}
      mediaSource={release("ep1-source")}
      isPlaying={false}
      showControls={true}
      setShowControls={() => {}}
      togglePlay={() => {}}
      play={() => {}}
      pause={() => {}}
      seek={() => {}}
      progress={makeSharedValue(0) as unknown as SharedValue<number>}
      isSeeking={makeSharedValue(false) as unknown as SharedValue<boolean>}
      cacheProgress={makeSharedValue(0) as unknown as SharedValue<number>}
    />,
    { wrapper: JotaiQueryWrapper },
  );

  const focused = screen.container.queryAll(
    (node) => node.props.hasTVPreferredFocus === true,
  );
  os.restore();
  expect(focused).toHaveLength(1);
  expect(within(focused[0]).getByText("play")).toBeTruthy();
});

test("TV hands OK on the play button to the page", async () => {
  const onPlayButtonPress = jest.fn();
  const togglePlay = jest.fn();
  await render(
    <TVControls
      item={episode("ep1")}
      mediaSource={release("ep1-source")}
      isPlaying={false}
      showControls={true}
      setShowControls={() => {}}
      togglePlay={togglePlay}
      onPlayButtonPress={onPlayButtonPress}
      play={() => {}}
      pause={() => {}}
      seek={() => {}}
      progress={makeSharedValue(0) as unknown as SharedValue<number>}
      isSeeking={makeSharedValue(false) as unknown as SharedValue<boolean>}
      cacheProgress={makeSharedValue(0) as unknown as SharedValue<number>}
    />,
    { wrapper: JotaiQueryWrapper },
  );

  await fireEvent.press(screen.getByText("play"));

  expect(onPlayButtonPress).toHaveBeenCalledTimes(1);
  expect(togglePlay).not.toHaveBeenCalled();
});

test.each([
  ["phone", Controls],
  ["TV", TVControls],
])(
  "the technical info says what Auto asked for, on the %s",
  async (_, Player) => {
    await render(
      <Player
        item={episode("ep1")}
        mediaSource={release("ep1-source")}
        isPlaying={true}
        isBuffering={false}
        showControls={true}
        setShowControls={() => {}}
        togglePlay={() => {}}
        play={() => {}}
        pause={() => {}}
        seek={() => {}}
        progress={makeSharedValue(60_000) as unknown as SharedValue<number>}
        isSeeking={makeSharedValue(false) as unknown as SharedValue<boolean>}
        cacheProgress={makeSharedValue(0) as unknown as SharedValue<number>}
        showTechnicalInfo
        getTechnicalInfo={async () => ({})}
        autoQuality='Auto, up to 4 Mb/s'
      />,
      { wrapper: JotaiQueryWrapper },
    );

    expect(await screen.findByText("Auto, up to 4 Mb/s")).toBeTruthy();
  },
);

test("TV can turn off subtitles before the track list is ready", async () => {
  const onSubtitleIndexChange = jest.fn();
  await render(
    <TVControls
      item={episode("ep1")}
      mediaSource={release("ep1-source")}
      isPlaying={true}
      showControls={true}
      setShowControls={() => {}}
      togglePlay={() => {}}
      play={() => {}}
      pause={() => {}}
      seek={() => {}}
      progress={makeSharedValue(0) as unknown as SharedValue<number>}
      isSeeking={makeSharedValue(false) as unknown as SharedValue<boolean>}
      cacheProgress={makeSharedValue(0) as unknown as SharedValue<number>}
      subtitleIndex={3}
      onSubtitleIndexChange={onSubtitleIndexChange}
    />,
    { wrapper: JotaiQueryWrapper },
  );
  await fireEvent.press(screen.getByText("text"));

  const sheet = store.get(tvSubtitleModalAtom);
  expect(sheet?.subtitleTracks).toEqual([]);
  await act(async () => sheet?.onDisableSubtitles?.());
  expect(onSubtitleIndexChange).toHaveBeenCalledWith(-1);
});

// A forced original leaves out what it cannot draw: here the French subtitle.
const withoutFrench = (): MediaSourceInfo => ({
  ...release("ep1-source"),
  MediaStreams: [video, audio, subtitle(2, "eng")],
});

test("TV's subtitle list is on off when the stream does not list the pick", async () => {
  await render(
    <TVControls
      item={episode("ep1")}
      mediaSource={withoutFrench()}
      isPlaying={true}
      showControls={true}
      setShowControls={() => {}}
      togglePlay={() => {}}
      play={() => {}}
      pause={() => {}}
      seek={() => {}}
      progress={makeSharedValue(0) as unknown as SharedValue<number>}
      isSeeking={makeSharedValue(false) as unknown as SharedValue<boolean>}
      cacheProgress={makeSharedValue(0) as unknown as SharedValue<number>}
      subtitleIndex={3}
      onSubtitleIndexChange={() => {}}
    />,
    { wrapper: JotaiQueryWrapper },
  );
  await fireEvent.press(screen.getByText("text"));

  expect(store.get(tvSubtitleModalAtom)?.currentSubtitleIndex).toBe(-1);
});

describe("Controls, moving to the next episode", () => {
  // The page writes the position into the same route: told after the router, it
  // could still write the outgoing episode's over the next one's.
  test("tells the page which one before the router", async () => {
    await advanceFrom({});

    expect(mockGoToItem.mock.calls).toEqual([["ep2", true]]);
    expect(mockGoToItem.mock.invocationCallOrder[0]).toBeLessThan(
      mockSetParams.mock.invocationCallOrder[0],
    );
  });

  test("carries a pick the stream does not list", async () => {
    mockOffline = false;

    const next = await advanceFrom(
      { audioIndex: "", subtitleIndex: "3" },
      withoutFrench(),
    );

    expect(next).toEqual(
      expect.objectContaining({ itemId: "ep2", subtitleIndex: "3" }),
    );
  });

  // A download opens with no track in its route: the record says which ones
  // play, and the player shows them. The next episode was handed the route's
  // blank instead, and played without the subtitles the viewer had on.
  test("carries the subtitle a download plays on to the next one", async () => {
    mockDownloadedItem = {
      userData: {
        audioStreamIndex: 1,
        subtitleStreamIndex: 3,
        isTranscoded: false,
      },
    };

    const next = await advanceFrom({
      offline: "true",
      audioIndex: "",
      subtitleIndex: "",
    });

    expect(next).toEqual(
      expect.objectContaining({ itemId: "ep2", subtitleIndex: "3" }),
    );
  });

  test("carries a track picked in the route over the download's", async () => {
    mockDownloadedItem = {
      userData: {
        audioStreamIndex: 1,
        subtitleStreamIndex: 3,
        isTranscoded: false,
      },
    };

    const next = await advanceFrom({
      offline: "true",
      audioIndex: "1",
      subtitleIndex: "-1",
    });

    expect(next).toEqual(
      expect.objectContaining({ itemId: "ep2", subtitleIndex: "-1" }),
    );
  });

  // The next file has a subtitle burned into its video: a text one carried
  // over drew on top of it, and the menu, which holds the burned-in row alone,
  // had no way to turn it off.
  test("plays the next download's burned-in subtitle alone", async () => {
    const image = {
      ...subtitle(2, "eng"),
      Codec: "PGSSUB",
      IsTextSubtitleStream: false,
      DeliveryMethod: "Encode",
    };
    mockDownloads = {
      ep2: {
        mediaSource: {
          ...release("ep2-source"),
          MediaStreams: [video, audio, image, subtitle(3, "fre")],
        },
        userData: {
          audioStreamIndex: 1,
          subtitleStreamIndex: 2,
          isTranscoded: true,
        },
      },
    };

    const next = await advanceFrom({
      offline: "true",
      audioIndex: "1",
      subtitleIndex: "3",
    });

    expect(next).toEqual(
      expect.objectContaining({ itemId: "ep2", subtitleIndex: "2" }),
    );
  });

  // Online, a blank route is no selection to carry: the next episode starts
  // on its own default.
  test("carries nothing from a blank route online", async () => {
    mockOffline = false;
    mockNextItem = {
      ...episode("ep2"),
      MediaSources: [
        { ...release("ep2-source"), DefaultSubtitleStreamIndex: 2 },
      ],
    };

    const next = await advanceFrom({ audioIndex: "", subtitleIndex: "" });

    expect(next).toEqual(
      expect.objectContaining({ itemId: "ep2", subtitleIndex: "2" }),
    );
  });

  // The series memory asks for French. The full track is a .sup next to the video on the server, which the download
  // did not take: chosen, nothing showed and the menu had no row checked.
  test("takes the forced track a download holds over the full one it lacks", async () => {
    const track = (Index: number, extra: object) => ({
      ...subtitle(Index, "fre"),
      ...extra,
    });
    mockDownloads = {
      ep2: {
        mediaSource: {
          ...release("ep2-source"),
          MediaStreams: [
            video,
            audio,
            track(2, { IsExternal: true, DeliveryMethod: "Encode" }),
            track(3, { IsForced: true, DeliveryMethod: "Embed" }),
          ],
        },
        userData: {
          audioStreamIndex: 1,
          subtitleStreamIndex: -1,
          isTranscoded: false,
        },
      },
    };
    rememberSeriesTrack("series-1", { subtitleLang: "fre" });

    try {
      const next = await advanceFrom({
        offline: "true",
        audioIndex: "",
        subtitleIndex: "",
      });

      expect(next).toEqual(
        expect.objectContaining({ itemId: "ep2", subtitleIndex: "3" }),
      );
    } finally {
      clearMmkv();
    }
  });

  // The English file picked for the download never arrived, but the video holds
  // a French track: the record sent the player to a subtitle it does not have.
  test("leaves the recorded subtitle when its file never reached the device", async () => {
    mockDownloads = {
      ep2: {
        mediaSource: {
          ...release("ep2-source"),
          DefaultSubtitleStreamIndex: 3,
          MediaStreams: [
            video,
            audio,
            {
              ...subtitle(2, "eng"),
              DeliveryMethod: "External",
              DeliveryUrl: "/Videos/ep2/subtitles/2/stream.srt",
            },
            { ...subtitle(3, "fre"), DeliveryMethod: "Embed" },
          ],
        },
        userData: {
          audioStreamIndex: 1,
          subtitleStreamIndex: 2,
          isTranscoded: false,
        },
      },
    };

    const next = await advanceFrom({
      offline: "true",
      audioIndex: "",
      subtitleIndex: "",
    });

    expect(next).toEqual(
      expect.objectContaining({ itemId: "ep2", subtitleIndex: "3" }),
    );
  });

  // The next episode was downloaded as the second server version, a remux
  // with an extra audio track: its subtitles are numbered one higher than on
  // the first version, which the carry-over used to be resolved against.
  describe("when the next download is another version", () => {
    const remux: MediaSourceInfo = {
      Id: "ep2-remux",
      Name: "2160p",
      DefaultAudioStreamIndex: 1,
      DefaultSubtitleStreamIndex: -1,
      MediaStreams: [
        video,
        audio,
        { ...audio, Index: 2, Codec: "truehd" },
        subtitle(3, "eng"),
        subtitle(4, "fre"),
      ],
    };

    beforeEach(() => {
      mockNextItem = {
        ...episode("ep2"),
        MediaSources: [release("ep2-source"), remux],
      };
    });

    test("resolves the carry-over on the file it plays", async () => {
      mockDownloadedItem = {
        userData: {
          audioStreamIndex: 1,
          subtitleStreamIndex: 3,
          isTranscoded: false,
        },
      };
      mockDownloads = {
        ep2: {
          mediaSource: remux,
          userData: {
            audioStreamIndex: 1,
            subtitleStreamIndex: 3,
            isTranscoded: false,
          },
        },
      };

      const next = await advanceFrom({
        offline: "true",
        audioIndex: "",
        subtitleIndex: "",
      });

      expect(next).toEqual(
        expect.objectContaining({
          mediaSourceId: "ep2-remux",
          subtitleIndex: "4",
        }),
      );
    });

    // Nothing names the episode playing's tracks, so nothing carries over:
    // the file plays the tracks its download recorded.
    test("keeps the tracks the download recorded when nothing carries over", async () => {
      mockDownloads = {
        ep2: {
          mediaSource: remux,
          userData: {
            audioStreamIndex: 2,
            subtitleStreamIndex: 4,
            isTranscoded: false,
          },
        },
      };

      const next = await advanceFrom({
        offline: "true",
        audioIndex: "",
        subtitleIndex: "",
      });

      expect(next).toEqual(
        expect.objectContaining({
          mediaSourceId: "ep2-remux",
          audioIndex: "2",
          subtitleIndex: "4",
        }),
      );
    });
  });
});

describe("at the end of an episode", () => {
  const RUNTIME_MS = 1_440_000;
  const CREDITS_MS = 1_380_000;
  const MINUTE = 60_000;
  const pause = jest.fn();
  const togglePlay = jest.fn();
  /** What the page reads before it lets anything resume playback. */
  const isAskingRef: { current: boolean | null } = { current: null };
  const setShowControls = jest.fn();
  const seek = jest.fn();

  /**
   * The navigator around the player: its own effect says "focus", after the
   * player's, and useAppRouter drops a push until then.
   */
  const Navigator = ({ children }: { children: ReactNode }) => {
    const isFocused = mockIsFocused;
    // biome-ignore lint/correctness/useExhaustiveDependencies(isFocused): runs again when the focus changes
    useEffect(() => {
      mockPushLocked = !isFocused;
    }, [isFocused]);
    return <Provider store={store}>{children}</Provider>;
  };

  const start = async (
    Player: typeof Controls | typeof TVControls,
    settings: Partial<Settings> = {},
    showControls = true,
    creditsEndMs = RUNTIME_MS,
    playbackSpeed = 1,
    item = episode("ep1"),
    openedAtMs = MINUTE,
  ) => {
    store.set(settingsAtom, { ...defaultValues, ...settings });
    const progress = makeSharedValue(0);
    const props = {
      item,
      mediaSource: { ...release("ep1-source"), RunTimeTicks: RUNTIME },
      nextItem: mockNextItem,
      previousItem: episode("ep0"),
      isPlaying: true,
      staysPaused: false,
      hasEnded: false,
      isBuffering: false,
      showControls,
      setShowControls,
      togglePlay,
      isAskingRef,
      play: () => {},
      pause,
      seek,
      progress: progress as unknown as SharedValue<number>,
      isSeeking: makeSharedValue(false) as unknown as SharedValue<boolean>,
      cacheProgress: makeSharedValue(0) as unknown as SharedValue<number>,
      playbackSpeed,
      downloadedFiles: [
        {
          item: episode("ep1"),
          creditSegments: [
            { startTime: CREDITS_MS / 1000, endTime: creditsEndMs / 1000 },
          ],
        },
      ] as unknown as DownloadedItem[],
    };
    const player = () => (
      <Navigator>
        <Player {...props} />
      </Navigator>
    );
    const { rerender, unmount } = await render(player(), {
      wrapper: QueryWrapper,
    });
    const to = (ms: number) =>
      act(async () => {
        progress.value = ms;
      });
    await to(openedAtMs);
    return {
      to,
      unmount,
      /** Another screen came over the player, or went away. */
      focus: async (isFocused: boolean) => {
        mockIsFocused = isFocused;
        await rerender(player());
      },
      /** The engine paused, or plays again. */
      playing: async (isPlaying: boolean) => {
        props.isPlaying = isPlaying;
        if (isPlaying) props.staysPaused = false;
        await rerender(player());
      },
      /** The file ended, wherever the last position fell. Only iOS says so. */
      end: async () => {
        props.hasEnded = true;
        await rerender(player());
      },
      /** The viewer paused, or sought while paused, on any device. */
      stayPaused: async () => {
        props.isPlaying = false;
        props.staysPaused = true;
        await rerender(player());
      },
    };
  };

  /** A session the default preset asks about: 90 minutes, 3 episodes. */
  const watchLong = () => {
    resetStillWatchingSession(Date.now() - 91 * MINUTE);
    for (let i = 0; i < 3; i++) recordStillWatchingAutoplay();
  };

  const dueNow = () =>
    isStillWatchingDueAtEnd({
      preset: "default",
      remainingMs: 0,
      tracksInput: true,
    });

  beforeEach(() => resetStillWatchingSession());
  afterEach(() => {
    store.set(settingsAtom, null);
    store.set(tvOptionModalAtom, null);
  });

  describe.each([
    ["the phone", Controls],
    ["the TV", TVControls],
  ] as const)("on %s", (_name, Player) => {
    test("offers the next one", async () => {
      const { to } = await start(Player);
      await to(RUNTIME_MS - 9_000);

      expect(screen.getByText("player.next_episode")).toBeTruthy();
    });

    test("stays on it with autoplay off", async () => {
      mockAnimationsFinish = true;
      const { to } = await start(Player, { autoPlayNextEpisode: false });
      await to(RUNTIME_MS - 9_000);
      expect(screen.queryByText("player.next_episode")).toBeNull();
      await to(RUNTIME_MS);

      expect(mockReplace).not.toHaveBeenCalled();
      expect(mockSetParams).not.toHaveBeenCalled();
      expect(pause).not.toHaveBeenCalled();
    });

    test("keeps Skip Credits with autoplay off", async () => {
      const { to } = await start(Player, { autoPlayNextEpisode: false });
      await to(RUNTIME_MS - 9_000);

      expect(screen.getByText("player.skip_credits")).toBeTruthy();
    });

    test("pauses to ask once the session is long enough", async () => {
      mockAnimationsFinish = true;
      watchLong();
      const { to } = await start(Player);
      await to(RUNTIME_MS - 9_000);
      expect(screen.queryByText("player.next_episode")).toBeNull();
      expect(pause).not.toHaveBeenCalled();
      await to(RUNTIME_MS - 1_000);

      expect(pause).toHaveBeenCalledTimes(1);
      expect(mockReplace).not.toHaveBeenCalled();
      expect(mockSetParams).not.toHaveBeenCalled();
    });

    // 55 s of video are 28 s at 2x: the end comes before the 90 idle minutes.
    test.each([
      [1, 1],
      [2, 0],
    ])("judges the end at %sx", async (speed, asked) => {
      resetStillWatchingSession(Date.now() - 89 * MINUTE - 10_000);
      const { to } = await start(Player, {}, true, RUNTIME_MS, speed);
      await to(CREDITS_MS + 5_000);
      await to(RUNTIME_MS - 1_000);

      expect(pause).toHaveBeenCalledTimes(asked);
    });
  });

  // At 2x mpv's last position falls short of the last moments.
  describe("an end the TV's last position missed", () => {
    test("asks once the session is long enough", async () => {
      watchLong();
      const { to, end } = await start(TVControls);
      await to(RUNTIME_MS - 1_900);
      expect(pause).not.toHaveBeenCalled();
      await end();

      expect(pause).toHaveBeenCalledTimes(1);
      expect(mockReplace).not.toHaveBeenCalled();
    });

    test("goes on to the next episode, once", async () => {
      const { to, end } = await start(TVControls);
      await to(RUNTIME_MS - 1_900);
      expect(mockReplace).not.toHaveBeenCalled();
      await end();
      expect(mockReplace).toHaveBeenCalledTimes(1);
      await to(RUNTIME_MS);

      expect(mockReplace).toHaveBeenCalledTimes(1);
    });
  });

  describe("asking on the TV", () => {
    /** The sheet opens, and the player leaves, a task later. */
    const settle = () =>
      act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    /** The question is up: a sheet, so a route over the player. */
    const ask = async (settings?: Partial<Settings>) => {
      watchLong();
      const player = await start(TVControls, settings);
      await player.to(RUNTIME_MS - 9_000);
      await player.to(RUNTIME_MS - 1_000);
      await settle();
      await player.focus(false);
      return player;
    };
    /** The sheet closes, then hands its choice over, as tv-option-modal does. */
    const answer = async (
      { focus }: Awaited<ReturnType<typeof ask>>,
      label?: string,
    ) => {
      const sheet = store.get(tvOptionModalAtom);
      const choice = sheet?.options.find((option) => option.label === label);
      // The player's own task cannot come before the choice, as in the app.
      jest.useFakeTimers();
      await focus(true);
      await act(async () => {
        if (choice) sheet?.onSelect(choice.value);
      });
      await act(async () => jest.advanceTimersByTime(0));
      jest.useRealTimers();
    };

    test("opens the option sheet, on Continue watching", async () => {
      await ask();

      expect(mockPush).toHaveBeenCalledTimes(1);
      const sheet = store.get(tvOptionModalAtom);
      expect(sheet?.title).toBe("player.still_watching");
      expect(sheet?.options.map(({ label }) => label)).toEqual([
        "player.continue_watching",
        "player.go_back",
      ]);
      expect(sheet?.deferApplyUntilDismissed).toBe(true);
    });

    test("goes on with a new session after Continue watching", async () => {
      const player = await ask();
      await answer(player, "player.continue_watching");

      expect(mockReplace).toHaveBeenCalledTimes(1);
      expect(mockReplace.mock.calls[0][0]).toContain("itemId=ep2");
      expect(mockBack).not.toHaveBeenCalled();
      expect(dueNow()).toBe(false);
    });

    // Apple TV's Menu closes the sheet without a word to JavaScript, so
    // closing it with no choice has to leave too.
    test.each([
      ["Go back", "player.go_back"],
      ["Back or Menu", undefined],
    ])("leaves the player on %s", async (_name, label) => {
      const player = await ask();
      await answer(player, label);

      expect(mockBack).toHaveBeenCalledTimes(1);
      expect(mockReplace).not.toHaveBeenCalled();
    });

    test("asks before leaving on Back or Menu, when set to", async () => {
      const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      const press = (style: string) =>
        act(async () =>
          alert.mock.lastCall?.[2]
            ?.find((button) => button.style === style)
            ?.onPress?.(),
        );
      const player = await ask({ confirmBeforeStoppingPlayback: true });
      await answer(player);
      expect(alert).toHaveBeenCalledTimes(1);
      expect(mockBack).not.toHaveBeenCalled();

      // Cancelled: the episode is still over, so the question comes back.
      await press("cancel");
      await settle();
      expect(mockPush).toHaveBeenCalledTimes(2);
      expect(mockBack).not.toHaveBeenCalled();

      await player.focus(false);
      await answer(player);
      expect(alert).toHaveBeenCalledTimes(2);
      await press("destructive");
      await settle();
      alert.mockRestore();

      expect(mockBack).toHaveBeenCalledTimes(1);
      expect(mockPush).toHaveBeenCalledTimes(2);
    });

    // Picking it is the answer, so nothing is left to confirm.
    test("leaves at once on Go back, even when set to ask", async () => {
      const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      const player = await ask({ confirmBeforeStoppingPlayback: true });
      await answer(player, "player.go_back");

      expect(alert).not.toHaveBeenCalled();
      alert.mockRestore();
      expect(mockBack).toHaveBeenCalledTimes(1);
    });

    // The other sheet's push landed first: the router drops the question's.
    test("asks again after a sheet that came first closes", async () => {
      watchLong();
      const player = await start(TVControls);
      mockPushLocked = true;
      await player.to(RUNTIME_MS - 1_000);
      await settle();
      expect(mockPush).not.toHaveBeenCalled();
      await player.focus(false);
      await player.focus(true);
      await settle();

      expect(mockBack).not.toHaveBeenCalled();
      expect(mockPush).toHaveBeenCalledTimes(1);
      expect(store.get(tvOptionModalAtom)?.title).toBe("player.still_watching");
    });

    // The page then lets nothing else resume playback (directPlayerPage.test.tsx).
    test("tells the page for as long as the question is up", async () => {
      watchLong();
      const { to, unmount } = await start(TVControls);
      await to(RUNTIME_MS - 9_000);
      expect(isAskingRef.current).toBe(false);
      await to(RUNTIME_MS - 1_000);
      expect(isAskingRef.current).toBe(true);
      await unmount();

      expect(isAskingRef.current).toBeNull();
    });

    test("waits for a sheet already open to close", async () => {
      watchLong();
      const player = await start(TVControls);
      await player.focus(false);
      await player.to(RUNTIME_MS - 1_000);
      expect(mockPush).not.toHaveBeenCalled();
      await player.focus(true);
      await settle();

      expect(mockPush).toHaveBeenCalledTimes(1);
      expect(mockBack).not.toHaveBeenCalled();
    });

    // The alert is no route: the player keeps the focus under it.
    test.each([
      ["asks once it is cancelled", "cancel", 1, 0],
      ["leaves without asking once it is confirmed", "destructive", 0, 1],
    ])(
      "lets Stop playback go first, and %s",
      async (_name, style, asked, left) => {
        const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
        watchLong();
        const { to } = await start(
          TVControls,
          { confirmBeforeStoppingPlayback: true },
          false,
        );
        await act(async () => void pressTVBack());
        expect(alert).toHaveBeenCalledTimes(1);
        await to(RUNTIME_MS - 1_000);
        expect(pause).toHaveBeenCalledTimes(1);
        expect(mockPush).not.toHaveBeenCalled();
        await act(async () =>
          alert.mock.calls[0][2]
            ?.find((button) => button.style === style)
            ?.onPress?.(),
        );
        await settle();
        alert.mockRestore();

        expect(mockPush).toHaveBeenCalledTimes(asked);
        expect(mockBack).toHaveBeenCalledTimes(left);
      },
    );
  });

  // The card has no eight seconds left to count, and Android pauses at the end.
  test("still goes on when a key calls the question off at the end", async () => {
    resetStillWatchingSession(Date.now() - 95 * MINUTE);
    const { to } = await start(TVControls);
    await to(CREDITS_MS + MINUTE / 2);
    await act(async () =>
      mockRemote({ eventType: "select" } as TVRemoteKeyEvent),
    );
    await to(RUNTIME_MS - 2_000);
    expect(mockReplace).not.toHaveBeenCalled();
    await to(RUNTIME_MS - 1_000);
    await to(RUNTIME_MS);

    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();
  });

  // A position reported late, or a seek, from here or from another device: the
  // page says the viewer paused (directPlayerPage.test.tsx).
  test("stays on a paused episode until playback resumes", async () => {
    const player = await start(TVControls);
    await player.to(RUNTIME_MS - 2_000);
    await player.stayPaused();
    await player.to(RUNTIME_MS - 1_000);
    expect(mockReplace).not.toHaveBeenCalled();
    await player.playing(true);

    expect(mockReplace).toHaveBeenCalledTimes(1);
  });

  test("asks nothing over a paused episode until playback resumes", async () => {
    watchLong();
    const player = await start(TVControls);
    await player.to(RUNTIME_MS - 11_000);
    await player.stayPaused();
    await player.to(RUNTIME_MS - 1_000);
    expect(pause).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    await player.playing(true);

    expect(pause).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  // The release of the arrow goes to the next player.
  test("stops a held arrow's seek with its player", async () => {
    const player = await start(TVControls, {}, false);
    jest.useFakeTimers();
    try {
      await act(async () =>
        mockRemote({
          eventType: "longRight",
          eventKeyAction: 0,
        } as TVRemoteKeyEvent),
      );
      await act(async () => jest.advanceTimersByTime(400));
      expect(seek).toHaveBeenCalled();
      await player.unmount();
      seek.mockClear();
      jest.advanceTimersByTime(1000);

      expect(seek).not.toHaveBeenCalled();
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  // A replace under a sheet is swallowed, and the episode has only one advance.
  test("waits for an open sheet to close before going on", async () => {
    mockAnimationsFinish = true;
    const player = await start(TVControls);
    await player.focus(false);
    await player.to(RUNTIME_MS - 9_000);
    await player.to(RUNTIME_MS - 1_000);
    expect(mockReplace).not.toHaveBeenCalled();
    await player.focus(true);

    expect(mockReplace).toHaveBeenCalledTimes(1);
  });

  // The replace then took the sheet, and left this player under the next one.
  test("waits for a sheet opened during the countdown as well", async () => {
    const player = await start(TVControls);
    await player.to(RUNTIME_MS - 9_000);
    await player.focus(false);
    await act(async () => mockEndAnimation());
    await player.to(RUNTIME_MS - 1_000);
    expect(mockReplace).not.toHaveBeenCalled();
    await player.focus(true);

    expect(mockReplace).toHaveBeenCalledTimes(1);
  });

  // ExoPlayer, and mpv on Android, report a pause at the end, and at 2x it can
  // come before the first position of the last second.
  test("goes on when the engine pauses at the end by itself", async () => {
    const player = await start(TVControls);
    await player.to(RUNTIME_MS - 2_000);
    await player.playing(false);
    await player.to(RUNTIME_MS);

    expect(mockReplace).toHaveBeenCalledTimes(1);
  });

  // mpv's last positions come after Home. The next episode then played behind
  // the other app.
  describe("with the app left just before the end", () => {
    const listeners = new Set<(state: string) => void>();
    const emit = (state: string) =>
      act(async () => {
        for (const listener of listeners) listener(state);
      });
    const { addEventListener } = AppState;
    beforeEach(() => {
      AppState.addEventListener = ((
        _event: string,
        listener: (state: string) => void,
      ) => {
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      }) as unknown as typeof addEventListener;
    });
    afterEach(() => {
      AppState.addEventListener = addEventListener;
    });

    test("goes on once playback resumes, not before", async () => {
      const player = await start(TVControls);
      await player.to(RUNTIME_MS - 2_200);
      await emit("inactive");
      await player.to(RUNTIME_MS - 1_200);
      await emit("background");
      await player.playing(false);
      expect(mockReplace).not.toHaveBeenCalled();
      await emit("active");
      expect(mockReplace).not.toHaveBeenCalled();
      await player.playing(true);

      expect(mockReplace).toHaveBeenCalledTimes(1);
    });

    // A system panel over the app: the film goes on under it.
    test("goes on as the app comes back still playing", async () => {
      const player = await start(TVControls);
      await player.to(RUNTIME_MS - 9_000);
      await emit("inactive");
      await act(async () => mockEndAnimation());
      await player.to(RUNTIME_MS);
      expect(mockReplace).not.toHaveBeenCalled();
      await emit("active");

      expect(mockReplace).toHaveBeenCalledTimes(1);
    });
  });

  // mpv on Apple TV reports no pause at the end, so nothing else says it.
  describe("the TV's inactivity sign-out", () => {
    test("counts again once the player stays on the end", async () => {
      const { to } = await start(TVControls, { autoPlayNextEpisode: false });
      await to(RUNTIME_MS - 9_000);
      expect(mockCountInactivity).not.toHaveBeenCalled();
      await to(RUNTIME_MS);
      expect(mockCountInactivity).toHaveBeenCalledTimes(1);
      expect(mockHoldInactivity).not.toHaveBeenCalled();

      // Back into the episode, still playing.
      await to(RUNTIME_MS - MINUTE);
      expect(mockHoldInactivity).toHaveBeenCalledTimes(1);
    });

    test("counts again when playback opens in the last moments", async () => {
      const { to } = await start(
        TVControls,
        { autoPlayNextEpisode: false },
        true,
        RUNTIME_MS,
        1,
        episode("ep1"),
        RUNTIME_MS - 1_000,
      );
      await to(RUNTIME_MS);

      expect(mockCountInactivity).toHaveBeenCalled();
    });

    test("counts again under the question", async () => {
      watchLong();
      const { to } = await start(TVControls);
      await to(RUNTIME_MS - 1_000);

      expect(mockCountInactivity).toHaveBeenCalled();
    });

    // At 2x mpv's last position falls short of the last moments.
    test("counts again at an end its last position missed", async () => {
      const { to, end } = await start(TVControls, {
        autoPlayNextEpisode: false,
      });
      await to(RUNTIME_MS - 1_900);
      expect(mockCountInactivity).not.toHaveBeenCalled();
      await end();

      expect(mockCountInactivity).toHaveBeenCalledTimes(1);
    });

    test("counts again while a sheet holds the next episode", async () => {
      const { to, focus } = await start(TVControls);
      await to(RUNTIME_MS - 9_000);
      await focus(false);
      expect(mockCountInactivity).not.toHaveBeenCalled();
      await to(RUNTIME_MS);
      expect(mockCountInactivity).toHaveBeenCalledTimes(1);
      expect(mockReplace).not.toHaveBeenCalled();
      await focus(true);

      expect(mockHoldInactivity).toHaveBeenCalledTimes(1);
      expect(mockReplace).toHaveBeenCalledTimes(1);
    });

    test("counts again at the end of a film", async () => {
      mockNextItem = null;
      const film = { ...episode("film"), Type: "Movie" as const };
      const { to } = await start(TVControls, {}, true, RUNTIME_MS, 1, film);
      await to(RUNTIME_MS);

      expect(mockCountInactivity).toHaveBeenCalledTimes(1);
    });

    // The runtime of a programme is its slot in the guide: the channel goes on.
    test("stays held on a channel past its programme's end", async () => {
      mockNextItem = null;
      const programme = { ...episode("news"), Type: "Program" as const };
      const { to } = await start(
        TVControls,
        {},
        true,
        RUNTIME_MS,
        1,
        programme,
      );
      await to(RUNTIME_MS - 1_000);
      await to(RUNTIME_MS + MINUTE);

      expect(mockCountInactivity).not.toHaveBeenCalled();
    });

    test("stays held when the next episode follows", async () => {
      const { to } = await start(TVControls);
      await to(RUNTIME_MS - 1_000);

      expect(mockReplace).toHaveBeenCalledTimes(1);
      expect(mockCountInactivity).not.toHaveBeenCalled();
    });
  });

  // Skip Credits stays up for as long as the credits do.
  test("brings the TV's controls up over Skip Credits", async () => {
    const { to } = await start(
      TVControls,
      { autoPlayNextEpisode: false },
      false,
    );
    await to(CREDITS_MS + MINUTE / 2);
    expect(screen.getByText("player.skip_credits")).toBeTruthy();
    await act(async () => mockRemote({ eventType: "up" } as TVRemoteKeyEvent));

    expect(setShowControls).toHaveBeenCalledWith(true);
  });

  // Its card takes the focus from Skip Credits only with the controls away.
  test("leaves them hidden there when the next episode's card is to come", async () => {
    const { to } = await start(TVControls, {}, false, RUNTIME_MS - 20_000);
    await to(CREDITS_MS + 10_000);
    expect(screen.getByText("player.skip_credits")).toBeTruthy();
    await act(async () => mockRemote({ eventType: "up" } as TVRemoteKeyEvent));

    expect(setShowControls).not.toHaveBeenCalled();
  });

  describe("the TV's session", () => {
    const autoplayTo = async (preset: Settings["stillWatchingPreset"]) => {
      mockAnimationsFinish = true;
      const { to } = await start(TVControls, { stillWatchingPreset: preset });
      await to(RUNTIME_MS - 9_000);
    };

    test("counts an episode autoplay started", async () => {
      // One short of the default preset's three.
      resetStillWatchingSession(Date.now() - 91 * MINUTE);
      markStillWatchingInput();
      recordStillWatchingAutoplay();
      recordStillWatchingAutoplay();
      expect(dueNow()).toBe(false);
      await autoplayTo("default");

      expect(mockReplace).toHaveBeenCalledTimes(1);
      expect(dueNow()).toBe(true);
    });

    test.each(["play-skip-forward", "play-skip-back"])(
      "starts over on %s",
      async (icon) => {
        watchLong();
        await start(TVControls);
        expect(dueNow()).toBe(true);
        await fireEvent.press(screen.getByText(icon));

        expect(dueNow()).toBe(false);
      },
    );
  });
});
