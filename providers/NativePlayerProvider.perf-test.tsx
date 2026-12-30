import type { Api } from "@jellyfin/sdk";
import { act, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { Text } from "react-native";
import { measureRenders } from "reassure";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import type { NativePlayerEvents } from "@/modules/mpv-player";
import { apiAtom } from "@/providers/JellyfinProvider";
import {
  NativePlayerProvider,
  useNativePlayer,
} from "@/providers/NativePlayerProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";

type MockListener = (payload: unknown) => void;
type MockConfig = { stream: { url: string } };

/**
 * The NativePlayer module, reduced to what a quiet playback session needs:
 * a session exists once presented, events reach the listeners the provider
 * registered, and every control resolves.
 */
const mockNative = {
  session: null as { url: string } | null,
  listeners: new Map<string, Set<MockListener>>(),
  emit<K extends keyof NativePlayerEvents>(
    event: K,
    payload: Parameters<NativePlayerEvents[K]>[0],
  ) {
    for (const listener of this.listeners.get(event) ?? []) listener(payload);
  },
};

jest.mock("@/modules/mpv-player", () => {
  const done = async () => undefined;
  return {
    isNativePlayerModuleAvailable: () => true,
    isNativePlayerSyncPlayAvailable: () => false,
    isNativePlayerPresented: () => mockNative.session !== null,
    addNativePlayerListener: (event: string, listener: MockListener) => {
      const listeners = mockNative.listeners.get(event) ?? new Set();
      listeners.add(listener);
      mockNative.listeners.set(event, listeners);
      return { remove: () => listeners.delete(listener) };
    },
    presentNativePlayer: async (config: MockConfig) => {
      mockNative.session = { url: config.stream.url };
    },
    loadNativePlayerStream: async (config: MockConfig) => {
      if (!mockNative.session) {
        throw new Error(
          "NoActivePlayerException: No native player is currently presented",
        );
      }
      mockNative.session = { url: config.stream.url };
    },
    dismissNativePlayer: async () => {
      mockNative.session = null;
    },
    applyNativePlayerSyncPlayCommand: async () => false,
    cancelNativePlayerSyncPlayCommands: done,
    nativePlayerAddExternalSubtitle: done,
    nativePlayerDisableSubtitles: done,
    nativePlayerGetAudioTracks: async () => [],
    nativePlayerGetSubtitleTracks: async () => [],
    nativePlayerPause: done,
    nativePlayerPlay: done,
    nativePlayerSeekTo: done,
    nativePlayerSetAudioTrack: done,
    nativePlayerSetSpeed: done,
    nativePlayerSetSubtitleAssOverride: done,
    nativePlayerSetSubtitleTrack: done,
    nativePlayerShowNotice: done,
    nativePlayerToggleMute: done,
    updateNativePlayerEpisodeList: done,
    updateNativePlayerNextEpisode: done,
    updateNativePlayerSegments: done,
    updateNativePlayerSubtitleSearch: done,
    updateNativePlayerSyncPlay: done,
    updateNativePlayerTrackMenus: done,
  };
});

// The stream negotiation is the network boundary; the seed is what the real
// builder resolves out of PlaybackInfo, an item and the play request.
jest.mock("@/utils/nativePlayer/buildNativePlayerConfig", () => ({
  buildNativePlayerStrings: () => ({}),
  buildTrackMenus: () => ({}),
  trackTagLabels: () => ({ forced: "", default: "", external: "" }),
  buildNativePlayerConfig: async (params: {
    req: { itemId: string; bitrateValue?: number };
  }) => {
    const { req } = params;
    const url = `https://jellyfin.example.com/Videos/${req.itemId}/stream?PlaySessionId=ps-1`;
    return {
      config: { stream: { url, autoplay: true } },
      seed: {
        item: { Id: req.itemId, Name: req.itemId, Type: "Movie" },
        offline: false,
        downloadedItem: null,
        stream: {
          url,
          sessionId: "ps-1",
          mediaSource: { Id: `source-${req.itemId}` },
        },
        mediaSourceId: `source-${req.itemId}`,
        bitrateValue: req.bitrateValue,
        maxStreamingBitrate: 12_000_000,
        subtitleIndex: -1,
        startTicks: 0,
        playMethod: "DirectPlay",
      },
    };
  },
}));

jest.mock("@/utils/nativePlayer/warmUpcomingSubtitles", () => ({
  warmUpcomingSubtitles: async () => true,
}));
jest.mock("@/utils/nativePlayer/externalSubtitles", () => ({
  clearSubtitlePrefetchCache: () => {},
}));
jest.mock("react-native-edge-to-edge", () => ({ SystemBars: () => null }));
// The Cast hand-off imports the poster color extraction, which is native and
// throws on load under Jest; a fixed palette answers instead.
jest.mock("react-native-image-colors", () => ({
  getColors: async () => ({
    platform: "ios",
    detail: "#765432",
    primary: "#abcdef",
  }),
}));
jest.mock("@/packages/expo-screen-orientation", () => ({
  OrientationLock: { PORTRAIT_UP: 1, LANDSCAPE: 5 },
}));
// Every hook double hands back one stable object: an effect that takes a
// member for a dependency (resolveVideos, retainInBackground) re-runs on a
// fresh one, and the SyncPlay display effect writes state every run.
jest.mock("@/providers/DownloadProvider", () => {
  const downloads = {
    getDownloadedItemById: () => undefined,
    getDownloadedItems: () => [],
  };
  return { useDownload: () => downloads };
});
jest.mock("@/providers/SyncPlayProvider", () => {
  const resolveVideos = async () => [];
  const registerPlayer = () => () => {};
  const syncPlay = {
    enabled: false,
    watching: false,
    group: null,
    playlist: [],
    error: null,
    resolveVideos,
    registerPlayer,
    notifyBuffering: () => {},
  };
  return { useSyncPlay: () => syncPlay };
});
jest.mock("@/providers/WebSocketProvider", () => {
  const subscribe = () => () => {};
  const retainInBackground = () => () => {};
  const socket = {
    subscribe,
    retainInBackground,
  };
  return { useWebSocketContext: () => socket };
});
jest.mock("@/hooks/useOrientation", () => {
  const orientation = {
    lockOrientation: () => {},
    unlockOrientation: () => {},
  };
  return { useOrientation: () => orientation };
});
jest.mock(
  "@/hooks/useNetworkStatus",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
const mockSaveLocalPlaybackProgress = jest.fn();

jest.mock("@/hooks/usePlaybackManager", () => {
  const playback = {
    saveLocalPlaybackProgress: (info: unknown) =>
      mockSaveLocalPlaybackProgress(info),
    reportRemotePlaybackProgress: async () => undefined,
    nextItem: null,
    previousItem: null,
  };
  return { usePlaybackManager: () => playback };
});
jest.mock("@/hooks/useRemoteSubtitles", () => {
  const remote = {
    searchAsync: async () => [],
    downloadAsync: async () => ({}),
    hasOpenSubtitlesApiKey: false,
  };
  return { useRemoteSubtitles: () => remote };
});
jest.mock("@/hooks/useRevalidatePlaybackProgressCache", () => {
  const revalidate = () => {};
  return { useInvalidatePlaybackProgressCache: () => revalidate };
});
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => "10.11.0",
}));
jest.mock("@/utils/atoms/settings", () => {
  const settings = {};
  const useSettings = () => ({
    settings,
    updateSettings: () => {},
    pluginSettings: undefined,
  });
  return {
    isNativePlayerSupported: true,
    isNativePlayerSupportedTV: false,
    isNativePlayerSupportedAndroidTV: false,
    isNativeChromeActive: () => true,
    getActivePlayerType: () => "mpv",
    useSettings,
  };
});
jest.mock("@/utils/jellyfin/getDefaultPlaySettings", () => ({
  getDefaultPlaySettings: (item: { Id?: string }) => ({
    mediaSource: { Id: `source-${item.Id}` },
    audioIndex: undefined,
    subtitleIndex: -1,
  }),
  getAdjacentStartTicks: () => undefined,
}));
jest.mock("@/utils/jellyfin/bitrateTest", () => ({
  detectBitrate: () => undefined,
  keepPlaybackRate: () => undefined,
}));
jest.mock("@/utils/customHeaders", () =>
  jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
);
jest.mock("@/utils/segments", () => {
  const none = {
    introSegments: [],
    creditSegments: [],
    recapSegments: [],
    commercialSegments: [],
    previewSegments: [],
  };
  return {
    fetchAndParseSegments: async () => none,
    getSegmentsForItem: () => none,
  };
});
jest.mock("@/utils/seriesTrackMemory", () => ({
  rememberSeriesTrackFromRow: () => undefined,
}));
jest.mock("@/utils/stillWatching", () => ({
  decideStillWatchingOnce: () => false,
  isStillWatchingDueAtEnd: () => false,
  recordStillWatchingAutoplay: () => undefined,
  resetStillWatchingSession: () => undefined,
  revertStillWatchingAutoplay: () => undefined,
}));
jest.mock("@/utils/syncplay/queueDisplay", () => ({
  syncPlayQueuePosterUrl: () => undefined,
  syncPlayQueueSubtitle: () => undefined,
}));

const CONSUMERS = 20;
// One second of playback ticks plus buffering and track churn.
const PROGRESS_TICKS = 100;
const STATE_CHANGES = 20;
const TRACK_EVENTS = 5;

let player: ReturnType<typeof useNativePlayer>;

// What a screen holding the player context looks like: it reads the context
// and shows whether a session is up.
const Reader = ({ index }: { index: number }) => {
  const { isActive } = useNativePlayer();
  return <Text>{`Reader ${index}: ${isActive}`}</Text>;
};

const Probe = () => {
  player = useNativePlayer();
  return null;
};

describe("NativePlayerProvider Performance", () => {
  beforeAll(() => {
    // The double the api atom holds answers every request, so playback
    // reports and item lookups land on a recorded stub.
    (getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi> & Api).mock
      .onAny()
      .reply(200, {});
  });

  test("sustained playback events keep idle consumers quiet", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(
      <NativePlayerProvider>
        {Array.from({ length: CONSUMERS }, (_, index) => (
          <Reader key={index} index={index} />
        ))}
        <Probe />
      </NativePlayerProvider>,
      {
        wrapper: Wrapper,
        beforeEach: () => {
          mockNative.session = null;
          mockNative.listeners.clear();
          mockSaveLocalPlaybackProgress.mockClear();
          resetPerfRunState();
        },
        scenario: async () => {
          await screen.findByText("Reader 0: false");
          await act(async () => {
            await player.presentFromRequest({
              itemId: "item-1",
              offline: false,
            });
          });
          await screen.findByText("Reader 0: true");
          await act(async () => {
            mockNative.emit("onLoad", {
              url: mockNative.session!.url,
              isPlaying: true,
            });
            mockNative.emit("onProgress", {
              position: 1,
              duration: 7_200,
              progress: 1 / 7_200,
              cacheSeconds: 30,
              didSeek: true,
            });
          });
          // A rejected load leaves the progress listener gated.
          expect(mockSaveLocalPlaybackProgress).toHaveBeenCalledWith(
            expect.objectContaining({
              ItemId: "item-1",
              PositionTicks: JELLYFIN_TICKS_PER_SECOND,
            }),
          );
          for (let i = 2; i <= PROGRESS_TICKS; i++) {
            await act(async () => {
              mockNative.emit("onProgress", {
                position: i,
                duration: 7_200,
                progress: i / 7_200,
                cacheSeconds: 30,
              });
            });
          }
          for (let i = 0; i < STATE_CHANGES; i++) {
            await act(async () => {
              mockNative.emit("onPlaybackStateChange", {
                isLoading: i % 2 === 0,
                isPaused: i % 4 === 3,
              } as never);
            });
          }
          for (let i = 0; i < TRACK_EVENTS; i++) {
            await act(async () => {
              mockNative.emit("onTracksReady", {} as never);
            });
          }
        },
      },
    );
  });
});
