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
import { Platform } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { Controls } from "@/components/video-player/controls/Controls";
import { Controls as TVControls } from "@/components/video-player/controls/Controls.tv";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import type { TVRemoteKeyEvent } from "@/hooks/useTVEventHandler";
import { clearMmkv } from "@/test-utils/mmkv";
import { JotaiQueryWrapper } from "@/test-utils/queryWrapper";
import { makeSharedValue } from "@/test-utils/reanimated";
import { tvSubtitleModalAtom } from "@/utils/atoms/tvSubtitleModal";
import { rememberSeriesTrack } from "@/utils/seriesTrackMemory";
import { store } from "@/utils/store";

let mockParams: Record<string, string> = {};
/** Whether the player is the top route: false while a TV sheet is over it. */
let mockIsFocused = true;
let mockRemote: (event: TVRemoteKeyEvent) => void = () => undefined;
const mockSetParams = jest.fn();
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
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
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
    replace: jest.fn(),
    push: jest.fn(),
    back: jest.fn(),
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
