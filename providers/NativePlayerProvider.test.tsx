import type {
  BaseItemDto,
  MediaStream,
  PlaybackProgressInfo,
} from "@jellyfin/sdk/lib/generated-client";
import { getSessionApi } from "@jellyfin/sdk/lib/utils/api";
import {
  act,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { AppState } from "react-native";
import { ADAPTIVE_START_BUDGET_MS } from "@/constants/Bitrate";
import {
  PLAYER_AUDIO_INDEX_BASE,
  REMOTE_SEEK_SETTLE_MS,
} from "@/constants/Playback";
import { useWebSocket } from "@/hooks/useWebsockets";
import type { NativePlayerEvents } from "@/modules/mpv-player";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { useWebSocketContext } from "@/providers/WebSocketProvider";
import { musicContent } from "@/services/audio/musicContent";
import { networkStatusModule } from "@/test-utils/appProviders";
import {
  type CastDoubleState,
  castDoubleTarget,
  createCastDoubleState,
  nextCastDoubleState,
} from "@/test-utils/cast";
import { router } from "@/test-utils/expoRouter";
import { CACHE, fakeFiles } from "@/test-utils/fileSystem";
import { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv, fillDisk } from "@/test-utils/mmkv";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import {
  apiAtom as sessionApiAtom,
  userAtom as sessionUserAtom,
} from "@/utils/atoms/api";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import { remotePanelUpAtom } from "@/utils/atoms/playerPanel";
import { remoteForeignAtom, remotePlayAtom } from "@/utils/atoms/remotePlayer";
import { choosePlay } from "@/utils/cast/playTarget";
import * as playerPage from "@/utils/directPlayer/playerPage";
import { localSubtitleFileName } from "@/utils/nativePlayer/externalSubtitles";
import {
  localSubtitleIndex,
  SUBTITLES_OFF,
} from "@/utils/subtitles/subtitleIndex";
import type { SyncPlayPlayerAdapter } from "@/utils/syncplay/types";
import { isVideoSessionOpen } from "@/utils/videoSession";
import { NativePlayerProvider, useNativePlayer } from "./NativePlayerProvider";

jest.mock(
  "@/hooks/useNetworkStatus",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);

type MockListener = (payload: unknown) => void;
type MockConfig = {
  stream: { url: string; autoplay?: boolean; autoQuality?: string };
};

/**
 * The NativePlayer module, with the lifecycle of its iOS implementation
 * (NativePlayerModule.swift, NativePlayerSession.swift): presentPlayer is
 * refused while a session exists, load needs one, and a player that closes
 * emits onDismiss first and drops its session only once the cross-dissolve
 * has finished. Android drops it at the end of the main-thread pass that
 * emits onDismiss (NativePlayerSession.kt), once the engine has stopped,
 * which `finishClosing()` right after stands for.
 */
const mockNative = {
  session: null as { closing: boolean } | null,
  listeners: new Map<string, Set<MockListener>>(),
  /** Stream URL of every presentPlayer call, refused ones included. */
  presented: [] as string[],
  /** Stream URL of every load call. */
  loaded: [] as string[],
  /** Whether each load call asks the player to play. */
  loadedAutoplay: [] as Array<boolean | undefined>,
  /** What the technical info says of Auto for the stream last handed over. */
  autoQuality: undefined as string | undefined,
  /** Keeps presentPlayer pending, as the presentation animation does. */
  holdPresentation: false,
  pendingPresentations: [] as Array<() => void>,
  /** The audio tracks mpv reports for the file. */
  audioTracks: [] as Array<{ lang?: string }>,
  /** Keeps setAudioTrack pending, as the hop to mpv's queue does. */
  holdAudioSwitch: false,
  pendingAudioSwitches: [] as Array<() => void>,
  /** Keeps getAudioTracks pending, as mpv's queue does while a file opens. */
  holdAudioList: false,
  pendingAudioLists: [] as Array<() => void>,
  /** getAudioTracks rejects. */
  refuseAudioList: false,
  /** setAudioTrack rejects, as a switch mpv refuses does. */
  refuseAudioSwitch: false,
  /** How many times the track menus were pushed to the player. */
  menuPushes: 0,
  /** The rows of the last audio menu pushed to the player. */
  audioMenu: [] as number[],
  /** The rows of the audio menu last built, pushed or not. */
  builtAudioMenu: [] as number[],
  /** The row selected in the last audio menu pushed to the player. */
  audioSelected: undefined as number | undefined,
  /** The row selected in the audio menu last built, pushed or not. */
  builtAudioSelected: undefined as number | undefined,
  /** The mpv id of every audio switch. */
  audioSwitches: [] as number[],
  /** The audio track mpv plays, as the last switch or a spec left it. */
  aid: undefined as number | undefined,
  /** Keeps dismissNativePlayer pending, as the dismissal animation does. */
  holdDismiss: false,
  pendingDismisses: [] as Array<() => void>,
  /** load rejects with the player still up, as a native throw mid-swap does. */
  refuseLoad: false,
  /**
   * Android rejects with the session already gone if it ends before setup.
   */
  presentationCancellation: null as
    | "PRESENT_CANCELLED"
    | "PRESENT_HOST_LOST"
    | "PRESENT_STOPPED"
    | null,
  emit<K extends keyof NativePlayerEvents>(
    event: K,
    payload: Parameters<NativePlayerEvents[K]>[0],
  ) {
    for (const listener of this.listeners.get(event) ?? []) listener(payload);
  },
};

jest.mock("@/modules/mpv-player", () => {
  const { Platform } =
    jest.requireActual<typeof import("react-native")>("react-native");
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
      mockNative.presented.push(config.stream.url);
      mockNative.autoQuality = config.stream.autoQuality;
      if (mockNative.session) {
        throw new Error(
          "PlayerAlreadyPresentedException: A native player is already presented; call load() to swap the stream instead",
        );
      }
      mockNative.session = { closing: false };
      if (mockNative.holdPresentation) {
        await new Promise<void>((resolve) =>
          mockNative.pendingPresentations.push(resolve),
        );
      }
      if (mockNative.presentationCancellation) {
        mockNative.session = null;
        throw Object.assign(
          new Error("The player ended before it was presented"),
          { code: mockNative.presentationCancellation },
        );
      }
    },
    loadNativePlayerStream: async (config: MockConfig) => {
      mockNative.loaded.push(config.stream.url);
      mockNative.loadedAutoplay.push(config.stream.autoplay);
      mockNative.autoQuality = config.stream.autoQuality;
      if (mockNative.refuseLoad) throw new Error("load failed");
      if (!mockNative.session) {
        throw new Error(
          "NoActivePlayerException: No native player is currently presented",
        );
      }
    },
    dismissNativePlayer: async () => {
      if (!mockNative.session || mockNative.session.closing) return;
      mockNative.session.closing = true;
      if (Platform.OS === "android" && mockNative.pendingPresentations.length) {
        mockNative.presentationCancellation = "PRESENT_STOPPED";
        return;
      }
      mockNative.emit("onDismiss", {
        positionSec: 0,
        durationSec: 0,
        reason: "programmatic",
      });
      if (mockNative.holdDismiss) {
        await new Promise<void>((resolve) =>
          mockNative.pendingDismisses.push(resolve),
        );
      }
      mockNative.session = null;
    },
    applyNativePlayerSyncPlayCommand: jest.fn(async () => false),
    cancelNativePlayerSyncPlayCommands: done,
    nativePlayerAddExternalSubtitle: jest.fn(async () => undefined),
    nativePlayerDisableSubtitles: jest.fn(async () => undefined),
    nativePlayerGetSubtitleTracks: jest.fn(async () => []),
    nativePlayerPause: jest.fn(done),
    nativePlayerPlay: jest.fn(done),
    nativePlayerSeekTo: jest.fn(done),
    nativePlayerGetAudioTracks: async () => {
      if (mockNative.holdAudioList) {
        await new Promise<void>((resolve) =>
          mockNative.pendingAudioLists.push(resolve),
        );
      }
      if (mockNative.refuseAudioList) throw new Error("refused");
      return mockNative.audioTracks;
    },
    nativePlayerSetAudioTrack: async (id: number) => {
      mockNative.audioSwitches.push(id);
      if (mockNative.refuseAudioSwitch) throw new Error("refused");
      mockNative.aid = id;
      if (mockNative.holdAudioSwitch) {
        await new Promise<void>((resolve) =>
          mockNative.pendingAudioSwitches.push(resolve),
        );
      }
    },
    nativePlayerSetSpeed: done,
    nativePlayerSetSubtitleAssOverride: jest.fn(async () => undefined),
    nativePlayerSetSubtitleTrack: done,
    nativePlayerShowNotice: jest.fn(done),
    nativePlayerToggleMute: jest.fn(done),
    showNativePlayer: jest.fn(async () => undefined),
    updateNativePlayerEpisodeList: done,
    updateNativePlayerNextEpisode: jest.fn(done),
    updateNativePlayerSegments: done,
    updateNativePlayerSubtitleSearch: done,
    updateNativePlayerSyncPlay: jest.fn(done),
    updateNativePlayerTrackMenus: jest.fn(async () => {
      mockNative.menuPushes += 1;
      mockNative.audioMenu = mockNative.builtAudioMenu;
      mockNative.audioSelected = mockNative.builtAudioSelected;
    }),
  };
});

jest.mock("@/modules/mpv-player/src/NativePlayerPresentation", () => ({
  ...jest.requireActual("@/modules/mpv-player/src/NativePlayerPresentation"),
  isNativePlayerPresented: () => mockNative.session !== null,
  // The remote's panel, which holds the same one place.
  dismissNativePlayer: jest.fn(async () => {
    mockNative.session = null;
  }),
}));

// The audio screen holds the same one place: its dismissal frees it.
jest.mock("@/modules/mpv-player/src/AudioPlayerPresentation", () => ({
  dismissAudioPlayer: jest.fn(async () => {
    mockNative.session = null;
  }),
}));

// The hand-off opens the remote player, whose tint reads the artwork natively.
jest.mock("@/utils/imageColors", () => ({
  extractImageColor: jest.fn(async () => null),
}));

/** PlaybackInfo round trips the spec holds back, and how many have run. */
const mockNegotiation = {
  held: false,
  waiting: [] as Array<() => void>,
  count: 0,
  /** What each build was asked for, in order. */
  params: [] as Array<{
    req: {
      audioIndex?: number;
      subtitleIndex?: number;
      playbackPositionTicks?: number;
    };
    maxStreamingBitrate?: { value?: number };
    linkInUse?: boolean;
  }>,
  /**
   * Each item negotiated from now on is a Live TV channel, whose stream opens
   * a live stream on the server.
   */
  live: false,
  /**
   * The id every live negotiation gets, as Jellyfin answers for a shared
   * channel; unset, each negotiation gets its own.
   */
  sharedLiveStreamId: null as string | null,
  /** The file's bitrate the negotiated streams carry, when a spec sets one. */
  bitrate: undefined as number | undefined,
  /** Items whose stream negotiation fails. */
  failing: new Set<string>(),
  /** Each stream negotiated from now on is a transcode. */
  transcoding: false,
  /** Each stream negotiated from now on opens a local resume playlist, its conversion started ahead of the player. */
  prepared: false,
  /** The streams the server lists for each negotiated source. */
  streams: undefined as object[] | undefined,
  /** The audio index each negotiated session starts on. */
  audioIndex: undefined as number | undefined,
  /**
   * The source the server plays a channel from, a tuner's, when a spec sets one: the session keeps the id the
   * request named, the channel's own.
   */
  tunerSourceId: undefined as string | undefined,
};

/** Seed values a test can set before opening the player. */
const mockSeed = {
  subtitleIndex: -1,
  burnedInSubtitleIndex: undefined as number | undefined,
  /** Other subtitle streams the mocked media source carries. */
  extraSubtitleIndices: [] as number[],
  /** Subtitle streams flagged forced. */
  forcedSubtitleIndices: [] as number[],
  /** `file://` DeliveryUrls the mocked streams carry (sidecars on disk). */
  subtitleDeliveryUrls: {} as Record<number, string>,
  runTimeTicks: undefined as number | undefined,
  /**
   * The stream is a transcoded download that burned its image subtitle,
   * `subtitleIndex`, into the video.
   */
  burnedInDownload: false,
  /** The stream was asked for with no transcode to come. */
  forceOriginal: false,
  /**
   * The stream leaves the picked subtitle out, as a forced original does with
   * one it cannot draw; the item's own source still lists it.
   */
  unlisted: false,
};
/** Undelivered sidecars the mocked config build reports. */
const mockDeliveryPlan: { remoteUrls: Record<number, string> } = {
  remoteUrls: {},
};

// The warm negotiates the next episode in the background; its import chain
// reaches the custom-header store (MMKV), which this spec does not mount.
jest.mock("@/utils/nativePlayer/warmUpcomingSubtitles", () => ({
  warmUpcomingSubtitles: jest.fn(async () => true),
}));
jest.mock("@/utils/nativePlayer/buildNativePlayerConfig", () => ({
  buildNativePlayerStrings: () => ({}),
  // The audio rows are built for real and kept aside; the menus handed to the
  // player carry only the subtitle index the sidecar specs check.
  buildTrackMenus: (params: { subtitleIndex?: number }) => {
    const { buildTrackMenus } = jest.requireActual(
      "@/utils/nativePlayer/buildNativePlayerConfig",
    );
    const { audio } = buildTrackMenus(params);
    mockNative.builtAudioMenu = audio.map(
      (row: { jellyfinIndex: number }) => row.jellyfinIndex,
    );
    mockNative.builtAudioSelected = audio.find(
      (row: { selected: boolean }) => row.selected,
    )?.jellyfinIndex;
    return { subtitleIndex: params.subtitleIndex };
  },
  trackTagLabels: () => ({}),
  buildNativePlayerConfig: async (params: {
    api: object | null;
    req: {
      itemId: string;
      offline?: boolean;
      bitrateValue?: number;
      audioIndex?: number;
      subtitleIndex?: number;
      mediaSourceId?: string;
    };
    item?: object;
    maxStreamingBitrate?: { value?: number };
  }) => {
    const { req, item } = params;
    mockNegotiation.params.push(params);
    if (mockNegotiation.held) {
      await new Promise<void>((resolve) =>
        mockNegotiation.waiting.push(resolve),
      );
    }
    if (mockNegotiation.failing.has(req.itemId)) {
      throw new Error("PlaybackInfo failed");
    }
    mockNegotiation.count += 1;
    const playSessionId = `play-session-${mockNegotiation.count}`;
    const url = `https://jellyfin.example.com/Videos/${req.itemId}/stream?PlaySessionId=${playSessionId}`;
    return {
      config: { stream: { url, autoplay: true }, engine: mockEngine },
      seed: {
        api: params.api,
        item: item ?? {
          Id: req.itemId,
          Name: req.itemId,
          ...(mockNegotiation.live
            ? { Type: "TvChannel" }
            : { Type: "Episode", SeriesId: "series-1" }),
          ...(mockSeed.unlisted && {
            MediaSources: [
              {
                Id: `source-${req.itemId}`,
                MediaStreams: [
                  mockSeed.subtitleIndex,
                  ...mockSeed.extraSubtitleIndices,
                ].map((Index) => ({ Type: "Subtitle", Index })),
              },
            ],
          }),
        },
        offline: mockSeed.burnedInDownload || (req.offline ?? false),
        downloadedItem: mockSeed.burnedInDownload
          ? {
              mediaSource: {
                MediaStreams: [
                  {
                    Type: "Subtitle",
                    Index: mockSeed.subtitleIndex,
                    IsTextSubtitleStream: false,
                    DeliveryMethod: "Encode",
                  },
                ],
              },
              userData: {
                isTranscoded: true,
                subtitleStreamIndex: mockSeed.subtitleIndex,
              },
            }
          : null,
        stream: {
          url,
          serverUrl: mockNegotiation.prepared ? url : undefined,
          sessionId: playSessionId,
          mediaSource: {
            Id:
              mockNegotiation.tunerSourceId ??
              req.mediaSourceId ??
              `source-${req.itemId}`,
            RunTimeTicks: mockSeed.runTimeTicks,
            // A download keeps the transcode URL it was fetched from.
            ...(mockSeed.burnedInDownload && {
              TranscodingUrl: `/Videos/${req.itemId}/stream.mp4`,
            }),
            ...(mockSeed.subtitleIndex !== -1 && {
              MediaStreams: [
                ...(mockSeed.unlisted ? [] : [mockSeed.subtitleIndex]),
                ...mockSeed.extraSubtitleIndices,
              ].map((Index) =>
                mockSeed.burnedInDownload && Index === mockSeed.subtitleIndex
                  ? {
                      Type: "Subtitle",
                      Index,
                      IsTextSubtitleStream: false,
                      DeliveryMethod: "Encode",
                    }
                  : {
                      Type: "Subtitle",
                      Index,
                      DeliveryMethod: "External",
                      ...(mockSeed.forcedSubtitleIndices.includes(Index) && {
                        IsForced: true,
                      }),
                      ...(mockSeed.subtitleDeliveryUrls[Index]
                        ? { DeliveryUrl: mockSeed.subtitleDeliveryUrls[Index] }
                        : {}),
                    },
              ),
            }),
            ...(mockSeed.burnedInSubtitleIndex !== undefined && {
              TranscodingUrl: url,
              MediaStreams: [
                {
                  Type: "Subtitle",
                  Index: mockSeed.burnedInSubtitleIndex,
                  IsTextSubtitleStream: false,
                  DeliveryMethod: "Encode",
                },
              ],
            }),
            ...(mockNegotiation.live && {
              LiveStreamId:
                mockNegotiation.sharedLiveStreamId ?? `live-${playSessionId}`,
            }),
            ...(mockNegotiation.bitrate && {
              Bitrate: mockNegotiation.bitrate,
            }),
            ...(mockNegotiation.streams && {
              MediaStreams: mockNegotiation.streams,
            }),
            ...(mockNegotiation.transcoding && {
              TranscodingUrl: `/videos/${req.itemId}/master.m3u8`,
            }),
          },
        },
        mediaSourceId: req.mediaSourceId ?? `source-${req.itemId}`,
        bitrateValue: req.bitrateValue,
        forceOriginal: mockSeed.forceOriginal,
        audioIndex: mockNegotiation.audioIndex,
        // The cap a swap asked for; otherwise a fixed quality caps the
        // stream at itself, and 12 Mb/s stands for what Auto, the default,
        // measures.
        maxStreamingBitrate: params.maxStreamingBitrate
          ? params.maxStreamingBitrate.value
          : typeof req.bitrateValue === "number"
            ? req.bitrateValue
            : 12_000_000,
        subtitleIndex: mockSeed.subtitleIndex,
        startTicks: 0,
        playMethod: "DirectPlay",
        subtitleDelivery: { remoteUrls: mockDeliveryPlan.remoteUrls },
      },
    };
  },
}));

const mockNextEpisode: BaseItemDto = {
  Id: "item-2",
  Name: "Episode 2",
  Type: "Episode",
  SeriesId: "series-1",
  ParentIndexNumber: 1,
  IndexNumber: 2,
};
/** While set, remote progress reports wait in it until the test answers. */
const mockRemoteProgress = { held: null as Array<() => void> | null };
const mockPlayback = {
  saveLocalPlaybackProgress: () => undefined,
  reportRemotePlaybackProgress: async (_info: PlaybackProgressInfo) => {
    const held = mockRemoteProgress.held;
    if (held) await new Promise<void>((resolve) => held.push(resolve));
    return undefined;
  },
  nextItem: mockNextEpisode,
  previousItem: null as BaseItemDto | null,
};
const mockSettings: {
  subtitlesOnMute?: boolean;
  subtitlesOnMuteAllowRestart?: boolean;
  autoBitrateAdapt?: boolean;
  autoPlayNextEpisode?: boolean;
  neverTranscodeAtMax?: boolean;
  defaultVideoOrientation?: number;
  forwardSkipTime?: number;
  rewindSkipTime?: number;
} = {};
let mockEngine: "mpv" | "exoplayer" = "mpv";
const mockDefaultPlaySettings = jest.fn(
  (item: { Id?: string }, ..._rest: unknown[]) => ({
    mediaSource: { Id: `source-${item.Id}` },
    audioIndex: undefined as number | undefined,
    subtitleIndex: -1,
  }),
);
const mockDetectBitrate = jest.fn();
const mockKeepPlaybackRate = jest.fn();
jest.mock("@/utils/jellyfin/bitrateTest", () => ({
  detectBitrate: (...args: unknown[]) => mockDetectBitrate(...args),
  keepPlaybackRate: (...args: unknown[]) => mockKeepPlaybackRate(...args),
}));
const mockUpdateSettings = () => undefined;
const mockT = (key: string, values?: { bitrate?: string }) =>
  values?.bitrate ? `${key} ${values.bitrate}` : key;
const mockNoop = () => undefined;
const socketReceipt = () => ({
  receivedInBackground: AppState.currentState !== "active",
});
type SocketReceipt = ReturnType<typeof socketReceipt>;
/** What the provider listens to on the socket, by message type. */
const mockSocketHandlers = new Map<
  string,
  (data: unknown, message?: SocketReceipt) => void
>();
type SocketHandler = (data: unknown, message: SocketReceipt) => void;
const mockSocketSubscribers = new Map<string, Set<SocketHandler>>();
const mockSocket = {
  pendingStop: null as ReturnType<
    ReturnType<typeof useWebSocketContext>["consumePendingStop"]
  >,
  subscribe: (type: string, handler: SocketHandler) => {
    const handlers = mockSocketSubscribers.get(type) ?? new Set();
    mockSocketSubscribers.set(type, handlers.add(handler));
    mockSocketHandlers.set(type, (data, message = socketReceipt()) => {
      // As the socket does: a Stop waits for the next player only while no
      // video session is open to take it.
      const { Command, Name } = (data ?? {}) as Record<string, unknown>;
      if ((Command ?? Name) === "Stop" && !isVideoSessionOpen())
        mockSocket.pendingStop = {
          MessageType: type,
          Data: data,
          ...message,
        };
      for (const each of [...handlers]) each(data, message);
    });
    return () => {
      handlers.delete(handler);
      if (handlers.size === 0) mockSocketHandlers.delete(type);
    };
  },
  holdStop: (
    stop: Parameters<ReturnType<typeof useWebSocketContext>["holdStop"]>[0],
  ) => {
    mockSocket.pendingStop = stop;
  },
  consumePendingStop: () => {
    const stop = mockSocket.pendingStop;
    mockSocket.pendingStop = null;
    return stop;
  },
  retainInBackground: () => mockNoop,
};
/** A message from the server, to every handler subscribed to its type. */
const socketMessage = (type: string, data: unknown) => {
  mockSocketHandlers.get(type)?.(data);
};
const mockSyncPlay = {
  enabled: false,
  watching: false,
  group: null,
  playlist: [],
  error: null as string | null,
  resolveVideos: async () => [],
  registerPlayer: (_player: SyncPlayPlayerAdapter) => mockNoop,
  notifyBuffering: mockNoop,
  notifyProgress: mockNoop,
  playItems: jest.fn(async (..._args: unknown[]) => undefined),
  requestSeek: jest.fn(async (_ticks: number) => undefined),
  stopWatching: jest.fn(async () => undefined),
  suspendGroup: jest.fn(async () => undefined),
  notifyReady: jest.fn(),
  notifyOpened: jest.fn(),
};
const mockDownloads = {
  getDownloadedItemById: () => undefined,
  getDownloadedItems: () => [],
};
// What useDownload returns: a new object re-runs the provider's listener
// effect, as a download state change does.
let mockDownloadUtils = mockDownloads;
/** Off for the Classic player: every play goes to the JS player page. */
let mockNativeChrome = true;
const mockOrientation = {
  lockOrientation: mockNoop,
  unlockOrientation: mockNoop,
};

jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: "en" } }),
}));
jest.mock("react-native-edge-to-edge", () => ({ SystemBars: () => null }));
jest.mock("@/packages/expo-screen-orientation", () => ({
  OrientationLock: { PORTRAIT_UP: 1, LANDSCAPE: 5 },
}));
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => mockDownloadUtils,
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => mockSyncPlay,
}));
jest.mock("@/providers/WebSocketProvider", () => ({
  useWebSocketContext: () => mockSocket,
}));
jest.mock("@/hooks/useOrientation", () => ({
  useOrientation: () => mockOrientation,
}));
// The TV's sign-out after inactivity; the provider is a no-op off TV.
const mockInactivity = {
  resetInactivityTimer: jest.fn(),
  pauseInactivityTimer: jest.fn(),
  resumeInactivityTimer: jest.fn(),
};
jest.mock("@/providers/InactivityProvider", () => ({
  useInactivity: () => mockInactivity,
}));
// A close retried after no answer waits before going out again; not here.
jest.mock("@/constants/Playback", () => ({
  ...jest.requireActual("@/constants/Playback"),
  LIVE_STREAM_CLOSE_RETRY_DELAY_MS: 0,
}));
jest.mock("@/hooks/usePlaybackManager", () => ({
  usePlaybackManager: () => mockPlayback,
}));
const mockRemoteSubtitles = {
  searchAsync: async (): Promise<object[]> => [],
  downloadAsync: async (): Promise<object> => ({}),
  hasOpenSubtitlesApiKey: false,
};
jest.mock("@/hooks/useRemoteSubtitles", () => ({
  useRemoteSubtitles: () => mockRemoteSubtitles,
}));
jest.mock("@/hooks/useRevalidatePlaybackProgressCache", () => ({
  useInvalidatePlaybackProgressCache: () => mockNoop,
}));
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => "10.11.0",
}));
jest.mock("@/utils/atoms/settings", () => ({
  isNativePlayerSupported: true,
  isNativePlayerSupportedTV: false,
  isNativePlayerSupportedAndroidTV: false,
  isNativeChromeActive: () => mockNativeChrome,
  // The next-episode warm runs for ExoPlayer only and builds the device
  // profile from the engine.
  getActivePlayerType: () => mockEngine,
  useSettings: () => ({
    settings: mockSettings,
    updateSettings: mockUpdateSettings,
    pluginSettings: undefined,
  }),
}));
jest.mock("@/utils/jellyfin/getDefaultPlaySettings", () => ({
  getDefaultPlaySettings: (...args: [{ Id?: string }, ...unknown[]]) =>
    mockDefaultPlaySettings(...args),
  getAdjacentStartTicks: () => undefined,
}));
jest.mock("@/utils/jellyfin/image/getItemImageUrl", () => ({
  getItemImageUrl: () => null,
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
const mockRememberSeriesTrackFromRow = jest.fn();
jest.mock("@/utils/seriesTrackMemory", () => ({
  rememberSeriesTrackFromRow: (...args: unknown[]) =>
    mockRememberSeriesTrackFromRow(...args),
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
let mockCast: CastDoubleState = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));
// What the remote player shows and loads is the remote play's own spec; here, whether it opens. A play the hand-off's
// staleness check refuses opens nothing, as the remote play returns before it presents.
const mockRemoteOpens: string[] = [];
const mockPlayOnRemote = jest.fn(
  async (
    _deps: unknown,
    play: { item: { Id?: string } },
    _remote: unknown,
    isStale: () => boolean,
  ) => {
    if (isStale()) return { status: "superseded" as const };
    mockRemoteOpens.push(play.item.Id ?? "");
    return { status: "loaded" as const };
  },
);
// The TV's Cast session as the hand-off reads it before the player closes; a queued wait answers one read each, as a
// TV that just connected does when its session starts.
let mockCastSession: { id: string } | null = { id: "session-1" };
let mockCastSessionWaits: Promise<{ id: string } | null>[] = [];
jest.mock("@/utils/remotePlayer/playOnRemote", () => ({
  playOnRemote: (...args: Parameters<typeof mockPlayOnRemote>) =>
    mockPlayOnRemote(...args),
  castSessionFor: async () => mockCastSessionWaits.shift() ?? mockCastSession,
  forgetRemotePlay: (
    ...args: Parameters<
      typeof import("@/utils/remotePlayer/playOnRemote")["forgetRemotePlay"]
    >
  ) =>
    jest
      .requireActual("@/utils/remotePlayer/playOnRemote")
      .forgetRemotePlay(...args),
}));

const api: ReturnType<typeof makeApi> = jest.requireMock(
  "@/providers/JellyfinProvider",
).apiAtom.init;
const log: { logAndCaptureError: jest.Mock; writeToLog: jest.Mock } =
  jest.requireMock("@/utils/log");
const { warmUpcomingSubtitles }: { warmUpcomingSubtitles: jest.Mock } =
  jest.requireMock("@/utils/nativePlayer/warmUpcomingSubtitles");
const { File } = jest.requireActual("@/test-utils/fileSystem")
  .fileSystemModule as typeof import("@/test-utils/fileSystem")["fileSystemModule"];
const nativePlayerMock = jest.requireMock("@/modules/mpv-player") as {
  applyNativePlayerSyncPlayCommand: jest.Mock;
  updateNativePlayerNextEpisode: jest.Mock;
  updateNativePlayerSyncPlay: jest.Mock;
  nativePlayerPause: jest.Mock;
  nativePlayerPlay: jest.Mock;
  nativePlayerShowNotice: jest.Mock;
  nativePlayerToggleMute: jest.Mock;
  dismissNativePlayer: () => Promise<void>;
  isNativePlayerModuleAvailable: () => boolean;
  isNativePlayerSyncPlayAvailable: () => boolean;
  loadNativePlayerStream: (config: MockConfig) => Promise<void>;
  nativePlayerSetSubtitleTrack: (id: number) => Promise<void>;
  nativePlayerAddExternalSubtitle: jest.Mock;
  nativePlayerDisableSubtitles: jest.Mock;
  nativePlayerSetSubtitleAssOverride: jest.Mock;
  nativePlayerGetSubtitleTracks: jest.Mock;
  nativePlayerSeekTo: jest.Mock;
  showNativePlayer: jest.Mock;
  updateNativePlayerTrackMenus: jest.Mock;
};

const REPORTS: Record<string, string> = {
  "https://jellyfin.example.com/Sessions/Playing": "start",
  "https://jellyfin.example.com/Sessions/Playing/Progress": "progress",
  "https://jellyfin.example.com/Sessions/Playing/Stopped": "stop",
};

/** Playback reports the server received, in order, with their PlaySessionId. */
const serverReports = () =>
  api.mock.history.post.flatMap((request) => {
    const kind = REPORTS[request.url ?? ""];
    return kind ? [`${kind} ${JSON.parse(request.data).PlaySessionId}`] : [];
  });

/** The start reports the server received. */
const startReports = () =>
  api.mock.history.post
    .filter((request) => REPORTS[request.url ?? ""] === "start")
    .map((request) => JSON.parse(request.data));

/** Lets the promise chains started by the last action run out. */
const settle = async () => {
  for (let i = 0; i < 20; i++) {
    await act(async () => {});
  }
};

let player: ReturnType<typeof useNativePlayer>;
const Probe = () => {
  player = useNativePlayer();
  return null;
};

const mount = async () => {
  const view = await render(
    <NativePlayerProvider>
      <Probe />
    </NativePlayerProvider>,
  );
  await settle();
  return view;
};

const play = (itemId: string) =>
  player.presentFromRequest({ itemId, offline: false });

/** Opens the player on an item and lets its stream load. */
const open = async (itemId: string) => {
  await act(async () => {
    await play(itemId);
  });
  await settle();
  await act(async () =>
    mockNative.emit("onLoad", {
      url: mockNative.presented[mockNative.presented.length - 1],
    }),
  );
};

/** Holds every stream negotiation that starts from now on. */
const holdNegotiations = () => {
  mockNegotiation.held = true;
};

/** Whether each stream negotiation so far was told nobody waits for it any more. */
const abandonedNegotiations = () =>
  mockNegotiation.params.map(
    (params) => (params as { signal?: AbortSignal }).signal?.aborted,
  );

const releaseNegotiations = async () => {
  mockNegotiation.held = false;
  const waiting = mockNegotiation.waiting.splice(0);
  await act(async () => {
    for (const release of waiting) release();
  });
  await settle();
};

/**
 * The player closing on its own, by its close button unless told otherwise:
 * onDismiss goes out while the module still holds its session.
 */
const startClosing = async (
  reason: "closeButton" | "playbackEnded" = "closeButton",
) => {
  if (mockNative.session) mockNative.session.closing = true;
  await act(async () =>
    mockNative.emit("onDismiss", {
      positionSec: 60,
      durationSec: 1800,
      reason,
    }),
  );
  await settle();
};

/** The dismissal is over: the cross-dissolve on iOS, the same pass on Android. */
const finishClosing = () => {
  mockNative.session = null;
};

/** Lets a play waiting for a closing player see it gone, in real time. */
const waitForClosedPlayer = () =>
  act(() => new Promise((resolve) => setTimeout(resolve, 150)));

/** The live streams the app asked the server to close. */
const closedLiveStreams = () =>
  api.mock.history.post.flatMap((request) => {
    const match = /\/LiveStreams\/Close\?liveStreamId=([^&]+)/.exec(
      request.url ?? "",
    );
    return match ? [match[1]] : [];
  });

/** Holds every stop report until the returned release is called. */
const holdStopReports = () => {
  const pending: Array<() => void> = [];
  api.mock.resetHandlers();
  api.mock
    .onPost("https://jellyfin.example.com/Sessions/Playing/Stopped")
    .reply(
      () =>
        new Promise((resolve) => {
          pending.push(() => resolve([200, {}]));
        }),
    );
  api.mock.onAny().reply(200, {});
  return async () => {
    await act(async () => {
      for (const release of pending.splice(0)) release();
    });
    await settle();
  };
};

const pickQuality = async (bitrateValue: number) => {
  await act(async () =>
    mockNative.emit("onQualitySelected", { bitrateValue, positionSec: 60 }),
  );
  await settle();
};

/** The playbacks whose conversion the app asked the server to end. */
const endedConversions = () =>
  api.mock.history.delete.map(({ params }) => params.playSessionId);

/**
 * Starts a request and lets it run up to whatever holds it. Wrapped: an async
 * function returning the pending promise would wait for it instead.
 */
const start = async (request: () => Promise<unknown>) => {
  const started: { done: Promise<unknown> } = { done: Promise.resolve() };
  await act(async () => {
    started.done = request();
  });
  return started;
};

beforeEach(() => {
  stubReactNative();
  AppState.currentState = "active";
  mockNative.session = null;
  mockNative.listeners.clear();
  mockSocket.pendingStop = null;
  mockNative.presented = [];
  mockNative.loaded = [];
  mockNative.loadedAutoplay = [];
  mockNative.holdPresentation = false;
  mockNative.pendingPresentations = [];
  mockNative.audioTracks = [];
  mockNative.holdAudioSwitch = false;
  mockNative.pendingAudioSwitches = [];
  mockNative.holdAudioList = false;
  mockNative.pendingAudioLists = [];
  mockNative.refuseAudioList = false;
  mockNative.menuPushes = 0;
  mockNative.audioMenu = [];
  mockNative.builtAudioMenu = [];
  mockNative.audioSelected = undefined;
  mockNative.builtAudioSelected = undefined;
  mockNative.audioSwitches = [];
  mockNative.aid = undefined;
  mockNative.refuseAudioSwitch = false;
  mockNative.holdDismiss = false;
  mockNative.pendingDismisses = [];
  mockNative.refuseLoad = false;
  mockNative.presentationCancellation = null;
  mockNegotiation.held = false;
  mockNegotiation.waiting = [];
  mockNegotiation.count = 0;
  mockNegotiation.params = [];
  mockNegotiation.live = false;
  mockNegotiation.sharedLiveStreamId = null;
  mockRemoteProgress.held = null;
  mockPlayback.nextItem = mockNextEpisode;
  mockNegotiation.bitrate = undefined;
  mockNegotiation.failing.clear();
  mockNegotiation.streams = undefined;
  mockNegotiation.audioIndex = undefined;
  mockNegotiation.transcoding = false;
  mockNegotiation.prepared = false;
  mockNegotiation.tunerSourceId = undefined;
  mockSeed.subtitleIndex = -1;
  mockSeed.burnedInSubtitleIndex = undefined;
  mockSeed.extraSubtitleIndices = [];
  mockSeed.forcedSubtitleIndices = [];
  mockSeed.subtitleDeliveryUrls = {};
  mockSeed.runTimeTicks = undefined;
  mockSeed.burnedInDownload = false;
  mockSeed.unlisted = false;
  mockSeed.forceOriginal = false;
  mockDeliveryPlan.remoteUrls = {};
  fakeFiles.clear();
  nativePlayerMock.nativePlayerAddExternalSubtitle.mockClear();
  nativePlayerMock.nativePlayerDisableSubtitles.mockClear();
  nativePlayerMock.nativePlayerGetSubtitleTracks.mockReset();
  nativePlayerMock.nativePlayerGetSubtitleTracks.mockResolvedValue([]);
  nativePlayerMock.updateNativePlayerTrackMenus.mockClear();
  api.mock.reset();
  api.mock.onAny().reply(200, {});
  log.logAndCaptureError.mockClear();
  mockEngine = "mpv";
  mockDefaultPlaySettings.mockClear();
  warmUpcomingSubtitles.mockClear();
  warmUpcomingSubtitles.mockImplementation(async () => true);
  mockCast = nextCastDoubleState(mockCast);
  mockPlayOnRemote.mockClear();
  mockRemoteOpens.length = 0;
  mockCastSession = { id: "session-1" };
  mockCastSessionWaits = [];
});

afterEach(() => {
  jest.restoreAllMocks();
});

// Sentry REACT-NATIVE-BR: every event carried replace: true, so each was a
// swap whose player went away while its stream was negotiating. The swap
// fell through to a fresh present(), which iOS refuses while the closing
// player is still fading out.
describe("a swap the player closes under", () => {
  const swaps: Array<[string, () => Promise<unknown>]> = [
    // A same-item re-negotiation: PlaybackInfo with no item fetch before it.
    [
      "a quality change",
      async () =>
        mockNative.emit("onQualitySelected", {
          bitrateValue: 4_000_000,
          positionSec: 60,
        }),
    ],
    // An episode change: the next item is fetched, then negotiated.
    [
      "the next episode",
      async () =>
        mockNative.emit("onNextEpisodeRequested", {
          reason: "userTap",
          positionSec: 60,
        }),
    ],
    // A remote Play, a SyncPlay launch: a request from outside the player.
    ["a play request", () => play("item-3")],
  ];

  test.each(swaps)(
    "%s does not present a second player while the first is closing",
    async (_name, request) => {
      await mount();
      await open("item-1");
      holdNegotiations();
      const swap = await start(request);

      await startClosing();
      await releaseNegotiations();
      await act(async () => {
        await swap.done;
      });

      // The Sentry event: "NativePlayer present/load failed", replace: true.
      expect(log.logAndCaptureError).not.toHaveBeenCalled();
      expect(mockNative.presented).toHaveLength(1);
      // Nor a load into the player that is on its way out.
      expect(mockNative.loaded).toHaveLength(0);
    },
  );

  // The server may be converting for it already: closing is what ends that.
  test.each(swaps)("%s still being prepared is told so", async (_name, ask) => {
    await mount();
    await open("item-1");
    holdNegotiations();
    await start(ask);

    expect(abandonedNegotiations().at(-1)).toBe(false);
    await startClosing();

    expect(abandonedNegotiations().at(-1)).toBe(true);
  });

  // Android drops its session right after emitting onDismiss, iOS once the
  // fade is over: presenting then succeeds, and the closed player reopens.
  test("a play request does not reopen a player that has finished closing", async () => {
    await mount();
    await open("item-1");
    holdNegotiations();
    const swap = await start(() => play("item-3"));

    await startClosing();
    finishClosing();
    await releaseNegotiations();

    // Handled, so the caller does not open the JS player in its place.
    await expect(swap.done).resolves.toBe(true);
    expect(mockNative.presented).toHaveLength(1);
    // Nothing started on the server for the dropped stream.
    expect(serverReports()).toEqual([
      "start play-session-1",
      "stop play-session-1",
    ]);

    // And nothing is left behind: the next play opens the player.
    await act(async () => {
      await expect(play("item-4")).resolves.toBe(true);
    });
    await settle();
    expect(mockNative.presented).toHaveLength(2);
    expect(serverReports()).toEqual([
      "start play-session-1",
      "stop play-session-1",
      "start play-session-3",
    ]);
  });

  // The swap's stream negotiated from the server: dropping it closes it.
  test("a dropped swap closes the live stream it opened", async () => {
    await mount();
    await open("item-1");
    mockNegotiation.live = true;
    holdNegotiations();
    const swap = await start(async () =>
      mockNative.emit("onQualitySelected", {
        bitrateValue: 4_000_000,
        positionSec: 60,
      }),
    );

    await startClosing();
    await releaseNegotiations();
    await act(async () => {
      await swap.done;
    });

    expect(mockNative.loaded).toHaveLength(0);
    expect(closedLiveStreams()).toEqual(["live-play-session-2"]);
  });
});

// An episode change asked for in the last seconds, or a remote Play, races
// the end of the stream: the player closes on its own while the next item
// is negotiating. That item still plays, in a new player once the old one
// is gone.
describe("a swap whose stream ended under it", () => {
  test("plays the next episode in a new player", async () => {
    await mount();
    await open("item-1");
    holdNegotiations();
    const swap = await start(async () =>
      mockNative.emit("onNextEpisodeRequested", {
        reason: "userTap",
        positionSec: 1795,
      }),
    );

    await startClosing("playbackEnded");
    expect(abandonedNegotiations().at(-1)).toBe(false);
    await releaseNegotiations();
    // Not while the closing player still holds the module, which iOS
    // refuses (Sentry REACT-NATIVE-BR).
    expect(mockNative.presented).toHaveLength(1);

    finishClosing();
    await waitForClosedPlayer();
    await act(async () => {
      await swap.done;
    });
    await settle();

    expect(mockNative.presented).toEqual([
      "https://jellyfin.example.com/Videos/item-1/stream?PlaySessionId=play-session-1",
      "https://jellyfin.example.com/Videos/item-2/stream?PlaySessionId=play-session-2",
    ]);
    expect(log.logAndCaptureError).not.toHaveBeenCalled();
    expect(serverReports()).toEqual([
      "start play-session-1",
      "stop play-session-1",
      "start play-session-2",
    ]);
  });

  // The same item has nothing left to play once its stream has ended.
  test("drops a quality change", async () => {
    await mount();
    await open("item-1");
    holdNegotiations();
    const swap = await start(async () =>
      mockNative.emit("onQualitySelected", {
        bitrateValue: 4_000_000,
        positionSec: 1795,
      }),
    );

    await startClosing("playbackEnded");
    finishClosing();
    await releaseNegotiations();
    await act(async () => {
      await swap.done;
    });

    expect(mockNative.presented).toHaveLength(1);
    expect(mockNative.loaded).toHaveLength(0);
    expect(log.logAndCaptureError).not.toHaveBeenCalled();
  });
});

// A server that names tracks from the file name lists one audio stream; mpv
// finds two. Putting mpv back on the selected track waits on mpv's queue, and
// another play can take the player meanwhile.
describe("audio tracks only mpv found", () => {
  test("are offered in the audio menu once mpv lists them, and selecting one switches mpv to it", async () => {
    mockNegotiation.streams = [{ Type: "Audio", Index: 1, Language: "fre" }];
    mockNative.audioTracks = [{ lang: "fre" }, { lang: "eng" }];
    await mount();
    await open("item-1");
    const pushes = mockNative.menuPushes;

    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();

    expect(mockNative.menuPushes).toBeGreaterThan(pushes);
    expect(mockNative.audioMenu).toEqual([1, PLAYER_AUDIO_INDEX_BASE + 1]);

    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "audio",
        jellyfinIndex: PLAYER_AUDIO_INDEX_BASE + 1,
        positionSec: 0,
      }),
    );
    await settle();

    expect(mockNative.audioSwitches).toEqual([2]);
  });

  // mpv refused the switch back to the selected track: the tracks it found are offered all the same, and what
  // follows the hop (the mute automation on tracksReady) still runs.
  test("are offered even when mpv refuses the switch back to the selected track", async () => {
    mockNegotiation.streams = [{ Type: "Audio", Index: 1, Language: "fre" }];
    mockNegotiation.audioIndex = 1;
    mockNative.audioTracks = [{ lang: "fre" }, { lang: "eng" }];
    mockNative.refuseAudioSwitch = true;
    await mount();
    await open("item-1");

    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();

    expect(mockNative.audioSwitches).toEqual([1]);
    expect(mockNative.audioMenu).toEqual([1, PLAYER_AUDIO_INDEX_BASE + 1]);
  });

  // mpv listed no audio track (yet): nothing says where the selection sits in
  // the file, so mpv stays on the stream's own track.
  test("leave mpv on the stream's track while it lists none", async () => {
    mockNegotiation.streams = [{ Type: "Audio", Index: 1, Language: "fre" }];
    mockNegotiation.audioIndex = 1;
    await mount();
    await open("item-1");
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();

    expect(mockNative.audioSwitches).toEqual([]);
  });

  // The index came from the server, whose answer for the stream lists less.
  test("leave the server a track it gave and no longer lists when the quality changes", async () => {
    mockNegotiation.streams = [{ Type: "Audio", Index: 1, Language: "fre" }];
    mockNegotiation.audioIndex = 2;
    await mount();
    await open("item-1");

    await act(async () =>
      mockNative.emit("onQualitySelected", {
        bitrateValue: 4_000_000,
        positionSec: 30,
      }),
    );
    await settle();

    expect(mockNegotiation.params).toHaveLength(2);
    expect(mockNegotiation.params[1].req.audioIndex).toBe(2);
  });

  // A transcode carries only the track the server encoded into it.
  test("fall back to the server's default track once a quality change brings a transcode", async () => {
    mockNegotiation.streams = [{ Type: "Audio", Index: 1, Language: "fre" }];
    mockNative.audioTracks = [{ lang: "fre" }, { lang: "eng" }];
    await mount();
    await open("item-1");
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();
    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "audio",
        jellyfinIndex: PLAYER_AUDIO_INDEX_BASE + 1,
        positionSec: 0,
      }),
    );
    await settle();

    const changeQuality = async (bitrateValue: number) => {
      await act(async () =>
        mockNative.emit("onQualitySelected", { bitrateValue, positionSec: 30 }),
      );
      await settle();
      await act(async () =>
        mockNative.emit("onLoad", {
          url: mockNative.loaded[mockNative.loaded.length - 1],
        }),
      );
      await act(async () => mockNative.emit("onTracksReady", {}));
      await settle();
    };
    mockNegotiation.transcoding = true;
    await changeQuality(4_000_000);
    mockNegotiation.transcoding = false;
    await changeQuality(8_000_000);

    // Both qualities were negotiated and loaded, each without an audio index,
    // so the server encoded and sent its default track.
    expect(mockNative.loaded).toHaveLength(2);
    expect(mockNegotiation.params.map((p) => p.req.audioIndex)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    // Back on a direct stream, mpv is not put back on the dropped track.
    expect(mockNative.audioSwitches).toEqual([2]);
  });

  // The quality change asked for the track selected when it started; a pick
  // made while it negotiates is the one to keep.
  test("keep one picked while a quality change negotiates", async () => {
    mockNegotiation.streams = [{ Type: "Audio", Index: 1, Language: "fre" }];
    mockNegotiation.audioIndex = 1;
    mockNative.audioTracks = [{ lang: "fre" }, { lang: "eng" }];
    await mount();
    await open("item-1");
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();
    const pick = async (jellyfinIndex: number) => {
      await act(async () =>
        mockNative.emit("onTrackSelectionRequested", {
          kind: "audio",
          jellyfinIndex,
          positionSec: 0,
        }),
      );
      await settle();
    };

    holdNegotiations();
    const swap = await start(async () =>
      mockNative.emit("onQualitySelected", {
        bitrateValue: 4_000_000,
        positionSec: 30,
      }),
    );
    await pick(PLAYER_AUDIO_INDEX_BASE + 1);
    await releaseNegotiations();
    await act(async () => {
      await swap.done;
    });
    await act(async () =>
      mockNative.emit("onLoad", {
        url: mockNative.loaded[mockNative.loaded.length - 1],
      }),
    );
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();

    expect(mockNative.loaded).toHaveLength(1);
    expect(mockNative.audioSwitches.at(-1)).toBe(2);
  });

  // The server lists English since the pick (it probed the file meanwhile):
  // the pick carried over is the file's second track, which the new list
  // gives English's own index, whether the list still misses a track or
  // names them all.
  test.each([
    [
      "misses one",
      [
        { Type: "Audio", Index: 1, Language: "fre" },
        { Type: "Audio", Index: 2, Language: "eng" },
      ],
      [1, 2, PLAYER_AUDIO_INDEX_BASE + 2],
    ],
    [
      "names them all",
      [
        { Type: "Audio", Index: 1, Language: "fre" },
        { Type: "Audio", Index: 2, Language: "eng" },
        { Type: "Audio", Index: 3, Language: "ger" },
      ],
      [1, 2, 3],
    ],
  ])(
    "follow one carried over a quality change onto the row the server now lists it under, when its list %s",
    async (_, streams, menu) => {
      mockNegotiation.streams = [{ Type: "Audio", Index: 1, Language: "fre" }];
      mockNative.audioTracks = [
        { lang: "fre" },
        { lang: "eng" },
        { lang: "ger" },
      ];
      await mount();
      await open("item-1");
      await act(async () => mockNative.emit("onTracksReady", {}));
      await settle();
      await act(async () =>
        mockNative.emit("onTrackSelectionRequested", {
          kind: "audio",
          jellyfinIndex: PLAYER_AUDIO_INDEX_BASE + 1,
          positionSec: 0,
        }),
      );
      await settle();
      const switches = mockNative.audioSwitches.length;

      mockNegotiation.streams = streams;
      await act(async () =>
        mockNative.emit("onQualitySelected", {
          bitrateValue: 4_000_000,
          positionSec: 30,
        }),
      );
      await settle();
      await act(async () =>
        mockNative.emit("onLoad", {
          url: mockNative.loaded[mockNative.loaded.length - 1],
        }),
      );
      await act(async () => mockNative.emit("onTracksReady", {}));
      await settle();

      expect(mockNative.audioMenu).toEqual(menu);
      expect(mockNative.audioSwitches.slice(switches)).toEqual([2]);
      expect(mockNative.audioSelected).toBe(2);
    },
  );

  // The automatic subtitle follows the language of the track playing. Until
  // mpv has listed the tracks, the one carried over is in no list, and the
  // server's default (French) would be taken for it.
  describe("give a mute after a quality change the subtitle of the track carried over", () => {
    const FOUND = [{ lang: "fre" }, { lang: "eng" }];
    const sidecar = (Index: number, Language: string) => ({
      Type: "Subtitle",
      Index,
      Language,
      DeliveryMethod: "External",
      DeliveryUrl: `file:///${Language}.srt`,
    });
    const FRENCH = ["file:///fre.srt"];
    const ENGLISH = ["file:///eng.srt"];

    const setMuted = async (muted: boolean) => {
      await act(async () =>
        mockNative.emit("onMuteStateChanged", { muted, positionSec: 30 }),
      );
      await settle();
    };
    const tracksReady = async () => {
      await act(async () => mockNative.emit("onTracksReady", {}));
      await settle();
    };
    const pick = async (kind: "audio" | "subtitle", jellyfinIndex: number) => {
      await act(async () =>
        mockNative.emit("onTrackSelectionRequested", {
          kind,
          jellyfinIndex,
          positionSec: 0,
        }),
      );
      await settle();
    };
    const changeQuality = async () => {
      await act(async () =>
        mockNative.emit("onQualitySelected", {
          bitrateValue: 4_000_000,
          positionSec: 30,
        }),
      );
      await settle();
      await act(async () =>
        mockNative.emit("onLoad", {
          url: mockNative.loaded[mockNative.loaded.length - 1],
        }),
      );
    };
    /** The subtitle files handed to mpv, in order. */
    const attached = () =>
      nativePlayerMock.nativePlayerAddExternalSubtitle.mock.calls;
    const subtitleSelected = () =>
      nativePlayerMock.updateNativePlayerTrackMenus.mock.calls.at(-1)?.[0]
        .subtitleIndex;

    beforeEach(async () => {
      mockSettings.subtitlesOnMute = true;
      mockNegotiation.streams = [
        { Type: "Audio", Index: 1, Language: "fre" },
        sidecar(2, "fre"),
        sidecar(3, "eng"),
      ];
      mockNative.audioTracks = FOUND;
      await mount();
      await open("item-1");
      await tracksReady();
      await pick("audio", PLAYER_AUDIO_INDEX_BASE + 1);
    });
    afterEach(() => {
      mockSettings.subtitlesOnMute = undefined;
    });

    test.each(["before", "while", "after"])(
      "when the sound is cut %s mpv lists the tracks",
      async (moment) => {
        await changeQuality();

        if (moment === "before") await setMuted(true);
        mockNative.holdAudioList = true;
        await tracksReady();
        if (moment === "while") await setMuted(true);
        await act(async () => {
          for (const list of mockNative.pendingAudioLists.splice(0)) list();
        });
        await settle();
        if (moment === "after") await setMuted(true);

        expect(attached()).toEqual([ENGLISH]);
      },
    );

    // A ready event left over from the replaced stream can come in before the
    // new file is open, when mpv lists no track.
    test("when a first ready event finds no track yet", async () => {
      await changeQuality();
      await setMuted(true);
      mockNative.audioTracks = [];
      await tracksReady();
      expect(attached()).toEqual([]);

      mockNative.audioTracks = FOUND;
      await tracksReady();

      expect(attached()).toEqual([ENGLISH]);
    });

    // Nothing puts mpv back on English then: it plays the server's default.
    test("or of the server's default when mpv fails to list them", async () => {
      await changeQuality();
      await setMuted(true);
      mockNative.refuseAudioList = true;
      await tracksReady();

      expect(attached()).toEqual([FRENCH]);
    });

    test("unless the user turns the subtitles off meanwhile", async () => {
      await changeQuality();
      await setMuted(true);
      await pick("subtitle", -1);
      await tracksReady();

      expect(attached()).toEqual([]);
    });

    test("unless the user turns them off while mpv goes back to the track", async () => {
      await changeQuality();
      await setMuted(true);
      mockNative.holdAudioSwitch = true;
      await tracksReady();
      await pick("subtitle", -1);
      await act(async () => {
        for (const done of mockNative.pendingAudioSwitches.splice(0)) done();
      });
      await settle();

      expect(mockNative.audioSwitches.at(-1)).toBe(2);
      expect(attached()).toEqual([]);
    });

    // Turning it off needs no language, and another episode picked meanwhile
    // would take it for the user's own.
    test("and turn it off as soon as the sound is back, before mpv lists them", async () => {
      await setMuted(true);
      expect(subtitleSelected()).toBe(3);
      mockSeed.subtitleIndex = 3;
      await changeQuality();
      await setMuted(false);

      expect(subtitleSelected()).toBe(-1);
    });
  });

  // The first tracksReady comes as the file opens; at FILE_LOADED mpv then
  // goes back to the stream's initial track, the server's default, and lists
  // the tracks again, as many as before.
  test("put mpv back on one carried over a quality change once the loaded file resets its track", async () => {
    mockNegotiation.streams = [{ Type: "Audio", Index: 1, Language: "fre" }];
    mockNative.audioTracks = [{ lang: "fre" }, { lang: "eng" }];
    await mount();
    await open("item-1");
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();
    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "audio",
        jellyfinIndex: PLAYER_AUDIO_INDEX_BASE + 1,
        positionSec: 0,
      }),
    );
    await settle();

    await act(async () =>
      mockNative.emit("onQualitySelected", {
        bitrateValue: 4_000_000,
        positionSec: 30,
      }),
    );
    await settle();
    await act(async () =>
      mockNative.emit("onLoad", {
        url: mockNative.loaded[mockNative.loaded.length - 1],
      }),
    );
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();
    mockNative.aid = 1;
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();

    expect(mockNative.aid).toBe(2);
    expect(mockNative.audioSelected).toBe(PLAYER_AUDIO_INDEX_BASE + 1);
  });

  // The old session takes picks until its stop report is in and the new
  // stream is handed the player.
  test("keep one picked while the replaced stream's stop report is pending", async () => {
    mockNegotiation.streams = [{ Type: "Audio", Index: 1, Language: "fre" }];
    mockNegotiation.audioIndex = 1;
    mockNative.audioTracks = [{ lang: "fre" }, { lang: "eng" }];
    await mount();
    await open("item-1");
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();

    const stops: Array<() => void> = [];
    api.mock.resetHandlers();
    api.mock
      .onPost("https://jellyfin.example.com/Sessions/Playing/Stopped")
      .reply(
        () =>
          new Promise((resolve) => {
            stops.push(() => resolve([200, {}]));
          }),
      );
    api.mock.onAny().reply(200, {});
    await act(async () =>
      mockNative.emit("onQualitySelected", {
        bitrateValue: 4_000_000,
        positionSec: 30,
      }),
    );
    await settle();
    expect(stops).toHaveLength(1);
    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "audio",
        jellyfinIndex: PLAYER_AUDIO_INDEX_BASE + 1,
        positionSec: 0,
      }),
    );
    await settle();
    await act(async () => {
      for (const release of stops.splice(0)) release();
    });
    await settle();
    await act(async () =>
      mockNative.emit("onLoad", {
        url: mockNative.loaded[mockNative.loaded.length - 1],
      }),
    );
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();

    expect(mockNative.loaded).toHaveLength(1);
    expect(mockNative.audioSwitches[mockNative.audioSwitches.length - 1]).toBe(
      2,
    );
  });

  // A player-only index is a position in one file: another source of the
  // item orders its tracks its own way.
  test("leave a track only mpv found behind when the item plays from another source", async () => {
    mockNegotiation.streams = [{ Type: "Audio", Index: 1, Language: "fre" }];
    mockNegotiation.audioIndex = 1;
    mockNative.audioTracks = [{ lang: "fre" }, { lang: "eng" }];
    await mount();
    await open("item-1");
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();
    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "audio",
        jellyfinIndex: PLAYER_AUDIO_INDEX_BASE + 1,
        positionSec: 0,
      }),
    );
    await settle();
    const switches = mockNative.audioSwitches.length;

    mockNative.audioTracks = [{ lang: "eng" }, { lang: "ger" }];
    await act(async () => {
      await player.presentFromRequest({
        itemId: "item-1",
        mediaSourceId: "source-b",
        offline: false,
      });
    });
    await settle();
    await act(async () =>
      mockNative.emit("onLoad", {
        url: mockNative.loaded[mockNative.loaded.length - 1],
      }),
    );
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();

    expect(mockNative.loaded).toHaveLength(1);
    expect(mockNative.audioSwitches.slice(switches)).toEqual([1]);
  });

  // Offline, the player's tracks are not read: the download record names the
  // one the file plays, and nothing would settle a player-only index.
  test("give way to the download record's track when the downloaded file replaces the stream", async () => {
    mockNegotiation.streams = [{ Type: "Audio", Index: 1, Language: "fre" }];
    mockNegotiation.audioIndex = 1;
    mockNative.audioTracks = [{ lang: "fre" }, { lang: "eng" }];
    await mount();
    await open("item-1");
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();
    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "audio",
        jellyfinIndex: PLAYER_AUDIO_INDEX_BASE + 1,
        positionSec: 0,
      }),
    );
    await settle();
    expect(mockNative.audioSelected).toBe(PLAYER_AUDIO_INDEX_BASE + 1);

    await act(async () => {
      await player.presentFromRequest({ itemId: "item-1", offline: true });
    });
    await settle();
    await act(async () =>
      mockNative.emit("onLoad", {
        url: mockNative.loaded[mockNative.loaded.length - 1],
      }),
    );
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();
    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "subtitle",
        jellyfinIndex: -1,
        positionSec: 0,
      }),
    );
    await settle();

    expect(mockNative.loaded).toHaveLength(1);
    expect(mockNative.audioMenu).toEqual([1]);
    expect(mockNative.audioSelected).toBe(1);
  });

  test("give way to a listed track picked while the replaced stream's stop report is pending", async () => {
    mockNegotiation.streams = [{ Type: "Audio", Index: 1, Language: "fre" }];
    mockNegotiation.audioIndex = 1;
    mockNative.audioTracks = [{ lang: "fre" }, { lang: "eng" }];
    await mount();
    await open("item-1");
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();
    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "audio",
        jellyfinIndex: PLAYER_AUDIO_INDEX_BASE + 1,
        positionSec: 0,
      }),
    );
    await settle();

    const stops: Array<() => void> = [];
    api.mock.resetHandlers();
    api.mock
      .onPost("https://jellyfin.example.com/Sessions/Playing/Stopped")
      .reply(
        () =>
          new Promise((resolve) => {
            stops.push(() => resolve([200, {}]));
          }),
      );
    api.mock.onAny().reply(200, {});
    await act(async () =>
      mockNative.emit("onQualitySelected", {
        bitrateValue: 4_000_000,
        positionSec: 30,
      }),
    );
    await settle();
    expect(stops).toHaveLength(1);
    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "audio",
        jellyfinIndex: 1,
        positionSec: 0,
      }),
    );
    await settle();
    await act(async () => {
      for (const release of stops.splice(0)) release();
    });
    await settle();
    await act(async () =>
      mockNative.emit("onLoad", {
        url: mockNative.loaded[mockNative.loaded.length - 1],
      }),
    );
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();

    expect(mockNative.loaded).toHaveLength(1);
    expect(mockNative.audioSwitches[mockNative.audioSwitches.length - 1]).toBe(
      1,
    );
  });

  // The server names every track by the time the quality changes: there is
  // nothing to merge, but the new stream was asked for before the pick.
  test("give way to a listed track picked during that wait when the server now lists them all", async () => {
    mockNegotiation.streams = [
      { Type: "Audio", Index: 1, Language: "fre" },
      { Type: "Audio", Index: 2, Language: "eng" },
    ];
    mockNegotiation.audioIndex = 1;
    mockNative.audioTracks = [
      { lang: "fre" },
      { lang: "eng" },
      { lang: "ger" },
    ];
    await mount();
    await open("item-1");
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();
    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "audio",
        jellyfinIndex: PLAYER_AUDIO_INDEX_BASE + 2,
        positionSec: 0,
      }),
    );
    await settle();

    const stops: Array<() => void> = [];
    api.mock.resetHandlers();
    api.mock
      .onPost("https://jellyfin.example.com/Sessions/Playing/Stopped")
      .reply(
        () =>
          new Promise((resolve) => {
            stops.push(() => resolve([200, {}]));
          }),
      );
    api.mock.onAny().reply(200, {});
    mockNegotiation.streams = [
      { Type: "Audio", Index: 1, Language: "fre" },
      { Type: "Audio", Index: 2, Language: "eng" },
      { Type: "Audio", Index: 3, Language: "ger" },
    ];
    await act(async () =>
      mockNative.emit("onQualitySelected", {
        bitrateValue: 4_000_000,
        positionSec: 30,
      }),
    );
    await settle();
    expect(stops).toHaveLength(1);
    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "audio",
        jellyfinIndex: 2,
        positionSec: 0,
      }),
    );
    await settle();
    await act(async () => {
      for (const release of stops.splice(0)) release();
    });
    await settle();
    // The loaded file plays the track its request named.
    mockNative.aid = 1;
    const switches = mockNative.audioSwitches.length;
    await act(async () =>
      mockNative.emit("onLoad", {
        url: mockNative.loaded[mockNative.loaded.length - 1],
      }),
    );
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();

    expect(mockNative.loaded).toHaveLength(1);
    expect(mockNative.audioSwitches.slice(switches)).toEqual([2]);
    expect(mockNative.audioSelected).toBe(2);

    // mpv resets to the stream's initial track once the file is loaded.
    mockNative.aid = 1;
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();
    expect(mockNative.aid).toBe(2);
  });

  // A remote Play command for the item on screen names its own track.
  test("give way to the audio track a new play of the same item asks for", async () => {
    mockNegotiation.streams = [{ Type: "Audio", Index: 1, Language: "fre" }];
    mockNative.audioTracks = [{ lang: "fre" }, { lang: "eng" }];
    await mount();
    await open("item-1");
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();
    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "audio",
        jellyfinIndex: PLAYER_AUDIO_INDEX_BASE + 1,
        positionSec: 0,
      }),
    );
    await settle();

    mockNegotiation.audioIndex = 1;
    await act(async () => {
      await player.presentFromRequest({
        itemId: "item-1",
        offline: false,
        audioIndex: 1,
      });
    });
    await settle();
    await act(async () =>
      mockNative.emit("onLoad", {
        url: mockNative.loaded[mockNative.loaded.length - 1],
      }),
    );
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();

    // The server is asked for the track the command named.
    expect(
      mockNegotiation.params[mockNegotiation.params.length - 1].req.audioIndex,
    ).toBe(1);
    expect(mockNative.loaded).toHaveLength(1);
    expect(mockNative.audioSwitches).toEqual([2, 1]);
  });

  // A tap on the menu of an earlier stream can arrive once a transcode,
  // whose menu has no such row, has replaced it.
  test("ignore a selection of one on a transcode instead of asking the server for it", async () => {
    mockNegotiation.streams = [{ Type: "Audio", Index: 1, Language: "fre" }];
    mockNegotiation.transcoding = true;
    await mount();
    await open("item-1");

    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "audio",
        jellyfinIndex: PLAYER_AUDIO_INDEX_BASE + 1,
        positionSec: 0,
      }),
    );
    await settle();

    expect(mockNegotiation.params).toHaveLength(1);
  });

  test("leave the next session's menus alone when it takes the player during a switch picked from the menu", async () => {
    mockNegotiation.streams = [{ Type: "Audio", Index: 1, Language: "fre" }];
    await mount();
    await open("item-1");

    mockNative.holdAudioSwitch = true;
    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "audio",
        jellyfinIndex: 1,
        positionSec: 0,
      }),
    );
    await settle();
    expect(mockNative.pendingAudioSwitches).toHaveLength(1);

    mockNative.holdAudioSwitch = false;
    await act(async () => {
      await expect(play("item-3")).resolves.toBe(true);
    });
    await settle();
    const pushes = mockNative.menuPushes;
    await act(async () => {
      for (const release of mockNative.pendingAudioSwitches.splice(0)) {
        release();
      }
    });
    await settle();

    expect(mockNative.menuPushes).toBe(pushes);
  });

  test("leave the next session's menus alone when it takes the player during the switch to the selected track", async () => {
    mockNegotiation.streams = [{ Type: "Audio", Index: 1, Language: "fre" }];
    mockNegotiation.audioIndex = 1;
    mockNative.audioTracks = [{ lang: "eng" }, { lang: "fre" }];
    await mount();
    await open("item-1");

    mockNative.holdAudioSwitch = true;
    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();
    expect(mockNative.pendingAudioSwitches).toHaveLength(1);

    mockNative.holdAudioSwitch = false;
    await act(async () => {
      await expect(play("item-3")).resolves.toBe(true);
    });
    await settle();
    const pushes = mockNative.menuPushes;
    await act(async () => {
      for (const release of mockNative.pendingAudioSwitches.splice(0)) {
        release();
      }
    });
    await settle();

    expect(mockNative.menuPushes).toBe(pushes);
  });
});

describe("a play while the player is up", () => {
  test("swaps the stream in place while the player is in picture in picture", async () => {
    await mount();
    await open("item-1");
    await act(async () =>
      mockNative.emit("onPictureInPictureChange", { isActive: true }),
    );

    await act(async () => {
      await expect(play("item-3")).resolves.toBe(true);
    });
    await settle();

    expect(mockNative.presented).toHaveLength(1);
    expect(mockNative.loaded).toEqual([
      "https://jellyfin.example.com/Videos/item-3/stream?PlaySessionId=play-session-2",
    ]);
    // The outgoing session is closed on the server before the new one starts.
    expect(serverReports()).toEqual([
      "start play-session-1",
      "stop play-session-1",
      "start play-session-2",
    ]);
  });

  test.each([
    { outcome: "completes", cancelled: false },
    { outcome: "is cancelled by Stop", cancelled: true },
  ])(
    "swaps into the first player while its presentation $outcome",
    async ({ cancelled }) => {
      stubReactNative({ OS: "android" });
      await mount();
      mockNative.holdPresentation = true;
      const first = await start(() => play("item-1"));
      await settle();

      const second = await start(() => play("item-3"));
      await settle();
      const reportsBeforeSetup = serverReports();
      if (cancelled) {
        await act(async () => {
          mockSocketHandlers.get("Playstate")?.({ Command: "Stop" });
        });
      }
      await act(async () => {
        for (const release of mockNative.pendingPresentations.splice(0)) {
          release();
        }
        await expect(first.done).resolves.toBe(true);
        await expect(second.done).resolves.toBe(true);
      });
      await settle();

      if (cancelled) {
        const activeAfterStop = player.isActive;
        mockNative.holdPresentation = false;
        mockNative.presentationCancellation = null;
        await act(async () => {
          await expect(play("item-4")).resolves.toBe(true);
        });
        await settle();

        expect(mockNative.presented).toEqual([
          expect.stringContaining("/Videos/item-1/"),
          expect.stringContaining("/Videos/item-4/"),
        ]);
        expect(activeAfterStop).toBe(false);
        expect(serverReports()).toEqual(["start play-session-3"]);
      } else {
        expect(mockNative.presented).toHaveLength(1);
        expect(serverReports()).toEqual(["start play-session-2"]);
      }
      expect(mockNative.loaded).toEqual([
        expect.stringContaining("/Videos/item-3/"),
      ]);
      expect(reportsBeforeSetup).toEqual([]);
    },
  );

  test.each([
    { cause: "host loss", stopWatchingCalls: 1 },
    { cause: "programmatic Stop", stopWatchingCalls: 0 },
  ])(
    "releases the queued Android SyncPlay player after $cause",
    async ({ cause, stopWatchingCalls }) => {
      stubReactNative({ OS: "android" });
      mockSyncPlay.enabled = true;
      mockSyncPlay.watching = true;
      try {
        await mount();
        mockNative.holdPresentation = true;
        const first = await start(() => play("item-1"));
        await settle();
        const replacement = await start(() => play("item-3"));
        await settle();
        expect(mockNative.loaded).toHaveLength(1);

        if (cause === "host loss") {
          mockNative.presentationCancellation = "PRESENT_HOST_LOST";
        } else {
          await act(() => nativePlayerMock.dismissNativePlayer());
        }
        await act(async () => {
          for (const release of mockNative.pendingPresentations.splice(0)) {
            release();
          }
        });

        expect(mockSyncPlay.stopWatching).toHaveBeenCalledTimes(
          stopWatchingCalls,
        );
        await expect(
          Promise.all([first.done, replacement.done]),
        ).resolves.toEqual([true, true]);
        expect(player.isActive).toBe(false);
        expect(serverReports()).toEqual([]);
      } finally {
        mockSyncPlay.enabled = false;
        mockSyncPlay.watching = false;
      }
    },
  );

  test("reports an iOS replacement that loads and stops before presentation completes", async () => {
    stubReactNative({ OS: "ios" });
    jest
      .spyOn(mockPlayback, "reportRemotePlaybackProgress")
      .mockImplementation(async (playbackProgressInfo) => {
        await getSessionApi(api).reportPlaybackProgress({
          playbackProgressInfo,
        });
        return undefined;
      });
    await mount();
    // iOS can load the replacement while the original presentation waits for rotation.
    mockNative.holdPresentation = true;
    const first = await start(() => play("item-1"));
    await settle();
    const replacement = await start(() => play("item-3"));
    await settle();

    await act(async () => {
      mockNative.emit("onLoad", { url: mockNative.loaded[0] });
      mockNative.emit("onPlaybackStateChange", { isPlaying: true });
    });
    await settle();
    await act(async () =>
      mockNative.emit("onProgress", {
        position: 60,
        duration: 1800,
        progress: 0,
        cacheSeconds: 0,
      }),
    );
    await settle();
    await act(async () => {
      mockSocketHandlers.get("Playstate")?.({ Command: "Stop" });
    });
    await settle();

    const reportsBeforePresentation = serverReports();
    await act(async () => {
      for (const release of mockNative.pendingPresentations.splice(0)) {
        release();
      }
    });
    await expect(Promise.all([first.done, replacement.done])).resolves.toEqual([
      true,
      true,
    ]);
    expect(reportsBeforePresentation).toEqual([
      "start play-session-2",
      "progress play-session-2",
      "progress play-session-2",
      "progress play-session-2",
      "stop play-session-2",
    ]);
    expect(serverReports()).toEqual(reportsBeforePresentation);
  });
});

// An audio track the stream does not carry needs another stream. Under Auto,
// an hour on, it measured the connection again with the old stream still
// downloading over it.
// Auto keeps the measure before while the stream it replaces still downloads,
// however old. Past that download, an episode change lets it measure again,
// or one measure would serve a whole queue.
describe("an episode change under Auto", () => {
  const progress = (position: number, cacheSeconds: number) =>
    act(async () =>
      mockNative.emit("onProgress", {
        position,
        duration: 1800,
        progress: 0,
        cacheSeconds,
      }),
    );
  const nextEpisode = async () => {
    await act(async () =>
      mockNative.emit("onNextEpisodeRequested", {
        reason: "userTap",
        positionSec: 1790,
      }),
    );
    await settle();
  };

  test("asks with the link in use while the stream played still downloads", async () => {
    await mount();
    await open("item-1");
    await progress(300, 30);

    await nextEpisode();

    expect(mockNegotiation.params).toHaveLength(2);
    expect(mockNegotiation.params[1].linkInUse).toBe(true);
  });

  test("leaves the link to the measure once the stream played is downloaded", async () => {
    await mount();
    await open("item-1");
    await progress(1780, 20);

    await nextEpisode();

    expect(mockNegotiation.params).toHaveLength(2);
    expect(mockNegotiation.params[1].linkInUse).toBe(false);
  });

  test("leaves the link to the measure once the stream played ended", async () => {
    await mount();
    await open("item-1");
    await act(async () =>
      mockNative.emit("onPlaybackEnded", { positionSec: 1800 }),
    );

    await nextEpisode();

    expect(mockNegotiation.params).toHaveLength(2);
    expect(mockNegotiation.params[1].linkInUse).toBe(false);
  });

  // A seek back puts the rest of the file to download again.
  test("asks with the link in use again after a seek back", async () => {
    await mount();
    await open("item-1");
    await progress(1780, 20);
    await progress(600, 30);

    await nextEpisode();

    expect(mockNegotiation.params[1].linkInUse).toBe(true);
  });
});

// The card left the number out for an episode with no season number, and read
// "SnullE1100" when the server sent null.
describe("the next episode card", () => {
  test.each([
    ["both numbers", 1, 2, "Example Show · S1E2"],
    ["a special", 0, 2, "Example Show · S0E2"],
    ["no season", undefined, 1100, "Example Show · E1100"],
    ["a null season", null, 1100, "Example Show · E1100"],
    ["no episode", 1, undefined, "Example Show"],
    ["neither", undefined, undefined, "Example Show"],
  ])(
    "names an episode with %s",
    async (_name, ParentIndexNumber, IndexNumber, subtitle) => {
      mockPlayback.nextItem = {
        ...mockNextEpisode,
        SeriesName: "Example Show",
        ParentIndexNumber,
        IndexNumber,
      };
      await mount();
      await open("item-1");

      expect(
        nativePlayerMock.updateNativePlayerNextEpisode,
      ).toHaveBeenLastCalledWith(expect.objectContaining({ subtitle }));
    },
  );
});

describe("a subtitle pick in the player", () => {
  // A forced and a full track often share a language: the series memory needs
  // the flag to pick the same kind in the next episode.
  test.each([
    [3, { kind: "server", language: undefined, forced: true }],
    [4, { kind: "server", language: undefined, forced: false }],
    [-1, { kind: "off" }],
  ])(
    "remembers pick %s for the series with its forced flag",
    async (jellyfinIndex, row) => {
      mockSeed.subtitleIndex = 3;
      mockSeed.extraSubtitleIndices = [4];
      mockSeed.forcedSubtitleIndices = [3];
      await mount();
      await open("item-1");
      mockRememberSeriesTrackFromRow.mockClear();

      await act(async () =>
        mockNative.emit("onTrackSelectionRequested", {
          kind: "subtitle",
          jellyfinIndex,
          positionSec: 30,
        }),
      );

      expect(mockRememberSeriesTrackFromRow).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "subtitle", row }),
      );
    },
  );
});

// The server hands an MP4's own subtitle over with a size in every line that is
// several times too big. Other files keep their styles, italics for example.
describe("the styles inside a subtitle", () => {
  const fileOf = (name: string | number) => `${CACHE}/subtitles/${name}.srt`;
  const text = (Index: number, Codec: string) => ({
    Type: "Subtitle",
    Index,
    Codec,
    IsTextSubtitleStream: true,
    DeliveryMethod: "External",
    DeliveryUrl: fileOf(Index),
  });
  const plain = { ...mockRemoteSubtitles };
  const lastMode = () =>
    nativePlayerMock.nativePlayerSetSubtitleAssOverride.mock.calls.at(-1)?.[0];
  const pick = async (jellyfinIndex: number) => {
    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "subtitle",
        jellyfinIndex,
        positionSec: 30,
      }),
    );
    await settle();
  };

  beforeEach(() => {
    mockNegotiation.streams = [text(3, "mov_text"), text(4, "subrip")];
    nativePlayerMock.nativePlayerSetSubtitleAssOverride.mockClear();
    nativePlayerMock.nativePlayerGetSubtitleTracks.mockResolvedValue(
      [3, 4, "found"].map((name, at) => ({
        id: at + 1,
        external: true,
        externalFilename: fileOf(name),
      })),
    );
  });

  afterEach(() => {
    mockNegotiation.streams = undefined;
    nativePlayerMock.nativePlayerGetSubtitleTracks.mockResolvedValue([]);
    Object.assign(mockRemoteSubtitles, plain);
  });

  test("are left out only while an MP4's own subtitle is shown", async () => {
    await mount();
    await open("item-1");

    await pick(3);
    expect(lastMode()).toBe("strip");
    await pick(4);
    expect(lastMode()).toBe("no");
  });

  test("count again in a file downloaded while playing", async () => {
    mockRemoteSubtitles.searchAsync = async () => [
      { id: "found", language: "ger" },
    ];
    mockRemoteSubtitles.downloadAsync = async () => ({
      type: "local",
      path: fileOf("found"),
    });
    await mount();
    await open("item-1");
    await pick(3);
    expect(lastMode()).toBe("strip");

    await act(async () =>
      mockNative.emit("onSubtitleSearchRequested", { language: "ger" }),
    );
    await settle();
    await act(async () =>
      mockNative.emit("onSubtitleDownloadRequested", {
        resultId: "found",
        positionSec: 30,
      }),
    );
    await settle();
    expect(lastMode()).toBe("no");

    // Back to it from the menu, over the MP4's own.
    await pick(3);
    expect(lastMode()).toBe("strip");
    await pick(localSubtitleIndex(0));
    expect(lastMode()).toBe("no");

    // The next episode starts while the player is still changing the track: it
    // brought its own mode, and the old episode's must not come after it.
    let trackSet!: () => void;
    jest
      .spyOn(nativePlayerMock, "nativePlayerSetSubtitleTrack")
      .mockImplementationOnce(
        () => new Promise<void>((resolve) => (trackSet = resolve)),
      );
    await pick(localSubtitleIndex(0));
    await act(async () =>
      mockNative.emit("onNextEpisodeRequested", {
        reason: "userTap",
        positionSec: 60,
      }),
    );
    await settle();
    expect(mockNative.loaded).toHaveLength(1);
    nativePlayerMock.nativePlayerSetSubtitleAssOverride.mockClear();
    await act(async () => trackSet());
    await settle();
    expect(
      nativePlayerMock.nativePlayerSetSubtitleAssOverride,
    ).not.toHaveBeenCalled();
  });
});

describe("a track pick when the disk is too full to remember it", () => {
  test("still changes the track", async () => {
    const { rememberSeriesTrackFromRow } = jest.requireActual<
      typeof import("@/utils/seriesTrackMemory")
    >("@/utils/seriesTrackMemory");
    mockSeed.subtitleIndex = 3;
    await mount();
    await open("item-1");
    nativePlayerMock.nativePlayerDisableSubtitles.mockClear();
    mockRememberSeriesTrackFromRow.mockImplementationOnce((options) =>
      rememberSeriesTrackFromRow({
        ...options,
        settings: { rememberSubtitleSelections: true },
      }),
    );
    fillDisk();
    try {
      await act(async () =>
        mockNative.emit("onTrackSelectionRequested", {
          kind: "subtitle",
          jellyfinIndex: -1,
          positionSec: 30,
        }),
      );
      await settle();
    } finally {
      clearMmkv();
    }

    expect(nativePlayerMock.nativePlayerDisableSubtitles).toHaveBeenCalled();
  });
});

// The pick changes nothing: remembered, its forced flag would steer the next episode.
test("a pick of the subtitle a download burned in is not remembered for the series", async () => {
  mockSeed.subtitleIndex = 3;
  mockSeed.burnedInDownload = true;
  await mount();
  await open("item-1");

  await act(async () =>
    mockNative.emit("onTrackSelectionRequested", {
      kind: "subtitle",
      jellyfinIndex: 3,
      positionSec: 30,
    }),
  );

  expect(mockRememberSeriesTrackFromRow).not.toHaveBeenCalled();
});

// The next download plays its own file: another version than the server's first here, without its .sup.
test("the next download's subtitle is chosen among those its menu lists", async () => {
  const stream = (Index: number, extra: object) => ({
    Type: "Subtitle",
    Index,
    ...extra,
  });
  const download = {
    item: mockNextEpisode,
    mediaSource: {
      Id: "downloaded-version",
      MediaStreams: [
        { Type: "Audio", Index: 1 },
        stream(2, { IsExternal: true, DeliveryMethod: "Encode" }),
        stream(3, { IsForced: true, DeliveryMethod: "Embed" }),
      ],
    },
    userData: {
      audioStreamIndex: 1,
      subtitleStreamIndex: 3,
      isTranscoded: false,
    },
  };
  mockDownloadUtils = {
    ...mockDownloads,
    getDownloadedItemById: (id: string) =>
      id === "item-2" ? download : undefined,
  } as unknown as typeof mockDownloads;
  mockDefaultPlaySettings.mockReturnValueOnce({
    mediaSource: download.mediaSource,
    audioIndex: undefined,
    subtitleIndex: -1,
  });
  try {
    await mount();
    await act(async () => {
      await player.presentFromRequest({ itemId: "item-1", offline: true });
    });
    await settle();
    await act(async () =>
      mockNative.emit("onLoad", { url: mockNative.presented[0] }),
    );
    await act(async () =>
      mockNative.emit("onNextEpisodeRequested", {
        reason: "userTap",
        positionSec: 60,
      }),
    );
    await settle();
  } finally {
    mockDownloadUtils = mockDownloads;
  }

  // Nothing carried over, so it plays what its download was made with.
  expect(mockNegotiation.params.at(-1)?.req).toMatchObject({
    itemId: "item-2",
    audioIndex: 1,
    subtitleIndex: 3,
  });
  expect(mockDefaultPlaySettings).toHaveBeenCalledTimes(1);
  expect(mockDefaultPlaySettings.mock.calls[0][0]).toMatchObject({
    Id: "item-2",
    MediaSources: [
      { Id: "downloaded-version", MediaStreams: [{ Index: 1 }, { Index: 3 }] },
    ],
  });
});

// The pick is 3, the stream lists 4 alone.
describe("a picked subtitle the stream does not list", () => {
  beforeEach(() => {
    mockSeed.subtitleIndex = 3;
    mockSeed.extraSubtitleIndices = [4];
    mockSeed.unlisted = true;
  });

  test("is reported as off", async () => {
    const progress = jest.spyOn(mockPlayback, "reportRemotePlaybackProgress");
    await mount();
    await open("item-1");

    await act(async () =>
      mockNative.emit("onPlaybackStateChange", { isPlaying: true }),
    );
    await settle();

    expect(progress.mock.calls.at(-1)?.[0].SubtitleStreamIndex).toBe(
      SUBTITLES_OFF,
    );
  });

  test("is asked for again at another quality", async () => {
    await mount();
    await open("item-1");

    await act(async () =>
      mockNative.emit("onQualitySelected", {
        bitrateValue: 4_000_000,
        positionSec: 60,
      }),
    );
    await settle();

    expect(mockNegotiation.params.at(-1)?.req.subtitleIndex).toBe(3);
  });

  test("is carried to the next episode from a source that lists it", async () => {
    await mount();
    await open("item-1");
    mockDefaultPlaySettings.mockClear();

    await act(async () =>
      mockNative.emit("onNextEpisodeRequested", {
        reason: "userTap",
        positionSec: 60,
      }),
    );
    await settle();

    expect(mockDefaultPlaySettings).toHaveBeenCalledWith(
      expect.objectContaining({ Id: "item-2" }),
      mockSettings,
      expect.objectContaining({
        indexes: expect.objectContaining({ subtitleIndex: 3 }),
        source: expect.objectContaining({
          MediaStreams: expect.arrayContaining([
            expect.objectContaining({ Index: 3 }),
          ]),
        }),
      }),
    );
  });

  // ExoPlayer otherwise shows a default text track of the file by itself.
  test("is told to the player as off", async () => {
    await mount();
    await open("item-1");
    nativePlayerMock.nativePlayerDisableSubtitles.mockClear();

    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();

    expect(nativePlayerMock.nativePlayerDisableSubtitles).toHaveBeenCalled();
  });

  test("leaves a listed sidecar still on its way as it is", async () => {
    mockSeed.unlisted = false;
    await mount();
    await open("item-1");
    nativePlayerMock.nativePlayerDisableSubtitles.mockClear();

    await act(async () => mockNative.emit("onTracksReady", {}));
    await settle();

    expect(
      nativePlayerMock.nativePlayerDisableSubtitles,
    ).not.toHaveBeenCalled();
  });

  // Only a forced original leaves 3 out while the file still has it. In any other
  // stream it is gone, and the server gives its index to the file just downloaded.
  test.each([
    ["a forced original", true, [3, 4, 5], 5],
    ["any other stream", false, [3, 4], 3],
  ] as const)(
    "under %s, the subtitle downloaded to the server is picked",
    async (_, forceOriginal, onServer, picked) => {
      mockSeed.forceOriginal = forceOriginal;
      const plain = { ...mockRemoteSubtitles };
      mockRemoteSubtitles.searchAsync = async () => [
        { id: "found", language: "fre" },
      ];
      mockRemoteSubtitles.downloadAsync = async () => ({ type: "server" });
      api.mock.resetHandlers();
      api.mock.onGet(/\/Items\/item-1/).reply(200, {
        Id: "item-1",
        MediaSources: [
          {
            Id: "source-item-1",
            MediaStreams: onServer.map((Index) => ({
              Type: "Subtitle",
              Index,
              Language: "fre",
            })),
          },
        ],
      });
      api.mock.onAny().reply(200, {});
      try {
        await mount();
        await open("item-1");
        await act(async () =>
          mockNative.emit("onSubtitleSearchRequested", { language: "fre" }),
        );
        await settle();
        jest.useFakeTimers();
        await act(async () =>
          mockNative.emit("onSubtitleDownloadRequested", {
            resultId: "found",
            positionSec: 60,
          }),
        );
        await settle();
        await act(async () => {
          await jest.advanceTimersByTimeAsync(1_500);
        });
        await settle();

        expect(mockNegotiation.params.at(-1)?.req.subtitleIndex).toBe(picked);
      } finally {
        jest.useRealTimers();
        Object.assign(mockRemoteSubtitles, plain);
      }
    },
  );

  // Turning the automatic subtitle off with the sound back dropped the pick, and
  // the next quality asked for no subtitle.
  test("is still the pick after subtitles on mute", async () => {
    mockSeed.subtitleDeliveryUrls = { 4: "file:///cache/subtitles/4.srt" };
    mockSettings.subtitlesOnMute = true;
    const setMuted = async (muted: boolean) => {
      await act(async () =>
        mockNative.emit("onMuteStateChanged", { muted, positionSec: 5 }),
      );
      await settle();
    };
    try {
      await mount();
      await open("item-1");
      await setMuted(true);
      nativePlayerMock.nativePlayerDisableSubtitles.mockClear();
      const asked = mockNegotiation.params.length;

      await setMuted(false);

      expect(nativePlayerMock.nativePlayerDisableSubtitles).toHaveBeenCalled();
      expect(mockNegotiation.params).toHaveLength(asked);
      await act(async () =>
        mockNative.emit("onQualitySelected", {
          bitrateValue: 4_000_000,
          positionSec: 60,
        }),
      );
      await settle();
      expect(mockNegotiation.params.at(-1)?.req.subtitleIndex).toBe(3);
    } finally {
      delete mockSettings.subtitlesOnMute;
    }
  });

  test("counts as off for subtitles on mute", async () => {
    const sidecar = "file:///cache/subtitles/4.srt";
    mockSeed.subtitleDeliveryUrls = { 4: sidecar };
    mockSettings.subtitlesOnMute = true;
    try {
      await mount();
      await open("item-1");
      nativePlayerMock.nativePlayerAddExternalSubtitle.mockClear();

      await act(async () =>
        mockNative.emit("onMuteStateChanged", { muted: true, positionSec: 5 }),
      );
      await settle();

      expect(
        nativePlayerMock.nativePlayerAddExternalSubtitle,
      ).toHaveBeenCalledWith(sidecar);
    } finally {
      delete mockSettings.subtitlesOnMute;
    }
  });
});

describe("a track change that needs another stream", () => {
  test("asks for it at the cap the stream plays at", async () => {
    await mount();
    await open("item-1");

    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "audio",
        jellyfinIndex: 2,
        positionSec: 30,
      }),
    );
    await settle();

    expect(mockNegotiation.params).toHaveLength(2);
    expect(mockNegotiation.params[1].maxStreamingBitrate).toEqual({
      value: 12_000_000,
    });
  });

  test("asks for a new quality without it", async () => {
    await mount();
    await open("item-1");

    await act(async () =>
      mockNative.emit("onQualitySelected", {
        bitrateValue: 4_000_000,
        positionSec: 30,
      }),
    );
    await settle();

    expect(mockNegotiation.params).toHaveLength(2);
    expect(mockNegotiation.params[1].maxStreamingBitrate).toBeUndefined();
  });

  // The stream it replaces still downloads over the link while Auto measures.
  test("asks for it as the link is in use, and the first stream without", async () => {
    await mount();
    await open("item-1");

    await act(async () =>
      mockNative.emit("onQualitySelected", {
        bitrateValue: 4_000_000,
        positionSec: 30,
      }),
    );
    await settle();

    expect(mockNegotiation.params).toHaveLength(2);
    expect(mockNegotiation.params[0].linkInUse).toBe(false);
    expect(mockNegotiation.params[1].linkInUse).toBe(true);
  });
});

// Another quality, another audio track of a converted film or a burned-in
// subtitle asks the server for a new stream, and the film its viewer had
// paused started again on its own.
describe("a stream asked for again while the film is paused", () => {
  const playState = async (isPlaying: boolean) => {
    await act(async () =>
      mockNative.emit("onPlaybackStateChange", {
        isPlaying,
        isPaused: !isPlaying,
      }),
    );
    await settle();
  };

  const pickQuality = (bitrateValue = 4_000_000) =>
    mockNative.emit("onQualitySelected", { bitrateValue, positionSec: 60 });

  const GESTURES = [
    { gesture: "quality", ask: () => pickQuality() },
    {
      gesture: "audio track of a converted film",
      ask: () =>
        mockNative.emit("onTrackSelectionRequested", {
          kind: "audio",
          jellyfinIndex: 2,
          positionSec: 60,
        }),
    },
    {
      gesture: "burned-in subtitle",
      ask: () =>
        mockNative.emit("onTrackSelectionRequested", {
          kind: "subtitle",
          jellyfinIndex: 3,
          positionSec: 60,
        }),
    },
  ];

  /** The film on screen, playing, as a stream each gesture has to replace. */
  const openFilm = async (gesture = "quality") => {
    mockNegotiation.transcoding = gesture.startsWith("audio");
    if (gesture.startsWith("burned")) mockSeed.burnedInSubtitleIndex = 3;
    await mount();
    await open("item-1");
    await playState(true);
  };

  const pick = async (ask: () => void) => {
    await act(async () => ask());
    await settle();
  };

  /** The player took the stream over, as both platforms say at once. */
  const loaded = async (isPlaying: boolean) => {
    await act(async () =>
      mockNative.emit("onLoad", {
        url: mockNative.loaded[mockNative.loaded.length - 1],
        isPlaying,
      }),
    );
    await settle();
  };

  const pausedReports = () => startReports().map((report) => report.IsPaused);

  /** What another device sends. */
  const askAudio = (index: string) =>
    pick(() =>
      mockSocketHandlers.get("GeneralCommand")?.({
        Name: "SetAudioStreamIndex",
        Arguments: { Index: index },
      }),
    );
  const order = (Command: string) =>
    pick(() => mockSocketHandlers.get("Playstate")?.({ Command }));

  test.each(GESTURES)(
    "opens it paused, where the film was, for another $gesture",
    async ({ gesture, ask }) => {
      await openFilm(gesture);
      await playState(false);
      await pick(ask);

      expect(mockNative.loadedAutoplay).toEqual([false]);
      expect(pausedReports()).toEqual([false, true]);
      expect(mockNegotiation.params[1].req.playbackPositionTicks).toBe(
        600_000_000,
      );
    },
  );

  test.each(GESTURES)(
    "plays it when the film played, for another $gesture",
    async ({ gesture, ask }) => {
      await openFilm(gesture);
      await pick(ask);

      expect(mockNative.loadedAutoplay).toEqual([true]);
      expect(pausedReports()).toEqual([false, false]);
    },
  );

  test.each([
    { name: "a pause", before: true, during: false },
    { name: "a play", before: false, during: true },
  ])("follows $name given while the stream is asked for", async (press) => {
    await openFilm();
    await playState(press.before);
    holdNegotiations();
    await pick(() => pickQuality());
    await playState(press.during);
    await releaseNegotiations();

    expect(mockNative.loadedAutoplay).toEqual([press.during]);
    expect(pausedReports()).toEqual([false, !press.during]);
  });

  // The player obeys at once but says so a moment later: the change can go out
  // in between. Android also repeats its old state with each loading event.
  test.each([
    { orders: ["Unpause"], playing: false, plays: true },
    { orders: ["Pause"], playing: true, plays: false },
    { orders: ["PlayPause"], playing: false, plays: true },
    { orders: ["PlayPause", "PlayPause"], playing: false, plays: false },
  ])(
    "follows $orders from another device before the player answers, playing before: $playing",
    async ({ orders, playing, plays }) => {
      await openFilm();
      await playState(playing);
      holdNegotiations();
      await pick(() => pickQuality());
      for (const command of orders) await order(command);
      await playState(playing);
      await releaseNegotiations();

      expect(mockNative.loadedAutoplay).toEqual([plays]);
      expect(pausedReports()).toEqual([false, !plays]);
    },
  );

  // Once answered, the order is over: what the viewer does next counts.
  test.each([
    { command: "Unpause", playing: false },
    { command: "Pause", playing: true },
    { command: "Unpause", playing: true },
    { command: "Pause", playing: false },
  ])(
    "forgets $command once the player moved on, playing before: $playing",
    async ({ command, playing }) => {
      const asked = command === "Unpause";
      await openFilm();
      await playState(playing);
      await order(command);
      // The player says nothing of an order that changes nothing.
      if (playing !== asked) await playState(asked);
      await playState(!asked);
      await pick(() => pickQuality());

      expect(mockNative.loadedAutoplay).toEqual([!asked]);
    },
  );

  // An order given while the stream opens is in the state it opens with.
  test("forgets an order once the stream has loaded", async () => {
    await openFilm("audio");
    await askAudio("2");
    await order("Pause");
    // Played again on the device before the stream opened.
    await loaded(true);
    await askAudio("3");

    expect(mockNative.loadedAutoplay).toEqual([true, true]);
  });

  // The old stream's stop is awaited once the new one is ready.
  test("follows a play given while the old stream is being stopped", async () => {
    let answerStop = () => {};
    // The handler set first wins, so the catch-all goes back behind this one.
    api.mock.resetHandlers();
    api.mock
      .onPost("https://jellyfin.example.com/Sessions/Playing/Stopped")
      .reply(
        () =>
          new Promise((resolve) => {
            answerStop = () => resolve([200, {}]);
          }),
      );
    api.mock.onAny().reply(200, {});
    await openFilm();
    await playState(false);
    await pick(() => pickQuality());
    expect(mockNative.loaded).toHaveLength(0);
    await playState(true);
    await act(async () => answerStop());
    await settle();

    expect(mockNative.loadedAutoplay).toEqual([true]);
  });

  // A track asked for from another device is taken while a stream opens, when
  // no "playing" has come for it yet.
  describe("then again from another device, before it loaded", () => {
    test.each([
      { name: "plays", playing: true },
      { name: "stays paused", playing: false },
    ])("$name as before", async ({ playing }) => {
      await openFilm("audio");
      await playState(playing);
      await askAudio("2");
      await askAudio("3");

      expect(mockNative.loadedAutoplay).toEqual([playing, playing]);
      expect(pausedReports()).toEqual([false, !playing, !playing]);
    });

    // The player obeys, but says so only once the stream has loaded.
    test.each([
      { orders: ["Unpause"], playing: false, plays: true },
      { orders: ["PlayPause"], playing: false, plays: true },
      { orders: ["Pause"], playing: true, plays: false },
      { orders: ["Unpause", "Pause"], playing: false, plays: false },
      { orders: ["PlayPause"], playing: true, plays: false },
      { orders: ["PlayPause", "PlayPause"], playing: false, plays: false },
    ])(
      "follows $orders given between the two, playing before: $playing",
      async ({ orders, playing, plays }) => {
        await openFilm("audio");
        await playState(playing);
        await askAudio("2");
        for (const command of orders) await order(command);
        await askAudio("3");

        expect(mockNative.loadedAutoplay).toEqual([playing, plays]);
        expect(pausedReports()).toEqual([false, !playing, !plays]);
      },
    );

    test("plays when the player itself is still opening", async () => {
      mockNegotiation.transcoding = true;
      await mount();
      await act(async () => {
        await play("item-1");
      });
      await settle();
      await askAudio("2");

      expect(mockNative.loadedAutoplay).toEqual([true]);
      expect(pausedReports()).toEqual([false, false]);
    });
  });

  test("stays paused through a second change", async () => {
    await openFilm();
    await playState(false);
    await pick(() => pickQuality());
    await loaded(false);
    await pick(() => pickQuality(8_000_000));

    expect(mockNative.loadedAutoplay).toEqual([false, false]);
    expect(pausedReports()).toEqual([false, true, true]);
  });

  // The film had started: a seek in the pause is news for the server, as it
  // is on the stream the viewer paused. A group reports its own seeks.
  test.each([
    { name: "reports", inGroup: false },
    { name: "leaves to the group", inGroup: true },
    { name: "after a pause between two changes, reports", between: true },
  ])("$name a seek made before the film plays again", async (seen) => {
    const { inGroup = false, between = false } = seen;
    const remote = jest.spyOn(mockPlayback, "reportRemotePlaybackProgress");
    try {
      await openFilm(between ? "audio" : "quality");
      if (between) {
        await askAudio("2");
        await order("Pause");
        await askAudio("3");
      } else {
        await playState(false);
        mockSyncPlay.enabled = inGroup;
        await pick(() => pickQuality());
      }
      await loaded(false);
      remote.mockClear();
      await act(async () =>
        mockNative.emit("onProgress", {
          position: 300,
          duration: 1800,
          progress: 300 / 1800,
          cacheSeconds: 10,
          didSeek: true,
        }),
      );
      await settle();

      const seek = expect.objectContaining({
        PlaySessionId: between ? "play-session-3" : "play-session-2",
        IsPaused: true,
        PositionTicks: 3_000_000_000,
      });
      expect(remote.mock.calls.map(([info]) => info)).toEqual(
        inGroup ? [] : [seek],
      );
    } finally {
      mockSyncPlay.enabled = false;
      remote.mockRestore();
    }
  });

  // Android holds the stream until the app is back on screen: a pause given
  // by then opens it paused, after the start said it plays.
  test.each([
    { name: "tells the server", inGroup: false },
    { name: "leaves the group to tell", inGroup: true },
  ])("$name when a film asked to play opens paused", async ({ inGroup }) => {
    const remote = jest.spyOn(mockPlayback, "reportRemotePlaybackProgress");
    try {
      await openFilm();
      mockSyncPlay.enabled = inGroup;
      await pick(() => pickQuality());
      remote.mockClear();
      await loaded(false);
      await act(async () =>
        mockNative.emit("onProgress", {
          position: 300,
          duration: 1800,
          progress: 300 / 1800,
          cacheSeconds: 10,
          didSeek: true,
        }),
      );
      await settle();

      // The seed of these tests starts at 0.
      const paused = (PositionTicks: number) =>
        expect.objectContaining({
          PlaySessionId: "play-session-2",
          IsPaused: true,
          PositionTicks,
        });
      expect(remote.mock.calls.map(([info]) => info)).toEqual(
        inGroup ? [] : [paused(0), paused(3_000_000_000)],
      );
    } finally {
      mockSyncPlay.enabled = false;
      remote.mockRestore();
    }
  });

  test("plays the episode picked from a paused one", async () => {
    await openFilm();
    await playState(false);
    await act(async () => {
      await play("item-2");
    });
    await settle();

    expect(mockNative.loadedAutoplay).toEqual([true]);
    expect(pausedReports()).toEqual([false, false]);
  });

  // The group decides when its members play, whatever this one was doing.
  test("leaves a SyncPlay group's stream to the group", async () => {
    await openFilm();
    mockSyncPlay.enabled = true;
    try {
      await pick(() => pickQuality());
    } finally {
      mockSyncPlay.enabled = false;
    }

    expect(mockNative.loadedAutoplay).toEqual([false]);
    expect(pausedReports()).toEqual([false, true]);
  });
});

// Two Play taps while Auto measures the connection: the first, overtaken
// before it took the player, said it declined, and its caller opened the JS
// player under the native one the second presented.
describe("a play overtaken before it took the player", () => {
  // Its caller would open the JS player under the native one the newer play
  // presents.
  test("whose stream fails is not a decline either", async () => {
    await mount();
    holdNegotiations();
    mockNegotiation.failing.add("item-1");
    const first = await start(() => play("item-1"));
    const second = await start(() => play("item-3"));

    await releaseNegotiations();

    await act(async () => {
      await expect(first.done).resolves.toBe(true);
      await expect(second.done).resolves.toBe(true);
    });
  });

  test("is not a decline, the newer one plays", async () => {
    await mount();
    holdNegotiations();
    const first = await start(() => play("item-1"));
    const second = await start(() => play("item-3"));
    // The server may be converting a film for the first, which nobody watches.
    expect(abandonedNegotiations()).toEqual([true, false]);

    await releaseNegotiations();

    await act(async () => {
      await expect(first.done).resolves.toBe(true);
      await expect(second.done).resolves.toBe(true);
    });
    await settle();
    expect(mockNative.presented).toEqual([
      expect.stringContaining("/Videos/item-3/"),
    ]);
  });
});

// Preparing a converted film takes seconds: one left meanwhile opened over the
// screen the viewer had gone back to.
describe("a play whose page the viewer left", () => {
  const playFrom = (page: AbortController, itemId: string) =>
    player.presentFromRequest(
      { itemId, offline: false },
      { signal: page.signal },
    );

  test("opens nothing, and the server stops converting for it", async () => {
    mockNegotiation.prepared = true;
    await mount();
    holdNegotiations();
    const page = new AbortController();
    const left = await start(() => playFrom(page, "item-1"));

    page.abort();
    expect(abandonedNegotiations()).toEqual([true]);
    await releaseNegotiations();

    // Not a decline: its caller would open the JS player.
    await expect(left.done).resolves.toBe(true);
    expect(mockNative.presented).toEqual([]);
    expect(endedConversions()).toEqual(["play-session-1"]);
  });

  test("plays on once its player opened, and so does the play after it", async () => {
    mockNegotiation.prepared = true;
    await mount();
    const page = new AbortController();
    await act(async () => {
      await playFrom(page, "item-1");
    });
    holdNegotiations();
    await start(() => play("item-3"));

    page.abort();

    expect(mockNative.session).not.toBeNull();
    expect(abandonedNegotiations().at(-1)).toBe(false);
    expect(endedConversions()).toEqual([]);
  });

  // The film in the picture in picture window is over for the server by then:
  // kept, it would stall there and lose its place.
  test("goes on once the film it replaces was reported as stopped", async () => {
    mockNegotiation.prepared = true;
    await mount();
    await open("item-1");
    const releaseStops = holdStopReports();
    const page = new AbortController();
    await start(() => playFrom(page, "item-2"));

    page.abort();
    await releaseStops();

    expect(mockNative.loaded).toHaveLength(1);
    expect(endedConversions()).toEqual([]);
    expect(serverReports().at(-1)).toBe("start play-session-2");
  });
});

describe("a conversion started ahead of the player", () => {
  // A film resumed in MP4 is converted from before the player takes it, and a
  // stream that never played gets no stop report to end that.
  test.each([
    ["a newer pick", () => pickQuality(2_000_000)],
    [
      "a remote Stop",
      () => act(async () => socketMessage("Playstate", { Command: "Stop" })),
    ],
    ["the player closing", () => startClosing()],
  ])("ends with a swap given up for %s", async (_name, giveUp) => {
    await mount();
    mockNegotiation.prepared = true;
    await open("item-1");
    const releaseStops = holdStopReports();

    await pickQuality(4_000_000);
    await giveUp();
    await releaseStops();

    expect(endedConversions()).toEqual(["play-session-2"]);
  });

  // Another account can sign in meanwhile, on a server that knows nothing of it.
  test("ends on the server it was started on", async () => {
    const store = getDefaultStore();
    const newAccount = makeApi({});
    await mount();
    mockNegotiation.prepared = true;
    await open("item-1");
    const releaseStops = holdStopReports();

    await pickQuality(4_000_000);
    try {
      await act(async () => store.set(apiAtom, newAccount));
      await startClosing();
      await releaseStops();
    } finally {
      await act(async () => store.set(apiAtom, api));
    }

    expect(endedConversions()).toEqual(["play-session-2"]);
    expect(newAccount.mock.history.delete).toEqual([]);
  });

  test("is left to the stop report once the player took it", async () => {
    await mount();
    mockNegotiation.prepared = true;
    await open("item-1");

    await pickQuality(4_000_000);
    await act(async () =>
      mockNative.emit("onLoad", { url: mockNative.loaded[0] }),
    );
    await startClosing();

    expect(serverReports().at(-1)).toBe("stop play-session-2");
    expect(endedConversions()).toEqual([]);
  });
});

// Android can cancel setup after a remote Stop or the activity going away.
// JS must clear the cancelled session because an unopened player emits no onDismiss.
describe("a player ended before it was presented", () => {
  test("is a close, not a decline: its caller opens no JS player", async () => {
    stubReactNative({ OS: "android" });
    await mount();
    mockNative.presentationCancellation = "PRESENT_CANCELLED";

    let presented: boolean | undefined;
    await act(async () => {
      presented = await play("item-1");
    });

    expect(presented).toBe(true);
    expect(log.logAndCaptureError).not.toHaveBeenCalled();
  });

  test("clears the cancelled session so the next play presents", async () => {
    stubReactNative({ OS: "android" });
    await mount();
    mockNative.presentationCancellation = "PRESENT_CANCELLED";
    await act(async () => {
      await play("item-1");
    });
    mockNative.presentationCancellation = null;

    await act(async () => {
      await expect(play("item-3")).resolves.toBe(true);
    });

    expect(mockNative.presented).toEqual([
      expect.stringContaining("/Videos/item-1/"),
      expect.stringContaining("/Videos/item-3/"),
    ]);
    expect(serverReports()).toEqual(["start play-session-2"]);
  });
});

// An episode picked in the player's list is fetched before it plays. The
// player can close, and another item start, while that fetch is out.
describe("an episode picked while its item is still being fetched", () => {
  const ITEM_2 = { Id: "item-2", Name: "Episode 2", Type: "Episode" };

  /** Holds the item fetch the episode list starts, until `answer()`. */
  const holdItemFetch = () => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    api.mock.resetHandlers();
    api.mock.onGet(/\/Items\/item-2/).reply(async () => {
      await held;
      return [200, ITEM_2];
    });
    api.mock.onAny().reply(200, {});
    return async () => {
      await act(async () => answer());
      await settle();
    };
  };

  test("is not played into the next item's player", async () => {
    await mount();
    await open("item-1");
    const answerFetch = holdItemFetch();
    await act(async () =>
      mockNative.emit("onEpisodeSelected", {
        itemId: "item-2",
        positionSec: 60,
      }),
    );

    await startClosing();
    finishClosing();
    await open("item-3");
    await answerFetch();

    // Nothing loaded into item-3's player, and its session left running.
    expect(mockNative.loaded).toHaveLength(0);
    expect(serverReports()).toEqual([
      "start play-session-1",
      "stop play-session-1",
      "start play-session-2",
    ]);
  });

  test("still plays once the stream it was picked from has ended", async () => {
    await mount();
    await open("item-1");
    const answerFetch = holdItemFetch();
    await act(async () =>
      mockNative.emit("onEpisodeSelected", {
        itemId: "item-2",
        positionSec: 1795,
      }),
    );

    await startClosing("playbackEnded");
    finishClosing();
    await answerFetch();

    expect(mockNative.presented).toEqual([
      "https://jellyfin.example.com/Videos/item-1/stream?PlaySessionId=play-session-1",
      "https://jellyfin.example.com/Videos/item-2/stream?PlaySessionId=play-session-2",
    ]);
    expect(log.logAndCaptureError).not.toHaveBeenCalled();
  });
});

// The user closes the player and starts another item right away, or another
// client sends Play: the request finds no session, but on iOS the module
// still holds the closing one until its fade-out ends.
test("a play waits for a player that is still closing", async () => {
  await mount();
  await open("item-1");
  await startClosing();

  const played = await start(() => play("item-3"));
  await settle();
  expect(mockNative.presented).toHaveLength(1);

  finishClosing();
  await waitForClosedPlayer();
  await act(async () => {
    await expect(played.done).resolves.toBe(true);
  });
  await settle();

  expect(mockNative.presented).toHaveLength(2);
  expect(log.logAndCaptureError).not.toHaveBeenCalled();
});

// iOS keeps a closing player presented until its fade-out ends: a play from
// another client that the player could not start was dropped in that time.
test("a remote play the player cannot start goes to the JS player once the closing one is gone", async () => {
  await mount();
  await open("item-1");
  await startClosing();
  mockNegotiation.failing.add("item-2");

  await act(async () => socketMessage("Play", { ItemIds: ["item-2"] }));
  await settle();
  finishClosing();
  await waitForClosedPlayer();
  await settle();

  expect(router.navigate).toHaveBeenCalledWith(
    expect.stringContaining("direct-player?"),
  );
});

// The audio screen is a native player too: with it up, a film nobody chose on this phone was refused.
describe("a play from elsewhere over the audio screen", () => {
  const { router } =
    jest.requireActual<typeof import("expo-router")>("expo-router");
  const store = getDefaultStore();

  beforeEach(() => {
    (router.navigate as jest.Mock).mockClear();
    mockNative.session = { closing: false };
    store.set(audioPlayerOpenAtom, true);
  });
  afterEach(() => store.set(audioPlayerOpenAtom, false));

  test.each<[string, () => Promise<unknown>]>([
    [
      "another client's",
      async () => mockSocketHandlers.get("Play")?.({ ItemIds: ["item-2"] }),
    ],
    ["a group's", () => play("item-2")],
  ])("%s opens the film, and the audio screen goes", async (_name, request) => {
    await mount();
    await start(request);
    await waitForClosedPlayer();
    await settle();

    expect(mockNative.presented).toHaveLength(1);
    expect(log.logAndCaptureError).not.toHaveBeenCalled();
    // Still wanted, it would come back over the film.
    expect(store.get(audioPlayerOpenAtom)).toBe(false);
  });

  test("one the native player cannot start opens the JS player", async () => {
    await mount();
    mockNegotiation.failing.add("item-2");

    await act(async () =>
      mockSocketHandlers.get("Play")?.({ ItemIds: ["item-2"] }),
    );
    await waitForClosedPlayer();
    await settle();

    expect(router.navigate).toHaveBeenCalledWith(
      expect.stringContaining("direct-player?"),
    );
    expect(store.get(audioPlayerOpenAtom)).toBe(false);
  });
});

describe("a play from elsewhere beside the remote's panel", () => {
  const { router } =
    jest.requireActual<typeof import("expo-router")>("expo-router");
  const store = getDefaultStore();
  const fromElsewhere = async () => {
    await act(async () =>
      mockSocketHandlers.get("Play")?.({ ItemIds: ["item-2"] }),
    );
    await waitForClosedPlayer();
    await settle();
  };

  beforeEach(() => {
    (router.navigate as jest.Mock).mockClear();
    mockNative.session = { closing: false };
    store.set(remotePanelUpAtom, true);
  });
  afterEach(() => store.set(remotePanelUpAtom, false));

  test("the panel makes way for the film", async () => {
    await mount();
    await fromElsewhere();

    expect(mockNative.presented).toHaveLength(1);
    expect(log.logAndCaptureError).not.toHaveBeenCalled();
  });

  test("and for the JS player", async () => {
    await mount();
    mockNegotiation.failing.add("item-2");
    await fromElsewhere();

    expect(router.navigate).toHaveBeenCalledWith(
      expect.stringContaining("direct-player?"),
    );
  });
});

// The type of the item it starts with tells the two apart, read once for both.
describe("a play from another client, by what it starts with", () => {
  const { store: appStore } =
    jest.requireActual<typeof import("@/utils/store")>("@/utils/store");
  let startMusic: jest.SpiedFunction<typeof musicContent.start>;
  const receiveA = async (item: BaseItemDto) => {
    startMusic = jest.spyOn(musicContent, "start").mockResolvedValue(undefined);
    const server = makeApi();
    server.mock.onGet().reply((config) => {
      const isList = !config.url?.includes(`/Items/${item.Id}`);
      return [200, isList ? { Items: [item] } : item];
    });
    appStore.set(sessionApiAtom, server);
    appStore.set(sessionUserAtom, { Id: "user-1" });
    await mount();
    await act(async () => socketMessage("Play", { ItemIds: [item.Id] }));
    await waitFor(() =>
      expect(startMusic.mock.calls.length + mockNegotiation.count).toBe(1),
    );
  };
  afterEach(() => {
    appStore.set(sessionApiAtom, null);
    appStore.set(sessionUserAtom, null);
  });

  test.each([true, false])(
    "a song goes to the music player, native support %s",
    async (available) => {
      jest
        .spyOn(nativePlayerMock, "isNativePlayerModuleAvailable")
        .mockReturnValue(available);
      const song: BaseItemDto = { Id: "song-1", Type: "Audio" };
      await receiveA(song);
      expect(startMusic).toHaveBeenCalledWith(
        [song],
        expect.objectContaining({ index: 0 }),
      );
      expect(mockNative.presented).toEqual([]);
      expect(router.navigate).not.toHaveBeenCalled();
    },
  );

  // Its stream can take seconds: opened after them, it cut the songs asked for since.
  test("songs sent while a film is on its way keep it from opening", async () => {
    await receiveA({ Id: "song-1", Type: "Audio" });
    startMusic.mockClear();
    holdNegotiations();
    await act(async () => void play("item-2"));
    await act(async () => socketMessage("Play", { ItemIds: ["song-1"] }));
    await waitFor(() => expect(startMusic).toHaveBeenCalled());
    // Told at once, or the server goes on converting under the songs.
    expect(abandonedNegotiations()).toEqual([true]);
    await releaseNegotiations();
    expect(mockNative.presented).toEqual([]);
  });

  test("songs still being read as the phone joins a SyncPlay group do not start", async () => {
    await receiveA({ Id: "song-1", Type: "Audio" });
    startMusic.mockClear();
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const server = makeApi();
    server.mock.onGet().reply(async () => {
      await held;
      return [200, { Id: "song-2", Type: "Audio" }];
    });
    appStore.set(sessionApiAtom, server);
    await act(async () => socketMessage("Play", { ItemIds: ["song-2"] }));
    mockSyncPlay.enabled = true;
    try {
      answer();
      await settle();
      expect(server.mock.history.get.length).toBeGreaterThan(0);
      expect(startMusic).not.toHaveBeenCalled();
    } finally {
      mockSyncPlay.enabled = false;
    }
  });

  test("a film goes to the video player, which does not read it again", async () => {
    const film: BaseItemDto = { Id: "film-1", Type: "Movie" };
    await receiveA(film);
    expect(startMusic).not.toHaveBeenCalled();
    expect(mockNegotiation.params.at(-1)).toMatchObject({ item: film });
  });
});

describe("a remote play the native player declines", () => {
  const remotePlay = (itemId: string) =>
    act(async () => socketMessage("Play", { ItemIds: [itemId] }));
  /** The items the JS player was opened on, in order. */
  const routedItems = () =>
    router.navigate.mock.calls.map(([href]) =>
      new URLSearchParams(String(href).split("?")[1]).get("itemId"),
    );

  test.each([false, true])(
    "a JS download rejects Play with native support %s",
    async (available) => {
      jest
        .spyOn(nativePlayerMock, "isNativePlayerModuleAvailable")
        .mockReturnValue(available);
      await mount();
      const page = await renderHook(() =>
        useWebSocket({
          offline: true,
          isPlaying: () => true,
          isPlaybackStopped: false,
          hasStopped: () => false,
          togglePlay: mockNoop,
          stopPlayback: mockNoop,
        }),
      );
      await remotePlay("item-2");
      expect(routedItems()).toEqual([]);
      expect(mockNative.presented).toEqual([]);
      await page.unmount();
      await remotePlay("item-3");
      expect([...routedItems(), ...mockNative.presented]).toHaveLength(1);
    },
  );

  // A background Stop still owes the old page a back action on return.
  test("without the native module, only an active app opens a new player", async () => {
    jest
      .spyOn(nativePlayerMock, "isNativePlayerModuleAvailable")
      .mockReturnValue(false);
    await mount();
    const state = AppState.currentState;
    try {
      AppState.currentState = "inactive";
      await remotePlay("item-1");
      AppState.currentState = "active";
      await remotePlay("item-2");
      expect(routedItems()).toEqual(["item-2"]);
    } finally {
      AppState.currentState = state;
    }
  });

  test("does not open the JS player for a background Play", async () => {
    await mount();
    mockNegotiation.failing.add("item-2");
    const state = AppState.currentState;
    try {
      AppState.currentState = "background";
      await remotePlay("item-2");
      await settle();
      expect(routedItems()).toEqual([]);
    } finally {
      AppState.currentState = state;
    }
  });

  // The wait is for a player already closing: one still playing refused the
  // item, and closing it a moment later must not open that item.
  test("stays refused when the player still playing closes right after", async () => {
    await mount();
    await open("item-1");
    mockNegotiation.failing.add("item-2");

    await remotePlay("item-2");
    await settle();
    await startClosing();
    finishClosing();
    await waitForClosedPlayer();
    await settle();

    expect(routedItems()).toEqual([]);
  });

  // A Stop sent while the declined play waits out the fade-out found no session and stopped nothing: the play then
  // opened the JS player on what was stopped (review of 2abf15708).
  test("gives way to a Stop sent while it waits", async () => {
    await mount();
    await open("item-1");
    await startClosing();
    mockNegotiation.failing.add("item-2");

    await remotePlay("item-2");
    await settle();
    await act(async () => socketMessage("Playstate", { Command: "Stop" }));
    finishClosing();
    await waitForClosedPlayer();
    await settle();

    expect(routedItems()).toEqual([]);
  });

  // A Stop sent while the play still negotiated closed the player it found, and left the play alone: declined during
  // the fade-out, the play waited for it, then opened the JS player on what was stopped (review of 457818cd2).
  test("gives way to a Stop that closed the player while it negotiated", async () => {
    await mount();
    await open("item-1");
    mockNative.holdDismiss = true;
    holdNegotiations();
    mockNegotiation.failing.add("item-2");

    await remotePlay("item-2");
    await settle();
    await act(async () => socketMessage("Playstate", { Command: "Stop" }));
    expect(abandonedNegotiations().at(-1)).toBe(true);
    await releaseNegotiations();
    await act(async () => {
      for (const finish of mockNative.pendingDismisses.splice(0)) finish();
    });
    await waitForClosedPlayer();
    await settle();

    expect(routedItems()).toEqual([]);
  });

  // A play chosen while the declined one waits out the fade-out owns
  // playback: the older one must not open its route under it or after it.
  test.each([
    { newer: "plays in the native player", fails: false, routed: [] },
    { newer: "is declined too", fails: true, routed: ["item-3"] },
    // A SyncPlay group start presents the native player with no play choice.
    { newer: "is presented directly", fails: false, routed: [], direct: true },
  ])(
    "gives way to a newer play that $newer",
    async ({ fails, routed, direct }) => {
      await mount();
      await open("item-1");
      await startClosing();
      mockNegotiation.failing.add("item-2");
      if (fails) mockNegotiation.failing.add("item-3");

      await remotePlay("item-2");
      await settle();
      holdNegotiations();
      if (direct) await start(() => play("item-3"));
      else await remotePlay("item-3");
      await settle();
      finishClosing();
      await waitForClosedPlayer();
      await releaseNegotiations();

      expect(routedItems()).toEqual(routed);
    },
  );
});

// Pushed from here, the page left the film on screen playing under it. What
// openPlayerPage does with that film is in playerPage.test.tsx.
describe("a remote play on the Classic player", () => {
  const playFilm = async () => {
    await mount();
    await act(async () =>
      mockSocketHandlers.get("Play")?.({
        ItemIds: ["item-2"],
        StartPositionTicks: 900,
      }),
    );
    await settle();
  };
  let openPlayerPage: jest.SpyInstance;

  beforeEach(() => {
    mockNativeChrome = false;
    openPlayerPage = jest.spyOn(playerPage, "openPlayerPage");
  });
  afterEach(() => {
    openPlayerPage.mockRestore();
    mockNativeChrome = true;
    mockSyncPlay.enabled = false;
  });

  test.each([true, false])(
    "takes the place of the film on screen, native module present: %s",
    async (available) => {
      jest
        .spyOn(nativePlayerMock, "isNativePlayerModuleAvailable")
        .mockReturnValue(available);
      await playFilm();

      expect(openPlayerPage).toHaveBeenCalledTimes(1);
      expect(openPlayerPage).toHaveBeenCalledWith(
        expect.objectContaining({
          itemId: "item-2",
          playbackPositionTicks: 900,
        }),
      );
      expect(router.push).not.toHaveBeenCalled();
    },
  );

  test("leaves the page to the group in SyncPlay", async () => {
    mockSyncPlay.enabled = true;
    await playFilm();

    expect(mockSyncPlay.playItems).toHaveBeenCalledWith(["item-2"], 0, 900);
    expect(openPlayerPage).not.toHaveBeenCalled();
  });
});

describe("Auto during playback", () => {
  const playAt = async (bitrateValue: "auto" | number) => {
    await act(async () => {
      await player.presentFromRequest({
        itemId: "item-1",
        offline: false,
        bitrateValue,
      });
    });
    await settle();
    await loaded();
  };
  /** The latest stream loaded: a swap loads into the player on screen. */
  const loaded = () =>
    act(async () =>
      mockNative.emit("onLoad", {
        url: mockNative.loaded.at(-1) ?? mockNative.presented.at(-1) ?? "",
      }),
    );
  const playerState = (isLoading: boolean) =>
    act(async () =>
      mockNative.emit("onPlaybackStateChange", { isPlaying: true, isLoading }),
    );
  const wait = (ms: number) =>
    act(async () => {
      jest.advanceTimersByTime(ms);
    });
  /** Plays past the grace, then stalls for three seconds. */
  const stall = async () => {
    await playerState(false);
    await wait(6_000);
    await playerState(true);
    await wait(3_000);
    await settle();
  };

  /** Loads past the start budget without an image. */
  const waitWithoutImage = async () => {
    await playerState(true);
    await wait(ADAPTIVE_START_BUDGET_MS + 1_000);
    await settle();
  };
  beforeEach(() => {
    jest.useFakeTimers({ now: 1_000_000 });
    mockDetectBitrate.mockReset();
    mockKeepPlaybackRate.mockReset();
    log.writeToLog.mockClear();
    delete mockSettings.autoBitrateAdapt;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("asks for a lower stream when the one playing stalls, and keeps what it learned", async () => {
    await mount();
    await playAt("auto");

    await stall();

    expect(mockNegotiation.params).toHaveLength(2);
    expect(mockNegotiation.params[1].maxStreamingBitrate).toEqual({
      value: 8_000_000,
    });
    // Nothing read the link: the next playback starts at the lowered cap.
    expect(mockKeepPlaybackRate).toHaveBeenCalledWith(
      expect.anything(),
      8_000_000 / 0.7,
    );
    // The app's log says why the quality changed.
    expect(log.writeToLog).toHaveBeenCalledWith(
      "INFO",
      "Auto quality stepped down",
      expect.objectContaining({ from: 12_000_000, to: 8_000_000 }),
    );
  });

  test("has the technical info follow the limit of each stream it asks for", async () => {
    await mount();
    await playAt("auto");
    expect(mockNative.autoQuality).toBe(
      "player.technical_info.auto_up_to 12\u00A0Mbps",
    );

    await stall();

    expect(mockNative.autoQuality).toBe(
      "player.technical_info.auto_up_to 8\u00A0Mbps",
    );
  });

  test("leaves the technical info of a picked quality without it", async () => {
    await mount();
    await playAt(8_000_000);

    expect(mockNative.presented).toHaveLength(1);
    expect(mockNative.autoQuality).toBeUndefined();
  });

  // Its stall can end while the server is told it stops: taken for the new
  // stream's start, the open that follows read as a stall and lowered it again.
  test("asks once when the stream it replaces plays again meanwhile", async () => {
    let stopReported = () => {};
    api.mock.resetHandlers();
    api.mock
      .onPost("https://jellyfin.example.com/Sessions/Playing/Stopped")
      .reply(
        () =>
          new Promise((resolve) => {
            stopReported = () => resolve([200, {}]);
          }),
      );
    api.mock.onAny().reply(200, {});
    mockNegotiation.transcoding = true;
    await mount();
    await playAt("auto");
    await stall();
    expect(mockNegotiation.params).toHaveLength(2);
    expect(mockNative.loaded).toHaveLength(0);

    await act(async () =>
      mockNative.emit("onPlaybackStateChange", { isLoading: false }),
    );
    await act(async () => stopReported());
    await settle();
    expect(mockNative.loaded).toHaveLength(1);
    await act(async () =>
      mockNative.emit("onLoad", { url: mockNative.loaded[0], isPlaying: true }),
    );
    await act(async () =>
      mockNative.emit("onPlaybackStateChange", { isLoading: true }),
    );
    await wait(10_000);
    await settle();

    expect(mockNegotiation.params).toHaveLength(2);
  });

  // The link carried nothing: the cache emptied as fast as the file played.
  test("keeps the lowest cap, never nothing, when the link carried nothing", async () => {
    mockNegotiation.bitrate = 10_000_000;
    await mount();
    await playAt("auto");
    await playerState(false);
    await wait(6_000);
    for (let second = 0; second < 12; second++) {
      await act(async () =>
        mockNative.emit("onProgress", {
          position: 6 + Math.min(second, 8),
          duration: 1800,
          progress: 0,
          cacheSeconds: Math.max(0, 8 - second),
        }),
      );
      await wait(1_000);
    }
    await settle();

    expect(mockNegotiation.params[1].maxStreamingBitrate).toEqual({
      value: 250_000,
    });
    expect(mockKeepPlaybackRate).toHaveBeenCalledWith(
      expect.anything(),
      250_000 / 0.7,
    );
  });

  test("asks nothing for a seek the server is slow to answer, until media came", async () => {
    const tick = (extra: {
      trackingOnly?: boolean;
      didSeek?: boolean;
      cacheSeconds?: number;
    }) =>
      act(async () =>
        mockNative.emit("onProgress", {
          position: 90,
          duration: 1800,
          progress: 0,
          cacheSeconds: 0,
          ...extra,
        }),
      );
    await mount();
    await playAt("auto");
    await playerState(false);
    await wait(6_000);

    await playerState(true);
    await tick({ trackingOnly: true });
    for (let second = 0; second < 9; second++) {
      await tick({});
      await wait(1_000);
    }
    await tick({ didSeek: true });
    await playerState(false);
    await wait(1_000);
    await settle();
    expect(mockNegotiation.params).toHaveLength(1);

    // Nothing came since it landed: that wait is still the seek's.
    await playerState(true);
    await wait(7_000);
    await settle();
    expect(mockNegotiation.params).toHaveLength(1);

    // Media came: a stall counts again.
    await tick({ cacheSeconds: 5 });
    await playerState(false);
    await wait(1_000);
    await playerState(true);
    await wait(3_000);
    await settle();
    expect(mockNegotiation.params).toHaveLength(2);
  });

  // mpv empties its cache for some tracks and says no seek: picking a subtitle
  // read as a slow link.
  describe("once another track is picked", () => {
    const pick = async (kind: "audio" | "subtitle", jellyfinIndex: number) => {
      await act(async () =>
        mockNative.emit("onTrackSelectionRequested", {
          kind,
          jellyfinIndex,
          positionSec: 6,
        }),
      );
      await settle();
    };
    /** The player loads for longer than a stall may last. */
    const load = async () => {
      await playerState(true);
      await wait(7_000);
      await settle();
    };
    const listSubtitles = () =>
      jest
        .spyOn(nativePlayerMock, "nativePlayerGetSubtitleTracks")
        .mockResolvedValue([
          { id: 1, lang: "fre" },
          { id: 2, lang: "eng" },
        ] as never);

    beforeEach(async () => {
      mockNegotiation.streams = [
        { Type: "Audio", Index: 1, Language: "fre" },
        { Type: "Audio", Index: 2, Language: "eng" },
        { Type: "Subtitle", Index: 3, Language: "fre" },
        { Type: "Subtitle", Index: 4, Language: "eng" },
      ];
      mockNegotiation.audioIndex = 1;
      mockNative.audioTracks = [{ lang: "fre" }, { lang: "eng" }];
      listSubtitles();
    });

    const start = async (engine: typeof mockEngine = "mpv") => {
      mockEngine = engine;
      await mount();
      await playAt("auto");
      await playerState(false);
      await wait(6_000);
    };

    test.each([
      ["audio", 2],
      ["subtitle", 4],
    ] as const)(
      "asks nothing while the player loads the %s",
      async (kind, index) => {
        await start();
        await pick(kind, index);
        await load();

        expect(mockNegotiation.params).toHaveLength(1);
      },
    );

    test.each([
      ["audio", 2],
      ["subtitle", 4],
    ] as const)(
      "counts a stall after the same %s is picked again",
      async (kind, index) => {
        await start();
        await pick(kind, index);
        await wait(6_000);

        await pick(kind, index);
        await load();

        expect(mockNegotiation.params).toHaveLength(2);
      },
    );

    test("counts a stall after the subtitles are turned off", async () => {
      await start();
      await pick("subtitle", 4);
      await wait(6_000);

      await pick("subtitle", -1);
      await load();

      expect(mockNegotiation.params).toHaveLength(2);
    });

    // ExoPlayer changes track without loading again: its wait is the link's.
    describe.each([
      ["audio", 2],
      ["subtitle", 4],
    ] as const)("on ExoPlayer, the %s", (kind, index) => {
      test("counts a stall", async () => {
        await start("exoplayer");
        await pick(kind, index);
        await load();

        expect(mockNegotiation.params).toHaveLength(2);
      });

      // The player keeps the engine it opened with, whatever the setting says.
      test("counts a stall after the setting changed and the stream was swapped", async () => {
        await start("exoplayer");
        mockEngine = "mpv";
        await stall();
        await loaded();
        expect(mockNative.loaded).toHaveLength(1);
        await playerState(false);
        await wait(6_000);

        await pick(kind, index);
        await load();

        expect(mockNegotiation.params).toHaveLength(3);
      });
    });
  });

  test("asks again after a while when the lower stream could not start", async () => {
    await mount();
    await playAt("auto");
    mockNegotiation.failing.add("item-1");

    await stall();
    expect(mockNegotiation.params).toHaveLength(2);
    mockNegotiation.failing.delete("item-1");
    await wait(33_000);
    await settle();

    expect(mockNegotiation.params).toHaveLength(3);
  });

  // The rate was kept before the lower stream was asked for: one that never
  // played left its cap to every later playback on that network.
  test("keeps nothing of a lower stream that could not start", async () => {
    await mount();
    await playAt("auto");
    mockNegotiation.failing.add("item-1");

    await stall();

    expect(mockNegotiation.params).toHaveLength(2);
    expect(mockKeepPlaybackRate).not.toHaveBeenCalled();
  });

  test("keeps nothing of a lower stream the player closed under", async () => {
    await mount();
    await playAt("auto");
    holdNegotiations();
    await stall();
    expect(mockNegotiation.params).toHaveLength(2);

    await startClosing();
    finishClosing();
    await releaseNegotiations();

    expect(mockNative.loaded).toHaveLength(0);
    expect(mockKeepPlaybackRate).not.toHaveBeenCalled();
  });

  // The look at a stall outlived the provider: it went on asking for streams.
  test("stops looking at a stall once the provider is gone", async () => {
    const view = await mount();
    await playAt("auto");
    await playerState(false);
    await wait(6_000);
    await playerState(true);

    await act(async () => {
      await view.unmount();
    });
    await wait(5_000);
    await settle();

    expect(mockNegotiation.params).toHaveLength(1);
  });

  // The listeners were replaced while a stall lasted: their cleanup stopped
  // looking at it and nothing looked again, so it never stepped down.
  test("goes on looking at a stall when the listeners are replaced during it", async () => {
    const view = await mount();
    await playAt("auto");
    await playerState(false);
    await wait(6_000);
    await playerState(true);

    mockDownloadUtils = { ...mockDownloads };
    try {
      await act(async () => {
        await view.rerender(
          <NativePlayerProvider>
            <Probe />
          </NativePlayerProvider>,
        );
      });
      await wait(3_000);
      await settle();
    } finally {
      mockDownloadUtils = mockDownloads;
    }

    expect(mockNegotiation.params).toHaveLength(2);
    expect(mockNegotiation.params[1].maxStreamingBitrate).toEqual({
      value: 8_000_000,
    });
  });

  test("leaves a quality the user picked alone", async () => {
    await mount();
    await playAt(4_000_000);

    await stall();

    expect(mockNegotiation.params).toHaveLength(1);
  });

  test("leaves the stream alone when the setting is off", async () => {
    mockSettings.autoBitrateAdapt = false;
    await mount();
    await playAt("auto");

    await stall();

    expect(mockNegotiation.params).toHaveLength(1);
  });

  test("steps back up once the lowered stream plays steadily and the link allows", async () => {
    mockDetectBitrate.mockResolvedValue(60_000_000);
    await mount();
    await playAt("auto");
    await stall();
    await loaded();
    await playerState(false);

    await wait(2 * 60_000);
    await act(async () =>
      mockNative.emit("onProgress", {
        position: 300,
        duration: 1800,
        progress: 0,
        cacheSeconds: 9,
      }),
    );
    await settle();

    expect(mockDetectBitrate).toHaveBeenCalledWith(
      expect.anything(),
      true,
      expect.objectContaining({ ratio: 0.7 }),
    );
    expect(mockNegotiation.params).toHaveLength(3);
    // No higher than the 12 Mb/s Auto started at.
    expect(mockNegotiation.params[2].maxStreamingBitrate).toEqual({
      value: 12_000_000,
    });
    expect(log.writeToLog).toHaveBeenCalledWith(
      "INFO",
      "Auto quality stepped up",
      expect.objectContaining({
        from: 8_000_000,
        to: 12_000_000,
        measured: 60_000_000,
      }),
    );
  });

  // The provider went away while the measure ran: its result still asked for
  // a stream.
  test("asks for nothing once the provider is gone, when a measure ends", async () => {
    let finish: (bitrate: number) => void = () => undefined;
    mockDetectBitrate.mockReturnValue(
      new Promise<number>((resolve) => {
        finish = resolve;
      }),
    );
    const view = await mount();
    await playAt("auto");
    await stall();
    await loaded();
    await playerState(false);
    await wait(2 * 60_000);
    await act(async () =>
      mockNative.emit("onProgress", {
        position: 300,
        duration: 1800,
        progress: 0,
        cacheSeconds: 9,
      }),
    );
    await settle();
    expect(mockDetectBitrate).toHaveBeenCalledTimes(1);

    await act(async () => {
      await view.unmount();
    });
    await act(async () => finish(60_000_000));
    await settle();

    expect(mockNegotiation.params).toHaveLength(2);
  });

  // A quality picked during a stall, still negotiating when the stall stepped
  // down: the step down took over, and Auto stayed on.
  test("leaves a quality picked during a stall ahead of a step down", async () => {
    await mount();
    await playAt("auto");
    await playerState(false);
    await wait(6_000);
    await playerState(true);
    holdNegotiations();

    await act(async () =>
      mockNative.emit("onQualitySelected", {
        bitrateValue: 4_000_000,
        positionSec: 6,
      }),
    );
    await wait(3_000);
    await settle();

    expect(mockNegotiation.params).toHaveLength(2);
    expect(mockNegotiation.params[1].maxStreamingBitrate).toBeUndefined();
  });

  // A remote Play started Auto while a SyncPlay join was pending: in the
  // group, a stall swapped the stream under it, which holds the group.
  test("stops adapting once the player is in a SyncPlay group", async () => {
    await mount();
    await playAt("auto");
    mockSyncPlay.enabled = true;
    try {
      await stall();
    } finally {
      mockSyncPlay.enabled = false;
    }

    expect(mockNegotiation.params).toHaveLength(1);
  });

  // The lower stream was built to play before the pause landed: the film
  // started again on its own.
  test("stays paused when the viewer pauses while a start is being lowered", async () => {
    await mount();
    await playAt("auto");
    holdNegotiations();
    await waitWithoutImage();
    expect(mockNegotiation.params).toHaveLength(2);

    await act(async () =>
      mockNative.emit("onPlaybackStateChange", {
        isPlaying: false,
        isLoading: true,
      }),
    );
    await releaseNegotiations();

    expect(mockNative.loadedAutoplay).toEqual([false]);
    expect(startReports().map((report) => report.IsPaused)).toEqual([
      false,
      true,
    ]);
  });

  test("plays the lowered start when the viewer did not pause", async () => {
    await mount();
    await playAt("auto");
    holdNegotiations();
    await waitWithoutImage();
    await releaseNegotiations();

    expect(mockNative.loadedAutoplay).toEqual([true]);
    expect(startReports().map((report) => report.IsPaused)).toEqual([
      false,
      false,
    ]);
  });

  test("plays the lowered start when the viewer paused, then resumed", async () => {
    await mount();
    await playAt("auto");
    holdNegotiations();
    await waitWithoutImage();
    for (const isPlaying of [false, true]) {
      await act(async () =>
        mockNative.emit("onPlaybackStateChange", {
          isPlaying,
          isLoading: true,
        }),
      );
    }
    await releaseNegotiations();

    expect(mockNative.loadedAutoplay).toEqual([true]);
  });

  // The join landed while the lower stream was being negotiated: the swap
  // went on and loaded under the group.
  test("drops the stream it asked for when the player joins a SyncPlay group meanwhile", async () => {
    await mount();
    await playAt("auto");
    holdNegotiations();
    await stall();
    expect(mockNegotiation.params).toHaveLength(2);

    mockSyncPlay.enabled = true;
    try {
      await releaseNegotiations();
    } finally {
      mockSyncPlay.enabled = false;
    }

    expect(mockNative.loaded).toHaveLength(0);
    expect(mockKeepPlaybackRate).not.toHaveBeenCalled();
  });

  // Android sends isReadyToSeek with every state; a stall later in the film
  // is not a file opening.
  test("tells the group once that a load's file opened", async () => {
    await mount();
    await playAt("auto");
    mockSyncPlay.enabled = true;
    try {
      const state = (isReadyToSeek: boolean, isLoading: boolean) =>
        act(async () =>
          mockNative.emit("onPlaybackStateChange", {
            isReadyToSeek,
            isLoading,
          }),
        );
      await state(false, true);
      expect(mockSyncPlay.notifyOpened).not.toHaveBeenCalled();
      await state(true, true);
      await state(true, false);
      await state(true, true);
    } finally {
      mockSyncPlay.enabled = false;
    }

    expect(mockSyncPlay.notifyOpened).toHaveBeenCalledTimes(1);
  });

  // The dropped stream left Auto waiting for it: out of the group, the
  // stream that still stalled was never looked at again.
  test("looks at the stream again once it left the group that dropped its swap", async () => {
    await mount();
    await playAt("auto");
    holdNegotiations();
    await stall();
    mockSyncPlay.enabled = true;
    try {
      await releaseNegotiations();
    } finally {
      mockSyncPlay.enabled = false;
    }
    expect(mockNegotiation.params).toHaveLength(2);

    await wait(33_000);
    await settle();

    expect(mockNegotiation.params).toHaveLength(3);
  });

  // A track change while the measure ran: the replaced stream's callback took
  // the measure the new stream had joined, and threw its step up away.
  test("steps up from the stream the measure is for, after a track change during it", async () => {
    let finish: (bitrate: number) => void = () => undefined;
    // Every probe joins the measure running, as detectBitrate does.
    mockDetectBitrate.mockReturnValue(
      new Promise<number>((resolve) => {
        finish = resolve;
      }),
    );
    const steady = () =>
      act(async () =>
        mockNative.emit("onProgress", {
          position: 300,
          duration: 1800,
          progress: 0,
          cacheSeconds: 9,
        }),
      );
    await mount();
    await playAt("auto");
    await stall();
    await loaded();
    await playerState(false);
    await wait(2 * 60_000);
    await steady();
    await settle();

    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "audio",
        jellyfinIndex: 2,
        positionSec: 300,
      }),
    );
    await settle();
    await loaded();
    await playerState(false);
    await wait(6_000);
    await steady();
    await settle();
    await act(async () => finish(60_000_000));
    await settle();

    expect(mockDetectBitrate).toHaveBeenCalledTimes(2);
    expect(mockNegotiation.params).toHaveLength(4);
    expect(mockNegotiation.params[3].maxStreamingBitrate).toEqual({
      value: 12_000_000,
    });
  });
});

// Only ExoPlayer waits on its sidecars before a load (buildNativePlayerConfig),
// so only it has a next-episode wait for the warm to take off.
describe("the next episode's subtitle warm", () => {
  test("negotiates the next episode as the swap will, on ExoPlayer", async () => {
    mockEngine = "exoplayer";
    await mount();
    await act(async () => {
      await player.presentFromRequest({
        itemId: "item-1",
        offline: false,
        bitrateValue: 8_000_000,
      });
    });
    await settle();

    expect(warmUpcomingSubtitles).toHaveBeenCalledTimes(1);
    expect(warmUpcomingSubtitles.mock.calls[0]?.[0]).toMatchObject({
      item: { Id: "item-2" },
      mediaSourceId: "source-item-2",
      subtitleStreamIndex: -1,
      maxStreamingBitrate: 8_000_000,
    });
    // Resolved as playAdjacentItem resolves the swap: from the playing
    // source, with the session's tracks carried.
    expect(mockDefaultPlaySettings).toHaveBeenCalledWith(
      expect.objectContaining({ Id: "item-2" }),
      mockSettings,
      expect.objectContaining({
        source: expect.objectContaining({ Id: "source-item-1" }),
        indexes: { subtitleIndex: -1, audioIndex: undefined },
      }),
    );
  });

  // The swap reads the setting when it asks, so the warm does too: turned on
  // since the episode started, it counts for the next one.
  test.each([
    ["max", true, true],
    ["max", false, false],
    ["auto", true, false],
  ] as const)(
    "at %s with never transcoding at Max %s, asks for the original file: %s",
    async (bitrateValue, neverTranscodeAtMax, forceOriginal) => {
      mockEngine = "exoplayer";
      mockSettings.neverTranscodeAtMax = neverTranscodeAtMax;
      try {
        await mount();
        await act(async () => {
          await player.presentFromRequest({
            itemId: "item-1",
            offline: false,
            bitrateValue,
          });
        });
        await settle();

        expect(warmUpcomingSubtitles.mock.calls[0]?.[0]).toMatchObject({
          forceOriginal,
        });
      } finally {
        delete mockSettings.neverTranscodeAtMax;
      }
    },
  );

  // Under Auto the route names no number: the warm asks at the cap the
  // stream plays at, which the swap's own measure finds again.
  test("negotiates the next episode at the cap the stream plays at, under Auto", async () => {
    mockEngine = "exoplayer";
    await mount();
    await act(async () => {
      await player.presentFromRequest({ itemId: "item-1", offline: false });
    });
    await settle();

    expect(warmUpcomingSubtitles).toHaveBeenCalledTimes(1);
    expect(warmUpcomingSubtitles.mock.calls[0]?.[0]).toMatchObject({
      item: { Id: "item-2" },
      maxStreamingBitrate: 12_000_000,
    });
  });

  test("leaves mpv to fetch its sidecars itself", async () => {
    await mount();
    await open("item-1");

    expect(warmUpcomingSubtitles).not.toHaveBeenCalled();
  });

  // A sidecar re-synced on the server keeps its cache name: only the warm to
  // swap hand-off inside one player may reuse a cached file.
  test("a new player empties the subtitle cache and warms its next item again", async () => {
    mockEngine = "exoplayer";
    const cachedSidecar = `${CACHE}/subtitles/stale.srt`;
    fakeFiles.add(`${CACHE}/subtitles`, cachedSidecar);
    await mount();
    await open("item-1");
    expect(fakeFiles.remaining()).not.toContain(cachedSidecar);
    expect(warmUpcomingSubtitles).toHaveBeenCalledTimes(1);

    await startClosing();
    finishClosing();
    await waitForClosedPlayer();
    fakeFiles.add(`${CACHE}/subtitles`, cachedSidecar);
    await open("item-1");

    expect(fakeFiles.remaining()).not.toContain(cachedSidecar);
    expect(warmUpcomingSubtitles).toHaveBeenCalledTimes(2);
  });

  test("a warm that left a sidecar off disk is tried again", async () => {
    mockEngine = "exoplayer";
    warmUpcomingSubtitles.mockImplementationOnce(async () => false);
    await mount();
    await open("item-1");
    expect(warmUpcomingSubtitles).toHaveBeenCalledTimes(1);

    // A same-item renegotiation pushes the next-episode payload again.
    await act(async () =>
      mockNative.emit("onQualitySelected", {
        bitrateValue: 4_000_000,
        positionSec: 60,
      }),
    );
    await settle();
    await act(async () =>
      mockNative.emit("onLoad", {
        url: mockNative.loaded[mockNative.loaded.length - 1],
      }),
    );
    await settle();

    expect(warmUpcomingSubtitles).toHaveBeenCalledTimes(2);
  });
});

// On TV, a subtitle downloaded from OpenSubtitles is saved for its item and
// listed on the item page. Picked there, it came back as a sidecar index: the
// server was asked for a subtitle stream it does not have, and the native
// player never loaded the file.
describe("a subtitle saved on the device", () => {
  const FRENCH = `${CACHE}/streamyfin-subtitles/item-1_fr.srt`;
  const downloadedSubtitles = jest.requireActual<
    typeof import("@/utils/atoms/downloadedSubtitles")
  >("@/utils/atoms/downloadedSubtitles");

  const save = (name: string, filePath: string) =>
    downloadedSubtitles.addDownloadedSubtitle({
      id: name,
      itemId: "item-1",
      filePath,
      name,
      language: name,
      format: "srt",
      source: "opensubtitles",
      downloadedAt: 1,
    });

  const playSaved = async (subtitleIndex: number, subtitlePath?: string) => {
    await act(async () => {
      await player.presentFromRequest({
        itemId: "item-1",
        offline: false,
        subtitleIndex,
        subtitlePath,
      });
    });
    await settle();
    await act(async () =>
      mockNative.emit("onLoad", { url: mockNative.presented[0] }),
    );
    await settle();
  };

  const askedIndexes = () =>
    mockNegotiation.params.map((params) => params.req.subtitleIndex);

  beforeEach(() => {
    downloadedSubtitles.removeAllSubtitlesForItem("item-1");
  });

  test("plays over a stream the server gives without subtitles", async () => {
    save("French", FRENCH);
    fakeFiles.add(FRENCH);
    await mount();

    await playSaved(localSubtitleIndex(0));

    expect(askedIndexes()).toEqual([SUBTITLES_OFF]);
    expect(nativePlayerMock.nativePlayerAddExternalSubtitle.mock.calls).toEqual(
      [[FRENCH]],
    );
  });

  test.each(["burned-in", "missing"])(
    "keeps the saved subtitle when a remote switch to a %s track is dropped",
    async (track) => {
      if (track === "burned-in") mockSeed.burnedInSubtitleIndex = 3;
      save("French", FRENCH);
      fakeFiles.add(FRENCH);
      await mount();
      await playSaved(localSubtitleIndex(0));
      holdNegotiations();
      const switchTrack = () =>
        act(async () =>
          mockSocketHandlers.get("GeneralCommand")?.({
            Name: "SetSubtitleStreamIndex",
            Arguments: { Index: "3" },
          }),
        );
      await switchTrack();
      expect(askedIndexes()).toEqual([SUBTITLES_OFF, 3]);
      AppState.currentState = "background";
      await releaseNegotiations();
      expect(mockNative.loaded).toEqual([]);

      // A late track list must still select the file the player is showing.
      const select = jest.spyOn(
        nativePlayerMock,
        "nativePlayerSetSubtitleTrack",
      );
      nativePlayerMock.nativePlayerGetSubtitleTracks.mockResolvedValue([
        { id: 7, external: true, externalFilename: FRENCH },
      ]);
      await act(async () => mockNative.emit("onTracksReady", {}));
      expect(select).toHaveBeenCalledWith(7);

      AppState.currentState = "active";
      mockSeed.subtitleIndex = 3;
      await switchTrack();
      expect(mockNative.loaded).toHaveLength(1);
      await act(async () =>
        mockNative.emit("onLoad", { url: mockNative.loaded[0] }),
      );
      expect(
        nativePlayerMock.nativePlayerAddExternalSubtitle,
      ).toHaveBeenCalledTimes(1);
    },
  );

  // The item page hands the file it showed: a file gone since shifts the
  // rows, and the position alone would point past the list.
  test("plays the file the item page showed, not the row's position", async () => {
    const ENGLISH = `${CACHE}/streamyfin-subtitles/item-1_en.srt`;
    save("French", FRENCH);
    save("English", ENGLISH);
    fakeFiles.add(FRENCH, ENGLISH);
    await mount();

    await playSaved(localSubtitleIndex(2), ENGLISH);

    expect(nativePlayerMock.nativePlayerAddExternalSubtitle.mock.calls).toEqual(
      [[ENGLISH]],
    );
  });

  test("is not asked of the server once its file is gone", async () => {
    save("French", FRENCH);
    await mount();

    await playSaved(localSubtitleIndex(0));

    expect(askedIndexes()).toEqual([SUBTITLES_OFF]);
    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).not.toHaveBeenCalled();
  });
});

// The server shares a channel's stream between everyone watching it, counts
// one reference per negotiation, and closes the stream when the count reaches
// zero: a session that gives its reference back twice cuts the stream from
// under the others, another device on the channel or the swap's new stream.
describe("a Live TV stream", () => {
  /**
   * Each request that gives a live stream reference back: a close, and a stop
   * report that names the stream, which Jellyfin closes as well when no
   * session reported watching it.
   */
  const liveStreamReleases = () =>
    api.mock.history.post.flatMap((request) => {
      const url = request.url ?? "";
      const close = /\/LiveStreams\/Close\?liveStreamId=([^&]+)/.exec(url);
      if (close) return [close[1]];
      if (url !== "https://jellyfin.example.com/Sessions/Playing/Stopped") {
        return [];
      }
      const named = JSON.parse(request.data).LiveStreamId;
      return named ? [named] : [];
    });

  test("is given back once when the player closes", async () => {
    await mount();
    mockNegotiation.live = true;
    await open("item-1");

    await startClosing();
    finishClosing();
    await settle();

    expect(serverReports()).toEqual([
      "start play-session-1",
      "stop play-session-1",
    ]);
    expect(liveStreamReleases()).toEqual(["live-play-session-1"]);
  });

  // Seen on an iPhone simulator (08/12, Jellyfin 10.11): a quality picked on a channel asked for no source, the one
  // the channel's page named being the channel's own, and the server answered with another of the tuner's sources:
  // the stream started over from a new transcode.
  test("a quality picked on a channel asks for the tuner's source it plays", async () => {
    await mount();
    mockNegotiation.live = true;
    mockNegotiation.tunerSourceId = "tuner-source-1";
    await open("item-1");

    await act(async () =>
      mockNative.emit("onQualitySelected", {
        bitrateValue: 4_000_000,
        positionSec: 60,
      }),
    );
    await settle();

    const swap = mockNegotiation.params.at(-1) as {
      req: { mediaSourceId?: string };
    };
    expect(swap.req.mediaSourceId).toBe("tuner-source-1");
  });

  test("is given back once when a track or bitrate change swaps it", async () => {
    await mount();
    mockNegotiation.live = true;
    await open("item-1");

    await act(async () =>
      mockNative.emit("onQualitySelected", {
        bitrateValue: 4_000_000,
        positionSec: 60,
      }),
    );
    await settle();

    expect(mockNative.loaded).toHaveLength(1);
    expect(liveStreamReleases()).toEqual(["live-play-session-1"]);
  });

  test("a foreground remote swap commits before the Stop reply can arrive in the background", async () => {
    await mount();
    mockNegotiation.live = true;
    await open("item-1");
    const state = AppState.currentState;
    const releaseStops = holdStopReports();
    try {
      await act(async () =>
        mockSocketHandlers.get("Play")?.({ ItemIds: ["item-2"] }),
      );
      await settle();
      expect(mockNative.loaded).toHaveLength(1);
      expect(serverReports()).toEqual([
        "start play-session-1",
        "stop play-session-1",
      ]);
      AppState.currentState = "background";
      await act(async () => emitAppState("background"));
      await releaseStops();
      expect(AppState.currentState).toBe("background");
      expect(serverReports().at(-1)).toBe("start play-session-2");
    } finally {
      AppState.currentState = state;
    }
  });

  // The second pick swaps the channel out while the first still waits for
  // the stop report of the stream both of them replace.
  test("is given back once when a second quality pick lands during a swap", async () => {
    await mount();
    mockNegotiation.live = true;
    await open("item-1");
    const releaseStops = holdStopReports();

    await pickQuality(4_000_000);
    await pickQuality(2_000_000);
    await releaseStops();

    expect(mockNative.loaded).toEqual([
      expect.stringContaining("PlaySessionId=play-session-3"),
    ]);
    // The first pick's stream never played; the second pick's plays on.
    expect(liveStreamReleases().sort()).toEqual([
      "live-play-session-1",
      "live-play-session-2",
    ]);
  });

  test("is given back once when the player closes during a swap", async () => {
    await mount();
    mockNegotiation.live = true;
    await open("item-1");
    const releaseStops = holdStopReports();

    await pickQuality(4_000_000);
    await startClosing();
    finishClosing();
    await releaseStops();

    expect(mockNative.loaded).toEqual([]);
    expect(liveStreamReleases().sort()).toEqual([
      "live-play-session-1",
      "live-play-session-2",
    ]);
  });

  test("is given back once when a failed swap closes the player", async () => {
    await mount();
    mockNegotiation.live = true;
    await open("item-1");
    mockNative.refuseLoad = true;

    await pickQuality(4_000_000);

    expect(mockNative.session).toBeNull();
    expect(liveStreamReleases().sort()).toEqual([
      "live-play-session-1",
      "live-play-session-2",
    ]);
  });

  // A shared channel keeps one LiveStreamId across negotiations, and the
  // server counts each of them: a release deduplicated on the id instead of
  // the session would give the swap's stream back once for two negotiations.
  test("is given back once per negotiation when they all share one stream", async () => {
    await mount();
    mockNegotiation.live = true;
    mockNegotiation.sharedLiveStreamId = "live-shared";
    await open("item-1");

    await pickQuality(4_000_000);
    await act(async () =>
      mockNative.emit("onLoad", { url: mockNative.loaded[0] }),
    );
    await startClosing();
    finishClosing();
    await settle();

    expect(liveStreamReleases()).toEqual(["live-shared", "live-shared"]);
  });

  // The server takes the reference off before it can fail: a 500 comes from
  // closing the stream once the count has dropped. The teardown of a restored
  // swap releases the same session again, and a second close would take the
  // reference of another device on the channel.
  test("is not given back again once the server answered its close", async () => {
    await mount();
    mockNegotiation.live = true;
    await open("item-1");
    api.mock.resetHandlers();
    api.mock.onPost(/\/LiveStreams\/Close/).replyOnce(500);
    api.mock.onAny().reply(200, {});
    // The teardown sends its final progress before it releases: a round trip
    // that, in the app, comes back after the failed close did.
    const finalProgress: Array<() => void> = [];
    mockRemoteProgress.held = finalProgress;
    mockNative.refuseLoad = true;

    await pickQuality(4_000_000);
    expect(finalProgress).toHaveLength(1);
    await act(async () => {
      for (const answer of finalProgress.splice(0)) answer();
    });
    await settle();

    expect(mockNative.session).toBeNull();
    expect(liveStreamReleases().sort()).toEqual([
      "live-play-session-1",
      "live-play-session-2",
    ]);
  });

  // No answer: the close most likely never reached the server, and nothing
  // else gives the reference back.
  test("is tried again when its close got no answer", async () => {
    await mount();
    mockNegotiation.live = true;
    await open("item-1");
    api.mock.resetHandlers();
    api.mock.onPost(/\/LiveStreams\/Close/).networkErrorOnce();
    api.mock.onAny().reply(200, {});

    await startClosing();
    finishClosing();
    // The retry goes out after a timer, which settle() does not wait for.
    await waitFor(() => expect(liveStreamReleases()).toHaveLength(2));

    expect(liveStreamReleases()).toEqual([
      "live-play-session-1",
      "live-play-session-1",
    ]);
  });

  /** A remote control's Seek, as the server relays it to this device. */
  const remoteSeek = (ticks: number) =>
    act(async () => {
      mockSocketHandlers.get("Playstate")?.({
        Command: "Seek",
        SeekPositionTicks: ticks,
      });
    });

  // A remote control that does not know the stream is live shows a seek bar:
  // in a group its Seek would go to every member, and none of them can apply
  // it to a channel.
  test("in a SyncPlay group, does not pass a remote Seek on to the group", async () => {
    await mount();
    mockNegotiation.live = true;
    await open("item-1");

    mockSyncPlay.enabled = true;
    try {
      await remoteSeek(600_000_000);
    } finally {
      mockSyncPlay.enabled = false;
    }

    expect(mockSyncPlay.requestSeek).not.toHaveBeenCalled();
  });

  test("in a SyncPlay group, a film still passes a remote Seek on", async () => {
    await mount();
    await open("item-1");

    mockSyncPlay.enabled = true;
    try {
      await remoteSeek(600_000_000);
    } finally {
      mockSyncPlay.enabled = false;
    }

    expect(mockSyncPlay.requestSeek).toHaveBeenCalledWith(600_000_000);
  });

  test.each([
    { media: "a live channel", live: true },
    { media: "a film", live: false },
  ])(
    "applies SyncPlay adapter seeks only when the item can seek ($media)",
    async ({ live }) => {
      jest
        .spyOn(nativePlayerMock, "isNativePlayerSyncPlayAvailable")
        .mockReturnValue(true);
      const registerPlayer = jest.spyOn(mockSyncPlay, "registerPlayer");
      await mount();
      mockNegotiation.live = live;
      await open("item-1");

      const [[adapter]] = registerPlayer.mock.calls;
      const { canSeek, positionTicks } = adapter.getState();
      expect(canSeek).toBe(!live);

      const target = 600_000_000;
      await act(async () => adapter.seek(target));

      expect(adapter.getState().positionTicks).toBe(
        live ? positionTicks : target,
      );
      if (live) {
        expect(nativePlayerMock.nativePlayerSeekTo).not.toHaveBeenCalled();
      } else {
        expect(nativePlayerMock.nativePlayerSeekTo).toHaveBeenCalledTimes(1);
        expect(nativePlayerMock.nativePlayerSeekTo).toHaveBeenCalledWith(60);
      }
    },
  );

  // Other devices offer a seek bar on a session the server says can seek,
  // and a seek sent to a channel goes nowhere.
  test("is reported as one that cannot seek", async () => {
    await mount();
    mockNegotiation.live = true;
    await open("item-1");

    const canSeek = api.mock.history.post
      .filter(
        (request) =>
          request.url === "https://jellyfin.example.com/Sessions/Playing",
      )
      .map((request) => JSON.parse(request.data).CanSeek);
    expect(canSeek).toEqual([false]);
  });
});

// Picture in picture puts the app in the background, where the socket closes
// unless something holds it: a remote Stop, Pause or Play answered 204 and
// never reached the player. Android reports the background before the PiP
// event reaches JS, so the hold cannot wait for it.
describe("remote control in the background", () => {
  test.each([
    ["Playstate", { Command: "Stop" }],
    ["GeneralCommand", { Name: "Stop" }],
  ] as const)(
    "a %s Stop consumed in PiP cannot stop the next JS player",
    async (type, data) => {
      await mount();
      await open("item-1");
      AppState.currentState = "background";
      await act(async () => mockSocketHandlers.get(type)?.(data));
      expect(player.isActive).toBe(false);

      AppState.currentState = "active";
      const stopPlayback = jest.fn();
      await renderHook(() =>
        useWebSocket({
          offline: false,
          isPlaying: () => true,
          isPlaybackStopped: false,
          hasStopped: () => false,
          togglePlay: mockNoop,
          stopPlayback,
        }),
      );
      expect(stopPlayback).not.toHaveBeenCalled();
    },
  );

  test.each([
    "NextTrack",
    "PreviousTrack",
    "SetAudioStreamIndex",
    "SetSubtitleStreamIndex",
  ])(
    "%s needs an active app both when received and when the stream is ready",
    async (command) => {
      const state = AppState.currentState;
      mockPlayback.previousItem = { Id: "item-0", Type: "Episode" };
      const send = () =>
        act(async () =>
          command.startsWith("Set")
            ? mockSocketHandlers.get("GeneralCommand")?.({
                Name: command,
                Arguments: { Index: "3" },
              })
            : mockSocketHandlers.get("Playstate")?.({ Command: command }),
        );
      try {
        await mount();
        await open("item-1");
        AppState.currentState = "background";
        await send();
        AppState.currentState = "inactive";
        await send();
        expect(mockNegotiation.count).toBe(1);

        AppState.currentState = "active";
        holdNegotiations();
        await send();
        AppState.currentState = "background";
        await releaseNegotiations();
        expect(mockNegotiation.count).toBe(2);
        expect(mockNative.loaded).toEqual([]);
        expect(serverReports()).toEqual(["start play-session-1"]);

        AppState.currentState = "active";
        await send();
        await settle();
        expect(mockNative.loaded).toEqual([
          expect.stringContaining(
            command === "NextTrack"
              ? "/item-2/"
              : command === "PreviousTrack"
                ? "/item-0/"
                : "/item-1/",
          ),
        ]);
      } finally {
        mockPlayback.previousItem = null;
        AppState.currentState = state;
      }
    },
  );

  test("a Play received in the background cannot replace the item after foregrounding", async () => {
    const state = AppState.currentState;
    const data = { ItemIds: ["item-2"] };
    const deliver = (message: SocketReceipt) =>
      act(async () => mockSocketHandlers.get("Play")?.(data, message));
    try {
      await mount();
      await open("item-1");
      AppState.currentState = "background";
      const backgroundPlay = socketReceipt();
      AppState.currentState = "active";
      await deliver(backgroundPlay);
      await settle();
      expect(mockNegotiation.count).toBe(1);
      expect(mockNative.loaded).toEqual([]);
      expect(serverReports()).toEqual(["start play-session-1"]);

      await deliver(socketReceipt());
      await settle();
      expect(mockNative.loaded).toEqual([expect.stringContaining("/item-2/")]);
    } finally {
      AppState.currentState = state;
    }
  });

  test.each(["arrival", "negotiation"])(
    "ignores a Play in the background at %s but still accepts transport",
    async (phase) => {
      const state = AppState.currentState;
      try {
        await mount();
        await open("item-1");
        holdNegotiations();
        if (phase === "arrival") AppState.currentState = "background";
        await act(async () =>
          mockSocketHandlers.get("Play")?.({ ItemIds: ["item-2"] }),
        );
        AppState.currentState = "background";
        await releaseNegotiations();
        expect(mockNegotiation.count).toBe(phase === "arrival" ? 1 : 2);
        expect(mockNative.loaded).toEqual([]);
        expect(serverReports()).toEqual(["start play-session-1"]);
        await act(async () =>
          mockSocketHandlers.get("Playstate")?.({ Command: "Stop" }),
        );
        expect(player.isActive).toBe(false);
      } finally {
        AppState.currentState = state;
      }
    },
  );

  const openDownload = () =>
    act(async () => {
      await player.presentFromRequest({ itemId: "item-1", offline: true });
    });

  test.each([
    null,
    "PRESENT_CANCELLED",
    "PRESENT_HOST_LOST",
    "PRESENT_STOPPED",
  ] as const)(
    "holds the socket continuously from presentation until dismissal or failure (%s)",
    async (cancellation) => {
      const release = jest.fn();
      const retain = jest
        .spyOn(mockSocket, "retainInBackground")
        .mockReturnValue(release);
      await mount();
      mockNative.holdPresentation = true;
      const pending = await start(() => play("item-1"));
      expect(mockNative.pendingPresentations).toHaveLength(1);
      expect(isVideoSessionOpen()).toBe(true);
      AppState.currentState = "background";
      expect(retain).toHaveBeenCalledTimes(1);
      expect(release).not.toHaveBeenCalled();
      mockNative.presentationCancellation = cancellation;
      await act(async () => {
        for (const finish of mockNative.pendingPresentations.splice(0))
          finish();
        await expect(pending.done).resolves.toBe(true);
      });
      if (!cancellation) {
        expect(release).not.toHaveBeenCalled();
        expect(isVideoSessionOpen()).toBe(true);
        expect(serverReports()).toEqual(["start play-session-1"]);
        await startClosing();
      } else {
        expect(serverReports()).toEqual([]);
      }
      expect(isVideoSessionOpen()).toBe(false);
      expect(release).toHaveBeenCalledTimes(1);
    },
  );

  test.each([
    ["Pause", nativePlayerMock.nativePlayerPause],
    ["Unpause", nativePlayerMock.nativePlayerPlay],
    ["PlayPause", nativePlayerMock.nativePlayerPlay],
    ["ToggleMute", nativePlayerMock.nativePlayerToggleMute],
    ["Seek", nativePlayerMock.nativePlayerSeekTo],
  ] as const)(
    "allows %s in PiP only for an online session",
    async (Name, action) => {
      await mount();
      await open("item-1");
      const send = () =>
        act(async () =>
          mockSocketHandlers.get("GeneralCommand")?.({
            Name,
            Arguments: { SeekPositionTicks: "10000000" },
          }),
        );
      AppState.currentState = "background";
      await send();
      expect(action).toHaveBeenCalledTimes(1);
      AppState.currentState = "active";
      await openDownload();
      await send();
      expect(action).toHaveBeenCalledTimes(1);
    },
  );

  // The server relays both to any session. They were let through in PiP and
  // dropped: the picture never moved.
  describe.each([
    { command: "Rewind", from: 60, to: 45 },
    { command: "Rewind", from: 5, to: 0 },
    { command: "FastForward", from: 60, to: 80 },
    { command: "FastForward", from: 1795, to: 1800 },
  ])("a remote $command at $from s", ({ command, from, to }) => {
    beforeEach(async () => {
      Object.assign(mockSettings, { forwardSkipTime: 20, rewindSkipTime: 15 });
      mockSeed.runTimeTicks = 18_000_000_000;
      await mount();
    });
    afterEach(() => {
      mockSyncPlay.enabled = false;
      delete mockSettings.forwardSkipTime;
      delete mockSettings.rewindSkipTime;
    });

    const send = async (inGroup = false) => {
      await act(async () =>
        mockNative.emit("onProgress", {
          position: from,
          duration: 1800,
          progress: from / 1800,
          cacheSeconds: 0,
        }),
      );
      mockSyncPlay.enabled = inGroup;
      AppState.currentState = "background";
      await act(async () =>
        mockSocketHandlers.get("Playstate")?.({ Command: command }),
      );
    };

    test("moves the video by the user's skip setting in PiP", async () => {
      await open("item-1");
      await send();
      expect(nativePlayerMock.nativePlayerSeekTo).toHaveBeenCalledWith(to);
    });

    test("moves the whole SyncPlay group", async () => {
      await open("item-1");
      await send(true);
      expect(mockSyncPlay.requestSeek).toHaveBeenCalledWith(to * 10_000_000);
      expect(nativePlayerMock.nativePlayerSeekTo).not.toHaveBeenCalled();
    });
  });

  // The position only moves with the player's next report: three presses in a
  // row all asked for the same place.
  describe("remote skips faster than the player's reports", () => {
    beforeEach(async () => {
      mockSyncPlay.requestSeek.mockClear();
      Object.assign(mockSettings, { forwardSkipTime: 20, rewindSkipTime: 15 });
      mockSeed.runTimeTicks = 18_000_000_000;
      await mount();
      await open("item-1");
      await at(60);
    });
    afterEach(() => {
      mockSyncPlay.enabled = false;
      delete mockSettings.forwardSkipTime;
      delete mockSettings.rewindSkipTime;
    });

    const at = (position: number) =>
      act(async () =>
        mockNative.emit("onProgress", {
          position,
          duration: 1800,
          progress: position / 1800,
          cacheSeconds: 0,
        }),
      );
    const send = (Command: string, SeekPositionTicks?: number) =>
      act(async () =>
        mockSocketHandlers.get("Playstate")?.({ Command, SeekPositionTicks }),
      );
    const seeks = () =>
      (nativePlayerMock.nativePlayerSeekTo as jest.Mock).mock.calls.flat();

    test("each move the video further", async () => {
      await send("FastForward");
      await send("FastForward");
      await send("Rewind");
      expect(seeks()).toEqual([80, 100, 85]);
    });

    test("each move the group further, whatever it still plays", async () => {
      mockSyncPlay.enabled = true;
      await send("FastForward");
      await at(60.5);
      await send("FastForward");
      await send("FastForward");
      expect(mockSyncPlay.requestSeek.mock.calls.flat()).toEqual([
        800_000_000, 1_000_000_000, 1_200_000_000,
      ]);
    });

    test("start from the place a Seek just asked for", async () => {
      await send("Seek", 6_000_000_000);
      await send("FastForward");
      expect(seeks()).toEqual([600, 620]);
    });

    test("start from the end after a Seek past it", async () => {
      await send("Seek", 19_950_000_000);
      await send("Rewind");
      expect(seeks()).toEqual([1995, 1785]);
    });

    test("start from the player's own position once it had time to move", async () => {
      await send("FastForward");
      const later = Date.now() + REMOTE_SEEK_SETTLE_MS;
      const clock = jest.spyOn(Date, "now").mockReturnValue(later);
      try {
        await at(300);
        await send("FastForward");
        expect(seeks()).toEqual([80, 320]);
      } finally {
        clock.mockRestore();
      }
    });

    test("start from the new video's own position after a swap", async () => {
      await send("FastForward");
      await open("item-2");
      await act(async () =>
        mockNative.emit("onLoad", {
          url: mockNative.loaded[mockNative.loaded.length - 1],
        }),
      );
      await at(10);
      await send("FastForward");
      expect(seeks()).toEqual([80, 30]);
    });
  });

  test("mute in PiP does not trigger an automatic subtitle notice", async () => {
    await mount();
    await open("item-1");
    mockSettings.subtitlesOnMute = true;
    try {
      AppState.currentState = "inactive";
      mockNative.emit("onMuteStateChanged", { muted: true, positionSec: 0 });
      expect(nativePlayerMock.nativePlayerShowNotice).not.toHaveBeenCalled();
    } finally {
      delete mockSettings.subtitlesOnMute;
    }
  });

  test.each(["apply", "revert"])(
    "retries an automatic subtitle %s dropped during negotiation in PiP",
    async (action) => {
      mockSeed.burnedInSubtitleIndex = 3;
      mockSettings.subtitlesOnMute = true;
      mockSettings.subtitlesOnMuteAllowRestart = true;
      const mute = (muted: boolean) =>
        act(async () =>
          mockNative.emit("onMuteStateChanged", { muted, positionSec: 5 }),
        );
      try {
        await mount();
        await open("item-1");
        if (action === "revert") {
          mockSeed.subtitleIndex = 3;
          await mute(true);
          await settle();
          await act(async () =>
            mockNative.emit("onLoad", { url: mockNative.loaded[0] }),
          );
        }

        const index = action === "apply" ? 3 : SUBTITLES_OFF;
        mockSeed.subtitleIndex = index;
        const loads = mockNative.loaded.length;
        nativePlayerMock.nativePlayerShowNotice.mockClear();
        holdNegotiations();
        await mute(action === "apply");
        expect(mockNegotiation.waiting).toHaveLength(1);
        AppState.currentState = "background";
        await act(async () => emitAppState("background"));
        await releaseNegotiations();
        expect(mockNative.loaded).toHaveLength(loads);
        expect(nativePlayerMock.nativePlayerShowNotice).not.toHaveBeenCalled();

        AppState.currentState = "active";
        await act(async () => emitAppState("active"));
        await settle();
        expect(mockNative.loaded).toHaveLength(loads + 1);
        expect(mockNegotiation.params.at(-1)?.req.subtitleIndex).toBe(index);
        if (action === "apply") {
          expect(nativePlayerMock.nativePlayerShowNotice).toHaveBeenCalledWith(
            "player.auto_subtitles_enabled",
          );
        }
      } finally {
        delete mockSettings.subtitlesOnMute;
        delete mockSettings.subtitlesOnMuteAllowRestart;
      }
    },
  );

  test("unmuting in PiP turns off automatic subtitles at the current position on return", async () => {
    mockSeed.burnedInSubtitleIndex = 3;
    mockSettings.subtitlesOnMute = true;
    mockSettings.subtitlesOnMuteAllowRestart = true;
    try {
      await mount();
      await open("item-1");
      mockSeed.subtitleIndex = 3;
      await act(async () =>
        mockNative.emit("onMuteStateChanged", { muted: true, positionSec: 5 }),
      );
      await settle();
      expect(mockNegotiation.params[1].req.subtitleIndex).toBe(3);
      await act(async () => {
        mockNative.emit("onLoad", { url: mockNative.loaded[0] });
        mockNative.emit("onTracksReady", {});
        mockNative.emit("onPictureInPictureChange", { isActive: true });
      });

      mockSeed.subtitleIndex = SUBTITLES_OFF;
      AppState.currentState = "background";
      emitAppState("background");
      await act(async () => {
        mockNative.emit("onMuteStateChanged", {
          muted: false,
          positionSec: 10,
        });
        mockNative.emit("onProgress", {
          position: 15,
          duration: 1800,
          progress: 0,
          cacheSeconds: 0,
        });
      });
      expect(mockNegotiation.params).toHaveLength(2);

      AppState.currentState = "active";
      await act(async () => emitAppState("active"));
      await settle();
      expect(mockNegotiation.params).toHaveLength(3);
      expect(mockNegotiation.params[2].req).toMatchObject({
        subtitleIndex: SUBTITLES_OFF,
        playbackPositionTicks: 150_000_000,
      });
    } finally {
      delete mockSettings.subtitlesOnMute;
      delete mockSettings.subtitlesOnMuteAllowRestart;
    }
  });

  test("a late subtitle lookup cannot start a stream negotiation in PiP", async () => {
    const progress = jest.spyOn(mockPlayback, "reportRemotePlaybackProgress");
    await mount();
    await open("item-1");
    nativePlayerMock.nativePlayerGetSubtitleTracks.mockImplementationOnce(
      async () => {
        AppState.currentState = "background";
        return [];
      },
    );
    await act(async () =>
      mockSocketHandlers.get("GeneralCommand")?.({
        Name: "SetSubtitleStreamIndex",
        Arguments: { Index: "3" },
      }),
    );
    expect(AppState.currentState).toBe("background");
    expect(mockNegotiation.count).toBe(1);
    await act(async () =>
      mockNative.emit("onPlaybackStateChange", { isPlaying: true }),
    );
    await settle();
    expect(progress.mock.calls.at(-1)?.[0].SubtitleStreamIndex).toBe(
      SUBTITLES_OFF,
    );
  });

  test("a group error does not open a notice while inactive", async () => {
    const view = await mount();
    await open("item-1");
    try {
      AppState.currentState = "inactive";
      mockSyncPlay.error = "Group missing";
      await view.rerender(
        <NativePlayerProvider>
          <Probe />
        </NativePlayerProvider>,
      );
      expect(nativePlayerMock.nativePlayerShowNotice).not.toHaveBeenCalled();
    } finally {
      mockSyncPlay.error = null;
    }
  });

  test("withholds SyncPlay updates while a download replaces an online stream", async () => {
    jest
      .spyOn(nativePlayerMock, "isNativePlayerSyncPlayAvailable")
      .mockReturnValue(true);
    const view = await mount();
    await open("item-1");
    const update = nativePlayerMock.updateNativePlayerSyncPlay;
    update.mockClear();
    const load = Promise.withResolvers<void>();
    const swap = jest
      .spyOn(nativePlayerMock, "loadNativePlayerStream")
      .mockReturnValueOnce(load.promise);
    const pending = await start(() =>
      player.presentFromRequest({ itemId: "item-2", offline: true }),
    );
    await settle();
    expect(swap).toHaveBeenCalledTimes(1);
    jest
      .spyOn(jest.requireMock("@/providers/SyncPlayProvider"), "useSyncPlay")
      .mockReturnValue({
        ...mockSyncPlay,
        enabled: true,
        group: { GroupId: "group", GroupName: "Friends" },
      });
    await view.rerender(
      <NativePlayerProvider>
        <Probe />
      </NativePlayerProvider>,
    );
    await act(async () => {
      load.resolve();
      await pending.done;
    });
    expect(update).not.toHaveBeenCalled();

    await act(async () => {
      await play("item-3");
    });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ groupId: "group" }),
    );
  });

  test("group transport and queue clear cannot control a download", async () => {
    jest
      .spyOn(nativePlayerMock, "isNativePlayerSyncPlayAvailable")
      .mockReturnValue(true);
    const register = jest.spyOn(mockSyncPlay, "registerPlayer");
    await mount();
    await openDownload();
    const [[adapter]] = register.mock.calls;
    expect(nativePlayerMock.updateNativePlayerSyncPlay).not.toHaveBeenCalled();
    await act(async () => {
      await adapter.pause();
      await adapter.resume();
      await adapter.seek(10);
      await adapter.scheduleCommand?.(
        { Command: "Stop", GroupId: "group", When: "", EmittedAt: "" },
        0,
      );
      await adapter.stop();
    });
    expect(nativePlayerMock.nativePlayerPause).not.toHaveBeenCalled();
    expect(nativePlayerMock.nativePlayerPlay).not.toHaveBeenCalled();
    expect(nativePlayerMock.nativePlayerSeekTo).not.toHaveBeenCalled();
    expect(
      nativePlayerMock.applyNativePlayerSyncPlayCommand,
    ).not.toHaveBeenCalled();
    expect(player.isActive).toBe(true);
  });

  test("an unmount during presentation releases the hold even if native answers later", async () => {
    const release = jest.fn();
    const retain = jest
      .spyOn(mockSocket, "retainInBackground")
      .mockReturnValue(release);
    const view = await mount();
    mockNative.holdPresentation = true;
    const pending = await start(() => play("item-1"));
    await view.unmount();
    expect(release).toHaveBeenCalledTimes(1);
    for (const finish of mockNative.pendingPresentations.splice(0)) finish();
    await pending.done;
    expect(retain).toHaveBeenCalledTimes(1);
    expect(isVideoSessionOpen()).toBe(false);
  });

  test("a download ignores transport and Stop even on a shared socket", async () => {
    await mount();
    await openDownload();
    await act(async () => {
      mockSocketHandlers.get("GeneralCommand")?.({
        Name: "Seek",
        Arguments: { SeekPositionTicks: "600000000" },
      });
      mockSocketHandlers.get("Playstate")?.({ Command: "Stop" });
    });
    expect(player.isActive).toBe(true);
    expect(nativePlayerMock.nativePlayerSeekTo).not.toHaveBeenCalled();
  });

  test("a remote Play cannot replace a download with a stream", async () => {
    await mount();
    await openDownload();
    await act(async () =>
      mockSocketHandlers.get("Play")?.({ ItemIds: ["item-2"] }),
    );
    await settle();
    expect(mockNegotiation.count).toBe(1);
    expect(mockNative.loaded).toEqual([]);
  });

  test("holds the socket only while streaming, outside SyncPlay too", async () => {
    let held = 0;
    const retain = jest
      .spyOn(mockSocket, "retainInBackground")
      .mockImplementation(() => {
        held += 1;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          held -= 1;
        };
      });
    try {
      await mount();
      expect(held).toBe(0);

      await open("item-1");
      expect(held).toBe(1);

      await openDownload();
      expect(held).toBe(0);
      await act(async () => {
        await play("item-2");
      });
      expect(held).toBe(1);

      await startClosing();
      finishClosing();
      await settle();
      expect(held).toBe(0);
    } finally {
      retain.mockRestore();
    }
  });
});

// iOS loads the stream before it opens the screen: onLoad, and a pause from a
// remote, can both come before the start report.
describe("a pause made while the player opens", () => {
  test.each([
    { name: "a pause", presses: [false], paused: true },
    { name: "a pause, then a resume", presses: [false, true], paused: false },
    { name: "no press", presses: [], paused: false },
  ])("the start report follows $name", async ({ presses, paused }) => {
    await mount();
    mockNative.holdPresentation = true;
    const request = await start(() => play("item-1"));
    await act(async () => {
      mockNative.emit("onLoad", {
        url: mockNative.presented[0],
        isPlaying: true,
      });
      for (const isPlaying of presses)
        mockNative.emit("onPlaybackStateChange", { isPlaying });
    });
    expect(startReports()).toEqual([]);
    await act(async () => {
      for (const finish of mockNative.pendingPresentations.splice(0)) finish();
      await request.done;
    });
    await settle();

    expect(startReports().map((report) => report.IsPaused)).toEqual([paused]);
  });

  // The engine plays the stream it loads, whatever was pressed before: the
  // film does play, and the start report is right to say so.
  test("a pause the load undoes is not reported", async () => {
    await mount();
    await act(async () => {
      await play("item-1");
    });
    await settle();
    await act(async () => {
      mockNative.emit("onPlaybackStateChange", { isPlaying: false });
      mockNative.emit("onLoad", {
        url: mockNative.presented[0],
        isPlaying: true,
      });
    });
    await settle();

    expect(startReports().map((report) => report.IsPaused)).toEqual([false]);
    expect(serverReports()).toEqual(["start play-session-1"]);
  });
});

describe("closing with playback reports in flight", () => {
  const stopPositions = () =>
    api.mock.history.post
      .filter((request) => REPORTS[request.url ?? ""] === "stop")
      .map((request) => JSON.parse(request.data).PositionTicks);

  // A previous player's final progress can still be in flight when the next one opens.
  const holdPreviousProgress = async () => {
    await open("item-2");
    const held: Array<() => void> = [];
    mockRemoteProgress.held = held;
    await startClosing();
    finishClosing();
    mockRemoteProgress.held = null;
    expect(held).toHaveLength(1);
    return held[0];
  };

  test.each(["unmount", "cancelled presentation"])(
    "queued reports cannot publish the abandoned player after %s",
    async (end) => {
      const view = await mount();
      const release = await holdPreviousProgress();
      const remote = jest.spyOn(mockPlayback, "reportRemotePlaybackProgress");
      try {
        mockNative.holdPresentation = true;
        const request = await start(() => play("item-1"));
        await act(async () => {
          mockNative.emit("onLoad", { url: mockNative.presented[1] });
          mockNative.emit("onPlaybackStateChange", { isPlaying: true });
          if (end === "cancelled presentation")
            mockNative.presentationCancellation = "PRESENT_HOST_LOST";
          for (const finish of mockNative.pendingPresentations.splice(0))
            finish();
          await request.done;
        });
        if (end === "unmount") await view.unmount();
        expect(isVideoSessionOpen()).toBe(false);
      } finally {
        release();
        await settle();
      }
      expect(serverReports()).toEqual([
        "start play-session-1",
        "stop play-session-1",
      ]);
      expect(remote).not.toHaveBeenCalled();
    },
  );

  test.each([false, true])(
    "closing cancels Start and sends Stop only when online (connected: %s)",
    async (connected) => {
      const network = networkStatusModule.useNetworkStatus();
      jest
        .spyOn(networkStatusModule, "useNetworkStatus")
        .mockReturnValue(network);
      const view = await mount();
      const release = await holdPreviousProgress();
      const local = jest.spyOn(mockPlayback, "saveLocalPlaybackProgress");
      const remote = jest.spyOn(mockPlayback, "reportRemotePlaybackProgress");
      const setConnected = async (value: boolean) => {
        network.isConnected = value;
        await view.rerender(
          <NativePlayerProvider>
            <Probe />
          </NativePlayerProvider>,
        );
      };
      try {
        await open("item-1");
        expect(serverReports()).toEqual(["start play-session-1"]);
        if (!connected) await setConnected(false);
        await startClosing();
        finishClosing();
        if (!connected) await setConnected(true);
      } finally {
        release();
        await settle();
      }
      expect(serverReports()).toEqual([
        "start play-session-1",
        "stop play-session-1",
        ...(connected ? ["stop play-session-2"] : []),
      ]);
      if (connected) expect(stopPositions()[1]).toBe(600_000_000);
      expect(remote).not.toHaveBeenCalled();
      expect(local).toHaveBeenCalledWith(
        expect.objectContaining({
          ItemId: "item-1",
          PositionTicks: 600_000_000,
        }),
      );
    },
  );

  test("a failed Stop after cancelling Start saves progress before the next Start", async () => {
    const remote = jest.spyOn(mockPlayback, "reportRemotePlaybackProgress");
    await mount();
    const release = await holdPreviousProgress();
    api.mock.resetHandlers();
    api.mock.onPost(/\/Sessions\/Playing\/Stopped$/).replyOnce(200, {});
    api.mock.onPost(/\/Sessions\/Playing\/Stopped$/).replyOnce(500, {});
    api.mock.onAny().reply(200, {});
    const held: Array<() => void> = [];
    mockRemoteProgress.held = held;
    try {
      await open("item-1");
      await startClosing();
      finishClosing();
      await open("item-3");
      release();
      await settle();
      expect(remote.mock.calls.at(-1)?.[0]).toMatchObject({
        ItemId: "item-1",
        PlaySessionId: "play-session-2",
        PositionTicks: 600_000_000,
      });
      expect(serverReports()).toEqual([
        "start play-session-1",
        "stop play-session-1",
        "stop play-session-2",
      ]);
    } finally {
      mockRemoteProgress.held = null;
      for (const finish of held) finish();
      await settle();
    }
    expect(serverReports().at(-1)).toBe("start play-session-3");
  });

  test("a close behind in-flight progress cancels Start but reports the new position", async () => {
    await mount();
    const heldReports: Array<() => void> = [];
    mockRemoteProgress.held = heldReports;
    mockNative.holdPresentation = true;
    const request = await start(() => play("item-1"));
    await settle();
    await act(async () =>
      mockNative.emit("onLoad", { url: mockNative.presented[0] }),
    );
    await act(async () =>
      mockNative.emit("onPlaybackStateChange", { isPlaying: true }),
    );
    await act(async () => {
      for (const present of mockNative.pendingPresentations.splice(0))
        present();
      await request.done;
    });
    await startClosing();
    finishClosing();
    expect(heldReports).toHaveLength(1);
    expect(serverReports()).toEqual([]);
    mockRemoteProgress.held = null;
    heldReports[0]();
    await settle();

    expect(serverReports()).toEqual(["stop play-session-1"]);
    expect(stopPositions()).toEqual([600_000_000]);
  });

  test("closing after Start went out still sends Stop once the server answers", async () => {
    await mount();
    let answer = () => {};
    api.mock.resetHandlers();
    api.mock.onPost(/\/Sessions\/Playing$/).replyOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve([200, {}]);
        }),
    );
    api.mock.onAny().reply(200, {});
    await open("item-1");
    await startClosing();
    finishClosing();
    const beforeAnswer = serverReports();
    answer();
    await settle();

    expect(beforeAnswer).toEqual(["start play-session-1"]);
    expect(serverReports()).toEqual([
      "start play-session-1",
      "stop play-session-1",
    ]);
  });
});

// On iOS the player's screen closes while its video plays in the picture in
// picture window over the app: the page it covered is there to use, and the
// player plays on until the viewer goes back to it or closes its window.
describe("a player whose screen closed for picture in picture", () => {
  const { showNativePlayer } = nativePlayerMock;
  const screenIs = (isShown: boolean) =>
    act(async () => mockNative.emit("onPlayerScreenChange", { isShown }));
  const openInWindow = async () => {
    await open("item-1");
    await act(async () =>
      mockNative.emit("onPictureInPictureChange", { isActive: true }),
    );
    await screenIs(false);
  };

  beforeEach(() => {
    showNativePlayer.mockClear();
  });
  afterEach(() => {
    mockSettings.autoPlayNextEpisode = undefined;
    mockSettings.defaultVideoOrientation = undefined;
  });

  test("leaves the page free to turn, and turns back as it opened", async () => {
    mockSettings.defaultVideoOrientation = 5;
    const lock = jest.spyOn(mockOrientation, "lockOrientation");
    const unlock = jest.spyOn(mockOrientation, "unlockOrientation");
    await mount();
    await openInWindow();
    expect(unlock).toHaveBeenCalledTimes(1);

    lock.mockClear();
    await screenIs(true);
    expect(lock.mock.calls).toEqual([[5]]);
  });

  test("turns back the way its rotate button left it", async () => {
    mockSettings.defaultVideoOrientation = 5;
    const lock = jest.spyOn(mockOrientation, "lockOrientation");
    await mount();
    await open("item-1");
    await act(async () =>
      mockNative.emit("onOrientationChangeRequested", {
        orientation: "portrait",
      }),
    );
    await screenIs(false);

    lock.mockClear();
    await screenIs(true);
    expect(lock.mock.calls).toEqual([[1]]);
  });

  test("comes back for another film played from a page, once it is loaded", async () => {
    await mount();
    await openInWindow();
    const load = Promise.withResolvers<void>();
    const swap = jest
      .spyOn(nativePlayerMock, "loadNativePlayerStream")
      .mockReturnValueOnce(load.promise);
    const pending = await start(() => play("item-3"));
    await settle();
    expect(swap.mock.calls[0][0].stream.url).toContain("/Videos/item-3/");
    expect(showNativePlayer).not.toHaveBeenCalled();

    await act(async () => {
      load.resolve();
      await expect(pending.done).resolves.toBe(true);
    });

    expect(mockNative.presented).toHaveLength(1);
    expect(showNativePlayer).toHaveBeenCalledTimes(1);
  });

  test("comes back for the last of two plays only", async () => {
    await mount();
    await openInWindow();
    holdNegotiations();
    const first = await start(() => play("item-3"));
    const second = await start(() => play("item-4"));
    await releaseNegotiations();
    await act(async () => {
      await Promise.all([first.done, second.done]);
    });

    expect(mockNative.loaded).toEqual([
      expect.stringContaining("/Videos/item-4/"),
    ]);
    expect(showNativePlayer).toHaveBeenCalledTimes(1);
  });

  test("stays in its window for the next episode", async () => {
    mockSettings.autoPlayNextEpisode = true;
    await mount();
    await openInWindow();
    await act(async () =>
      mockNative.emit("onNextEpisodeRequested", {
        reason: "countdown",
        positionSec: 1800,
      }),
    );
    await settle();

    expect(mockNative.loaded).toEqual([
      expect.stringContaining("/Videos/item-2/"),
    ]);
    expect(showNativePlayer).not.toHaveBeenCalled();
  });

  test("stays in its window for an item its SyncPlay group starts", async () => {
    await mount();
    await openInWindow();
    await act(async () => {
      await player.presentFromRequest(
        { itemId: "item-3", offline: false },
        { staysInWindow: true },
      );
    });

    expect(mockNative.loaded).toHaveLength(1);
    expect(showNativePlayer).not.toHaveBeenCalled();
  });

  describe("a film the viewer picks in its group", () => {
    const launch = (itemId: string) =>
      act(async () => {
        await player.presentFromRequest(
          { itemId, offline: false },
          { staysInWindow: true },
        );
      });

    // The server answers a play in a group before the group starts it: the
    // window came back with the film it was already playing.
    test("comes back once that film is loaded, not one already on its way", async () => {
      await mount();
      await openInWindow();
      holdNegotiations();
      const earlier = await start(() =>
        player.presentFromRequest(
          { itemId: "item-4", offline: false },
          { staysInWindow: true },
        ),
      );
      player.returnToPlayer("item-3", { whenLoaded: true });
      await releaseNegotiations();
      await act(async () => void (await earlier.done));
      expect(showNativePlayer).not.toHaveBeenCalled();
      await launch("item-3");
      expect(showNativePlayer).toHaveBeenCalledTimes(1);

      // Asked for once: another member starting it later leaves the window be.
      await screenIs(true);
      await screenIs(false);
      await launch("item-4");
      await launch("item-3");
      expect(showNativePlayer).toHaveBeenCalledTimes(1);
    });

    // Another member picked right after: the player took the whole screen
    // much later, when the queue came to the film given up on.
    test("is given up once the group starts another one", async () => {
      await mount();
      await openInWindow();
      player.returnToPlayer("item-3", { whenLoaded: true });
      await launch("item-4");
      await launch("item-3");
      expect(mockNative.loaded).toHaveLength(2);
      expect(showNativePlayer).not.toHaveBeenCalled();
    });

    test("is given up with the group", async () => {
      const inGroup = async (enabled: boolean) => {
        mockSyncPlay.enabled = enabled;
        await view.rerender(
          <NativePlayerProvider>
            <Probe />
          </NativePlayerProvider>,
        );
      };
      const view = await mount();
      try {
        await openInWindow();
        await inGroup(true);
        player.returnToPlayer("item-3", { whenLoaded: true });
        await inGroup(false);
        await inGroup(true);
        await launch("item-3");
        expect(mockNative.loaded).toHaveLength(1);
        expect(showNativePlayer).not.toHaveBeenCalled();
      } finally {
        mockSyncPlay.enabled = false;
      }
    });
  });

  // Loading it again would start it over from the page's saved position.
  test("comes back for a Play on the film it plays, without loading it again", async () => {
    await mount();
    await openInWindow();

    expect(player.returnToPlayer("item-1")).toBe(true);
    expect(showNativePlayer).toHaveBeenCalledTimes(1);
    expect(mockNative.loaded).toEqual([]);
  });

  test("leaves a Play on another film to that film", async () => {
    await mount();
    await openInWindow();

    expect(player.returnToPlayer("item-3")).toBe(false);
    expect(showNativePlayer).not.toHaveBeenCalled();
  });

  test("has nothing to come back from once its screen is there, or it closed", async () => {
    await mount();
    expect(player.returnToPlayer("item-1")).toBe(false);
    await openInWindow();
    await screenIs(true);
    expect(player.returnToPlayer("item-1")).toBe(false);

    await screenIs(false);
    await startClosing();
    finishClosing();
    expect(player.returnToPlayer("item-1")).toBe(false);
    await open("item-1");
    expect(player.returnToPlayer("item-1")).toBe(false);
    expect(showNativePlayer).not.toHaveBeenCalled();
  });

  test("closes for a playback that starts elsewhere", async () => {
    await mount();
    await openInWindow();
    await act(() => player.closePictureInPicture());
    await settle();

    expect(mockNative.session).toBeNull();
    expect(player.isActive).toBe(false);
    expect(serverReports()).toEqual([
      "start play-session-1",
      "stop play-session-1",
    ]);
  });

  test("a background PiP dismissal preserves the suspended member's return", async () => {
    await mount();
    await openInWindow();
    const state = AppState.currentState;
    mockSyncPlay.enabled = true;
    mockSyncPlay.watching = true;
    try {
      AppState.currentState = "background";
      await act(async () => emitAppState("background"));
      expect(mockSyncPlay.suspendGroup).not.toHaveBeenCalled();
      await act(async () => {
        mockNative.emit("onPictureInPictureChange", { isActive: false });
        mockNative.emit("onSyncPlayAction", { action: "suspend" });
        mockNative.emit("onDismiss", {
          positionSec: 60,
          durationSec: 1800,
          reason: "programmatic",
        });
      });
      await settle();
      expect(mockSyncPlay.suspendGroup).toHaveBeenCalledTimes(1);
      expect(mockSyncPlay.stopWatching).not.toHaveBeenCalled();
      expect(player.isActive).toBe(false);
    } finally {
      AppState.currentState = state;
      mockSyncPlay.watching = false;
      mockSyncPlay.enabled = false;
    }
  });

  // Left as watching, this device would hold the others at their next seek.
  test("tells its SyncPlay group it stopped watching when it closes that way", async () => {
    await mount();
    await openInWindow();
    mockSyncPlay.enabled = true;
    mockSyncPlay.stopWatching.mockClear();
    try {
      await act(() => player.closePictureInPicture());
      await settle();
    } finally {
      mockSyncPlay.enabled = false;
    }

    expect(mockSyncPlay.stopWatching).toHaveBeenCalledTimes(1);
  });

  test("keeps a player on screen open when something asks for its window", async () => {
    await mount();
    await open("item-1");
    await act(() => player.closePictureInPicture());

    expect(player.isActive).toBe(true);
  });
});

// The config build no longer blocks on sidecar downloads: undelivered
// externals fetch in the background and side-load into the running session.
// A delivery that lands selects itself; one that misses for good turns the
// selection off — and a re-pick while a fetch is running neither snaps off
// nor reloads the stream.
describe("background sidecar delivery", () => {
  const SIDECAR_URL = "https://jf.example/Subtitles/5/Stream.srt";
  const SIDECAR_FILE = `${CACHE}/subtitles/sub.srt`;
  const realDownload = File.downloadFileAsync.bind(File);

  const cachedSidecarUri = (index: number, url: string, itemId = "item-1") =>
    `${CACHE}/subtitles/${localSubtitleFileName(
      { Id: itemId } as BaseItemDto,
      `source-${itemId}`,
      {
        Type: "Subtitle",
        Index: index,
        DeliveryMethod: "External",
      } as MediaStream,
      url,
      api.basePath,
    )}`;

  /** Holds the next File.downloadFileAsync call until succeed() or fail() runs. */
  const holdNextDownload = () => {
    let release: (ok: boolean) => void = () => undefined;
    const gate = new Promise<boolean>((resolve) => {
      release = resolve;
    });
    const spy = jest
      .spyOn(File, "downloadFileAsync")
      .mockImplementationOnce((async (
        url: string,
        destination: Parameters<typeof realDownload>[1],
      ) => {
        const ok = await gate;
        if (!ok) throw new Error("download failed");
        return realDownload(url, destination);
      }) as typeof File.downloadFileAsync);
    return {
      spy,
      succeed: () => release(true),
      fail: () => release(false),
    };
  };

  const emitTracksReady = async () => {
    await act(async () => {
      mockNative.emit("onTracksReady", {});
    });
    await settle();
  };

  test("waits for onTracksReady before attaching a sidecar that lands early", async () => {
    // Reproduces the fast-server race where fetchExternalSubtitle finishes
    // before the native engine has loaded the stream and enumerated tracks.
    mockSeed.subtitleIndex = 5;
    mockDeliveryPlan.remoteUrls = { 5: SIDECAR_URL };

    await mount();
    await open("item-1");

    const expectedFile = cachedSidecarUri(5, SIDECAR_URL);
    expect(fakeFiles.remaining()).toContain(expectedFile);
    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).not.toHaveBeenCalled();

    await emitTracksReady();

    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).toHaveBeenCalledTimes(1);
    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).toHaveBeenCalledWith(expectedFile);
  });

  test("attaches a sidecar once when it lands after onTracksReady and ignores a later onTracksReady", async () => {
    mockSeed.subtitleIndex = 5;
    mockDeliveryPlan.remoteUrls = { 5: SIDECAR_URL };
    const download = holdNextDownload();

    await mount();
    try {
      await open("item-1");
      await emitTracksReady();
      expect(
        nativePlayerMock.nativePlayerAddExternalSubtitle,
      ).not.toHaveBeenCalled();
    } finally {
      download.succeed();
    }
    await settle();

    const expectedFile = cachedSidecarUri(5, SIDECAR_URL);
    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).toHaveBeenCalledTimes(1);
    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).toHaveBeenCalledWith(expectedFile);

    // Once side-loaded, the native engine reports the track in its list so a
    // subsequent onTracksReady selects it instead of adding it again.
    nativePlayerMock.nativePlayerGetSubtitleTracks.mockResolvedValue([
      { id: 1, external: true, externalFilename: expectedFile },
    ]);
    await emitTracksReady();

    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).toHaveBeenCalledTimes(1);
  });

  test("does nothing when the subtitle a transcoded download burned in is picked", async () => {
    // The download reads as a transcode, so the pick asked for a new stream
    // and reopened the same file at the current position.
    mockSeed.subtitleIndex = 3;
    mockSeed.burnedInDownload = true;

    await mount();
    await open("item-1");
    expect(mockNegotiation.count).toBe(1);

    await act(async () => {
      mockNative.emit("onTrackSelectionRequested", {
        kind: "subtitle",
        jellyfinIndex: 3,
        positionSec: 42,
      });
    });
    await settle();

    expect(mockNegotiation.count).toBe(1);
    expect(mockNative.presented).toHaveLength(1);
  });

  test("keeps a download playing when muting picks a subtitle it does not hold", async () => {
    // Downloaded with no subtitle, the file left its image one on the server:
    // the automatic pick asked for a new stream and reopened the same file.
    mockSeed.burnedInSubtitleIndex = 3;
    mockSettings.subtitlesOnMute = true;
    mockSettings.subtitlesOnMuteAllowRestart = true;
    try {
      await mount();
      await act(async () => {
        await player.presentFromRequest({ itemId: "item-1", offline: true });
      });
      await settle();
      await act(async () =>
        mockNative.emit("onLoad", { url: mockNative.presented[0] }),
      );
      await act(async () =>
        mockNative.emit("onMuteStateChanged", { muted: true, positionSec: 5 }),
      );
      await settle();

      expect(mockNegotiation.count).toBe(1);
      expect(mockNative.loaded).toEqual([]);
      expect(nativePlayerMock.nativePlayerShowNotice).not.toHaveBeenCalled();
    } finally {
      delete mockSettings.subtitlesOnMute;
      delete mockSettings.subtitlesOnMuteAllowRestart;
    }
  });

  test("keeps a transcoded download playing when its only audio row is picked", async () => {
    // Read as a transcode, the pick asked for a new stream and reopened the
    // same file.
    mockSeed.subtitleIndex = 3;
    mockSeed.burnedInDownload = true;

    await mount();
    await open("item-1");
    await act(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "audio",
        jellyfinIndex: 1,
        positionSec: 42,
      }),
    );
    await settle();

    expect(mockNegotiation.count).toBe(1);
  });

  test("does not attach a sidecar that landed early when the user switched subtitles off before onTracksReady", async () => {
    mockSeed.subtitleIndex = 5;
    mockDeliveryPlan.remoteUrls = { 5: SIDECAR_URL };

    await mount();
    await open("item-1");

    const expectedFile = cachedSidecarUri(5, SIDECAR_URL);
    expect(fakeFiles.remaining()).toContain(expectedFile);
    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).not.toHaveBeenCalled();

    await act(async () => {
      mockNative.emit("onTrackSelectionRequested", {
        kind: "subtitle",
        jellyfinIndex: -1,
        positionSec: 0,
      });
    });
    await settle();
    await emitTracksReady();

    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).not.toHaveBeenCalled();
  });

  test("side-loads a sidecar whose fetch lands after the player is up", async () => {
    mockSeed.subtitleIndex = 5;
    mockDeliveryPlan.remoteUrls = { 5: SIDECAR_URL };
    const download = holdNextDownload();

    await mount();
    try {
      // Playback starts without waiting for the sidecar: the player is up
      // while the fetch is still pending.
      await start(() => play("item-1"));
      expect(mockNative.presented).toHaveLength(1);

      await act(async () => {
        mockNative.emit("onLoad", {
          url: mockNative.presented[mockNative.presented.length - 1],
        });
      });
      await emitTracksReady();
      expect(download.spy).toHaveBeenCalledTimes(1);
      expect(
        nativePlayerMock.nativePlayerAddExternalSubtitle,
      ).not.toHaveBeenCalled();
    } finally {
      // Release even when an assertion above failed, so a fetch that did
      // start does not outlive the test.
      download.succeed();
    }
    await settle();

    const expectedFile = cachedSidecarUri(5, SIDECAR_URL);
    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).toHaveBeenCalledWith(expectedFile);
    expect(fakeFiles.remaining()).toContain(expectedFile);
    expect(
      nativePlayerMock.nativePlayerDisableSubtitles,
    ).not.toHaveBeenCalled();
  });

  test("turns the selection off when the background fetch fails", async () => {
    mockSeed.subtitleIndex = 5;
    mockDeliveryPlan.remoteUrls = { 5: SIDECAR_URL };
    const download = jest
      .spyOn(File, "downloadFileAsync")
      .mockRejectedValue(new Error("download failed"));

    await mount();
    await open("item-1");

    expect(download).toHaveBeenCalledTimes(2);
    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).not.toHaveBeenCalled();
    expect(nativePlayerMock.nativePlayerDisableSubtitles).toHaveBeenCalled();
    expect(nativePlayerMock.updateNativePlayerTrackMenus).toHaveBeenCalledWith({
      subtitleIndex: -1,
    });
  });

  test("retries the session's subtitle once and side-loads it when the retry succeeds", async () => {
    mockSeed.subtitleIndex = 5;
    mockDeliveryPlan.remoteUrls = { 5: SIDECAR_URL };
    const download = jest
      .spyOn(File, "downloadFileAsync")
      .mockRejectedValueOnce(new Error("extraction timed out"));

    await mount();
    await open("item-1");
    await emitTracksReady();

    expect(download).toHaveBeenCalledTimes(2);
    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).toHaveBeenCalledWith(cachedSidecarUri(5, SIDECAR_URL));
    expect(
      nativePlayerMock.nativePlayerDisableSubtitles,
    ).not.toHaveBeenCalled();
    expect(
      nativePlayerMock.updateNativePlayerTrackMenus,
    ).not.toHaveBeenCalled();
  });

  test("does not retry the session's subtitle when the session closes between attempts", async () => {
    mockSeed.subtitleIndex = 5;
    mockDeliveryPlan.remoteUrls = { 5: SIDECAR_URL };
    const download = holdNextDownload();

    await mount();
    try {
      await open("item-1");
      expect(download.spy).toHaveBeenCalledTimes(1);
      await startClosing();
    } finally {
      download.fail();
    }
    await settle();

    expect(download.spy).toHaveBeenCalledTimes(1);
    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).not.toHaveBeenCalled();
    expect(
      nativePlayerMock.nativePlayerDisableSubtitles,
    ).not.toHaveBeenCalled();
  });

  test("does not automatically retry a failed user re-pick", async () => {
    mockSeed.subtitleIndex = 6;
    mockSeed.extraSubtitleIndices = [5];
    mockDeliveryPlan.remoteUrls = { 5: SIDECAR_URL };
    const download = jest
      .spyOn(File, "downloadFileAsync")
      .mockRejectedValue(new Error("download failed"));

    await mount();
    await open("item-1");
    await act(async () => {
      mockNative.emit("onTrackSelectionRequested", {
        kind: "subtitle",
        jellyfinIndex: 5,
        positionSec: 0,
      });
    });
    await settle();

    expect(download).toHaveBeenCalledTimes(1);
    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).not.toHaveBeenCalled();
    expect(nativePlayerMock.nativePlayerDisableSubtitles).toHaveBeenCalled();
    expect(
      nativePlayerMock.updateNativePlayerTrackMenus,
    ).toHaveBeenLastCalledWith({
      subtitleIndex: -1,
    });
  });

  test("keeps a re-pick of a fetching sidecar and delivers it when it lands", async () => {
    mockSeed.subtitleIndex = 5;
    mockDeliveryPlan.remoteUrls = { 5: SIDECAR_URL };
    const download = holdNextDownload();

    await mount();
    try {
      await open("item-1");
      await emitTracksReady();
      // The fetch is still running; the user picks the sidecar's row.
      await act(async () => {
        mockNative.emit("onTrackSelectionRequested", {
          kind: "subtitle",
          jellyfinIndex: 5,
          positionSec: 0,
        });
      });
      await settle();

      // The pick must not snap back to "None" while the fetch runs.
      expect(
        nativePlayerMock.nativePlayerDisableSubtitles,
      ).not.toHaveBeenCalled();
    } finally {
      download.succeed();
    }
    await settle();

    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).toHaveBeenCalledWith(cachedSidecarUri(5, SIDECAR_URL));
  });

  test("does not start a second fetch when the re-pick races the background one", async () => {
    mockSeed.subtitleIndex = 5;
    mockDeliveryPlan.remoteUrls = { 5: SIDECAR_URL };
    const download = holdNextDownload();
    download.spy.mockRejectedValueOnce(new Error("download failed"));

    await mount();
    try {
      await open("item-1");
      await act(async () => {
        mockNative.emit("onTrackSelectionRequested", {
          kind: "subtitle",
          jellyfinIndex: 5,
          positionSec: 0,
        });
      });
      await settle();

      expect(download.spy).toHaveBeenCalledTimes(1);
    } finally {
      // Both the initial attempt and its retry fail: the pick turns off.
      download.fail();
    }
    await settle();
    expect(download.spy).toHaveBeenCalledTimes(2);
    expect(nativePlayerMock.nativePlayerDisableSubtitles).toHaveBeenCalled();
  });

  test("queues a re-pick behind the download already running", async () => {
    // Concurrent subtitle requests make Jellyfin's first-time extraction race
    // with itself and can serve a corrupted file, so a re-pick waits for the
    // background download in progress instead of starting a second one.
    mockSeed.subtitleIndex = 8;
    mockSeed.extraSubtitleIndices = [2];
    mockDeliveryPlan.remoteUrls = {
      2: "https://jf.example/Subtitles/2/Stream.srt",
      8: "https://jf.example/Subtitles/8/Stream.srt",
    };
    const download = holdNextDownload();

    await mount();
    try {
      await open("item-1");
      await act(async () => {
        mockNative.emit("onTrackSelectionRequested", {
          kind: "subtitle",
          jellyfinIndex: 2,
          positionSec: 0,
        });
      });
      await settle();

      // Only the background download of 8 has started; 2 waits its turn.
      expect(download.spy).toHaveBeenCalledTimes(1);
    } finally {
      download.fail();
    }
    await settle();

    expect(download.spy.mock.calls.map((call) => call[0])).toEqual([
      "https://jf.example/Subtitles/8/Stream.srt",
      "https://jf.example/Subtitles/2/Stream.srt",
    ]);
  });

  test("drops a queued fetch once its session is gone", async () => {
    mockSeed.subtitleIndex = 8;
    mockSeed.extraSubtitleIndices = [2];
    mockDeliveryPlan.remoteUrls = {
      2: "https://jf.example/Subtitles/2/Stream.srt",
      8: "https://jf.example/Subtitles/8/Stream.srt",
    };
    const download = holdNextDownload();

    await mount();
    try {
      await open("item-1");
      await act(async () => {
        mockNative.emit("onTrackSelectionRequested", {
          kind: "subtitle",
          jellyfinIndex: 2,
          positionSec: 0,
        });
      });
      await settle();
      // The player closes while 2 waits behind 8's download.
      await startClosing();
    } finally {
      download.fail();
    }
    await settle();

    // 2 never starts: the session it was picked for is gone.
    expect(download.spy).toHaveBeenCalledTimes(1);
  });

  test("attaches a sidecar that landed while another subtitle was selected", async () => {
    // The background fetch of 5 landed while 6 was on screen: the file is in
    // the cache but was never side-loaded. Picking 5 must attach it, not
    // reload the stream for a file that is already on disk.
    mockSeed.subtitleIndex = 6;
    mockSeed.extraSubtitleIndices = [5];
    mockSeed.subtitleDeliveryUrls = { 5: SIDECAR_FILE };

    await mount();
    await open("item-1");
    await act(async () => {
      mockNative.emit("onTrackSelectionRequested", {
        kind: "subtitle",
        jellyfinIndex: 5,
        positionSec: 0,
      });
    });
    await settle();

    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).toHaveBeenCalledWith(SIDECAR_FILE);
    expect(fakeFiles.downloads()).toEqual([]);
    // No renegotiation: the stream was not reloaded.
    expect(mockNative.loaded).toHaveLength(0);
  });

  test("does not attach a cached sidecar when the user switched subtitles off during its lookup", async () => {
    mockSeed.subtitleIndex = 6;
    mockSeed.extraSubtitleIndices = [5];
    mockSeed.subtitleDeliveryUrls = { 5: SIDECAR_FILE };
    let releaseLookup: () => void = () => undefined;
    const lookup = new Promise<[]>((resolve) => {
      releaseLookup = () => resolve([]);
    });

    await mount();
    await open("item-1");
    nativePlayerMock.nativePlayerGetSubtitleTracks.mockImplementationOnce(
      () => lookup,
    );
    await act(async () => {
      mockNative.emit("onTrackSelectionRequested", {
        kind: "subtitle",
        jellyfinIndex: 5,
        positionSec: 0,
      });
    });
    await act(async () => {
      mockNative.emit("onTrackSelectionRequested", {
        kind: "subtitle",
        jellyfinIndex: -1,
        positionSec: 0,
      });
    });
    await settle();
    await act(async () => {
      releaseLookup();
    });
    await settle();

    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).not.toHaveBeenCalledWith(SIDECAR_FILE);
  });

  test("fetches only the selected subtitle after start and downloads another when picked", async () => {
    const url2 = "https://jf.example/Subtitles/2/Stream.srt";
    const url5 = "https://jf.example/Subtitles/5/Stream.srt";
    const url8 = "https://jf.example/Subtitles/8/Stream.srt";
    mockSeed.subtitleIndex = 5;
    mockSeed.extraSubtitleIndices = [2, 8];
    mockDeliveryPlan.remoteUrls = { 2: url2, 5: url5, 8: url8 };

    await mount();
    await open("item-1");
    await emitTracksReady();

    expect(fakeFiles.downloads().map((d) => d.url)).toEqual([url5]);
    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).toHaveBeenCalledWith(cachedSidecarUri(5, url5));

    await act(async () => {
      mockNative.emit("onTrackSelectionRequested", {
        kind: "subtitle",
        jellyfinIndex: 8,
        positionSec: 0,
      });
    });
    await settle();

    expect(fakeFiles.downloads().map((d) => d.url)).toEqual([url5, url8]);
    expect(
      nativePlayerMock.nativePlayerAddExternalSubtitle,
    ).toHaveBeenCalledWith(cachedSidecarUri(8, url8));
  });

  test("skips background downloads when the selected subtitle is not in the plan", async () => {
    mockSeed.subtitleIndex = 6;
    mockSeed.extraSubtitleIndices = [2, 8];
    mockDeliveryPlan.remoteUrls = {
      2: "https://jf.example/Subtitles/2/Stream.srt",
      8: "https://jf.example/Subtitles/8/Stream.srt",
    };

    await mount();
    await open("item-1");

    expect(fakeFiles.downloads()).toEqual([]);
  });

  test("a re-pick with no remembered URL renegotiates instead", async () => {
    // The plan is empty (the URL was never remembered), so the pick falls
    // back to the renegotiation the re-pick used before background delivery.
    mockSeed.subtitleIndex = 5;
    await mount();
    await open("item-1");
    holdNegotiations();
    const swap = await start(async () =>
      mockNative.emit("onTrackSelectionRequested", {
        kind: "subtitle",
        jellyfinIndex: 5,
        positionSec: 0,
      }),
    );
    await releaseNegotiations();
    await act(async () => {
      await swap.done;
    });

    expect(fakeFiles.downloads()).toEqual([]);
    // The re-negotiation loaded the new stream into the player.
    expect(mockNative.loaded).toHaveLength(1);
  });
});

describe("Cast hand-off", () => {
  const handOff = (itemId: string | null = "item-1") =>
    act(async () => {
      mockNative.emit("onCastHandOffRequested", {
        positionSec: 60,
        itemId,
        wasPlaying: true,
      });
    });

  // Native refuses the remote screen over the local one, which iOS also tears down while it dismisses.
  test("waits for the local player to close before opening the remote player", async () => {
    mockCast.remoteTarget = castDoubleTarget("connected");
    mockNative.holdDismiss = true;

    await mount();
    await open("item-1");
    await handOff();
    await settle();

    expect(mockNative.pendingDismisses).toHaveLength(1);
    expect(mockPlayOnRemote).not.toHaveBeenCalled();

    await act(async () => {
      for (const release of mockNative.pendingDismisses.splice(0)) release();
    });
    await settle();

    expect(mockNative.session).toBeNull();
    expect(mockRemoteOpens).toEqual(["item-1"]);
  });

  // An Android build that knows no item id sends it as null, which read as
  // another item than the session's refused the hand-off there only.
  test("hands off when the player sends a null item id", async () => {
    mockCast.remoteTarget = castDoubleTarget("connected");

    await mount();
    await open("item-1");
    await handOff(null);
    await settle();

    expect(mockRemoteOpens).toEqual(["item-1"]);
  });

  // A play from another Jellyfin client landing during the dismissal: the
  // remote player would open over the new playback.
  test("leaves the remote player closed when a play starts while the player closes", async () => {
    mockCast.remoteTarget = castDoubleTarget("connected");
    mockNative.holdDismiss = true;

    await mount();
    await open("item-1");
    await handOff();
    await settle();
    expect(mockNative.pendingDismisses).toHaveLength(1);

    holdNegotiations();
    const next = await start(() => play("item-2"));
    await act(async () => {
      for (const release of mockNative.pendingDismisses.splice(0)) release();
    });
    await settle();
    expect(mockRemoteOpens).toEqual([]);

    await releaseNegotiations();
    await act(async () => {
      await next.done;
    });
    expect(mockRemoteOpens).toEqual([]);
    expect(mockNative.session).not.toBeNull();
  });

  // A play chosen elsewhere (a WebSocket Play the JS player takes) does not
  // go through this player's play request token.
  test("leaves the remote player closed when a play is chosen while the player closes", async () => {
    mockCast.remoteTarget = castDoubleTarget("connected");
    mockNative.holdDismiss = true;

    await mount();
    await open("item-1");
    await handOff();
    await settle();
    choosePlay();
    await act(async () => {
      for (const release of mockNative.pendingDismisses.splice(0)) release();
    });
    await settle();

    expect(mockRemoteOpens).toEqual([]);
  });

  // Read while the player is up: a hand-off that cannot go leaves it, says why and plays on, as develop's did.
  test("with no session for the TV, the player stays, says why and plays on", async () => {
    mockCast.remoteTarget = castDoubleTarget("connected");
    mockCastSession = null;

    await mount();
    await open("item-1");
    const notice = jest.spyOn(nativePlayerMock, "nativePlayerShowNotice");
    const resume = jest.spyOn(nativePlayerMock, "nativePlayerPlay");
    await handOff();
    await settle();

    expect(mockRemoteOpens).toEqual([]);
    expect(mockNative.session).not.toBeNull();
    expect(notice).toHaveBeenCalledWith("cast.output.failed");
    expect(resume).toHaveBeenCalled();
  });

  // A session the hand-off waits for, started when the test says.
  const waitForCastSession = () => {
    let start: (cast: { id: string } | null) => void = () => {};
    mockCastSessionWaits.push(
      new Promise((resolve) => {
        start = resolve;
      }),
    );
    return (cast: { id: string } | null = { id: "session-1" }) =>
      act(async () => start(cast));
  };

  // The wait for the TV's session runs with the player up, as develop's did: a player closed meanwhile is the user's.
  test("a player closed while the hand-off waits for the TV's session plays nothing on the TV", async () => {
    mockCast.remoteTarget = castDoubleTarget("connected");
    const sessionStarts = waitForCastSession();

    await mount();
    await open("item-1");
    await handOff();
    await startClosing();
    // The module let go of its player.
    mockNative.session = null;
    await sessionStarts();
    await settle();

    expect(mockPlayOnRemote).not.toHaveBeenCalled();
    expect(mockRemoteOpens).toEqual([]);
  });

  // Develop's later hand-off owned the player: the earlier one left it alone.
  test("a hand-off overtaken by a second press leaves the player to it, without playing it on", async () => {
    mockCast.remoteTarget = castDoubleTarget("connected");
    const firstStarts = waitForCastSession();
    const secondStarts = waitForCastSession();

    await mount();
    await open("item-1");
    const resume = jest.spyOn(nativePlayerMock, "nativePlayerPlay");
    await handOff();
    await handOff();
    await firstStarts();
    await settle();

    expect(resume).not.toHaveBeenCalled();
    expect(mockNative.session).not.toBeNull();

    await secondStarts();
    await settle();

    expect(resume).not.toHaveBeenCalled();
    expect(mockRemoteOpens).toEqual(["item-1"]);
  });

  test("opens the remote player without an unhandled rejection if dismissNativePlayer rejects", async () => {
    mockCast.remoteTarget = castDoubleTarget("connected");

    await mount();
    await open("item-1");
    // The player went away, and the call still rejected.
    jest
      .spyOn(nativePlayerMock, "dismissNativePlayer")
      .mockImplementationOnce(async () => {
        mockNative.session = null;
        throw new Error("dismiss failed");
      });

    await handOff();
    await settle();

    expect(mockRemoteOpens).toEqual(["item-1"]);
  });
});

// A Play from another Jellyfin client while the remote player is up (lot 5 review, M10): native presents one player at
// a time, and the remote screen made it refuse the play. The remote player is no player of this phone: it goes first,
// as for Play here, and the play opens here.
describe("a Play command from another client", () => {
  afterEach(() => {
    getDefaultStore().set(remotePlayAtom, null);
    getDefaultStore().set(remoteForeignAtom, null);
  });

  test("closes the remote player and plays here", async () => {
    await mount();
    const remoteScreen = { closing: false };
    mockNative.session = remoteScreen;
    getDefaultStore().set(remotePlayAtom, {
      play: { item: { Id: "item-1" }, positionTicks: 0 },
      loaded: true,
    });

    await act(async () => {
      mockSocketHandlers.get("Play")?.({ ItemIds: ["item-3"] });
    });
    await settle();

    expect(getDefaultStore().get(remotePlayAtom)).toBeNull();
    expect(mockNative.session).not.toBe(remoteScreen);
    expect(mockNative.session).not.toBeNull();
  });

  // The remote player takes its closing animation to go: what comes meanwhile found the play already on its way, and
  // the play then opened on what was stopped, or over what was chosen since (review of #2648).
  const playWhileTheRemoteCloses = async (meanwhile: () => void) => {
    await mount();
    mockNative.session = { closing: false };
    mockNative.holdDismiss = true;
    getDefaultStore().set(remotePlayAtom, {
      play: { item: { Id: "item-1" }, positionTicks: 0 },
      loaded: true,
    });
    await act(async () => socketMessage("Play", { ItemIds: ["item-3"] }));
    expect(mockNative.pendingDismisses).toHaveLength(1);
    await act(async () => meanwhile());
    await act(async () => {
      for (const finish of mockNative.pendingDismisses.splice(0)) finish();
    });
    await settle();
  };

  test("gives way to a Stop sent while the remote player closes", async () => {
    await playWhileTheRemoteCloses(() =>
      socketMessage("Playstate", { Command: "Stop" }),
    );

    expect(mockNative.presented).toEqual([]);
    expect(mockNative.session).toBeNull();
  });

  test("gives way to a play chosen while the remote player closes", async () => {
    await playWhileTheRemoteCloses(() => {
      choosePlay();
    });

    expect(mockNative.presented).toEqual([]);
    expect(mockNative.session).toBeNull();
  });
});

// Sign-out after inactivity is a TV setting. Only the JS player held the
// count while it played, so in the native player a film longer than the
// delay signed the viewer out mid-play.
describe("the inactivity sign-out", () => {
  const playState = (state: { isPlaying?: boolean; isPaused?: boolean }) =>
    act(async () => mockNative.emit("onPlaybackStateChange", state));

  test("is held while the video plays and counts again on a pause", async () => {
    await mount();
    await open("item-1");
    await playState({ isPlaying: true });
    await playState({ isPlaying: true });

    expect(mockInactivity.pauseInactivityTimer).toHaveBeenCalledTimes(1);
    expect(mockInactivity.resumeInactivityTimer).not.toHaveBeenCalled();

    await playState({ isPaused: true });
    expect(mockInactivity.resumeInactivityTimer).toHaveBeenCalledTimes(1);

    await playState({ isPlaying: true });
    expect(mockInactivity.pauseInactivityTimer).toHaveBeenCalledTimes(2);
  });

  test("stays held across a stream swapped in while the video plays", async () => {
    await mount();
    await open("item-1");
    await playState({ isPlaying: true });

    await act(async () => {
      await play("item-3");
    });
    await settle();
    // A swapped-in stream never pauses or resumes: its play state comes with
    // its load event.
    await act(async () =>
      mockNative.emit("onLoad", {
        url: mockNative.loaded[mockNative.loaded.length - 1],
        isPlaying: true,
      }),
    );
    await settle();

    expect(mockInactivity.pauseInactivityTimer).toHaveBeenCalledTimes(1);
    expect(mockInactivity.resumeInactivityTimer).not.toHaveBeenCalled();
  });

  test("counts again once the player closes", async () => {
    await mount();
    await open("item-1");
    await playState({ isPlaying: true });

    await startClosing();
    finishClosing();
    await settle();

    expect(mockInactivity.resumeInactivityTimer).toHaveBeenCalledTimes(1);
  });

  // A playback error stops the video and leaves its card up until a tap,
  // without a play state: iOS sends only the error, and ExoPlayer does not
  // pause. Held on, the TV never signed out while the card waited.
  test("counts again on a playback error, and is held again when the video plays on", async () => {
    await mount();
    await open("item-1");
    await playState({ isPlaying: true });

    await act(async () =>
      mockNative.emit("onError", { error: "Decoder failed" }),
    );
    expect(mockInactivity.resumeInactivityTimer).toHaveBeenCalledTimes(1);

    await playState({ isPlaying: true });
    expect(mockInactivity.pauseInactivityTimer).toHaveBeenCalledTimes(2);
  });

  // The final reports can wait for their timeout. Released after them, the
  // count started late, and a JS player that held it meanwhile had it
  // released under its own playback.
  test("counts again as soon as the player closes, before its reports are answered", async () => {
    await mount();
    await open("item-1");
    await playState({ isPlaying: true });
    const heldReports: Array<() => void> = [];
    mockRemoteProgress.held = heldReports;

    await startClosing();
    finishClosing();
    await settle();

    expect(heldReports.length).toBeGreaterThan(0);
    expect(mockInactivity.resumeInactivityTimer).toHaveBeenCalledTimes(1);

    mockRemoteProgress.held = null;
    await act(async () => {
      for (const release of heldReports.splice(0)) release();
    });
    await settle();
    expect(mockInactivity.resumeInactivityTimer).toHaveBeenCalledTimes(1);
  });

  test("is held by a stream that loads already playing", async () => {
    await mount();
    await act(async () => {
      await play("item-1");
    });
    await settle();
    await act(async () =>
      mockNative.emit("onLoad", {
        url: mockNative.presented[mockNative.presented.length - 1],
        isPlaying: true,
      }),
    );

    expect(mockInactivity.pauseInactivityTimer).toHaveBeenCalledTimes(1);
  });
});
