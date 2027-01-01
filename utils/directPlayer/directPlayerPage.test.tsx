// Spec for app/(auth)/player/direct-player.tsx. It lives here rather than next
// to the page because Expo Router turns every file under app/ into a route.

import type {
  BaseItemDto,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react-native";
import i18next from "i18next";
import { getDefaultStore } from "jotai";
import { useEffect } from "react";
import { Alert, AppState, Pressable, StyleSheet, View } from "react-native";
import DirectPlayerPage from "@/app/(auth)/player/direct-player";
import type { OptionGroup } from "@/components/PlatformDropdown";
import { useVideoContext as mockUseVideoContext } from "@/components/video-player/controls/contexts/VideoContext";
import DropdownView from "@/components/video-player/controls/dropdown/DropdownView";
import type { Track } from "@/components/video-player/controls/types";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import {
  PLAYER_AUDIO_INDEX_BASE,
  REMOTE_SEEK_SETTLE_MS,
} from "@/constants/Playback";
import type {
  MpvAudioTrack,
  MpvOnPlaybackStateChangePayload,
  MpvPlayerViewProps,
  MpvSubtitleTrack,
} from "@/modules";
import { apiAtom } from "@/providers/JellyfinProvider";
import { setJellyfinHeaders } from "@/test-utils/customHeaders";
import { CACHE, fakeFiles } from "@/test-utils/fileSystem";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import {
  holdSharedValueWrites,
  releaseSharedValueWrites,
} from "@/test-utils/reanimated";
import { VideoPlayer } from "@/utils/atoms/settings";
import { openPlayerPage } from "@/utils/directPlayer/playerPage";
import { markExpectedError } from "@/utils/errors";
import { localSubtitleIndex } from "@/utils/subtitles/subtitleIndex";

jest.mock(
  "@/providers/GlobalModalProvider",
  () => jest.requireActual("@/test-utils/appProviders").globalModalModule,
);
jest.mock(
  "@/hooks/useNetworkStatus",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);

/** 19m 18s, the resume position of the item in the bug report. */
const RESUME_TICKS = 1_158 * JELLYFIN_TICKS_PER_SECOND;
/** 5m, the resume position of the episode after it. */
const NEXT_RESUME_TICKS = 300 * JELLYFIN_TICKS_PER_SECOND;
const RUNTIME_TICKS = 3_400 * JELLYFIN_TICKS_PER_SECOND;

const mockParams = {
  itemId: "item-1",
  audioIndex: "",
  subtitleIndex: "",
  mediaSourceId: "source-1",
  bitrateValue: "",
  offline: "false",
  playbackPosition: String(RESUME_TICKS),
  subtitleDelay: "",
  subtitlePath: "",
  paused: "",
};
type MockRemoval = (options: {
  data: { action: { type: string; source?: string } };
  repeat: () => void;
}) => void;
// What the page last passed to usePreventRemove: whether it holds a removal,
// and what it does with one.
let mockPreventRemove: { held: boolean; onRemove?: MockRemoval } = {
  held: false,
};
const mockRepeat = jest.fn();
/** How many controls have mounted: a new one seeds the position again. */
let mockControlsMounts = 0;
const MockControlsView = ({ onPress }: { onPress?: () => void }) => {
  useEffect(() => {
    mockControlsMounts += 1;
  }, []);
  return <Pressable testID='controls' onPress={onPress} />;
};
/** Whether the page is the one on screen, or under another. */
let mockIsFocused = true;
type MockTransition = (event: { data: { closing: boolean } }) => void;
/** What the page listens to of the player's way on and off the screen. */
const mockTransitions = new Map<string, MockTransition>();
const mockPlayerNavigation = {
  addListener: (type: string, listener: MockTransition) => {
    mockTransitions.set(type, listener);
    return () => mockTransitions.delete(type);
  },
};
/** One object for every render, as the router's. */
const mockNavigation = {
  isFocused: () => mockIsFocused,
  getParent: () => mockPlayerNavigation,
};
const mockRouter = {
  setParams: jest.fn(),
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  canGoBack: () => true,
};
const mockReportProgress = jest.fn(
  async (_info: unknown, _signal: AbortSignal) => {},
);
const mockSaveLocalProgress = jest.fn();
/** The audio tracks mpv finds in the file once it is open. */
let mockAudioTracks: MpvAudioTrack[] = [];
const mockUpdateDownload = jest.fn();
const mockPlayer = {
  destroy: jest.fn(async () => {}),
  stopPictureInPicture: jest.fn(async () => {}),
  // A new list on each call, as the native bridge hands one.
  getAudioTracks: jest.fn(async () => [...mockAudioTracks]),
  setAudioTrack: jest.fn(async () => {}),
  seekTo: jest.fn(),
  play: jest.fn(),
  pause: jest.fn(async () => {}),
  setSpeed: jest.fn(async () => {}),
  // The embedded subtitles of the file, as MPV lists them.
  getSubtitleTracks: jest.fn(
    async (): Promise<MpvSubtitleTrack[]> => [
      {
        id: 1,
        lang: "eng",
        title: "English",
        codec: "subrip",
        external: false,
      },
      { id: 2, lang: "fre", title: "French", codec: "subrip", external: false },
    ],
  ),
  setSubtitleTrack: jest.fn(async (_id: number) => {}),
  disableSubtitles: jest.fn(async () => {}),
  getCurrentSubtitleTrack: jest.fn(async () => 0),
  setSubtitleDelay: jest.fn(async (_seconds: number) => {}),
  addSubtitleFile: jest.fn(async (_path: string, _select: boolean) => {}),
};
let mockPlayerProps: MpvPlayerViewProps | null = null;
/** How many MPV views have mounted: each one loads its source from scratch. */
let mockPlayerMounts = 0;
/** What the page handed the controls: the shared position and its handlers. */
type ControlsProps = {
  isBuffering: boolean;
  staysPaused?: boolean;
  isAskingRef?: { current: boolean | null };
  hasEnded?: boolean;
  menuPressRef?: React.RefObject<(() => void) | null>;
  isPlaying?: boolean;
  showControls: boolean;
  setShowControls: (shown: boolean) => void;
  progress: { get: () => number; set: (ms: number) => void };
  isSeeking: { set: (seeking: boolean) => void };
  seek: (ms: number) => void;
  togglePlay: () => void;
  setPlayback?: (playing: boolean) => void;
  onPlayButtonPress?: () => void;
  onBitrateChange?: (bitrate: number | undefined) => void;
  onAudioIndexChange?: (index: number) => void;
  onRefreshSubtitleTracks?: () => Promise<unknown>;
  onSubtitleIndexChange?: (index: number) => void;
  goToNextItem?: () => void;
  goToPreviousItem?: () => void;
  onGoToItem?: (itemId: string) => void;
  mediaSource?: { MediaStreams?: MediaStream[] | null } | null;
  audioIndex?: number;
  subtitleDelay?: number;
  onSubtitleDelayChange?: (seconds: number) => void;
  subtitleIndex?: number;
  addSubtitleFile?: (path: string) => Promise<void>;
  autoQuality?: string;
};
let mockControlsProps: ControlsProps | null = null;
const mockControlsPress = jest.fn();
const mockVibrate = jest.fn();
let mockSubtitleTracks: Track[] | null = null;
/** The sections of the phone's playback menu, as last rendered. */
let mockPhoneMenuGroups: OptionGroup[] = [];
/** What the page does when the seeking flag changes, to run by hand: the
 * reaction itself lives on the UI thread, which a spec does not have. */
let mockSeekReaction:
  | ((seeking: boolean, wasSeeking: boolean | null) => void)
  | null = null;
/** Set to have the server answer with a transcode instead of a direct stream. */
let mockTranscodingUrl: string | undefined;
/** The streams the server lists for the source. */
let mockMediaStreams: MediaStream[] = [];
/** What the page last handed the automatic subtitle. */
let mockAutoSubtitle: {
  audioLanguage?: string | null;
  awaitsAudioLanguage?: boolean;
} | null = null;
const mockAskedAudio: (number | undefined)[] = [];
const mockAskedSubtitles: (number | undefined)[] = [];
/** Holds the next stream negotiation until `release` is called. */
const mockStreamHold: {
  failure?: "incomplete" | Error;
  held: boolean;
  release?: () => void;
  liveStreamId?: string;
  requiredHttpHeaders?: Record<string, string>;
  remote?: boolean;
  url?: string;
} = { held: false };
/** The max streaming bitrate of each stream the page asked the server for. */
const mockAskedBitrates: (number | undefined)[] = [];
const mockAskedOriginals: (boolean | undefined)[] = [];
const mockSettings: {
  defaultBitrate?: { key: string; value?: number };
  neverTranscodeAtMax?: boolean;
  rememberSubtitleSelections?: boolean;
  subtitlesOnMute?: boolean;
  videoPlayer?: VideoPlayer;
  nativeVideoPlayerAndroidTV?: boolean;
  subtitleSize?: number;
} = {};
let mockDownloads: Record<string, unknown> = {};
let mockNextItem: BaseItemDto | null = null;
let mockPreviousItem: BaseItemDto | null = null;
/** The subtitles saved on this device for the item, as the item page lists them. */
let mockSavedSubtitles: { name: string; filePath: string }[] = [];
const mockNoop = () => {};
let mockAutoSelect: (index: number) => Promise<void>;
/** Whether the page takes itself to be in picture in picture. */
let mockPipMode = false;
/** Set to run the real subtitles-on-mute hook rather than record its inputs. */
let mockRealAutoSubtitles = false;
let mockMuted = false;
/** The commands the page handed the session socket. */
let mockSocketCommands: {
  isPlaying?: () => boolean;
  togglePlay?: () => Promise<void>;
  seekPlayback?: (ticks: number) => void;
  isPlaybackStopped?: boolean;
  hasStopped?: () => boolean;
  volumeUp?: () => Promise<void>;
  volumeDown?: () => Promise<void>;
  stopPlayback?: () => void;
  rewindPlayback?: () => void;
  fastForwardPlayback?: () => void;
} = {};
/** What the page did with the device volume: reads and writes, in order. */
const mockVolumeCalls: string[] = [];

jest.mock("expo-router", () => ({
  get router() {
    return mockRouter;
  },
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  usePreventRemove: (held: boolean, onRemove?: MockRemoval) => {
    mockPreventRemove = { held, onRemove };
    return mockNoop; // The same one at every render, as the router's.
  },
  unstable_useIsNavigating: () => false,
  useIsFocused: () => mockIsFocused,
  useNavigation: () => mockNavigation,
  useFocusEffect: jest.requireActual("@/test-utils/expoRouter").expoRouterModule
    .useFocusEffect,
}));
jest.mock(
  "expo-router/react-navigation",
  () => jest.requireActual("@/test-utils/expoRouter").reactNavigationModule,
);
jest.mock("react-native-reanimated", () => ({
  ...jest.requireActual("@/test-utils/reanimated").reanimatedModule,
  useAnimatedReaction: (_prepare: unknown, react: typeof mockSeekReaction) => {
    mockSeekReaction = react;
  },
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@/utils/customHeaders", () =>
  jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
);
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  const { makeApi: make } = jest.requireActual("@/test-utils/jellyfinApi");
  const mockApi = make();
  return { apiAtom: atom(mockApi), userAtom: atom({ Id: "user-1" }), mockApi };
});
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({
    getDownloadedItems: () => [],
    getDownloadedItemById: (id: string) => mockDownloads[id],
    updateDownloadedItem: mockUpdateDownload,
  }),
}));
jest.mock("@/providers/InactivityProvider", () => ({
  useInactivity: () => ({
    pauseInactivityTimer: mockNoop,
    resumeInactivityTimer: mockNoop,
  }),
}));
jest.mock("@/providers/OfflineModeProvider", () => ({
  useOfflineMode: () => mockParams.offline === "true",
  OfflineModeProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));
jest.mock("@/hooks/useHaptic", () => ({ useHaptic: () => mockVibrate }));
jest.mock("@/hooks/useOrientation", () => ({
  useOrientation: () => ({
    lockOrientation: mockNoop,
    unlockOrientation: mockNoop,
  }),
}));
jest.mock("@/hooks/usePlaybackManager", () => ({
  usePlaybackManager: () => ({
    saveLocalPlaybackProgress: mockSaveLocalProgress,
    reportRemotePlaybackProgress: mockReportProgress,
    nextItem: mockNextItem,
    previousItem: mockPreviousItem,
  }),
}));
jest.mock("@/hooks/usePlaybackSpeed", () => ({
  __esModule: true,
  default: () => ({ playbackSpeed: 1 }),
}));
jest.mock("@/hooks/useRevalidatePlaybackProgressCache", () => ({
  useInvalidatePlaybackProgressCache: () => mockNoop,
}));
jest.mock("@/hooks/useWebsockets", () => ({
  useWebSocket: (commands: typeof mockSocketCommands) => {
    mockSocketCommands = commands;
  },
}));
jest.mock("@/modules/system-volume", () => ({
  ...jest.requireActual("@/modules/system-volume"),
  getSystemVolume: () => {
    mockVolumeCalls.push("sync read");
    return 0.4;
  },
  getSystemVolumeAsync: async () => {
    mockVolumeCalls.push("async read");
    return 0.4;
  },
  setSystemVolume: (volume: number) => {
    mockVolumeCalls.push(`set ${volume.toFixed(2)}`);
  },
}));
// Where an alternate version starts is covered by
// getDefaultPlaySettings.test.ts; the version itself is not under test here.
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => "12.0.0",
}));
jest.mock("@/utils/atoms/api", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
  userAtom: jest.requireActual("jotai").atom(null),
}));
jest.mock("@/utils/atoms/settings", () => {
  const { requireOnPlatform } = jest.requireActual("@/test-utils/reactNative");
  // The resolver reads whether ExoPlayer ships on this platform at import time.
  const { VideoPlayer, getActivePlayerType } = requireOnPlatform(
    { OS: "android", isTV: true },
    () => jest.requireActual("@/utils/atoms/settings"),
  );
  return {
    VideoPlayer,
    getActivePlayerType,
    useSettings: () => ({ settings: mockSettings, updateSettings: mockNoop }),
  };
});
jest.mock("@/utils/atoms/downloadedSubtitles", () => ({
  getSubtitlesForItem: () => mockSavedSubtitles,
}));
jest.mock("@/utils/profiles/native", () => ({
  generateDeviceProfile: () => ({}),
}));
// A close retried after no answer waits before going out again; not here.
jest.mock("@/constants/Playback", () => ({
  ...jest.requireActual("@/constants/Playback"),
  LIVE_STREAM_CLOSE_RETRY_DELAY_MS: 0,
}));
jest.mock("@/utils/jellyfin/media/getStreamUrl", () => ({
  getStreamUrl: async ({
    item,
    audioStreamIndex,
    maxStreamingBitrate,
    subtitleStreamIndex,
    forceOriginal,
  }: {
    item: { Id: string };
    audioStreamIndex?: number;
    maxStreamingBitrate?: number;
    subtitleStreamIndex?: number;
    forceOriginal?: boolean;
  }) => {
    mockAskedBitrates.push(maxStreamingBitrate);
    mockAskedOriginals.push(forceOriginal);
    mockAskedAudio.push(audioStreamIndex);
    mockAskedSubtitles.push(subtitleStreamIndex);
    if (mockStreamHold.held) {
      await new Promise<void>((resolve) => (mockStreamHold.release = resolve));
    }
    if (mockStreamHold.failure === "incomplete") return {};
    if (mockStreamHold.failure) throw mockStreamHold.failure;
    return {
      mediaSource: {
        Id: "source-1",
        MediaStreams: mockMediaStreams,
        TranscodingUrl: mockTranscodingUrl,
        LiveStreamId: mockStreamHold.liveStreamId,
        ...(mockStreamHold.remote ? { IsRemote: true, Protocol: "Http" } : {}),
      },
      sessionId: `session-${item.Id}`,
      url:
        mockStreamHold.url ??
        `https://jellyfin.example.com/Videos/${item.Id}/stream.mkv`,
      requiredHttpHeaders: mockStreamHold.requiredHttpHeaders,
    };
  },
}));
jest.mock("@/utils/jellyfin/bitrateTest", () => ({
  detectBitrate: async () => 12_000_000,
}));
const mockSetSubtitleAssOverride = jest.fn();
jest.mock("@/utils/subtitles/subtitleStyle", () => ({
  applySubtitleStyle: async (
    _player: unknown,
    style: { assOverride: string },
  ) => mockSetSubtitleAssOverride(style.assOverride),
  buildSubtitleStyle: jest.requireActual("@/utils/subtitles/subtitleStyle")
    .buildSubtitleStyle,
}));
jest.mock("@/components/Loader", () => ({ Loader: () => null }));
jest.mock("@/components/video-player/controls/AutoSubtitleNotice", () => ({
  AutoSubtitleNotice: () => null,
}));
// The real controls seed the shared position with the item's resume point for
// the scrubber. That is display state: the reports must not depend on which
// controls happen to be mounted, so these render nothing and seed nothing. A
// test that needs the seed, or a handler the controls call, goes through the
// props they were given.
jest.mock("@/components/video-player/controls/Controls", () => ({
  Controls: (props: ControlsProps) => {
    mockControlsProps = props;
    return <MockControlsView onPress={mockControlsPress} />;
  },
}));
jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: ({ groups }: { groups: OptionGroup[] }) => {
    mockPhoneMenuGroups = groups;
    return null;
  },
}));
jest.mock("react-native-awesome-slider", () => ({ Slider: () => null }));
jest.mock("@/components/video-player/controls/Controls.tv", () => ({
  Controls: (props: ControlsProps) => {
    mockControlsProps = props;
    mockSubtitleTracks = mockUseVideoContext().subtitleTracks;
    return <MockControlsView onPress={mockControlsPress} />;
  },
}));
jest.mock("@/components/video-player/controls/hooks", () => ({
  useAutoSubtitlesOnMute: (
    options: NonNullable<typeof mockAutoSubtitle> & {
      onSelect: typeof mockAutoSelect;
      isPipMode: boolean;
    },
  ) => {
    if (mockRealAutoSubtitles) {
      return jest
        .requireActual(
          "@/components/video-player/controls/hooks/useAutoSubtitlesOnMute",
        )
        .useAutoSubtitlesOnMute(options);
    }
    mockAutoSubtitle = options;
    mockAutoSelect = options.onSelect;
    mockPipMode = options.isPipMode;
    return { notice: null, clearNotice: mockNoop };
  },
  useMuteState: () => ({
    isMuted: mockMuted,
    toggleMute: mockNoop,
    reapplyPlayerMute: mockNoop,
  }),
}));
jest.mock(
  "@/components/video-player/controls/utils/playback-speed-settings",
  () => ({ updatePlaybackSpeedSettings: () => {} }),
);
jest.mock("@/components/video-player/VideoPlayerView", () => {
  const React = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    VideoPlayerView: React.forwardRef(
      (props: MpvPlayerViewProps, ref: React.Ref<unknown>) => {
        React.useImperativeHandle(ref, () => mockPlayer);
        React.useEffect(() => {
          mockPlayerMounts += 1;
        }, []);
        mockPlayerProps = props;
        return <View testID='mpv-view' />;
      },
    ),
  };
});

const api: ReturnType<typeof makeApi> = jest.requireMock(
  "@/providers/JellyfinProvider",
).mockApi;

/** The real one, loaded here: its first load takes longer than a test may. */
const { usePlaybackManager } = jest.requireActual<
  typeof import("@/hooks/usePlaybackManager")
>("@/hooks/usePlaybackManager");

const stopReports = () =>
  api.mock.history.post
    .filter((request) => request.url?.endsWith("/Sessions/Playing/Stopped"))
    .map((request) => JSON.parse(request.data));

/**
 * Each request that gives a live stream reference back: a close, and a stop
 * report that names the stream, which Jellyfin 12 and later close as well.
 */
const liveStreamReleases = () =>
  api.mock.history.post.flatMap((request) => {
    const url = request.url ?? "";
    const close = /\/LiveStreams\/Close\?liveStreamId=([^&]+)/.exec(url);
    if (close) return [close[1]];
    if (!url.endsWith("/Sessions/Playing/Stopped")) return [];
    const named = JSON.parse(request.data).LiveStreamId;
    return named ? [named] : [];
  });

const startReports = () =>
  api.mock.history.post.filter((request) =>
    request.url?.endsWith("/Sessions/Playing"),
  );

/** Opens the player and waits until MPV has been handed the stream. */
const openPlayer = async () => {
  await render(<DirectPlayerPage />);
  await waitFor(() => expect(screen.getByTestId("mpv-view")).toBeTruthy());
  await waitFor(() => expect(startReports()).toHaveLength(1));
};

/** What the native view sends when MPV starts or resumes playing. */
const announcePlaying = async () => {
  await act(async () => {
    await mockPlayerProps?.onPlaybackStateChange?.({
      nativeEvent: { isPaused: false, isPlaying: true },
    } as Parameters<
      NonNullable<MpvPlayerViewProps["onPlaybackStateChange"]>
    >[0]);
  });
};

/** What the native view sends when a load, a seek or a stall begins or ends. */
const announceLoading = async (isLoading: boolean) => {
  await act(async () => {
    await mockPlayerProps?.onPlaybackStateChange?.({
      nativeEvent: { isLoading },
    } as Parameters<
      NonNullable<MpvPlayerViewProps["onPlaybackStateChange"]>
    >[0]);
  });
};

/** A param of the route a handler asked to restart the player on. */
const restartParam = (name: string) => {
  const [href] = mockRouter.replace.mock.calls[0];
  return new URLSearchParams(String(href).split("?")[1]).get(name);
};

/** The position a handler asked the route to restart the player from. */
const restartPosition = () => restartParam("playbackPosition");

const progressEvent = (position: number) =>
  ({
    nativeEvent: {
      position,
      duration: 3400,
      progress: position / 3400,
      cacheSeconds: 0,
    },
  }) as Parameters<NonNullable<MpvPlayerViewProps["onProgress"]>>[0];

const tick = async (position: number) => {
  await act(async () => {
    await mockPlayerProps?.onProgress?.(progressEvent(position));
  });
};

/** What the native view sends of its state. */
const announceState = async (state: MpvOnPlaybackStateChangePayload) => {
  await act(async () => {
    await mockPlayerProps?.onPlaybackStateChange?.({
      nativeEvent: state,
    } as Parameters<
      NonNullable<MpvPlayerViewProps["onPlaybackStateChange"]>
    >[0]);
  });
};
const announcePaused = () =>
  announceState({ isPaused: true, isPlaying: false });

/**
 * The ticks MPV sent while the JS thread was held up, handled back to back
 * once it is free: none of them sees what the one before wrote to a shared
 * value, the UI thread has not taken it yet. `at` is the time they are handled.
 */
const pileUp = async (positions: number[], at = Date.now()) => {
  const clock = jest.spyOn(Date, "now").mockReturnValue(at);
  holdSharedValueWrites();
  try {
    await act(async () => {
      for (const position of positions) {
        void mockPlayerProps?.onProgress?.(progressEvent(position));
      }
    });
  } finally {
    releaseSharedValueWrites();
    clock.mockRestore();
  }
};

/**
 * Hardware back, the header button and a swipe all arrive as a removal, which
 * the page holds through usePreventRemove until it has stopped.
 */
const removePlayer = async (
  action: { type: string; source?: string } = { type: "GO_BACK" },
) => {
  await act(async () => {
    if (mockPreventRemove.held) {
      mockPreventRemove.onRemove?.({
        data: { action },
        repeat: mockRepeat,
      });
    }
  });
};

const leavePlayer = async () => {
  await removePlayer();
  await waitFor(() => expect(stopReports()).toHaveLength(1));
};

// The language the stream headers carry, the same for every test.
beforeAll(() => i18next.init({ lng: "sv", resources: {} }));
beforeEach(() => {
  AppState.currentState = "active";
  // Android TV defaults to ExoPlayer now; these specs exercise mpv's
  // controls and track handling unless a test picks the engine itself.
  mockSettings.videoPlayer = VideoPlayer.MPV;
});

describe("direct player stop report", () => {
  let extraStopAttempts: string[];

  beforeEach(() => {
    extraStopAttempts = [];
    // The page logs each stream fetch it skips while the item is loading.
    jest.spyOn(console, "log").mockImplementation(() => {});
    mockPlayerProps = null;
    mockPlayerMounts = 0;
    mockControlsProps = null;
    mockControlsPress.mockClear();
    mockVibrate.mockClear();
    mockSeekReaction = null;
    mockTranscodingUrl = undefined;
    mockMediaStreams = [];
    mockAudioTracks = [];
    mockAutoSubtitle = null;
    mockPlayer.getAudioTracks.mockClear();
    mockPlayer.setAudioTrack.mockClear();
    mockStreamHold.liveStreamId = undefined;
    mockStreamHold.requiredHttpHeaders = undefined;
    mockStreamHold.remote = undefined;
    mockStreamHold.url = undefined;
    mockStreamHold.held = false;
    mockStreamHold.release = undefined;
    mockRouter.setParams.mockClear();
    mockRouter.replace.mockClear();
    mockReportProgress.mockClear();
    mockPlayer.destroy.mockClear();
    mockRepeat.mockClear();
    mockPreventRemove = { held: false };
    mockIsFocused = true;
    api.mock.reset();
    api.mock.onGet(/\/Items\/item-1/).reply(200, {
      Id: "item-1",
      Type: "Episode",
      RunTimeTicks: RUNTIME_TICKS,
      UserData: { PlaybackPositionTicks: RESUME_TICKS },
    });
    api.mock.onGet(/\/Items\/item-2/).reply(200, {
      Id: "item-2",
      Type: "Episode",
      RunTimeTicks: RUNTIME_TICKS,
      UserData: { PlaybackPositionTicks: NEXT_RESUME_TICKS },
    });
    api.mock.onPost(/\/Sessions\/Playing/).reply(204);
  });

  afterEach(async () => {
    // Unmounting sends the stop report for a player the test did not leave.
    // Wait for it here, or it lands in the next test's request history.
    const sessions = new Set(
      startReports().map((request) => JSON.parse(request.data).PlaySessionId),
    );
    await screen.unmount();
    await waitFor(() =>
      expect(
        stopReports()
          .map((report) => report.PlaySessionId)
          .sort(),
      ).toEqual([...sessions, ...extraStopAttempts].sort()),
    );
    jest.restoreAllMocks();
  });

  describe("while the previous episode's Stop is in flight", () => {
    let answer: (status?: number) => void;

    beforeEach(async () => {
      // The status answers the first Stop; the ones after it go through.
      let first = true;
      const pending = new Promise<number>((resolve) => {
        answer = (status = 204) => resolve(status);
      });
      api.mock.onPost(/\/Sessions\/Playing/).reply(async (request) => {
        if (!request.url?.endsWith("/Stopped")) return [204];
        const isFirst = first;
        first = false;
        const status = await pending;
        return [isFirst ? status : 204];
      });
      await openPlayer();
      mockParams.itemId = "item-2";
      mockParams.playbackPosition = "";
      await screen.rerender(<DirectPlayerPage />);
      await waitFor(() => expect(mockPlayerMounts).toBe(2));
      expect(stopReports()).toHaveLength(1);
    });

    afterEach(() => {
      answer();
      mockParams.itemId = "item-1";
      mockParams.playbackPosition = String(RESUME_TICKS);
      mockParams.mediaSourceId = "source-1";
    });

    test("saves locally while Start and progress wait", async () => {
      await announcePlaying();
      await tick(1200);
      expect(mockSaveLocalProgress).toHaveBeenCalledWith(
        expect.objectContaining({ ItemId: "item-2" }),
      );
      expect(startReports()).toHaveLength(1);
      expect(mockReportProgress).not.toHaveBeenCalled();

      await act(async () => answer());
      await waitFor(() => expect(mockReportProgress).toHaveBeenCalled());
      expect(JSON.parse(startReports()[1].data).PositionTicks).toBe(
        NEXT_RESUME_TICKS,
      );
    });

    // Jellyfin clears what the device plays on any Stop, whichever session it
    // names: sent after the next Start, the retry hid the running episode.
    test("retries a failed Stop before the next episode's Start", async () => {
      extraStopAttempts.push("session-item-1");
      await act(async () => answer(500));
      await waitFor(() => expect(startReports()).toHaveLength(2));
      const reports = api.mock.history.post
        .filter((request) => request.url?.includes("/Sessions/Playing"))
        .map((request) => [
          request.url?.split("/").pop(),
          JSON.parse(request.data).PlaySessionId,
        ]);
      expect(reports).toEqual([
        ["Playing", "session-item-1"],
        ["Stopped", "session-item-1"],
        ["Stopped", "session-item-1"],
        ["Playing", "session-item-2"],
      ]);
    });

    test("cancels Start but sends the closing position once", async () => {
      extraStopAttempts.push("session-item-2");
      await announcePlaying();
      await tick(1200);
      await removePlayer();
      await act(async () => answer());
      expect(stopReports()).toHaveLength(2);
      expect(stopReports()[1]).toMatchObject({
        PlaySessionId: "session-item-2",
        PositionTicks: 12_000_000_000,
      });
      expect(startReports()).toHaveLength(1);
      expect(mockReportProgress).not.toHaveBeenCalled();
    });

    test("an Android background Stop does not wait for the previous episode's Stop", async () => {
      extraStopAttempts.push("session-item-2");
      stubReactNative({ OS: "android" });
      try {
        await announcePlaying();
        await tick(1200);
        AppState.currentState = "background";
        await act(async () => mockSocketCommands.stopPlayback?.());
        expect(
          api.mock.history.post.find((request) =>
            request.url?.endsWith("/Stopped"),
          )?.signal?.aborted,
        ).toBe(true);
        expect(stopReports()[1]).toMatchObject({
          PlaySessionId: "session-item-2",
          PositionTicks: 12_000_000_000,
        });
        expect(startReports()).toHaveLength(1);
      } finally {
        stubReactNative();
        AppState.currentState = "active";
      }
    });

    test("cancels the old Start while a new source is still loading", async () => {
      mockStreamHold.held = true;
      mockParams.mediaSourceId = "source-2";
      try {
        await screen.rerender(<DirectPlayerPage />);
        await waitFor(() => expect(mockStreamHold.release).toBeDefined());
        await act(async () => answer());
        expect(startReports()).toHaveLength(1);
        expect(stopReports()).toHaveLength(2);
        expect(stopReports()[1].PositionTicks).toBe(NEXT_RESUME_TICKS);
      } finally {
        await act(async () => mockStreamHold.release?.());
      }
      await waitFor(() => expect(startReports()).toHaveLength(2));
    });
  });

  // The position is saved from an effect: the error MMKV throws on a full disk
  // replaced the player with "Something went wrong", over a file that plays.
  test("plays a download to the end of the session when the disk is too full to save its position", async () => {
    mockDownloads = {
      "item-1": {
        item: { Id: "item-1", Type: "Episode", RunTimeTicks: RUNTIME_TICKS },
      },
    };
    mockUpdateDownload.mockImplementation(() => {
      throw new Error("MMKV.set(...): Failed to set value");
    });
    const { result } = await renderHook(() => usePlaybackManager(), {
      wrapper: QueryWrapper,
    });
    mockSaveLocalProgress.mockImplementation((info) =>
      result.current.saveLocalPlaybackProgress(info),
    );
    try {
      await openPlayer();
      await announcePlaying();
      await tick(1200);

      expect(mockUpdateDownload).toHaveBeenCalled();
      expect(screen.getByTestId("mpv-view")).toBeTruthy();
      expect(mockReportProgress).toHaveBeenLastCalledWith(
        expect.objectContaining({ PositionTicks: 12_000_000_000 }),
        expect.anything(),
      );
      await leavePlayer();
      expect(stopReports()[0].PositionTicks).toBe(12_000_000_000);
    } finally {
      mockDownloads = {};
      mockUpdateDownload.mockReset();
      mockSaveLocalProgress.mockReset();
    }
  });

  test("closes the first session once when a network change replaces the API", async () => {
    await openPlayer();
    const store = getDefaultStore();
    // Keep both clients on the same request history while the next stream loads.
    mockStreamHold.held = true;
    try {
      await act(async () => store.set(apiAtom, new Proxy(api, {})));
      await waitFor(() => expect(stopReports()).toHaveLength(1));
      expect(startReports()).toHaveLength(1);
      expect(stopReports()[0].PlaySessionId).toBe(
        JSON.parse(startReports()[0].data).PlaySessionId,
      );
    } finally {
      await screen.unmount();
      store.set(apiAtom, api);
      mockStreamHold.release?.();
    }
  });

  describe("when a network change replaces the API", () => {
    const changeApi = async () => {
      const mounts = mockPlayerMounts;
      await act(async () => getDefaultStore().set(apiAtom, new Proxy(api, {})));
      await waitFor(() => expect(mockPlayerMounts).toBe(mounts + 1));
    };

    afterEach(async () => {
      await screen.unmount();
      getDefaultStore().set(apiAtom, api);
      mockParams.paused = "";
    });

    test("a paused film stays paused", async () => {
      await openPlayer();
      await announcePlaying();
      await announcePaused();
      await changeApi();

      expect(mockPlayerProps?.source?.autoplay).toBe(false);
    });

    // Dragging the slider pauses the player, and the release that plays again
    // never comes: the reload takes the controls away.
    test("a film being scrubbed goes on playing", async () => {
      await openPlayer();
      await announcePlaying();
      await act(async () => mockControlsProps?.isSeeking.set(true));
      await announcePaused();
      await changeApi();

      expect(mockPlayerProps?.source?.autoplay).toBe(true);
    });

    // Its route still says paused: that was for its first stream.
    test("a film that opened paused and plays since goes on playing", async () => {
      mockParams.paused = "true";
      await openPlayer();
      await announceState({ isReadyToSeek: true });
      await act(async () => mockSocketCommands.togglePlay?.());
      await announcePlaying();
      await changeApi();

      expect(mockPlayerProps?.source?.autoplay).toBe(true);
    });
  });

  test("plays the next item whose previous one says it paused on its way out", async () => {
    await openPlayer();
    await announcePlaying();
    const outgoing = mockPlayerProps?.onPlaybackStateChange;
    mockStreamHold.held = true;
    mockParams.itemId = "item-2";
    try {
      await screen.rerender(<DirectPlayerPage />);
      await act(async () => {
        await outgoing?.({
          nativeEvent: { isPaused: true, isPlaying: false },
        } as Parameters<NonNullable<typeof outgoing>>[0]);
      });
      await waitFor(() => expect(mockStreamHold.release).toBeDefined());
      await act(async () => mockStreamHold.release?.());
      await waitFor(() => expect(mockPlayerMounts).toBe(2));

      expect(mockPlayerProps?.source?.autoplay).toBe(true);
    } finally {
      mockParams.itemId = "item-1";
    }
  });

  test("plays the next item after a paused one", async () => {
    await openPlayer();
    await announcePlaying();
    await announcePaused();
    mockParams.itemId = "item-2";
    try {
      await screen.rerender(<DirectPlayerPage />);
      await waitFor(() => expect(mockPlayerMounts).toBe(2));

      expect(mockPlayerProps?.source?.autoplay).toBe(true);
    } finally {
      mockParams.itemId = "item-1";
    }
  });

  const holdStart = (stopStatus: () => number) => {
    let answer!: () => void;
    api.mock.onPost(/\/Sessions\/Playing/).reply((request) => {
      if (request.url?.endsWith("/Stopped")) return [stopStatus()];
      return new Promise((resolve) => {
        answer = () => resolve([204]);
      });
    });
    return () => answer();
  };

  test("unmount retries a failed Stop queued behind Start at the same position", async () => {
    extraStopAttempts.push("session-item-1");
    let attempts = 0;
    const answer = holdStart(() => (++attempts === 1 ? 500 : 204));
    await openPlayer();
    await tick(1200);
    await removePlayer();
    await screen.unmount();
    expect(stopReports()).toHaveLength(0);
    await act(async () => answer());
    const expected = expect.objectContaining({
      PlaySessionId: "session-item-1",
      PositionTicks: 12_000_000_000,
    });
    expect(stopReports()).toEqual([expected, expected]);
  });

  test("an immediate Stop waits for a Start already on the wire", async () => {
    const answer = holdStart(() => 204);
    await openPlayer();
    try {
      await announcePlaying();
      expect(mockReportProgress).not.toHaveBeenCalled();
      await removePlayer();
      expect(stopReports()).toHaveLength(0);
    } finally {
      answer();
    }
    await waitFor(() => expect(stopReports()).toHaveLength(1));
  });

  // Jellyfin clears the resume point of an item stopped below its minimum
  // resume percentage, so a stop at 0 for a session that never played wiped
  // 19 minutes of progress.
  test("keeps the resume point when the player is left before MPV reports a position", async () => {
    await openPlayer();
    await leavePlayer();

    expect(stopReports()[0]).toMatchObject({
      ItemId: "item-1",
      PlaySessionId: "session-item-1",
      PositionTicks: RESUME_TICKS,
    });
  });

  // Expo Router 58 has no beforeRemove: the page holds the removal, stops, and
  // only then lets it through, so the old decoder is gone before the next
  // screen mounts.
  test("destroys the player before letting the removal through, and holds no later one", async () => {
    await openPlayer();
    await leavePlayer();

    expect(mockRepeat).toHaveBeenCalledTimes(1);
    expect(mockPlayer.destroy.mock.invocationCallOrder[0]).toBeLessThan(
      mockRepeat.mock.invocationCallOrder[0],
    );
    expect(mockPreventRemove.held).toBe(false);
  });

  // The turn to landscape can interrupt the page's opening on iOS: UIKit takes
  // the page off, react-native-screens puts it back, and the router is told of a
  // removal nobody asked for. The film closed by itself.
  describe("when the native stack removes the page", () => {
    /** Only the native stack names the page it pops. */
    const nativePop = { type: "POP", source: "(auth)/player-key" };
    const transition = (type: string, closing: boolean) =>
      act(async () => mockTransitions.get(type)?.({ data: { closing } }));
    /** The player starts to go before its opening ended. */
    const interruptOpening = async () => {
      await transition("transitionStart", false);
      await transition("transitionStart", true);
    };

    beforeEach(() => mockRepeat.mockClear());
    afterEach(() => stubReactNative());

    const expectStoppedAndLeft = async () => {
      await waitFor(() => expect(stopReports()).toHaveLength(1));
      expect(mockPlayer.destroy).toHaveBeenCalledTimes(1);
      expect(mockRepeat).toHaveBeenCalledTimes(1);
    };

    test("an iPhone keeps playing through an interrupted opening, and still closes on Back", async () => {
      await openPlayer();
      await interruptOpening();
      await removePlayer(nativePop);

      expect(mockPlayer.destroy).not.toHaveBeenCalled();
      expect(stopReports()).toHaveLength(0);
      expect(mockRepeat).not.toHaveBeenCalled();
      expect(mockPreventRemove.held).toBe(true);

      await removePlayer();
      await expectStoppedAndLeft();
    });

    test("an iPhone stops and leaves once the page has opened", async () => {
      await openPlayer();
      await interruptOpening();
      await removePlayer(nativePop);
      await transition("transitionEnd", false);

      await transition("transitionStart", true);
      await removePlayer(nativePop);
      await expectStoppedAndLeft();
    });

    test.each([
      ["Apple TV", { isTV: true }],
      ["Android", { OS: "android" }],
      ["Android TV", { OS: "android", isTV: true }],
    ] as const)("%s stops and leaves", async (_name, platform) => {
      stubReactNative(platform);
      await openPlayer();
      await interruptOpening();
      await removePlayer(nativePop);
      await expectStoppedAndLeft();
    });

    test.each([
      ["the next episode", { type: "REPLACE" }],
      ["a dismissal the app asks for", { type: "POP" }],
    ])("an iPhone stops and leaves for %s", async (_name, action) => {
      await openPlayer();
      await interruptOpening();
      await removePlayer(action);
      await expectStoppedAndLeft();
    });
  });

  // A remote Stop, then a film that came in before the page could close.
  test("keeps no controls under the next film", async () => {
    await openPlayer();
    expect(screen.getByTestId("controls")).toBeTruthy();
    await act(async () => mockSocketCommands.stopPlayback?.());
    mockRouter.setParams.mockClear();
    mockIsFocused = false;
    await removePlayer();

    expect(screen.queryByTestId("controls")).toBeNull();
    // Its position does not go to the film now on top.
    expect(mockRouter.setParams).not.toHaveBeenCalled();
  });

  // What the router does with the two pages is in playerPage.test.tsx.
  test("stops where it is, once, for a play from another client that takes its place", async () => {
    await openPlayer();
    await tick(1_200);
    await act(async () => openPlayerPage({ itemId: "item-2", offline: false }));

    await waitFor(() => expect(stopReports()).toHaveLength(1));
    expect(stopReports()[0]).toMatchObject({
      ItemId: "item-1",
      PositionTicks: 1_200 * JELLYFIN_TICKS_PER_SECOND,
    });
    expect(restartParam("itemId")).toBe("item-2");
    // The old decoder is gone before the next page mounts, and nothing holds
    // the page back.
    expect(mockPlayer.destroy.mock.invocationCallOrder[0]).toBeLessThan(
      mockRouter.replace.mock.invocationCallOrder[0],
    );
    expect(mockPreventRemove.held).toBe(false);
    expect(mockSocketCommands.hasStopped?.()).toBe(true);
  });

  test("leaves its place to no play once a remote Stop ended it", async () => {
    await openPlayer();
    await act(async () => mockSocketCommands.stopPlayback?.());
    await act(async () => openPlayerPage({ itemId: "item-2", offline: false }));

    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
  });

  // The view ticks as soon as the duration is known. Before the renderer
  // seeded its position cache from the start position that tick said 0:00,
  // and a tick at 0 can still be the first thing an engine reports.
  test("keeps the resume point when the only tick so far is the one MPV sends before it has a position", async () => {
    await openPlayer();
    await tick(0);
    await leavePlayer();

    expect(stopReports()[0].PositionTicks).toBe(RESUME_TICKS);
  });

  // A progress report at 0 clears the resume point just like a stop at 0, and
  // the position written to the route is what the player restarts from.
  test("does not report that tick as progress or write it to the route", async () => {
    await openPlayer();
    await tick(0);

    expect(mockReportProgress).not.toHaveBeenCalled();
    expect(mockRouter.setParams).not.toHaveBeenCalledWith({
      playbackPosition: "0",
    });
  });

  // On Android the view announces playing as soon as it is created, long
  // before a frame, and that announcement is reported as progress.
  test("reports the start position when playing is announced before MPV has a position", async () => {
    await openPlayer();
    await announcePlaying();

    expect(mockReportProgress).toHaveBeenCalledTimes(1);
    expect(mockReportProgress).toHaveBeenCalledWith(
      expect.objectContaining({ PositionTicks: RESUME_TICKS }),
      expect.any(AbortSignal),
    );
  });

  // The route's position is what a re-negotiated stream starts from.
  test("writes the start position to the route when the player is left before MPV has a position", async () => {
    await openPlayer();
    await leavePlayer();

    expect(mockRouter.setParams).toHaveBeenCalledWith({
      playbackPosition: String(RESUME_TICKS),
    });
  });

  // After a stream is re-negotiated mid-playback the controls seed the
  // scrubber with the item's stored resume point, which is older than the
  // position the new stream starts from.
  test("does not take what the controls seeded for the scrubber as the position", async () => {
    await openPlayer();
    mockControlsProps?.progress.set(60_000);
    await tick(0);
    await leavePlayer();

    expect(stopReports()[0].PositionTicks).toBe(RESUME_TICKS);
  });

  // The tick such a seek produces is at 0 too, and nothing follows it while
  // the player is paused.
  test("reports a seek to the start made before MPV has a position", async () => {
    await openPlayer();
    await act(async () => mockControlsProps?.seek(0));
    await tick(0);
    await leavePlayer();

    expect(stopReports()[0].PositionTicks).toBe(0);
  });

  test("reports where a seek made before MPV has a position went", async () => {
    await openPlayer();
    await act(async () => mockControlsProps?.seek(600_000));
    await leavePlayer();

    expect(stopReports()[0].PositionTicks).toBe(6_000_000_000);
  });

  test("reports where playback is once MPV has reported a position", async () => {
    await openPlayer();
    await tick(0);
    await tick(1200);
    await leavePlayer();

    expect(stopReports()[0].PositionTicks).toBe(12_000_000_000);
  });

  test("reports a seek back to the start once playback has a position", async () => {
    await openPlayer();
    await tick(1200);
    await tick(0);
    await leavePlayer();

    expect(stopReports()[0].PositionTicks).toBe(0);
  });

  describe("on a paused film", () => {
    // mpv lands a seek on the keyframe before it, and says so.
    const KEYFRAME_S = 10.4167;
    const land = (seconds: number) =>
      tick(Math.floor(seconds / KEYFRAME_S) * KEYFRAME_S);
    /** A press on the bar, as the controls make it. */
    const step = async (ms: number) => {
      const controls = mockControlsProps;
      if (!controls) throw new Error("no controls");
      const target = controls.progress.get() + ms;
      await act(async () => {
        controls.progress.set(target);
        controls.seek(target);
      });
      return target / 1000;
    };
    const RIGHT = 10_000;
    const LEFT = -10_000;

    beforeEach(async () => {
      mockPlayer.seekTo.mockClear();
      await openPlayer();
      await announcePlaying();
      await tick(54);
      await announcePaused();
    });

    test("presses in a row add up, whatever keyframe each one lands on", async () => {
      for (const ms of [RIGHT, RIGHT, RIGHT, LEFT, LEFT, LEFT, LEFT]) {
        await land(await step(ms));
      }

      expect(mockPlayer.seekTo.mock.lastCall).toEqual([44]);
      expect(mockControlsProps?.progress.get()).toBe(44_000);
    });

    test("the landing of an earlier press does not undo a later one", async () => {
      const first = await step(RIGHT);
      await step(RIGHT);
      await land(first);
      await step(RIGHT);

      expect(mockPlayer.seekTo.mock.lastCall).toEqual([84]);
    });

    test("the position follows the player again once it plays", async () => {
      await land(await step(LEFT));
      await announcePlaying();
      await tick(42);

      expect(mockControlsProps?.progress.get()).toBe(42_000);
    });

    // mpv says where it stopped with no tick in between.
    test("a play and a pause at once let the position go", async () => {
      await step(LEFT);
      await announcePlaying();
      await announcePaused();
      await tick(41.67);

      expect(mockControlsProps?.progress.get()).toBe(41_670);
    });

    describe("then moved from the lock screen", () => {
      const at = (ms: number) =>
        jest.spyOn(Date, "now").mockReturnValue(start + ms);
      let start: number;

      beforeEach(async () => {
        start = Date.now();
        at(0);
        await land(await step(RIGHT));
        at(REMOTE_SEEK_SETTLE_MS);
      });

      test("the position is where that seek went", async () => {
        await tick(1200);

        expect(mockControlsProps?.progress.get()).toBe(1_200_000);
        await leavePlayer();
        expect(stopReports()[0].PositionTicks).toBe(12_000_000_000);
      });

      // ExoPlayer ticks every second, paused or not.
      test("a tick from the same place moves nothing", async () => {
        await land(64);

        expect(mockControlsProps?.progress.get()).toBe(64_000);
      });
    });

    test("a landing the network held up is still that seek's", async () => {
      const start = Date.now();
      const target = await step(RIGHT);
      jest
        .spyOn(Date, "now")
        .mockReturnValue(start + 2 * REMOTE_SEEK_SETTLE_MS);
      await land(target);

      expect(mockControlsProps?.progress.get()).toBe(64_000);
    });

    // mpv says the place asked for as it sets off, then the keyframe.
    describe("on a slow server", () => {
      let start: number;
      const at = (ms: number) =>
        jest.spyOn(Date, "now").mockReturnValue(start + ms);
      const loading = (isLoading: boolean) => announceState({ isLoading });
      const LANDED_MS = 2 * REMOTE_SEEK_SETTLE_MS;
      const shown = () => mockControlsProps?.progress.get();

      beforeEach(() => {
        start = Date.now();
        at(0);
      });

      /** A step whose seek is still on its way long after it was asked for. */
      const stepSlowly = async () => {
        const target = await step(RIGHT);
        await loading(true);
        await tick(target);
        at(LANDED_MS);
        return target;
      };

      // Android says the landing before the end of the loading, iOS after it.
      test.each(["before", "after"])(
        "keeps the place asked for when the landing is told %s the loading ends",
        async (order) => {
          const target = await stepSlowly();
          if (order === "before") await land(target);
          await loading(false);
          if (order === "after") await land(target);

          expect(shown()).toBe(64_000);
          await leavePlayer();
          expect(stopReports()[0].PositionTicks).toBe(640_000_000);
        },
      );

      test("keeps it when the seek before ends right after it is asked for", async () => {
        await stepSlowly();
        const target = await step(RIGHT);
        await loading(false);
        await loading(true);
        await tick(target);
        at(2 * LANDED_MS);
        await land(target);
        await loading(false);

        expect(shown()).toBe(74_000);
      });

      test("follows a seek from the lock screen once it has landed", async () => {
        await land(await stepSlowly());
        await loading(false);
        at(LANDED_MS + REMOTE_SEEK_SETTLE_MS);
        await loading(true);
        await tick(1200);
        await tick(1198);
        await loading(false);

        expect(shown()).toBe(1_198_000);
      });

      describe("that never says it landed", () => {
        test("follows the player again once it plays", async () => {
          await stepSlowly();
          await announcePlaying();
          await tick(54);

          expect(shown()).toBe(54_000);
        });

        test("does not hold the next film", async () => {
          await stepSlowly();
          const mounts = mockPlayerMounts;
          mockParams.itemId = "item-2";
          mockParams.playbackPosition = "";
          try {
            await screen.rerender(<DirectPlayerPage />);
            await waitFor(() => expect(mockPlayerMounts).toBe(mounts + 1));
            await tick(700);

            expect(shown()).toBe(700_000);
          } finally {
            mockParams.itemId = "item-1";
            mockParams.playbackPosition = String(RESUME_TICKS);
          }
        });
      });
    });

    test("a seek made while it played holds nothing back", async () => {
      await announcePlaying();
      await step(LEFT);
      await announcePaused();
      await tick(41.67);

      expect(mockControlsProps?.progress.get()).toBe(41_670);
    });
  });

  // The player stops at the end, and the phone's button asks for more.
  describe("skipping past the end of a paused film", () => {
    const skipPastTheEnd = async (item: object) => {
      api.mock
        .onGet(/\/Items\/item-1/)
        .reply(200, { Id: "item-1", UserData: {}, ...item });
      await openPlayer();
      await announcePlaying();
      await tick(3_395);
      await announcePaused();
      await act(async () => mockControlsProps?.seek(3_425_000));
      await tick(3_399);
    };

    test("keeps the end, on screen and in the report", async () => {
      await skipPastTheEnd({ Type: "Episode", RunTimeTicks: RUNTIME_TICKS });

      expect(mockControlsProps?.progress.get()).toBe(3_400_000);
      await leavePlayer();
      expect(stopReports()[0].PositionTicks).toBe(RUNTIME_TICKS);
    });

    test.each([
      ["a film of unknown length", { Type: "Episode" }],
      [
        "live television, whose length is the programme's",
        { Type: "Program", RunTimeTicks: RUNTIME_TICKS },
      ],
    ])("keeps the place asked for on %s", async (_what, item) => {
      await skipPastTheEnd(item);

      expect(mockControlsProps?.progress.get()).toBe(3_425_000);
    });
  });

  // A server passes on a Seek with negative ticks as it got it.
  describe("seeking before the start of a paused film", () => {
    const pauseAt = async (item: object) => {
      api.mock
        .onGet(/\/Items\/item-1/)
        .reply(200, { Id: "item-1", UserData: {}, ...item });
      await openPlayer();
      await announcePlaying();
      await tick(30);
      await announcePaused();
    };

    test("keeps the start, on screen and in the report", async () => {
      await pauseAt({ Type: "Episode", RunTimeTicks: RUNTIME_TICKS });
      await act(async () => mockSocketCommands.seekPlayback?.(-50_000_000));
      await tick(0);

      expect(mockPlayer.seekTo).toHaveBeenLastCalledWith(0);
      expect(mockControlsProps?.progress.get()).toBe(0);
      await leavePlayer();
      expect(stopReports()[0].PositionTicks).toBe(0);
    });

    // The remote command is refused there, the controls are not.
    test("keeps the start on live television", async () => {
      await pauseAt({ Type: "Program", RunTimeTicks: RUNTIME_TICKS });
      await act(async () => mockControlsProps?.seek(-5_000));
      await tick(0);

      expect(mockControlsProps?.progress.get()).toBe(0);
    });
  });

  // A stream refetch takes the MPV view off screen and puts a new one back,
  // which loads from the route's position and ticks at 0 again. A downloaded
  // file and a remote path keep the same URL across that refetch.
  test("keeps the position when the stream is refetched and comes back with the same URL", async () => {
    await openPlayer();
    await tick(1200);

    mockParams.bitrateValue = "8000000";
    try {
      await screen.rerender(<DirectPlayerPage />);
      await waitFor(() => expect(mockPlayerMounts).toBe(2));
      await tick(0);
      await leavePlayer();

      // The route still says where this spec opened the player, and that is
      // where the new view starts.
      expect(stopReports()[0].PositionTicks).toBe(RESUME_TICKS);
    } finally {
      mockParams.bitrateValue = "";
    }
  });

  // Episode list, next episode: the page stays mounted and the route's item
  // changes under it.
  test("closes the outgoing episode at its position and starts the next one at its own", async () => {
    await openPlayer();
    await tick(1200);

    mockParams.itemId = "item-2";
    mockParams.playbackPosition = "";
    try {
      await screen.rerender(<DirectPlayerPage />);
      await waitFor(() => expect(mockPlayerMounts).toBe(2));
      await waitFor(() => expect(startReports()).toHaveLength(2));

      expect(stopReports()).toEqual([
        expect.objectContaining({
          ItemId: "item-1",
          PlaySessionId: "session-item-1",
          PositionTicks: 12_000_000_000,
        }),
      ]);

      await tick(0);
      await removePlayer();
      await waitFor(() => expect(stopReports()).toHaveLength(2));

      expect(stopReports()[1]).toMatchObject({
        ItemId: "item-2",
        PlaySessionId: "session-item-2",
        PositionTicks: NEXT_RESUME_TICKS,
      });
    } finally {
      mockParams.itemId = "item-1";
      mockParams.playbackPosition = String(RESUME_TICKS);
    }
  });

  // The phone changes episode in place: its controls hand the next one to the
  // router, which merges what it is given in order and shows it a few renders
  // later. The outgoing file can still tick meanwhile: woken at the end of an
  // episode, the phone opened the next one at its last second.
  describe("when the outgoing episode ticks once the next one is asked for", () => {
    beforeEach(async () => {
      const asked: Partial<typeof mockParams>[] = [];
      mockRouter.setParams.mockImplementation((params) => asked.push(params));
      mockDownloads = {
        "item-2": {
          item: { Id: "item-2", Type: "Episode", RunTimeTicks: RUNTIME_TICKS },
        },
      };
      const { result } = await renderHook(() => usePlaybackManager(), {
        wrapper: QueryWrapper,
      });
      mockSaveLocalProgress.mockImplementation((info) =>
        result.current.saveLocalPlaybackProgress(info),
      );
      await openPlayer();
      await act(async () => {
        mockControlsProps?.onGoToItem?.("item-2");
        mockRouter.setParams({ itemId: "item-2", playbackPosition: "0" });
        await mockPlayerProps?.onProgress?.(progressEvent(3399.9));
      });
      Object.assign(mockParams, ...asked);
      await screen.rerender(<DirectPlayerPage />);
      await waitFor(() => expect(startReports()).toHaveLength(2));
    });

    afterEach(() => {
      mockRouter.setParams.mockReset();
      mockSaveLocalProgress.mockReset();
      mockUpdateDownload.mockReset();
      mockDownloads = {};
      mockParams.itemId = "item-1";
      mockParams.playbackPosition = String(RESUME_TICKS);
    });

    test("starts the next one at its own position", async () => {
      expect(JSON.parse(startReports()[1].data)).toMatchObject({
        ItemId: "item-2",
        PositionTicks: 0,
      });
    });

    // The server marks an item watched from the positions it is told, and a
    // download from the one saved with it.
    test("does not mark the next one watched", async () => {
      await announcePlaying();

      expect(mockReportProgress).toHaveBeenLastCalledWith(
        expect.objectContaining({ ItemId: "item-2", PositionTicks: 0 }),
        expect.anything(),
      );
      const saved = mockUpdateDownload.mock.calls.filter(
        ([id]) => id === "item-2",
      );
      expect(saved.length).toBeGreaterThan(0);
      for (const [, download] of saved)
        expect(download.item.UserData.Played).not.toBe(true);
    });

    test("keeps writing its own position once it plays", async () => {
      mockRouter.setParams.mockClear();
      await tick(12);

      expect(mockRouter.setParams).toHaveBeenCalledWith({
        playbackPosition: String(12 * JELLYFIN_TICKS_PER_SECOND),
      });
    });
  });

  // The media session, notification and foreground service are for this
  // screen: a view that only shows a clip (the subtitle preview) took the
  // audio focus and stopped the user's music.
  test("asks the player to keep playing with the screen off", async () => {
    await openPlayer();

    expect(mockPlayerProps?.backgroundPlayback).toBe(true);
  });

  test("tells the player an episode is not live", async () => {
    await openPlayer();

    expect(mockPlayerProps?.liveStream).toBe(false);
    expect(mockPlayerProps?.source?.isLive).toBe(false);
  });

  // A headset's Previous or fast forward on Live TV jumped to the start of the
  // stream or past its live edge, and on Android the channel opened with a
  // seek to its first timestamp, which a live stream cannot do.
  test("tells the player a TV channel is live", async () => {
    api.mock.onGet(/\/Items\/item-1/).reply(200, {
      Id: "item-1",
      Type: "TvChannel",
      UserData: {},
    });
    await openPlayer();

    expect(mockPlayerProps?.liveStream).toBe(true);
    expect(mockPlayerProps?.source?.isLive).toBe(true);
  });

  /** MPV announcing the file's tracks. */
  const announceTracks = () =>
    act(async () => {
      mockPlayerProps?.onTracksReady?.({ nativeEvent: {} } as Parameters<
        NonNullable<MpvPlayerViewProps["onTracksReady"]>
      >[0]);
    });

  // The page also sought there once the tracks were in. On Android that seek
  // goes to a keyframe, so it cut short the exact start and the episode
  // resumed seconds, or minutes, early (#2457).
  test("starts an episode at the route's position, with no second seek there", async () => {
    await openPlayer();
    await announceTracks();

    expect(mockPlayerProps?.source?.startPosition).toBe(
      RESUME_TICKS / JELLYFIN_TICKS_PER_SECOND,
    );
    expect(mockPlayer.seekTo).not.toHaveBeenCalled();
  });

  // The controls and the server are told 290.5. A player started at 290 took the
  // position back out of the last ten seconds as it loaded: the next episode
  // card went, and OK paused.
  test("starts the player at the same fraction of a second as the controls", async () => {
    const startTicks = 290.5 * JELLYFIN_TICKS_PER_SECOND;
    mockParams.playbackPosition = String(startTicks);
    try {
      await openPlayer();

      expect(mockPlayerProps?.source?.startPosition).toBe(290.5);
      expect(JSON.parse(startReports()[0].data).PositionTicks).toBe(startTicks);
    } finally {
      mockParams.playbackPosition = String(RESUME_TICKS);
    }
  });

  // mpv ticks at the start position once it knows the duration, and says it
  // plays, while it still decodes to that position: seconds of black screen.
  test("keeps the loader until the player is done loading", async () => {
    await openPlayer();
    await announceLoading(true);
    await announcePlaying();
    await tick(RESUME_TICKS / JELLYFIN_TICKS_PER_SECOND);
    expect(mockControlsProps?.isBuffering).toBe(true);

    await announceLoading(false);
    expect(mockControlsProps?.isBuffering).toBe(false);
  });

  // Only the controls know whether a finger or their delay asked for it.
  test("hides the controls without a vibration of its own", async () => {
    await openPlayer();

    await act(async () => mockControlsProps?.setShowControls(false));

    expect(mockControlsProps?.showControls).toBe(false);
    expect(mockVibrate).not.toHaveBeenCalled();
  });

  test.each(["TvChannel", "Program"])(
    "opens %s at the live edge and reports the position reached during playback",
    async (type) => {
      api.mock.onGet(/\/Items\/item-1/).reply(200, {
        Id: "item-1",
        Type: type,
        UserData: { PlaybackPositionTicks: NEXT_RESUME_TICKS },
      });
      const streamModule = jest.requireMock<
        typeof import("@/utils/jellyfin/media/getStreamUrl")
      >("@/utils/jellyfin/media/getStreamUrl");
      const getStreamUrl = jest.spyOn(streamModule, "getStreamUrl");
      try {
        await openPlayer();
        await announceTracks();

        expect(
          getStreamUrl.mock.calls.map(([request]) => request.startTimeTicks),
        ).toEqual([0]);
      } finally {
        getStreamUrl.mockRestore();
      }
      expect(mockPlayerProps?.source?.startPosition).toBe(0);
      expect(JSON.parse(startReports()[0].data).PositionTicks).toBe(0);
      expect(mockPlayer.seekTo).not.toHaveBeenCalled();

      await tick(12);
      await leavePlayer();

      expect(stopReports()[0].PositionTicks).toBe(120_000_000);
    },
  );

  // Other devices offer a seek bar on a session the server says can seek,
  // and a seek sent to a channel goes nowhere.
  test("tells the server an episode can seek", async () => {
    await openPlayer();

    expect(JSON.parse(startReports()[0].data).CanSeek).toBe(true);
  });

  test("tells the server a TV channel cannot seek", async () => {
    api.mock.onGet(/\/Items\/item-1/).reply(200, {
      Id: "item-1",
      Type: "TvChannel",
      UserData: {},
    });
    await openPlayer();

    expect(JSON.parse(startReports()[0].data).CanSeek).toBe(false);
  });

  // The server shares a channel's stream between everyone watching it and
  // closes it when the last reference is given back. A stop report that named
  // the stream gave one back on top of the close, and another device on the
  // channel lost its picture.
  test("gives a TV channel's live stream back once when the player is left", async () => {
    api.mock.onGet(/\/Items\/item-1/).reply(200, {
      Id: "item-1",
      Type: "TvChannel",
      UserData: {},
    });
    mockStreamHold.liveStreamId = "live-1";
    await openPlayer();
    await leavePlayer();

    screen.unmount();
    await waitFor(() => expect(liveStreamReleases()).toContain("live-1"));

    expect(liveStreamReleases()).toEqual(["live-1"]);
  });

  test.each(["incomplete", "declined"])(
    "no alert for a stream response that arrives %s after backgrounding",
    async (failure) => {
      const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      mockStreamHold.held = true;
      try {
        await render(<DirectPlayerPage />);
        await waitFor(() => expect(mockStreamHold.release).toBeDefined());
        mockStreamHold.failure =
          failure === "incomplete"
            ? failure
            : markExpectedError(new Error("NoCompatibleStream"));
        AppState.currentState = "background";
        await act(async () => mockStreamHold.release?.());
        await screen.findByText("player.error");
        expect(alert).not.toHaveBeenCalled();
      } finally {
        mockStreamHold.failure = undefined;
      }
    },
  );

  const failDecoder = () =>
    act(async () =>
      mockPlayerProps?.onError?.({
        nativeEvent: { error: "decode failed" },
      } as Parameters<NonNullable<MpvPlayerViewProps["onError"]>>[0]),
    );

  test("shows a foreground decoder failure before the replacement stream starts", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    await openPlayer();
    await announcePlaying();
    mockParams.bitrateValue = "8000000";
    try {
      await screen.rerender(<DirectPlayerPage />);
      await waitFor(() => expect(mockPlayerMounts).toBe(2));
      await failDecoder();
      expect(alert).toHaveBeenCalledTimes(1);
      expect(screen.getByText("player.error")).toBeTruthy();
    } finally {
      mockParams.bitrateValue = "";
    }
  });

  test("a decoder failure before playback in PiP leaves a way out on return", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    await openPlayer();
    AppState.currentState = "background";
    await failDecoder();
    expect(alert).not.toHaveBeenCalled();
    AppState.currentState = "active";
    expect(screen.getByText("player.error")).toBeTruthy();
    expect(screen.getByLabelText("common.close")).toBeTruthy();
    mockParams.bitrateValue = "8000000";
    try {
      await screen.rerender(<DirectPlayerPage />);
      await screen.findByTestId("mpv-view");
      expect(screen.queryByText("player.error")).toBeNull();
    } finally {
      mockParams.bitrateValue = "";
    }
  });

  test("automatic subtitles after a mute cannot replace the route while inactive", async () => {
    const state = AppState.currentState;
    try {
      mockMediaStreams = [
        { Type: "Subtitle", Index: 3, DeliveryMethod: "Encode" },
      ];
      await openPlayer();
      AppState.currentState = "inactive";
      await act(async () => mockAutoSelect(3));
      expect(mockRouter.replace).not.toHaveBeenCalled();
      expect(mockPlayer.destroy).not.toHaveBeenCalled();
    } finally {
      AppState.currentState = state;
      mockMediaStreams = [];
    }
  });

  test("a remote seek in PiP reaches the decoder in seconds", async () => {
    await openPlayer();
    const state = AppState.currentState;
    try {
      AppState.currentState = "background";
      await act(async () => mockSocketCommands.seekPlayback?.(600_000_000));
      expect(mockPlayer.seekTo).toHaveBeenCalledWith(60);
    } finally {
      AppState.currentState = state;
    }
  });

  test.each([
    { command: "Rewind", channel: false, to: 1185 },
    { command: "FastForward", channel: false, to: 1220 },
    { command: "Rewind", channel: true, to: null },
    { command: "FastForward", channel: true, to: null },
  ])(
    "a remote $command skips by the user's setting, and leaves a channel alone (channel: $channel)",
    async ({ command, channel, to }) => {
      if (channel)
        api.mock.onGet(/\/Items\/item-1/).reply(200, {
          Id: "item-1",
          Type: "TvChannel",
          UserData: {},
        });
      Object.assign(mockSettings, { forwardSkipTime: 20, rewindSkipTime: 15 });
      mockPlayer.seekTo.mockClear();
      try {
        await openPlayer();
        await tick(1200);
        await act(async () =>
          command === "Rewind"
            ? mockSocketCommands.rewindPlayback?.()
            : mockSocketCommands.fastForwardPlayback?.(),
        );
        expect(mockPlayer.seekTo.mock.calls).toEqual(to === null ? [] : [[to]]);
      } finally {
        for (const key of ["forwardSkipTime", "rewindSkipTime"])
          delete (mockSettings as Record<string, unknown>)[key];
      }
    },
  );

  // The debounced mute can fire while a stopped page is still up: the route it
  // replaced was no longer the player's, and the stopped film came back.
  test("automatic subtitles after a remote Stop ask for no new stream", async () => {
    mockMediaStreams = [
      { Type: "Subtitle", Index: 3, DeliveryMethod: "Encode" },
    ];
    try {
      await openPlayer();
      await act(async () => mockSocketCommands.stopPlayback?.());
      await act(async () => mockAutoSelect(3));
      expect(mockRouter.replace).not.toHaveBeenCalled();
    } finally {
      mockMediaStreams = [];
    }
  });

  // The position only moves with the player's next tick: three presses in a
  // row all asked for the same place.
  test("remote skips faster than the player's ticks each move the video further", async () => {
    Object.assign(mockSettings, { forwardSkipTime: 20, rewindSkipTime: 15 });
    mockPlayer.seekTo.mockClear();
    try {
      await openPlayer();
      await tick(1200);
      await act(async () => mockSocketCommands.fastForwardPlayback?.());
      await act(async () => mockSocketCommands.fastForwardPlayback?.());
      await act(async () => mockSocketCommands.rewindPlayback?.());
      expect(mockPlayer.seekTo.mock.calls.flat()).toEqual([1220, 1240, 1225]);
    } finally {
      for (const key of ["forwardSkipTime", "rewindSkipTime"])
        delete (mockSettings as Record<string, unknown>)[key];
    }
  });

  // The player stops at the end of the film, so a skip has to start there.
  test.each([
    { runtime: 1800, to: 1785 },
    { runtime: null, to: 1980 },
  ])(
    "a remote Rewind after a Seek past the end starts from the end when it is known (runtime: $runtime)",
    async ({ runtime, to }) => {
      api.mock.onGet(/\/Items\/item-1/).reply(200, {
        Id: "item-1",
        Type: "Movie",
        RunTimeTicks: runtime && runtime * 10_000_000,
        UserData: {},
      });
      Object.assign(mockSettings, { forwardSkipTime: 20, rewindSkipTime: 15 });
      mockPlayer.seekTo.mockClear();
      try {
        await openPlayer();
        await tick(1200);
        await act(async () =>
          mockSocketCommands.seekPlayback?.(19_950_000_000),
        );
        await act(async () => mockSocketCommands.rewindPlayback?.());
        expect(mockPlayer.seekTo.mock.calls.flat()).toEqual([1995, to]);
      } finally {
        for (const key of ["forwardSkipTime", "rewindSkipTime"])
          delete (mockSettings as Record<string, unknown>)[key];
      }
    },
  );

  test.each(["inactive", "background"] as const)(
    "a Stop while %s retires the socket hold without updating the route",
    async (appState) => {
      await openPlayer();
      expect(mockSocketCommands.isPlaybackStopped).toBe(false);
      mockRouter.setParams.mockClear();
      const state = AppState.currentState;
      try {
        AppState.currentState = appState;
        await act(async () => mockSocketCommands.stopPlayback?.());
        expect(mockSocketCommands.isPlaybackStopped).toBe(true);
        expect(mockRouter.setParams).not.toHaveBeenCalled();
      } finally {
        AppState.currentState = state;
      }
    },
  );

  // A remote Stop goes back only when there is a screen to go back to, and
  // the page stays up otherwise: the channel's tuner stayed held until the
  // user left it, once the stop report no longer named the stream.
  test("gives a live stream back when a remote Stop leaves the page up", async () => {
    api.mock.onGet(/\/Items\/item-1/).reply(200, {
      Id: "item-1",
      Type: "TvChannel",
      UserData: {},
    });
    mockStreamHold.liveStreamId = "live-1";
    await openPlayer();

    await act(async () => mockSocketCommands.stopPlayback?.());
    await waitFor(() => expect(liveStreamReleases()).toEqual(["live-1"]));

    screen.unmount();
    await waitFor(() => expect(stopReports()).toHaveLength(1));
    await act(async () => {});
    expect(liveStreamReleases()).toEqual(["live-1"]);
  });

  // No answer: the close most likely never reached the server, and nothing
  // else gives the reference back, so the channel's tuner stayed held.
  test("tries a live stream's close again when it got no answer", async () => {
    api.mock.onGet(/\/Items\/item-1/).reply(200, {
      Id: "item-1",
      Type: "TvChannel",
      UserData: {},
    });
    api.mock.onPost(/\/LiveStreams\/Close/).networkErrorOnce();
    mockStreamHold.liveStreamId = "live-1";
    await openPlayer();
    await leavePlayer();

    screen.unmount();
    await waitFor(() => expect(liveStreamReleases()).toHaveLength(2));

    expect(liveStreamReleases()).toEqual(["live-1", "live-1"]);
  });

  // Fast forward and rewind from a headset or the notification went +30 and
  // -10 s whatever the user had set.
  test("hands the session the user's skip settings", async () => {
    Object.assign(mockSettings, { forwardSkipTime: 15, rewindSkipTime: 30 });
    try {
      await openPlayer();

      expect(mockPlayerProps?.sessionSkipSeconds).toEqual({
        forward: 15,
        backward: 30,
      });
    } finally {
      for (const key of ["forwardSkipTime", "rewindSkipTime"])
        delete (mockSettings as Record<string, unknown>)[key];
    }
  });

  describe("on an Android phone, in picture in picture", () => {
    beforeEach(() => stubReactNative({ OS: "android" }));
    afterEach(() => stubReactNative());

    const announceWindow = async (
      nativeEvent: Parameters<
        NonNullable<MpvPlayerViewProps["onPictureInPictureChange"]>
      >[0]["nativeEvent"],
    ) => {
      await act(async () => {
        mockPlayerProps?.onPictureInPictureChange?.({ nativeEvent });
      });
    };
    const enterPictureInPicture = (isActive = true) =>
      announceWindow({ isActive });

    // Android suspends the report timeout while the activity is paused.
    test.each(["Start", "progress"])(
      "a background Stop cancels an unanswered %s before reporting the final position",
      async (kind) => {
        let answer!: () => void;
        const pending = new Promise<void>((resolve) => {
          answer = resolve;
        });
        let signal: Pick<AbortSignal, "aborted"> | undefined;
        let cancelledBeforeStop: boolean | undefined;
        api.mock.onPost(/\/Sessions\/Playing/).reply(async (request) => {
          if (request.url?.endsWith("/Stopped")) {
            cancelledBeforeStop = signal?.aborted;
          } else if (kind === "Start") {
            signal = request.signal;
            await pending;
          }
          return [204];
        });
        if (kind === "progress") {
          mockReportProgress.mockImplementationOnce((_, given) => {
            signal = given;
            return pending;
          });
        }
        const state = AppState.currentState;
        try {
          await openPlayer();
          await announcePlaying();
          await tick(1200);
          expect(signal?.aborted).toBe(false);
          AppState.currentState = "background";
          await act(async () => mockSocketCommands.stopPlayback?.());
          expect(mockPlayer.destroy).toHaveBeenCalled();
          expect(stopReports()).toEqual([
            expect.objectContaining({ PositionTicks: 12_000_000_000 }),
          ]);
          expect(cancelledBeforeStop).toBe(true);
        } finally {
          AppState.currentState = state;
          await act(async () => answer());
        }
      },
    );

    // Nothing else closes the window there: a remote Stop left it up with
    // the last frame once the player was gone.
    test("takes the app out of the window before a remote Stop frees MPV", async () => {
      await openPlayer();
      await enterPictureInPicture();

      await act(async () => mockSocketCommands.stopPlayback?.());

      expect(mockPlayer.stopPictureInPicture).toHaveBeenCalledTimes(1);
      expect(
        mockPlayer.stopPictureInPicture.mock.invocationCallOrder[0],
      ).toBeLessThan(mockPlayer.destroy.mock.invocationCallOrder[0]);
    });

    // Leaving the route stops the player again, and the native side no longer
    // reports the window closed once asked to close it.
    test("closes the window once when the page's removal stops the player again", async () => {
      await openPlayer();
      await enterPictureInPicture();

      await act(async () => mockSocketCommands.stopPlayback?.());
      await act(async () => mockSocketCommands.stopPlayback?.());

      expect(mockPlayer.stopPictureInPicture).toHaveBeenCalledTimes(1);
    });

    // The window opens before its event crosses to JS, and a Stop handled in
    // between left it up. Native knows, and moves nothing without a window.
    test("closes a window whose event has not arrived yet, and ignores that event", async () => {
      await openPlayer();

      await act(async () => mockSocketCommands.stopPlayback?.());
      expect(mockPlayer.stopPictureInPicture).toHaveBeenCalledTimes(1);
      expect(mockPlayer.destroy).toHaveBeenCalled();

      // Native no longer watches the window: nothing would undo this one.
      await enterPictureInPicture();
      expect(mockPipMode).toBe(false);
    });

    // Locking the screen, or Home with picture in picture refused, brings no
    // window: the controls were gone on return until a tap.
    test("puts the controls back as they were when no window followed", async () => {
      await openPlayer();
      expect(mockControlsProps?.showControls).toBe(true);

      await announceWindow({ isActive: false, isExpected: true });
      expect(screen.getByTestId("controls")).not.toBeVisible();
      await fireEvent.press(screen.getByTestId("controls"));
      expect(mockControlsPress).not.toHaveBeenCalled();

      await announceWindow({ isActive: false, isExpected: false });
      expect(screen.getByTestId("controls")).toBeVisible();
      expect(mockControlsProps?.showControls).toBe(true);
      await fireEvent.press(screen.getByTestId("controls"));
      expect(mockControlsPress).toHaveBeenCalledTimes(1);
    });

    // The automatic skips live in them, and mounting them again sets the
    // position back to the route's: the bar went back on return.
    test("keeps the same controls while a window is expected", async () => {
      await openPlayer();
      const mounts = mockControlsMounts;

      await announceWindow({ isActive: false, isExpected: true });
      await announceWindow({ isActive: false, isExpected: false });

      expect(mockControlsMounts).toBe(mounts);
    });

    // A new stream brings a new native view, which never expected a window and
    // so never says that none came.
    test("shows the controls on return when the stream was replaced meanwhile", async () => {
      await openPlayer();
      await announceWindow({ isActive: false, isExpected: true });
      await act(async () => emitAppState("background"));
      mockParams.bitrateValue = "8000000";
      try {
        await screen.rerender(<DirectPlayerPage />);
        await waitFor(() => expect(mockPlayerMounts).toBe(2));
        expect(screen.getByTestId("controls")).not.toBeVisible();

        await act(async () => emitAppState("active"));

        expect(screen.getByTestId("controls")).toBeVisible();
      } finally {
        mockParams.bitrateValue = "";
      }
    });

    test("keeps the controls hidden after a window that did open", async () => {
      await openPlayer();

      await announceWindow({ isActive: false, isExpected: true });
      await announceWindow({ isActive: true });
      expect(screen.queryByTestId("controls")).toBeNull();

      await announceWindow({ isActive: false });
      expect(mockControlsProps?.showControls).toBe(false);
    });

    // Stopped while a window may still open: native says no more, and the page can stay up.
    test.each([
      ["with the app in the background", true],
      ["with another activity on top", false],
    ])(
      "shows the controls on return after a Stop during the wait, %s",
      async (_name, background) => {
        await openPlayer();
        await announceWindow({ isActive: false, isExpected: true });
        if (background) await act(async () => emitAppState("background"));
        await act(async () => mockSocketCommands.stopPlayback?.());
        expect(screen.getByTestId("controls")).not.toBeVisible();

        await act(async () => emitAppState("active"));

        expect(screen.getByTestId("controls")).toBeVisible();
      },
    );

    test("ignores a window expected before the Stop that ended the player", async () => {
      await openPlayer();
      await act(async () => mockSocketCommands.stopPlayback?.());

      // Native no longer watches the activity: nothing would show them again.
      await announceWindow({ isActive: false, isExpected: true });
      expect(screen.getByTestId("controls")).toBeVisible();
    });

    // The alert waits for the viewer, as React Native's own did on Android
    // before the background guard: once playing, nothing else says why the
    // window froze.
    test("says on return that the stream failed in the window", async () => {
      const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      jest.spyOn(console, "error").mockImplementation(() => {});
      await openPlayer();
      await announcePlaying();
      await enterPictureInPicture();
      AppState.currentState = "background";
      await failDecoder();
      expect(alert).not.toHaveBeenCalled();

      AppState.currentState = "active";
      await act(async () => emitAppState("active"));
      await act(async () => emitAppState("active"));

      expect(alert).toHaveBeenCalledTimes(1);
      expect(alert).toHaveBeenCalledWith(
        "player.error",
        "player.an_error_occurred_while_playing_the_video",
      );
    });

    test("keeps quiet on return about a failed stream already replaced", async () => {
      const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      jest.spyOn(console, "error").mockImplementation(() => {});
      await openPlayer();
      await announcePlaying();
      await enterPictureInPicture();
      AppState.currentState = "background";
      await failDecoder();
      mockParams.bitrateValue = "8000000";
      try {
        await screen.rerender(<DirectPlayerPage />);
        await waitFor(() => expect(mockPlayerMounts).toBe(2));

        AppState.currentState = "active";
        await act(async () => emitAppState("active"));

        expect(alert).not.toHaveBeenCalled();
      } finally {
        mockParams.bitrateValue = "";
      }
    });
  });

  // mpv lets go of the file at its end. The controls, which see to the end on
  // screen, are not up while the video is in its window, so nothing ended the
  // session: the window stayed, black, and the server still showed it playing.
  describe("on an iPhone, when the video reaches its end", () => {
    const LAST_TICK = 3399;
    const END_TICKS = LAST_TICK * JELLYFIN_TICKS_PER_SECOND;

    beforeEach(() => {
      stubReactNative();
      mockRouter.back.mockClear();
    });

    const playToTheEnd = async () => {
      await openPlayer();
      await announcePlaying();
      await tick(LAST_TICK);
    };
    /** mpv closed the file, with the video in its window or not. */
    const reachEnd = async (isInPictureInPicture: boolean) => {
      await act(async () => {
        mockPlayerProps?.onPlaybackEnd?.({
          nativeEvent: {
            isInPictureInPicture,
            isPictureInPictureStarting: false,
          },
        });
      });
    };
    const windowIsOpen = async (isActive: boolean) => {
      await act(async () => {
        mockPlayerProps?.onPictureInPictureChange?.({
          nativeEvent: { isActive },
        });
      });
    };
    const returnToTheApp = async () => {
      AppState.currentState = "active";
      await act(async () => emitAppState("active"));
    };
    const expectOneStopAtTheEnd = async () => {
      await waitFor(() =>
        expect(stopReports()).toEqual([
          expect.objectContaining({
            ItemId: "item-1",
            PositionTicks: END_TICKS,
          }),
        ]),
      );
      expect(mockPlayer.destroy).toHaveBeenCalledTimes(1);
    };
    const expectStillPlaying = () => {
      expect(mockPlayer.destroy).not.toHaveBeenCalled();
      expect(mockRouter.back).not.toHaveBeenCalled();
      expect(stopReports()).toHaveLength(0);
    };

    test("in its window, stops once where it ended and leaves the page on return", async () => {
      await playToTheEnd();
      await windowIsOpen(true);
      AppState.currentState = "background";

      await reachEnd(true);
      await expectOneStopAtTheEnd();
      expect(mockRouter.back).not.toHaveBeenCalled();

      await windowIsOpen(false);
      await returnToTheApp();
      await returnToTheApp();
      expect(mockRouter.back).toHaveBeenCalledTimes(1);

      // The page's own removal finds the session already ended.
      await removePlayer();
      await expectOneStopAtTheEnd();
    });

    test("in its window over the app, leaves the page at once", async () => {
      await playToTheEnd();
      await windowIsOpen(true);

      await reachEnd(true);

      await expectOneStopAtTheEnd();
      expect(mockRouter.back).toHaveBeenCalledTimes(1);
    });

    // Going back closes the page on top: the one a link or a notification
    // opened meanwhile. The stopped player leaves once it is back on screen.
    test.each(["background", "active"] as const)(
      "under another page, leaves that page open (app %s)",
      async (state) => {
        await playToTheEnd();
        await windowIsOpen(true);
        AppState.currentState = state;
        mockIsFocused = false;

        await reachEnd(true);
        await returnToTheApp();

        await expectOneStopAtTheEnd();
        expect(mockRouter.back).not.toHaveBeenCalled();
      },
    );

    // AVKit pauses the video, then closes the window.
    test("as the viewer closes the window, stops once where it ended", async () => {
      await playToTheEnd();
      await windowIsOpen(true);
      AppState.currentState = "background";

      await reachEnd(true);
      await act(async () => {
        await mockPlayerProps?.onPlaybackStateChange?.({
          nativeEvent: { isPaused: true, isPlaying: false },
        });
      });
      await windowIsOpen(false);

      await expectOneStopAtTheEnd();
    });

    // The end can come before AVKit says the window is open, and a video that
    // ended on screen still gets a window when the viewer goes home.
    test("before its window opens, stops once the window is there", async () => {
      await playToTheEnd();
      AppState.currentState = "background";
      await reachEnd(false);
      expectStillPlaying();

      await windowIsOpen(true);

      await expectOneStopAtTheEnd();
    });

    test("on its way back from the window, stays in the player", async () => {
      await playToTheEnd();
      await windowIsOpen(true);

      await reachEnd(false);
      await windowIsOpen(false);

      expectStillPlaying();
    });

    test("full screen, keeps the page and its session", async () => {
      await playToTheEnd();
      await reachEnd(false);
      expectStillPlaying();
    });

    test("behind a locked screen with no window, keeps the page and its session", async () => {
      await playToTheEnd();
      AppState.currentState = "background";
      await reachEnd(false);
      await returnToTheApp();
      expectStillPlaying();
    });

    test("full screen with a next episode, leaves that episode's window alone", async () => {
      await playToTheEnd();
      await reachEnd(false);
      mockParams.itemId = "item-2";
      mockParams.playbackPosition = "";
      try {
        await screen.rerender(<DirectPlayerPage />);
        await waitFor(() => expect(startReports()).toHaveLength(2));

        await windowIsOpen(true);

        expect(mockPlayer.destroy).not.toHaveBeenCalled();
        expect(mockRouter.back).not.toHaveBeenCalled();
        expect(stopReports()).toEqual([
          expect.objectContaining({ ItemId: "item-1" }),
        ]);
      } finally {
        mockParams.itemId = "item-1";
        mockParams.playbackPosition = String(RESUME_TICKS);
      }
    });

    // The next episode is asked for before the page has let go of this one's
    // stream, and an end heard in between stopped the page: nothing played.
    // Past that, the view has gone, and React drops what it still sends.
    test.each(["the end", "the window"])(
      "in its window as the next episode is asked for, plays that one (%s last)",
      async (last) => {
        await playToTheEnd();
        await windowIsOpen(true);
        if (last === "the window") await reachEnd(false);
        mockStreamHold.held = true;
        mockParams.itemId = "item-2";
        mockParams.playbackPosition = "";
        try {
          await screen.rerender(<DirectPlayerPage />);
          // Still the outgoing view's handlers, as it was last rendered.
          expect(screen.queryByTestId("mpv-view")).toBeNull();
          if (last === "the window") await windowIsOpen(true);
          else await reachEnd(true);
          await waitFor(() => expect(mockStreamHold.release).toBeDefined());
          await act(async () => mockStreamHold.release?.());

          await waitFor(() => expect(startReports()).toHaveLength(2));
          expect(mockPlayer.destroy).not.toHaveBeenCalled();
          expect(mockRouter.back).not.toHaveBeenCalled();
        } finally {
          mockParams.itemId = "item-1";
          mockParams.playbackPosition = String(RESUME_TICKS);
        }
      },
    );

    // The router shows the switch a few renders after the controls ask for it.
    test.each(["the end", "the window"])(
      "before the route follows a tap on Next, plays that episode (%s last)",
      async (last) => {
        await playToTheEnd();
        await act(async () => mockControlsProps?.onGoToItem?.("item-2"));
        if (last === "the window") {
          await reachEnd(false);
          await windowIsOpen(true);
        } else {
          await windowIsOpen(true);
          await reachEnd(true);
        }
        expectStillPlaying();

        mockParams.itemId = "item-2";
        mockParams.playbackPosition = "";
        try {
          await screen.rerender(<DirectPlayerPage />);
          await waitFor(() => expect(startReports()).toHaveLength(2));
          expect(mockPlayer.destroy).not.toHaveBeenCalled();
          expect(mockRouter.back).not.toHaveBeenCalled();
        } finally {
          mockParams.itemId = "item-1";
          mockParams.playbackPosition = String(RESUME_TICKS);
        }
      },
    );

    test("after a remote Stop, does nothing more", async () => {
      await playToTheEnd();
      await windowIsOpen(true);
      await act(async () => mockSocketCommands.stopPlayback?.());

      await reachEnd(true);

      await expectOneStopAtTheEnd();
      expect(mockRouter.back).not.toHaveBeenCalled();
    });
  });

  describe("on TV, where the controls re-negotiate the stream through the page", () => {
    beforeEach(() => stubReactNative({ isTV: true }));
    afterEach(() => stubReactNative());

    // The server hands an MP4's own subtitle over with a size in every line
    // that is several times too big; an SRT next to it keeps its italics.
    test("leaves out the styles only of an MP4's own subtitle", async () => {
      const files = { 2: "/2/Stream.srt", 3: "/3/Stream.srt" };
      mockMediaStreams = ([2, 3] as const).map((Index) => ({
        Type: "Subtitle",
        Index,
        Codec: Index === 2 ? "mov_text" : "subrip",
        IsTextSubtitleStream: true,
        DeliveryMethod: "External",
        DeliveryUrl: files[Index],
      }));
      const embedded = mockPlayer.getSubtitleTracks.getMockImplementation();
      mockPlayer.getSubtitleTracks.mockResolvedValue(
        ([2, 3] as const).map((id) => ({
          id,
          external: true,
          externalFilename: `https://jellyfin.example.com${files[id]}`,
        })),
      );
      try {
        await openPlayer();
        await act(async () => {
          mockPlayerProps?.onTracksReady?.({ nativeEvent: {} } as Parameters<
            NonNullable<MpvPlayerViewProps["onTracksReady"]>
          >[0]);
        });

        for (const [picked, mode] of [
          [2, "strip"],
          [3, "no"],
        ] as const) {
          await act(async () =>
            mockControlsProps?.onSubtitleIndexChange?.(picked),
          );
          await waitFor(() =>
            expect(mockSetSubtitleAssOverride).toHaveBeenLastCalledWith(mode),
          );
          expect(mockPlayer.setSubtitleTrack).toHaveBeenLastCalledWith(picked);
        }
      } finally {
        mockPlayer.getSubtitleTracks.mockImplementation(embedded);
        mockMediaStreams = [];
      }
    });

    // The remote's keys go to JS on TV. An active session took Play/Pause
    // again and undid the toggle.
    test("leaves background playback off", async () => {
      await openPlayer();

      expect(mockPlayerProps?.backgroundPlayback).toBe(false);
    });

    test("restarts from the start position when the bitrate changes before MPV has a position", async () => {
      await openPlayer();
      await act(async () => mockControlsProps?.onBitrateChange?.(4_000_000));

      expect(restartPosition()).toBe(String(RESUME_TICKS));
    });

    test("restarts from the start position when the audio track of a transcode changes before MPV has a position", async () => {
      mockTranscodingUrl = "/videos/item-1/master.m3u8";
      await openPlayer();
      await act(async () => mockControlsProps?.onAudioIndexChange?.(2));

      expect(restartPosition()).toBe(String(RESUME_TICKS));
    });

    test("keeps the source on a route writeback and resumes there after a subtitle refresh", async () => {
      const streamModule = jest.requireMock<
        typeof import("@/utils/jellyfin/media/getStreamUrl")
      >("@/utils/jellyfin/media/getStreamUrl");
      const getStreamUrl = jest.spyOn(streamModule, "getStreamUrl");
      await openPlayer();
      await announceTracks();
      const source = mockPlayerProps?.source;
      expect(source?.startPosition).toBe(1158);

      await tick(1200);
      const written = mockRouter.setParams.mock.calls.at(-1)?.[0];
      expect(written).toEqual({ playbackPosition: "12000000000" });
      mockParams.playbackPosition = written.playbackPosition;
      try {
        await screen.rerender(<DirectPlayerPage />);
        expect(mockPlayerProps?.source).toBe(source);
        expect(getStreamUrl).toHaveBeenCalledTimes(1);

        mockStreamHold.held = true;
        let refreshing: Promise<unknown> | undefined;
        await act(async () => {
          refreshing = mockControlsProps?.onRefreshSubtitleTracks?.();
        });
        expect(screen.queryByTestId("mpv-view")).toBeNull();
        await act(async () => {
          mockStreamHold.release?.();
          await refreshing;
        });
        expect(mockPlayerMounts).toBe(2);
        expect(mockPlayerProps?.source?.startPosition).toBe(1200);
        expect(getStreamUrl.mock.calls[1][0].startTimeTicks).toBe(
          12_000_000_000,
        );
        await announceTracks();
        expect(mockPlayer.seekTo).not.toHaveBeenCalled();
        await waitFor(() => expect(startReports()).toHaveLength(2));
        expect(JSON.parse(startReports()[1].data).PositionTicks).toBe(
          12_000_000_000,
        );
        await tick(0);
        await leavePlayer();
        expect(stopReports()[0].PositionTicks).toBe(12_000_000_000);
      } finally {
        mockParams.playbackPosition = String(RESUME_TICKS);
      }
    });

    // The server counts one reference per negotiation, and a shared channel
    // keeps its LiveStreamId across them: a stream negotiated again in place
    // and never given back held the tuner after the last viewer had left.
    test("gives back the live stream of every negotiation when the subtitles are refreshed", async () => {
      api.mock.onGet(/\/Items\/item-1/).reply(200, {
        Id: "item-1",
        Type: "TvChannel",
        UserData: {},
      });
      mockStreamHold.liveStreamId = "live-1";
      await openPlayer();
      await act(async () => {
        await mockControlsProps?.onRefreshSubtitleTracks?.();
      });
      await leavePlayer();

      screen.unmount();
      await waitFor(() => expect(liveStreamReleases()).toHaveLength(2));

      expect(liveStreamReleases()).toEqual(["live-1", "live-1"]);
    });

    // A remote Stop leaves the page up when there is no screen to go back
    // to. A refresh it overtook came back with a stream that played again
    // after the Stop and held the channel's tuner until the page was left.
    test("neither plays nor holds a stream negotiated past a remote Stop", async () => {
      api.mock.onGet(/\/Items\/item-1/).reply(200, {
        Id: "item-1",
        Type: "TvChannel",
        UserData: {},
      });
      mockStreamHold.liveStreamId = "live-1";
      await openPlayer();
      const mounts = mockPlayerMounts;
      mockStreamHold.held = true;

      // One act for the whole refresh, which straddles the Stop: its state
      // updates must not land outside it.
      await act(async () => {
        const refreshing = mockControlsProps?.onRefreshSubtitleTracks?.();
        while (!mockStreamHold.release) {
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        mockSocketCommands.stopPlayback?.();
        mockStreamHold.release();
        await refreshing;
      });

      expect(liveStreamReleases()).toEqual(["live-1", "live-1"]);
      expect(mockPlayerMounts).toBe(mounts);
    });

    describe("a remote with separate Play and Pause keys", () => {
      const press = (playing: boolean) =>
        act(async () => mockControlsProps?.setPlayback?.(playing));

      beforeEach(async () => {
        await openPlayer();
        await announcePlaying();
        mockPlayer.play.mockClear();
        mockPlayer.pause.mockClear();
      });

      test("Pause pressed twice pauses, and never plays", async () => {
        await press(false);
        await press(false);

        expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
        expect(mockPlayer.play).not.toHaveBeenCalled();
      });

      test("Play pressed twice on a paused film plays, and never pauses", async () => {
        await announcePaused();
        await press(true);
        await press(true);

        expect(mockPlayer.play).toHaveBeenCalledTimes(1);
        expect(mockPlayer.pause).not.toHaveBeenCalled();
      });
    });

    describe("the Pause key while the film still opens", () => {
      const press = (playing: boolean) =>
        act(async () => mockControlsProps?.setPlayback?.(playing));
      const loaderShown = () => screen.queryByTestId("loader") !== null;

      beforeEach(() => {
        const loader = jest.requireMock<{ Loader: () => React.ReactNode }>(
          "@/components/Loader",
        );
        jest
          .spyOn(loader, "Loader")
          .mockImplementation(() => <View testID='loader' />);
        mockPlayer.play.mockClear();
        mockPlayer.pause.mockClear();
      });

      test("pauses it, and shows the picture once the file is open", async () => {
        await openPlayer();
        await press(false);
        await press(false);

        expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
        // mpv's own start, told late.
        await announceState({
          isPaused: false,
          isPlaying: true,
          isRequested: false,
        });
        expect(mockControlsProps?.isPlaying).toBe(false);
        await announceState({ isReadyToSeek: true, isPaused: true });

        expect(mockControlsProps?.isPlaying).toBe(false);
        expect(loaderShown()).toBe(false);
        expect(mockPlayer.play).not.toHaveBeenCalled();
      });

      // Nothing else would lift the loader: the file is open already.
      test("shows the picture when pressed between ready and playing", async () => {
        await openPlayer();
        await announceState({ isReadyToSeek: true });
        await press(false);
        await announcePaused();

        expect(loaderShown()).toBe(false);
        expect(mockControlsProps?.isPlaying).toBe(false);
      });

      test("Play pressed next plays it", async () => {
        await openPlayer();
        await press(false);
        await press(true);
        await announcePlaying();
        await announceState({ isReadyToSeek: true, isPaused: false });

        expect(mockPlayer.play).toHaveBeenCalledTimes(1);
        expect(mockControlsProps?.isPlaying).toBe(true);
      });
    });

    // The play button has the focus as the film opens: a second OK on the film
    // lands on it.
    describe("OK on Android TV's play button while the film still opens", () => {
      const pressOk = () =>
        act(async () =>
          (
            mockControlsProps?.onPlayButtonPress ??
            mockControlsProps?.togglePlay
          )?.(),
        );

      beforeEach(async () => {
        stubReactNative({ OS: "android", isTV: true });
        await openPlayer();
        mockPlayer.play.mockClear();
        mockPlayer.pause.mockClear();
      });
      afterEach(() => stubReactNative());

      // mpv says it plays before its file is open, ExoPlayer once it shows it.
      const openings: [string, MpvOnPlaybackStateChangePayload][] = [
        ["mpv", { isPaused: false, isPlaying: true, isRequested: true }],
        ["ExoPlayer", { isPaused: false }],
      ];

      test.each(openings)("does nothing with %s", async (_player, opening) => {
        await announceState(opening);
        await pressOk();
        await pressOk();

        expect(mockPlayer.pause).not.toHaveBeenCalled();
        expect(mockPlayer.play).not.toHaveBeenCalled();
      });

      test.each(openings)(
        "pauses with %s once the file is open",
        async (_player, opening) => {
          await announceState(opening);
          await announceState({ isReadyToSeek: true });
          await announcePlaying();
          await pressOk();

          expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
        },
      );

      // The player keeps the file it has open, and says nothing more of it.
      test("still pauses after the same address is handed again", async () => {
        await announceState({ isReadyToSeek: true });
        await announcePlaying();
        const source = mockPlayerProps?.source;
        await act(async () => {
          await mockControlsProps?.onRefreshSubtitleTracks?.();
        });
        expect(mockPlayerProps?.source).not.toBe(source);
        expect(mockPlayerProps?.source?.url).toBe(source?.url);
        await pressOk();

        expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
      });

      // A remote file keeps its address, but the player is taken down while the
      // server answers: the new one opens it again.
      test.each(openings)(
        "does nothing with %s while a new player opens the same address",
        async (_player, opening) => {
          await announceState({ isReadyToSeek: true });
          await announcePlaying();
          const url = mockPlayerProps?.source?.url;
          const mounts = mockPlayerMounts;
          mockStreamHold.held = true;
          let refreshing: Promise<unknown> | undefined;
          await act(async () => {
            refreshing = mockControlsProps?.onRefreshSubtitleTracks?.();
          });
          await act(async () => {
            mockStreamHold.release?.();
            await refreshing;
          });
          expect(mockPlayerMounts).toBe(mounts + 1);
          expect(mockPlayerProps?.source?.url).toBe(url);
          await announceState(opening);
          await pressOk();
          expect(mockPlayer.pause).not.toHaveBeenCalled();

          await announceState({ isReadyToSeek: true });
          await pressOk();
          expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
        },
      );

      test.each(openings)(
        "lifts the Pause key's pause with %s once the file is open",
        async (_player, opening) => {
          await announceState(opening);
          await act(async () => mockControlsProps?.setPlayback?.(false));
          await pressOk();
          expect(mockPlayer.play).not.toHaveBeenCalled();

          await announceState({ isReadyToSeek: true });
          await pressOk();

          expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
          expect(mockPlayer.play).toHaveBeenCalledTimes(1);
          expect(mockControlsProps?.isPlaying).toBe(true);
        },
      );
    });

    test("restarts from where playback is once MPV has reported a position", async () => {
      await openPlayer();
      await tick(1200);
      await act(async () => mockControlsProps?.onBitrateChange?.(4_000_000));

      expect(restartPosition()).toBe("12000000000");
    });

    describe.each([
      ["quality", () => mockControlsProps?.onBitrateChange?.(4_000_000)],
      [
        "transcoded audio track",
        () => mockControlsProps?.onAudioIndexChange?.(2),
      ],
      [
        "burned in subtitle",
        () => mockControlsProps?.onSubtitleIndexChange?.(3),
      ],
    ])("a %s change", (_change, reload) => {
      beforeEach(() => {
        mockTranscodingUrl = "/videos/item-1/master.m3u8";
        mockMediaStreams = [
          {
            Type: "Subtitle",
            Index: 3,
            Codec: "PGSSUB",
            DeliveryMethod: "Encode",
            IsTextSubtitleStream: false,
          },
        ];
      });

      test("asks for a paused film to stay paused", async () => {
        await openPlayer();
        await announcePlaying();
        await announcePaused();
        await act(async () => reload());

        expect(restartParam("paused")).toBe("true");
      });

      test("asks for nothing of the kind while the film plays or loads", async () => {
        await openPlayer();
        await act(async () => reload());
        await announcePlaying();
        await act(async () => reload());

        expect(
          mockRouter.replace.mock.calls.map(([href]) =>
            String(href).includes("paused"),
          ),
        ).toEqual([false, false]);
      });
    });

    // What holds the next episode and "Still watching?" off at the end.
    describe("a pause of the viewer's", () => {
      const pressPlayPause = () =>
        act(async () => mockControlsProps?.togglePlay());

      test.each([
        ["the remote", pressPlayPause],
        [
          "another device",
          () => act(async () => void mockSocketCommands.togglePlay?.()),
        ],
      ])("from %s lasts until playback resumes", async (_name, toggle) => {
        await openPlayer();
        await announcePlaying();
        expect(mockControlsProps?.staysPaused).toBe(false);
        await toggle();
        await announcePaused();
        await tick(1200);
        expect(mockControlsProps?.staysPaused).toBe(true);
        await toggle();

        expect(mockControlsProps?.staysPaused).toBe(false);
      });

      test.each([
        ["the controls", () => mockControlsProps?.seek(600_000)],
        [
          "another device",
          () => mockSocketCommands.seekPlayback?.(6_000_000_000),
        ],
        [
          "another device's skip",
          () => mockSocketCommands.fastForwardPlayback?.(),
        ],
      ])("covers a seek from %s", async (_name, seek) => {
        await openPlayer();
        await announcePlaying();
        await act(async () => seek());
        expect(mockControlsProps?.staysPaused).toBe(false);
        await announcePaused();
        await act(async () => seek());

        expect(mockControlsProps?.staysPaused).toBe(true);
      });

      // The remote's Pause key, before the first picture: the film opens paused.
      test.each([
        ["its file is open", true],
        ["its file is still opening", false],
      ])("counts while the film loads and %s", async (_name, isOpen) => {
        await openPlayer();
        if (isOpen) await announceState({ isReadyToSeek: true });
        expect(mockControlsProps?.staysPaused).toBe(false);
        await act(async () => mockControlsProps?.setPlayback?.(false));

        expect(mockControlsProps?.staysPaused).toBe(true);
      });

      // mpv pauses on the last picture, ExoPlayer says it ended: both send this.
      test("is not the engine's own at the end", async () => {
        await openPlayer();
        await announcePlaying();
        await announcePaused();

        expect(mockControlsProps?.staysPaused).toBe(false);
      });

      // Another quality or track is a new page, which opens paused.
      test("holds on the page of a reload until playback resumes", async () => {
        mockParams.paused = "true";
        try {
          await openPlayer();
          await announceState({ isReadyToSeek: true, isPaused: true });
          await tick(1200);
          expect(mockControlsProps?.staysPaused).toBe(true);
          await pressPlayPause();

          expect(mockControlsProps?.staysPaused).toBe(false);
        } finally {
          mockParams.paused = "";
        }
      });

      // Pause, play, pause at once: mpv reports the play after the last pause.
      test("outlasts a play mpv reports too late", async () => {
        await openPlayer();
        await announcePlaying();
        await pressPlayPause();
        await announceState({
          isPaused: false,
          isPlaying: true,
          isRequested: false,
        });
        await announcePaused();

        expect(mockControlsProps?.staysPaused).toBe(true);
      });

      // On Apple TV mpv starts again unpaused, and says so before it is asked to.
      test("does not follow to the next item", async () => {
        await openPlayer();
        await announcePlaying();
        await pressPlayPause();
        await announcePaused();
        expect(mockControlsProps?.staysPaused).toBe(true);
        mockParams.itemId = "item-2";
        try {
          await screen.rerender(<DirectPlayerPage />);
          await waitFor(() => expect(mockPlayerMounts).toBe(2));
          await announceState({
            isPaused: false,
            isPlaying: true,
            isRequested: false,
          });

          expect(mockControlsProps?.staysPaused).toBe(false);
        } finally {
          mockParams.itemId = "item-1";
        }
      });

      // A headset or the lock screen; ExoPlayer never sends isRequested.
      test.each([
        ["mpv", { isRequested: true }],
        ["ExoPlayer", {}],
      ])("ends with a play %s was asked for elsewhere", async (_name, sent) => {
        await openPlayer();
        await announcePlaying();
        await pressPlayPause();
        await announcePaused();
        await announceState({ isPaused: false, isPlaying: true, ...sent });

        expect(mockControlsProps?.staysPaused).toBe(false);
      });
    });

    // At 2x the last position can be too far from the end to tell.
    test("hands the controls the end the player reports", async () => {
      await openPlayer();
      await announcePlaying();
      await tick(RUNTIME_TICKS / 10_000_000 - 1.9);
      expect(mockControlsProps?.hasEnded).toBe(false);
      await act(async () =>
        mockPlayerProps?.onPlaybackEnd?.({
          nativeEvent: {
            isInPictureInPicture: false,
            isPictureInPictureStarting: false,
          },
        }),
      );

      expect(mockControlsProps?.hasEnded).toBe(true);
    });

    // Only its answer may: the episode went on playing behind the question.
    test("another device resumes nothing under Still watching?", async () => {
      await openPlayer();
      await announcePlaying();
      await announcePaused();
      const { isAskingRef } = mockControlsProps ?? {};
      if (isAskingRef) isAskingRef.current = true;
      mockPlayer.play.mockClear();
      await act(async () => void mockSocketCommands.togglePlay?.());
      expect(mockPlayer.play).not.toHaveBeenCalled();
      if (isAskingRef) isAskingRef.current = false;
      await act(async () => void mockSocketCommands.togglePlay?.());

      expect(mockPlayer.play).toHaveBeenCalledTimes(1);
    });

    test("a paused film stays paused through a subtitle refresh", async () => {
      await openPlayer();
      await announcePlaying();
      await announcePaused();
      mockStreamHold.held = true;
      let refreshing: Promise<unknown> | undefined;
      await act(async () => {
        refreshing = mockControlsProps?.onRefreshSubtitleTracks?.();
      });
      await act(async () => {
        mockStreamHold.release?.();
        await refreshing;
      });

      expect(mockPlayerMounts).toBe(2);
      expect(mockPlayerProps?.source?.autoplay).toBe(false);
    });
  });

  // The phone menu took the position from the route, which is where the video
  // was launched for the first 30 s: a change at 11 s of a video started from
  // the beginning asked the server for 0 again.
  describe("on a phone, where the menu re-negotiates the stream", () => {
    beforeEach(() => {
      // The phone controls show their real playback menu here.
      const phoneControls = jest.requireMock<{
        Controls: (props: ControlsProps) => React.ReactNode;
      }>("@/components/video-player/controls/Controls");
      jest.spyOn(phoneControls, "Controls").mockImplementation((props) => {
        mockControlsProps = props;
        return <DropdownView />;
      });
      mockSettings.subtitleSize = 1;
      mockTranscodingUrl = "/videos/item-1/master.m3u8";
      mockMediaStreams = [
        { Type: "Audio", Index: 1, Codec: "aac", DisplayTitle: "English" },
        { Type: "Audio", Index: 2, Codec: "aac", DisplayTitle: "French" },
        {
          Type: "Subtitle",
          Index: 3,
          Codec: "PGSSUB",
          DeliveryMethod: "Encode",
          IsTextSubtitleStream: false,
          DisplayTitle: "Burned in",
        },
      ];
    });

    afterEach(() => {
      mockPhoneMenuGroups = [];
      delete mockSettings.subtitleSize;
      mockParams.playbackPosition = String(RESUME_TICKS);
      mockParams.bitrateValue = "";
      mockParams.paused = "";
    });

    /** Opens the player and has mpv list the tracks the menu offers. */
    const openWithMenu = async () => {
      await openPlayer();
      await act(async () => {
        mockPlayerProps?.onTracksReady?.({ nativeEvent: {} } as Parameters<
          NonNullable<MpvPlayerViewProps["onTracksReady"]>
        >[0]);
      });
    };

    const pickInMenu = async (section: string, value: string) => {
      const option = mockPhoneMenuGroups
        .find((group) => group.title === `player.menu.${section}`)
        ?.options.find((o) => "value" in o && o.value === value);
      if (!option || !("onPress" in option))
        throw new Error(`no ${value} row in ${section}`);
      await act(async () => option.onPress?.());
    };

    describe.each([
      ["quality", "quality", "4000000"],
      ["transcoded audio track", "audio", "2"],
      ["burned in subtitle", "subtitles", "3"],
    ])("a %s change", (_change, section, value) => {
      test.each([
        ["the beginning", 0, 11],
        ["the middle", RESUME_TICKS, 1200],
      ])(
        "restarts where playback is in a video started from %s",
        async (_start, startTicks, seconds) => {
          mockParams.playbackPosition = String(startTicks);
          await openWithMenu();
          await tick(seconds);
          await pickInMenu(section, value);

          expect(restartPosition()).toBe(
            String(seconds * JELLYFIN_TICKS_PER_SECOND),
          );
        },
      );

      test("restarts from the start position before MPV has a position", async () => {
        await openWithMenu();
        await tick(0);
        await pickInMenu(section, value);

        expect(restartPosition()).toBe(String(RESUME_TICKS));
      });
    });

    test("restarts where a paused video stands", async () => {
      await openWithMenu();
      await tick(1200);
      await act(async () => {
        await mockPlayerProps?.onPlaybackStateChange?.({
          nativeEvent: { isPaused: true, isPlaying: false },
        } as Parameters<
          NonNullable<MpvPlayerViewProps["onPlaybackStateChange"]>
        >[0]);
      });
      await pickInMenu("quality", "4000000");

      expect(restartPosition()).toBe("12000000000");
    });

    // The scrubber moves the position itself, before MPV reports it.
    test("restarts where the scrubber was just dropped", async () => {
      await openWithMenu();
      await tick(1200);
      await act(async () => {
        mockControlsProps?.progress.set(600_000);
        mockControlsProps?.seek(600_000);
      });
      await pickInMenu("quality", "4000000");

      expect(restartPosition()).toBe("6000000000");
    });

    /** Follows the route the menu asked for: a new page, a new MPV. */
    const followRestart = async () => {
      mockParams.playbackPosition = restartPosition() ?? "";
      mockParams.bitrateValue = restartParam("bitrateValue") ?? "";
      mockParams.paused = restartParam("paused") ?? "";
      mockRouter.replace.mockClear();
      await screen.unmount();
      await waitFor(() => expect(stopReports()).toHaveLength(1));
      extraStopAttempts.push(stopReports()[0].PlaySessionId);
      await render(<DirectPlayerPage />);
      await waitFor(() => expect(startReports()).toHaveLength(2));
    };

    test("keeps the position through two changes in a row", async () => {
      mockParams.playbackPosition = "0";
      await openWithMenu();
      await tick(11);
      await pickInMenu("quality", "4000000");
      await followRestart();
      await pickInMenu("quality", "8000000");

      expect(restartPosition()).toBe("110000000");
    });

    test.each([
      ["quality", "quality", "4000000"],
      ["transcoded audio track", "audio", "2"],
      ["burned in subtitle", "subtitles", "3"],
    ])(
      "keeps a paused video paused through a %s change",
      async (_change, section, value) => {
        await openWithMenu();
        await announcePlaying();
        await tick(1200);
        await announcePaused();
        await pickInMenu(section, value);
        await followRestart();

        expect(mockPlayerProps?.source).toMatchObject({
          autoplay: false,
          startPosition: 1200,
        });
      },
    );

    test.each([
      ["plays", announcePlaying],
      ["is still loading", async () => {}],
      [
        "plays again after a pause",
        async () => {
          await announcePaused();
          await announcePlaying();
        },
      ],
    ])("goes on playing when the video %s", async (_state, reachState) => {
      await openWithMenu();
      await reachState();
      await pickInMenu("quality", "4000000");
      await followRestart();

      expect(mockPlayerProps?.source?.autoplay).toBe(true);
      expect(JSON.parse(startReports()[1].data).IsPaused).toBe(false);
    });

    describe("once a paused video has its new quality", () => {
      const loaderShown = () => screen.queryByTestId("loader") !== null;

      beforeEach(async () => {
        const loader = jest.requireMock<{ Loader: () => React.ReactNode }>(
          "@/components/Loader",
        );
        jest
          .spyOn(loader, "Loader")
          .mockImplementation(() => <View testID='loader' />);
        await openWithMenu();
        await announcePlaying();
        await tick(1200);
        await announcePaused();
        mockReportProgress.mockClear();
        await pickInMenu("quality", "4000000");
        await followRestart();
      });

      // On iOS mpv starts unpaused, and says so before the pause it opens with.
      const announceStart = () =>
        announceState({ isPaused: false, isPlaying: true, isRequested: false });

      const pressOnScreen = () =>
        act(async () => mockSocketCommands.togglePlay?.());

      const announceLate = (isPaused: boolean) =>
        announceState({ isPaused, isPlaying: !isPaused, isRequested: false });

      const openFile = async () => {
        await announceStart();
        await announcePaused();
        await announceState({ isReadyToSeek: true });
        await announceState({ isLoading: false });
        await tick(1200);
      };

      test("never tells the server that it plays", async () => {
        await openFile();

        expect(JSON.parse(startReports()[1].data)).toMatchObject({
          IsPaused: true,
          PositionTicks: 12_000_000_000,
        });
        await waitFor(() => expect(mockReportProgress).toHaveBeenCalled());
        expect(
          mockReportProgress.mock.calls.filter(
            ([info]) => (info as { IsPaused?: boolean }).IsPaused !== true,
          ),
        ).toEqual([]);
      });

      // Only a "playing" lifted the loader, and none comes here.
      test("shows the picture once the file is open", async () => {
        await announceStart();
        await announcePaused();
        expect(loaderShown()).toBe(true);
        await announceState({ isReadyToSeek: true });

        expect(loaderShown()).toBe(false);
      });

      // It goes to the player without the page. mpv tells nothing of a play
      // that caught up with the pause the stream opens with.
      test.each([
        ["told", [announceStart, announcePaused, announcePlaying]],
        ["not told", [announcePlaying]],
      ])(
        "hears a play from a headset while the file still opens, %s by mpv",
        async (_told, events) => {
          for (const announce of events) await announce();
          await announceState({ isReadyToSeek: true });
          await waitFor(() =>
            expect(mockReportProgress).toHaveBeenLastCalledWith(
              expect.objectContaining({ IsPaused: false }),
              expect.anything(),
            ),
          );
          await pickInMenu("quality", "8000000");

          expect(restartParam("paused")).toBeNull();
        },
      );

      // The headset's play, then its pause just as the file opens: the page
      // hears both in one go.
      test("hears a pause that comes right behind the open file", async () => {
        await act(async () => {
          for (const nativeEvent of [
            { isPaused: false, isPlaying: true },
            { isReadyToSeek: true },
            { isPaused: true, isPlaying: false },
          ])
            void mockPlayerProps?.onPlaybackStateChange?.({
              nativeEvent,
            } as Parameters<
              NonNullable<MpvPlayerViewProps["onPlaybackStateChange"]>
            >[0]);
        });
        await pickInMenu("quality", "8000000");

        expect(restartParam("paused")).toBe("true");
      });

      // Play on screen, then pause on the headset. mpv tells nothing of a
      // play and a pause it got before its first file.
      test.each([
        ["told", [announcePlaying, announcePaused]],
        ["not told", []],
      ])(
        "follows a player paused again while the file still opens, %s by mpv",
        async (_told, events) => {
          await act(async () => mockSocketCommands.togglePlay?.());
          for (const announce of events) await announce();
          await announceState({ isReadyToSeek: true });
          await waitFor(() =>
            expect(mockReportProgress).toHaveBeenLastCalledWith(
              expect.objectContaining({ IsPaused: true }),
              expect.anything(),
            ),
          );
          await pickInMenu("quality", "8000000");

          expect(restartParam("paused")).toBe("true");
        },
      );

      // A headset's play or pause goes to the player without the page.
      test.each([
        ["played", [announcePlaying], null],
        ["played then paused", [announcePlaying, announcePaused], "true"],
        ["left alone", [], "true"],
        // mpv says the first of the two once the second is asked for.
        [
          "played on screen then paused",
          [pressOnScreen, () => announceLate(false), announcePaused],
          "true",
        ],
        [
          "played, paused on screen then played",
          [
            announcePlaying,
            pressOnScreen,
            () => announceLate(true),
            announcePlaying,
          ],
          null,
        ],
      ])(
        "takes a film %s while the file still opens through a second change",
        async (_what, events, paused) => {
          await announceStart();
          await announcePaused();
          for (const announce of events) await announce();
          await pickInMenu("quality", "8000000");

          expect(restartParam("paused")).toBe(paused);
        },
      );

      test("takes no play from what mpv says as it starts", async () => {
        await announceStart();
        await pickInMenu("quality", "8000000");

        expect(restartParam("paused")).toBe("true");
      });

      test("keeps a play on screen that mpv has not caught up with", async () => {
        await act(async () => mockSocketCommands.togglePlay?.());
        await announceState({
          isPaused: true,
          isPlaying: false,
          isRequested: false,
        });
        await pickInMenu("quality", "8000000");

        expect(restartParam("paused")).toBeNull();
      });

      // The pause the stream opens with was on its way to the page already.
      test("keeps a play on screen that crosses the opening pause", async () => {
        await announceStart();
        await act(async () => mockSocketCommands.togglePlay?.());
        await announceState({
          isPaused: true,
          isPlaying: false,
          isRequested: true,
        });
        await pickInMenu("quality", "8000000");

        expect(restartParam("paused")).toBeNull();
      });

      // mpv hands out the open file before a change of its pause, so the
      // "playing" can still be on its way.
      test("keeps a play on screen when the open file is told first", async () => {
        await act(async () => mockSocketCommands.togglePlay?.());
        await announceState({ isReadyToSeek: true, isPaused: false });
        await pickInMenu("quality", "8000000");

        expect(restartParam("paused")).toBeNull();
      });

      test("keeps the pause through a second change", async () => {
        await openFile();
        await pickInMenu("quality", "8000000");

        expect(restartParam("paused")).toBe("true");
      });

      test.each([
        ["once the file is open", openFile],
        [
          "while the file still opens",
          async () => {
            await announceStart();
            await announcePaused();
          },
        ],
      ])("plays when asked to %s", async (_when, reachState) => {
        await reachState();
        await act(async () => mockSocketCommands.togglePlay?.());
        await announcePlaying();
        await announceState({ isReadyToSeek: true });

        expect(mockPlayer.play).toHaveBeenCalled();
        expect(loaderShown()).toBe(false);
        await waitFor(() =>
          expect(mockReportProgress).toHaveBeenLastCalledWith(
            expect.objectContaining({ IsPaused: false }),
            expect.anything(),
          ),
        );
      });
    });

    // A channel has no position to come back to: it rejoins the live edge.
    test("rejoins live television at the live edge", async () => {
      api.mock
        .onGet(/\/Items\/item-1/)
        .reply(200, { Id: "item-1", Type: "TvChannel" });
      mockParams.playbackPosition = "";
      await openWithMenu();
      await tick(45);
      await pickInMenu("quality", "4000000");
      await followRestart();

      expect(mockPlayerProps?.source?.startPosition ?? 0).toBe(0);
    });
  });

  // A server that names tracks from the file name (AIOStreams serving a debrid
  // link) lists one audio stream for a MULTi release; mpv finds them all once
  // the file is open.
  describe("on TV, when mpv finds audio tracks the server does not list", () => {
    beforeEach(() => {
      stubReactNative({ isTV: true });
      mockMediaStreams = [
        { Type: "Video", Index: 0 },
        { Type: "Audio", Index: 1, Language: "fre" },
      ] as MediaStream[];
      mockAudioTracks = [
        { id: 1, lang: "fre" },
        { id: 2, lang: "eng" },
      ];
    });
    afterEach(() => stubReactNative());

    /** What the native view sends once mpv has read the file's track list. */
    const tracksReady = async () => {
      await act(async () => {
        mockPlayerProps?.onTracksReady?.({ nativeEvent: {} } as Parameters<
          NonNullable<MpvPlayerViewProps["onTracksReady"]>
        >[0]);
      });
      await waitFor(() => expect(mockPlayer.getAudioTracks).toHaveBeenCalled());
    };

    test("switches mpv to a track only it found and hands its language to the automatic subtitle, without a reload", async () => {
      await openPlayer();
      await tracksReady();
      await waitFor(() => expect(mockAutoSubtitle?.audioLanguage).toBe("fre"));

      await act(async () =>
        mockControlsProps?.onAudioIndexChange?.(PLAYER_AUDIO_INDEX_BASE + 1),
      );

      expect(mockPlayer.setAudioTrack).toHaveBeenCalledWith(2);
      expect(mockRouter.replace).not.toHaveBeenCalled();
      await waitFor(() => expect(mockAutoSubtitle?.audioLanguage).toBe("eng"));
    });

    // The route carries English, which is in no list until mpv answers: the
    // automatic subtitle would take the server's default, French, for it.
    describe("and the route carries one of them", () => {
      const list = mockPlayer.getAudioTracks.getMockImplementation();
      beforeEach(() => {
        mockParams.audioIndex = String(PLAYER_AUDIO_INDEX_BASE + 1);
      });
      afterEach(() => {
        mockParams.audioIndex = "";
        mockPlayer.getAudioTracks.mockImplementation(list);
      });

      test("holds the automatic subtitle of a mute until mpv lists it", async () => {
        const found = mockAudioTracks;
        mockAudioTracks = [];
        await openPlayer();
        await tracksReady();
        expect(mockAutoSubtitle?.awaitsAudioLanguage).toBe(true);

        mockAudioTracks = found;
        await tracksReady();

        await waitFor(() =>
          expect(mockAutoSubtitle?.awaitsAudioLanguage).toBe(false),
        );
        expect(mockAutoSubtitle?.audioLanguage).toBe("eng");
      });

      // mpv then plays the server's default.
      test("lets the automatic subtitle act when mpv fails to list them", async () => {
        mockPlayer.getAudioTracks.mockImplementation(async () => {
          throw new Error("no list");
        });
        await openPlayer();
        await tracksReady();

        await waitFor(() =>
          expect(mockAutoSubtitle?.awaitsAudioLanguage).toBe(false),
        );
        expect(mockAutoSubtitle?.audioLanguage).toBe("fre");
      });
    });

    // The route's index comes from the stream's own list, which can hold more
    // than the item's. Only a track the server never listed is kept from it.
    test.each([
      ["a track only the stream lists", 2, 2],
      [
        "no track for one only mpv found",
        PLAYER_AUDIO_INDEX_BASE + 1,
        undefined,
      ],
    ])("asks the server for %s", async (_, routed, asked) => {
      api.mock.onGet(/\/Items\/item-1/).reply(200, {
        Id: "item-1",
        Type: "Movie",
        RunTimeTicks: RUNTIME_TICKS,
        MediaSources: [
          {
            Id: "source-1",
            MediaStreams: [{ Type: "Audio", Index: 1, Language: "fre" }],
          },
        ],
      });
      mockAskedAudio.length = 0;
      mockParams.audioIndex = String(routed);
      try {
        await openPlayer();

        expect(mockAskedAudio).toEqual([asked]);
      } finally {
        mockParams.audioIndex = "";
      }
    });

    // A ready event names no stream: one left over from the previous stream
    // can come in before the new file is open, when mpv lists no track yet.
    test("reads mpv's audio tracks again on each ready event", async () => {
      const found = mockAudioTracks;
      mockAudioTracks = [];
      await openPlayer();
      await tracksReady();
      mockAudioTracks = found;
      await tracksReady();
      // The controls are handed the row, so it can be picked from the menu.
      const english = await waitFor(() => {
        const row = mockControlsProps?.mediaSource?.MediaStreams?.find(
          (s) => s.Type === "Audio" && s.Language === "eng",
        );
        expect(row?.Index).toBeDefined();
        return row?.Index as number;
      });

      await act(async () => mockControlsProps?.onAudioIndexChange?.(english));

      expect(mockPlayer.setAudioTrack).toHaveBeenCalledWith(2);
      expect(mockRouter.replace).not.toHaveBeenCalled();
    });

    // A transcode carries only the track the server encoded into it.
    test("falls back to the server's default audio when a transcode cannot carry a track only mpv found", async () => {
      mockParams.audioIndex = String(PLAYER_AUDIO_INDEX_BASE + 1);
      mockTranscodingUrl = "/videos/item-1/master.m3u8";
      try {
        await openPlayer();
        await tracksReady();

        expect(mockControlsProps).not.toBeNull();
        expect(mockControlsProps?.audioIndex).toBeUndefined();
        expect(mockPlayer.setAudioTrack).not.toHaveBeenCalled();
      } finally {
        mockParams.audioIndex = "";
      }
    });

    // A subtitle or bitrate change re-opens the route with the selection; the
    // server was asked without it, so mpv starts on its first track.
    test("puts mpv back on a track only it found when the route carries it", async () => {
      mockParams.audioIndex = String(PLAYER_AUDIO_INDEX_BASE + 1);
      try {
        await openPlayer();
        await tracksReady();

        await waitFor(() =>
          expect(mockPlayer.setAudioTrack).toHaveBeenCalledWith(2),
        );
      } finally {
        mockParams.audioIndex = "";
      }
    });

    // The server lists English since the route was written (it probed the
    // file meanwhile): the track the route carries is the file's second, which
    // the new list gives English's own index, whether the list still misses a
    // track or names them all. The route takes it too, for the controls that
    // read it.
    test.each([
      [
        "misses one",
        [
          { Type: "Audio", Index: 1, Language: "fre" },
          { Type: "Audio", Index: 2, Language: "eng" },
        ],
      ],
      [
        "names them all",
        [
          { Type: "Audio", Index: 1, Language: "fre" },
          { Type: "Audio", Index: 2, Language: "eng" },
          { Type: "Audio", Index: 3, Language: "ger" },
        ],
      ],
    ])(
      "follows a track the route carries onto the row the server now lists it under, when its list %s",
      async (_, audio) => {
        mockMediaStreams = [
          { Type: "Video", Index: 0 },
          ...audio,
        ] as MediaStream[];
        mockAudioTracks = [
          { id: 1, lang: "fre" },
          { id: 2, lang: "eng" },
          { id: 3, lang: "ger" },
        ];
        mockParams.audioIndex = String(PLAYER_AUDIO_INDEX_BASE + 1);
        try {
          await openPlayer();
          await tracksReady();

          await waitFor(() =>
            expect(mockPlayer.setAudioTrack).toHaveBeenCalledWith(2),
          );
          expect(mockControlsProps?.audioIndex).toBe(2);
          expect(mockRouter.setParams).toHaveBeenCalledWith({
            audioIndex: "2",
          });
        } finally {
          mockParams.audioIndex = "";
        }
      },
    );

    // The first tracksReady comes as the file opens; at FILE_LOADED mpv then
    // goes back to the stream's initial track, the server's default, and
    // announces the tracks again, as many as before.
    test("puts mpv back on a track the route carries once the loaded file resets its track", async () => {
      mockMediaStreams = [
        { Type: "Video", Index: 0 },
        { Type: "Audio", Index: 1, Language: "fre" },
        { Type: "Audio", Index: 2, Language: "eng" },
        { Type: "Audio", Index: 3, Language: "ger" },
      ] as MediaStream[];
      mockAudioTracks = [
        { id: 1, lang: "fre" },
        { id: 2, lang: "eng" },
        { id: 3, lang: "ger" },
      ];
      mockParams.audioIndex = String(PLAYER_AUDIO_INDEX_BASE + 1);
      try {
        await openPlayer();
        await tracksReady();
        await waitFor(() =>
          expect(mockPlayer.setAudioTrack).toHaveBeenCalledWith(2),
        );
        mockPlayer.setAudioTrack.mockClear();

        await tracksReady();

        await waitFor(() =>
          expect(mockPlayer.setAudioTrack).toHaveBeenCalledWith(2),
        );
      } finally {
        mockParams.audioIndex = "";
      }
    });

    // A switch mpv refuses is the player's to report: the effect that asked
    // for it leaves no rejection unhandled, which Jest fails the test on.
    test("leaves no unhandled rejection when mpv refuses to go back to a track only it found", async () => {
      mockParams.audioIndex = String(PLAYER_AUDIO_INDEX_BASE + 1);
      mockPlayer.setAudioTrack.mockRejectedValueOnce(new Error("refused"));
      try {
        await openPlayer();
        await tracksReady();

        await waitFor(() =>
          expect(mockPlayer.setAudioTrack).toHaveBeenCalledWith(2),
        );
      } finally {
        mockParams.audioIndex = "";
      }
    });

    test("stops reporting the listed audio index once mpv plays a track only it found", async () => {
      mockParams.audioIndex = "1";
      try {
        await openPlayer();
        await tracksReady();
        await announcePlaying();
        expect(mockReportProgress.mock.lastCall?.[0]).toHaveProperty(
          "AudioStreamIndex",
          1,
        );

        await act(async () =>
          mockControlsProps?.onAudioIndexChange?.(PLAYER_AUDIO_INDEX_BASE + 1),
        );
        expect(mockPlayer.setAudioTrack).toHaveBeenCalledWith(2);
        await announcePlaying();

        expect(mockReportProgress.mock.lastCall?.[0]).toHaveProperty(
          "AudioStreamIndex",
          undefined,
        );
      } finally {
        mockParams.audioIndex = "";
      }
    });
  });

  // The phone's controls re-negotiate from the route (VideoContext), so the
  // route has to drop a track a transcode cannot carry, or a later direct
  // stream would put mpv back on it.
  test("clears an mpv-only audio index from the route when a transcode plays the server's default", async () => {
    mockMediaStreams = [
      { Type: "Video", Index: 0 },
      { Type: "Audio", Index: 1, Language: "fre" },
    ] as MediaStream[];
    mockParams.audioIndex = String(PLAYER_AUDIO_INDEX_BASE + 1);
    mockTranscodingUrl = "/videos/item-1/master.m3u8";
    try {
      await openPlayer();

      await waitFor(() =>
        expect(mockRouter.setParams).toHaveBeenCalledWith({ audioIndex: "" }),
      );
    } finally {
      mockParams.audioIndex = "";
    }
  });

  describe("on TV, with subtitles saved on the TV", () => {
    const FRENCH = `${CACHE}/streamyfin-subtitles/item-1_fr.srt`;
    const GERMAN = `${CACHE}/streamyfin-subtitles/item-1_de.srt`;
    const ENGLISH = `${CACHE}/streamyfin-subtitles/item-1_en.srt`;

    beforeEach(() => {
      stubReactNative({ isTV: true });
      mockAskedSubtitles.length = 0;
      mockPlayer.addSubtitleFile.mockClear();
      mockPlayer.disableSubtitles.mockClear();
      // The rows the item page showed.
      mockSavedSubtitles = [
        { name: "French", filePath: FRENCH },
        { name: "German", filePath: GERMAN },
        { name: "English", filePath: ENGLISH },
      ];
    });
    afterEach(() => {
      stubReactNative();
      fakeFiles.clear();
      mockSavedSubtitles = [];
      mockMediaStreams = [];
      mockTranscodingUrl = undefined;
      mockParams.subtitleIndex = "";
      mockParams.subtitlePath = "";
      mockParams.subtitleDelay = "";
    });

    /** MPV has opened the file: the page adds the saved subtitles to it. */
    const loadVideo = () =>
      act(async () => {
        mockPlayerProps?.onLoad?.({ nativeEvent: {} } as Parameters<
          NonNullable<MpvPlayerViewProps["onLoad"]>
        >[0]);
      });
    /** MPV announcing its track list, as it does after each subtitle added. */
    const announceTracks = () =>
      act(async () => {
        mockPlayerProps?.onTracksReady?.({ nativeEvent: {} } as Parameters<
          NonNullable<MpvPlayerViewProps["onTracksReady"]>
        >[0]);
      });
    const added = () => mockPlayer.addSubtitleFile.mock.calls;

    test.each([
      ["image", false, undefined],
      ["encoded text", true, "Encode" as const],
    ])(
      "replaces a transcode with a burned-in %s subtitle once when a saved file is picked",
      async (_kind, isText, delivery) => {
        fakeFiles.add(FRENCH, GERMAN, ENGLISH);
        mockParams.subtitleIndex = "3";
        mockTranscodingUrl = "/videos/item-1/master.m3u8";
        mockMediaStreams = [
          {
            Type: "Subtitle",
            Index: 3,
            IsTextSubtitleStream: isText,
            DeliveryMethod: delivery,
          },
        ];
        await openPlayer();
        await announceTracks();
        const picked = mockSubtitleTracks?.find(
          (track) => track.localPath === GERMAN,
        );
        expect(picked).toBeDefined();

        await act(async () => {
          mockControlsProps?.onSubtitleDelayChange?.(0.75);
          picked?.setTrack();
        });

        expect(mockRouter.replace).toHaveBeenCalledTimes(1);
        expect(added()).toEqual([]);
        expect(restartParam("subtitleIndex")).toBe(
          String(localSubtitleIndex(1)),
        );
        expect(restartParam("subtitlePath")).toBe(GERMAN);
        expect(restartParam("subtitleDelay")).toBe("0.75");

        // The first saved file went away while the route was being replaced.
        await screen.unmount();
        await waitFor(() => expect(stopReports()).toHaveLength(1));
        api.mock.resetHistory();
        mockSavedSubtitles = mockSavedSubtitles.filter(
          (saved) => saved.filePath !== FRENCH,
        );
        mockParams.subtitleIndex = restartParam("subtitleIndex") ?? "";
        mockParams.subtitlePath = restartParam("subtitlePath") ?? "";
        mockParams.subtitleDelay = restartParam("subtitleDelay") ?? "";
        await openPlayer();

        expect(mockAskedSubtitles).toEqual([3, -1]);
        mockPlayer.getSubtitleTracks.mockResolvedValueOnce([
          {
            id: 6,
            lang: "ger",
            title: "German",
            codec: "subrip",
            external: true,
            externalFilename: GERMAN,
          },
        ]);
        await announceTracks();
        expect(mockPlayer.setSubtitleTrack).toHaveBeenLastCalledWith(6);
        expect(mockPlayer.setSubtitleDelay).toHaveBeenLastCalledWith(0.75);
        await loadVideo();
        expect(added()).toEqual([
          [ENGLISH, false],
          [GERMAN, true],
        ]);
      },
    );

    test("adds a saved file in place when the stream has no burned-in subtitle", async () => {
      fakeFiles.add(GERMAN);
      await openPlayer();
      await announceTracks();
      const picked = mockSubtitleTracks?.find(
        (track) => track.localPath === GERMAN,
      );
      expect(picked).toBeDefined();

      await act(async () => picked?.setTrack());

      expect(added()).toEqual([[GERMAN, true]]);
      expect(mockRouter.replace).not.toHaveBeenCalled();
      expect(mockControlsProps?.subtitleIndex).toBe(localSubtitleIndex(0));
    });

    test.each([
      ["turns the subtitle off in place", true, 0],
      ["replaces a transcode that has it burned in", false, 1],
    ])("%s when None is picked", async (_outcome, isText, replacements) => {
      mockParams.subtitleIndex = "3";
      mockTranscodingUrl = "/videos/item-1/master.m3u8";
      mockMediaStreams = [
        { Type: "Subtitle", Index: 3, IsTextSubtitleStream: isText },
      ];
      await openPlayer();
      await announceTracks();
      const none = mockSubtitleTracks?.find((track) => track.index === -1);
      expect(none).toBeDefined();
      mockPlayer.disableSubtitles.mockClear();

      await act(async () => none?.setTrack());

      expect(mockRouter.replace).toHaveBeenCalledTimes(replacements);
      expect(mockPlayer.disableSubtitles).toHaveBeenCalledTimes(
        1 - replacements,
      );
      if (replacements) {
        expect(restartParam("subtitleIndex")).toBe("-1");
      } else {
        expect(mockControlsProps?.subtitleIndex).toBe(-1);
      }
    });

    // mpv selects a subtitle added with select off as well ("cached"), so
    // the last file added is the one that plays.
    test("adds the picked file last, so it is the one that plays", async () => {
      fakeFiles.add(FRENCH, GERMAN, ENGLISH);
      mockParams.subtitleIndex = String(localSubtitleIndex(0));
      mockParams.subtitlePath = FRENCH;
      await openPlayer();
      await loadVideo();

      await waitFor(() => expect(added()).toHaveLength(3));
      expect(added()).toEqual([
        [GERMAN, false],
        [ENGLISH, false],
        [FRENCH, true],
      ]);
    });

    // French went away between the pick and the play: the row's position
    // now points at English.
    test("plays the file the item page showed after another one went away", async () => {
      fakeFiles.add(GERMAN, ENGLISH);
      mockParams.subtitleIndex = String(localSubtitleIndex(1));
      mockParams.subtitlePath = GERMAN;
      await openPlayer();
      await loadVideo();

      await waitFor(() => expect(added()).toHaveLength(2));
      expect(added().at(-1)).toEqual([GERMAN, true]);
      // The controls list today's files: German is their first row.
      expect(mockControlsProps?.subtitleIndex).toBe(localSubtitleIndex(0));
    });

    // The native player starts with no subtitle then. Every saved file is
    // still added for the menu, and mpv selects the last one.
    test("plays no subtitle when the picked file went away", async () => {
      fakeFiles.add(FRENCH, ENGLISH);
      mockParams.subtitleIndex = String(localSubtitleIndex(1));
      mockParams.subtitlePath = GERMAN;
      await openPlayer();
      await loadVideo();
      await waitFor(() => expect(added()).toHaveLength(2));
      await announceTracks();

      expect(added().some(([, select]) => select)).toBe(false);
      expect(mockControlsProps?.subtitleIndex).toBe(-1);
      expect(mockPlayer.disableSubtitles).toHaveBeenCalled();
    });

    // On iOS and tvOS the view reports the load as soon as it is asked for:
    // the preload runs before mpv has the file, then the renderer turns the
    // subtitles off once the file is loaded and announces the tracks again.
    describe("when mpv turns the subtitles off after the preload", () => {
      const external = (id: number, filePath: string) => ({
        id,
        lang: "",
        title: "",
        codec: "subrip",
        external: true,
        externalFilename: filePath,
      });
      const pickFrench = async () => {
        fakeFiles.add(FRENCH, GERMAN, ENGLISH);
        mockParams.subtitleIndex = String(localSubtitleIndex(0));
        mockParams.subtitlePath = FRENCH;
        await openPlayer();
        await loadVideo();
        await waitFor(() => expect(added()).toHaveLength(3));
        mockPlayer.setSubtitleTrack.mockClear();
      };

      test("selects the picked file again by its path", async () => {
        await pickFrench();
        mockPlayer.getSubtitleTracks.mockResolvedValueOnce([
          external(3, GERMAN),
          external(4, ENGLISH),
          external(5, FRENCH),
        ]);
        await announceTracks();

        await waitFor(() =>
          expect(mockPlayer.setSubtitleTrack).toHaveBeenCalledWith(5),
        );
      });

      // mpv refuses a subtitle added while it is still replacing the file.
      test("adds the picked file again, once, when mpv did not keep it", async () => {
        await pickFrench();
        mockPlayer.addSubtitleFile.mockClear();
        await announceTracks();
        await announceTracks();

        await waitFor(() => expect(added()).toEqual([[FRENCH, true]]));
      });

      // A re-download keeps the file's name: mpv lists the old copy first.
      test("selects the newest track of the picked file", async () => {
        await pickFrench();
        mockPlayer.getSubtitleTracks.mockResolvedValueOnce([
          external(3, FRENCH),
          external(4, GERMAN),
          external(5, ENGLISH),
          external(6, FRENCH),
        ]);
        await announceTracks();

        await waitFor(() =>
          expect(mockPlayer.setSubtitleTrack).toHaveBeenCalledWith(6),
        );
      });

      // Downloaded in the player, before the saved list holds it.
      test("keeps a file downloaded in the player selected", async () => {
        await pickFrench();
        const DOWNLOADED = `${CACHE}/streamyfin-subtitles/item-1_it.srt`;
        await act(async () => {
          await mockControlsProps?.addSubtitleFile?.(DOWNLOADED);
        });
        mockPlayer.setSubtitleTrack.mockClear();
        mockPlayer.getSubtitleTracks.mockResolvedValueOnce([
          external(3, GERMAN),
          external(4, ENGLISH),
          external(5, FRENCH),
          external(6, DOWNLOADED),
        ]);
        await announceTracks();

        await waitFor(() =>
          expect(mockPlayer.setSubtitleTrack).toHaveBeenCalledWith(6),
        );
        expect(mockPlayer.setSubtitleTrack).not.toHaveBeenCalledWith(5);
      });
    });
  });

  // What a top shelf play link or a remote Play command opens the route with.
  test("resumes at the item's stored position when the route carries none", async () => {
    mockParams.playbackPosition = "";
    try {
      await openPlayer();
      expect(mockPlayerProps?.source?.startPosition).toBe(1158);

      await tick(0);
      await leavePlayer();

      expect(stopReports()[0].PositionTicks).toBe(RESUME_TICKS);
    } finally {
      mockParams.playbackPosition = String(RESUME_TICKS);
    }
  });

  // One report every ten seconds and one route write every thirty were held
  // to by a time kept in a shared value, written by one tick and read by the
  // next. Ticks queued behind a busy JS thread are handled back to back, and
  // none of them sees what the one before wrote. That reading of the library
  // fits the breadcrumbs of one Android session (Sentry REACT-NATIVE-A7 and
  // REACT-NATIVE-81): 14 to 24 progress reports and 15 to 18 route writes
  // within milliseconds. It was not reproduced on a device.
  describe("when the ticks of a held up JS thread arrive together", () => {
    test("reports progress once and writes the route once when both are due", async () => {
      await openPlayer();
      await tick(1200);
      mockReportProgress.mockClear();
      mockRouter.setParams.mockClear();

      await pileUp([1231, 1232, 1233, 1234, 1235], Date.now() + 31_000);

      expect(mockReportProgress).toHaveBeenCalledTimes(1);
      expect(mockRouter.setParams).toHaveBeenCalledTimes(1);
    });

    // The end of a seek is reported and written at once, whatever the
    // intervals say, and the mark that asks for it was a shared value too.
    test("reports the end of a seek once", async () => {
      await openPlayer();
      await tick(1200);
      mockReportProgress.mockClear();
      mockRouter.setParams.mockClear();

      await act(async () => mockSeekReaction?.(false, true));
      await pileUp([600, 601, 602]);

      expect(mockReportProgress).toHaveBeenCalledTimes(1);
      expect(mockRouter.setParams).toHaveBeenCalledTimes(1);
    });

    test("leaves ticks that are not due alone", async () => {
      await openPlayer();
      await tick(1200);
      mockReportProgress.mockClear();
      mockRouter.setParams.mockClear();

      await pileUp([1201, 1202, 1203]);

      expect(mockReportProgress).not.toHaveBeenCalled();
      expect(mockRouter.setParams).not.toHaveBeenCalled();
    });
  });

  test("asks the server for the app language on the stream", async () => {
    // A Jellyfin 12 server localizes what it answers from this header. One
    // tag and no list: mpv takes its headers comma separated.
    await openPlayer();

    expect(mockPlayerProps?.source?.headers).toEqual({
      "Accept-Language": "sv",
      Authorization: 'MediaBrowser Token=""',
    });
  });

  // The stream's address holds the key, so the token stays out of the headers.
  // Authorization itself has to be there: Cloudflare caches an .mp4 piece, its
  // 404 included, unless the request carries one.
  test("sends the user's own headers, and an Authorization with no token in it", async () => {
    setJellyfinHeaders({ "X-Proxy": "secret" });
    try {
      await openPlayer();

      expect(mockPlayerProps?.source?.headers).toEqual({
        "Accept-Language": "sv",
        Authorization: 'MediaBrowser Token=""',
        "X-Proxy": "secret",
      });
    } finally {
      setJellyfinHeaders();
    }
  });

  // An M3U tuner asks for a browser User-Agent. The server fetches the tuner
  // with it; sent to the server, it reads as a browser to a proxy in front.
  test("keeps the headers the tuner requires off a stream the server serves", async () => {
    mockStreamHold.requiredHttpHeaders = { "User-Agent": "Mozilla/5.0" };
    await openPlayer();

    expect(mockPlayerProps?.source?.headers).not.toHaveProperty("User-Agent");
  });

  test("keeps the headers a remote source requires off its transcode", async () => {
    mockStreamHold.requiredHttpHeaders = { "User-Agent": "Mozilla/5.0" };
    mockStreamHold.remote = true;
    mockTranscodingUrl = "/videos/item-1/master.m3u8";
    await openPlayer();

    expect(mockPlayerProps?.source?.headers).not.toHaveProperty("User-Agent");
  });

  // MpvStreamAccess.kt tells the server's streams from a channel's own by it.
  test("sends the Authorization on a remote source the server transcodes", async () => {
    mockStreamHold.remote = true;
    mockTranscodingUrl = "/videos/item-1/master.m3u8";
    await openPlayer();

    expect(mockPlayerProps?.source?.headers).toEqual({
      "Accept-Language": "sv",
      Authorization: 'MediaBrowser Token=""',
    });
  });

  // A header of that name takes the place of the login.
  test("keeps the Authorization off a remote source whose address holds a login", async () => {
    mockStreamHold.remote = true;
    mockStreamHold.url = "https://user:pass@jellyfin.example.com/iptv/1.ts";
    await openPlayer();

    expect(mockPlayerProps?.source?.headers).toEqual({
      "Accept-Language": "sv",
    });
  });

  test("reports 0 for an item that starts at the beginning", async () => {
    mockParams.playbackPosition = "0";
    try {
      await openPlayer();
      await tick(0);
      await leavePlayer();

      expect(stopReports()[0].PositionTicks).toBe(0);
    } finally {
      mockParams.playbackPosition = String(RESUME_TICKS);
    }
  });

  test("remote commands see a pause before the player renders again", async () => {
    await openPlayer();
    await announcePlaying();
    const { isPlaying, togglePlay } = mockSocketCommands;
    expect(isPlaying?.()).toBe(true);
    await act(async () => {
      const pause = togglePlay?.();
      expect(isPlaying?.()).toBe(false);
      await pause;
    });
  });

  // The synchronous read is a round trip to the audio server on iOS, which
  // can hold the JS thread for seconds in the middle of playback.
  test("reads the volume off the JS thread for a remote volume step", async () => {
    await openPlayer();
    mockVolumeCalls.length = 0;

    await act(async () => {
      await mockSocketCommands.volumeDown?.();
    });

    expect(mockVolumeCalls).toEqual(["async read", "set 0.30"]);
  });

  // Two commands sent back to back both read the volume before the first one
  // landed, and the second one added nothing.
  test("makes two steps of two volume commands sent back to back", async () => {
    await openPlayer();
    mockVolumeCalls.length = 0;

    await act(async () => {
      await Promise.all([
        mockSocketCommands.volumeUp?.(),
        mockSocketCommands.volumeUp?.(),
      ]);
    });

    expect(mockVolumeCalls).toEqual(["async read", "set 0.50", "set 0.60"]);
  });
});

describe("direct player subtitles", () => {
  beforeEach(() => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    mockPlayer.setSubtitleTrack.mockClear();
    mockPlayer.disableSubtitles.mockClear();
    const embedded = (Index: number, Language: string) => ({
      Type: "Subtitle",
      Index,
      Language,
      Codec: "subrip",
      IsTextSubtitleStream: true,
      DeliveryMethod: "Embed",
    });
    mockDownloads = {
      "item-1": {
        item: { Id: "item-1", Type: "Episode", RunTimeTicks: RUNTIME_TICKS },
        mediaSource: {
          Id: "source-1",
          MediaStreams: [
            { Type: "Video", Index: 0 },
            { Type: "Audio", Index: 1, Language: "eng" },
            embedded(2, "eng"),
            embedded(3, "fre"),
          ],
        },
        videoFilePath: "file:///downloads/item-1.mkv",
        userData: {
          audioStreamIndex: 1,
          subtitleStreamIndex: 3,
          isTranscoded: false,
        },
      },
    };
    mockParams.offline = "true";
  });

  afterEach(() => {
    mockDownloads = {};
    mockParams.offline = "false";
    mockParams.subtitleIndex = "";
  });

  /** Opens the player and lets MPV announce its track list. */
  const openWithTracks = async () => {
    await render(<DirectPlayerPage />);
    await waitFor(() => expect(screen.getByTestId("mpv-view")).toBeTruthy());
    await act(async () => {
      mockPlayerProps?.onTracksReady?.({ nativeEvent: {} } as Parameters<
        NonNullable<MpvPlayerViewProps["onTracksReady"]>
      >[0]);
    });
  };

  // French is the second embedded subtitle of the file, so MPV's track 2.
  test("starts a download on the subtitle it was downloaded with", async () => {
    await openWithTracks();

    await waitFor(() =>
      expect(mockPlayer.setSubtitleTrack).toHaveBeenLastCalledWith(2),
    );
  });

  test("starts a download on the subtitle the route asks for", async () => {
    mockParams.subtitleIndex = "-1";
    await openWithTracks();

    await waitFor(() => expect(mockPlayer.disableSubtitles).toHaveBeenCalled());
    expect(mockPlayer.setSubtitleTrack).not.toHaveBeenCalled();
  });

  // mpv is not asked for the audio tracks of a download: nothing to wait for,
  // even when the route carries a track only mpv found in the stream.
  test("lets the automatic subtitle act on a download", async () => {
    mockParams.audioIndex = String(PLAYER_AUDIO_INDEX_BASE + 1);
    try {
      await openWithTracks();

      await waitFor(() =>
        expect(mockAutoSubtitle?.awaitsAudioLanguage).toBe(false),
      );
    } finally {
      mockParams.audioIndex = "";
    }
  });
});

describe("direct player quality", () => {
  beforeEach(() => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    mockAskedBitrates.length = 0;
    mockAskedOriginals.length = 0;
    api.mock.reset();
    api.mock.onGet(/\/Items\/item-1/).reply(200, {
      Id: "item-1",
      Type: "Movie",
      RunTimeTicks: RUNTIME_TICKS,
    });
    api.mock.onPost(/\/Sessions\/Playing/).reply(204);
  });

  afterEach(async () => {
    screen.unmount();
    await waitFor(() => expect(stopReports()).toHaveLength(1));
    mockParams.bitrateValue = "";
    delete mockSettings.defaultBitrate;
    delete mockSettings.neverTranscodeAtMax;
    jest.restoreAllMocks();
  });

  test("asks the server for what Auto measures", async () => {
    mockParams.bitrateValue = "auto";

    await openPlayer();

    expect(mockAskedBitrates).toEqual([12_000_000]);
  });

  // What Live TV asks for, whatever the default quality.
  test("asks for no cap under Max", async () => {
    mockSettings.defaultBitrate = { key: "8 Mb/s", value: 8_000_000 };
    mockParams.bitrateValue = "max";

    await openPlayer();

    expect(mockAskedBitrates).toEqual([undefined]);
  });

  // A Play command from another client, or a Top Shelf or TV recommendation
  // tile where the native player is off, opens the route with no quality.
  test("asks for the default quality when the route names none", async () => {
    mockSettings.defaultBitrate = { key: "8 Mb/s", value: 8_000_000 };

    await openPlayer();

    expect(mockAskedBitrates).toEqual([8_000_000]);
  });

  test("measures the default quality when it is Auto", async () => {
    mockSettings.defaultBitrate = { key: "Auto", value: undefined };

    await openPlayer();

    expect(mockAskedBitrates).toEqual([12_000_000]);
  });

  test("asks for a fixed quality as it is", async () => {
    mockParams.bitrateValue = "8000000";

    await openPlayer();

    expect(mockAskedBitrates).toEqual([8_000_000]);
  });

  // The technical info showed a transcode, never that Auto had asked for it.
  test.each([
    ["auto", "player.technical_info.auto_up_to"],
    ["8000000", undefined],
  ])(
    "the technical info of a route at '%s' says of Auto: %s",
    async (route, line) => {
      mockParams.bitrateValue = route;

      await openPlayer();

      expect(mockControlsProps?.autoQuality).toBe(line);
    },
  );

  // A route with no quality is a Play command from another client or a SyncPlay
  // group; the next episode's carries the one playing.
  test.each([
    ["max", undefined, true],
    ["", { key: "Max" }, true],
    ["auto", undefined, false],
    ["8000000", undefined, false],
  ] as const)(
    "never transcoding at Max, a route of '%s' forces the original file: %#",
    async (route, defaultBitrate, forced) => {
      mockSettings.neverTranscodeAtMax = true;
      if (defaultBitrate) mockSettings.defaultBitrate = defaultBitrate;
      mockParams.bitrateValue = route;

      await openPlayer();

      expect(mockAskedOriginals).toEqual([forced]);
    },
  );

  test("asks for a transcode at Max while the setting is off", async () => {
    mockParams.bitrateValue = "max";

    await openPlayer();

    expect(mockAskedOriginals).toEqual([false]);
  });

  test.each(["", "max"])(
    "never transcoding at Max leaves live television alone, route '%s'",
    async (route) => {
      mockSettings.neverTranscodeAtMax = true;
      mockParams.bitrateValue = route;
      api.mock.onGet(/\/Items\/item-1/).reply(200, {
        Id: "item-1",
        Type: "TvChannel",
      });

      await openPlayer();

      expect(mockAskedOriginals).toEqual([false]);
    },
  );

  // The settings can change under a playback: the admin's come from the server.
  test("a setting turned on during playback leaves the stream alone", async () => {
    mockParams.bitrateValue = "max";
    await openPlayer();

    mockSettings.neverTranscodeAtMax = true;
    await screen.rerender(<DirectPlayerPage />);

    expect(mockAskedOriginals).toEqual([false]);
  });

  // A Play command from another client opens a channel with no quality: it
  // played at the default, where every other way in plays it uncapped.
  test("asks for no cap for live television whose route names no quality", async () => {
    mockSettings.defaultBitrate = { key: "8 Mb/s", value: 8_000_000 };
    api.mock.onGet(/\/Items\/item-1/).reply(200, {
      Id: "item-1",
      Type: "TvChannel",
    });

    await openPlayer();

    expect(mockAskedBitrates).toEqual([undefined]);
  });

  // On TV a track change asks the route for another stream: it named the
  // default quality there, and the live channel came back capped at it.
  test("keeps live television uncapped when a track change asks for another stream", async () => {
    stubReactNative({ isTV: true });
    mockSettings.defaultBitrate = { key: "8 Mb/s", value: 8_000_000 };
    api.mock.onGet(/\/Items\/item-1/).reply(200, {
      Id: "item-1",
      Type: "TvChannel",
    });
    mockRouter.replace.mockClear();
    try {
      await openPlayer();
      await act(async () => mockControlsProps?.onSubtitleIndexChange?.(3));
    } finally {
      stubReactNative();
    }

    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    const [href] = mockRouter.replace.mock.calls[0];
    expect(
      new URLSearchParams(String(href).split("?")[1]).get("bitrateValue"),
    ).toBe("max");
  });

  // The audio track of a transcode needs another stream too, asked the same way.
  test("keeps live television uncapped when its audio track asks for another stream", async () => {
    stubReactNative({ isTV: true });
    mockTranscodingUrl = "/videos/item-1/master.m3u8";
    mockSettings.defaultBitrate = { key: "8 Mb/s", value: 8_000_000 };
    api.mock.onGet(/\/Items\/item-1/).reply(200, {
      Id: "item-1",
      Type: "TvChannel",
    });
    mockRouter.replace.mockClear();
    try {
      await openPlayer();
      await act(async () => mockControlsProps?.onAudioIndexChange?.(2));
    } finally {
      stubReactNative();
      mockTranscodingUrl = undefined;
    }

    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    const [href] = mockRouter.replace.mock.calls[0];
    expect(
      new URLSearchParams(String(href).split("?")[1]).get("bitrateValue"),
    ).toBe("max");
  });
});

describe("direct player subtitle delay", () => {
  beforeEach(() => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    mockControlsProps = null;
    mockPlayerMounts = 0;
    api.mock.reset();
    for (const id of ["item-1", "item-2"]) {
      api.mock.onGet(new RegExp(`/Items/${id}`)).reply(200, {
        Id: id,
        Type: "Episode",
        RunTimeTicks: RUNTIME_TICKS,
      });
    }
    api.mock.onPost(/\/Sessions\/Playing/).reply(204);
  });

  afterEach(async () => {
    const sessions = new Set(
      startReports().map((request) => JSON.parse(request.data).PlaySessionId),
    ).size;
    screen.unmount();
    await waitFor(() => expect(stopReports()).toHaveLength(sessions));
    stubReactNative();
    delete mockSettings.videoPlayer;
    delete mockSettings.nativeVideoPlayerAndroidTV;
    mockTranscodingUrl = undefined;
    mockParams.itemId = "item-1";
    mockParams.playbackPosition = String(RESUME_TICKS);
    mockParams.subtitleDelay = "";
    jest.restoreAllMocks();
  });

  /** What the native view sends once MPV has listed the tracks of a file. */
  const announceTracks = async () => {
    await act(async () => {
      mockPlayerProps?.onTracksReady?.({ nativeEvent: {} } as Parameters<
        NonNullable<MpvPlayerViewProps["onTracksReady"]>
      >[0]);
    });
  };

  const pickDelay = async (seconds: number) => {
    await act(async () => mockControlsProps?.onSubtitleDelayChange?.(seconds));
  };

  // Both menus were there, the page never wired them: a delay picked on
  // either screen never reached MPV.
  test.each([
    ["a phone", false],
    ["TV", true],
  ])(
    "hands the delay picked on %s to the player, back to zero included",
    async (_screen, isTV) => {
      stubReactNative({ isTV });
      await openPlayer();
      await act(async () => mockControlsProps?.onSubtitleDelayChange?.(-0.5));
      expect(mockControlsProps?.subtitleDelay).toBe(-0.5);
      await act(async () => mockControlsProps?.onSubtitleDelayChange?.(0));

      expect(mockPlayer.setSubtitleDelay.mock.calls).toEqual([[-0.5], [0]]);
      expect(mockControlsProps?.subtitleDelay).toBe(0);
    },
  );

  // The native player keeps the delay while the same item reloads, for a
  // track or a quality the server has to stream again, and so must this one:
  // the reload is a new page and a new MPV.
  test.each([
    ["quality", () => mockControlsProps?.onBitrateChange?.(4_000_000)],
    [
      "transcoded audio track",
      () => mockControlsProps?.onAudioIndexChange?.(2),
    ],
  ])(
    "carries the delay into the stream a %s change asks for",
    async (_change, reload) => {
      stubReactNative({ isTV: true });
      mockTranscodingUrl = "/videos/item-1/master.m3u8";
      await openPlayer();
      await pickDelay(-0.5);
      await act(async () => reload());

      expect(restartParam("subtitleDelay")).toBe("-0.5");
    },
  );

  // The TV subtitle sheet keeps the callbacks it was opened with and applies a
  // pick after it closes, so a delay changed in the sheet meanwhile must still
  // ride the reload those older callbacks start.
  test.each([
    [
      "quality",
      (props: ControlsProps | null) => props?.onBitrateChange?.(4_000_000),
    ],
    [
      "subtitle",
      (props: ControlsProps | null) => props?.onSubtitleIndexChange?.(3),
    ],
    [
      "transcoded audio track",
      (props: ControlsProps | null) => props?.onAudioIndexChange?.(2),
    ],
  ])(
    "carries a delay picked after the TV controls took their %s callback",
    async (_change, reload) => {
      stubReactNative({ isTV: true });
      mockTranscodingUrl = "/videos/item-1/master.m3u8";
      await openPlayer();
      const retained = mockControlsProps;
      await act(async () => {
        retained?.onSubtitleDelayChange?.(-0.5);
        await reload(retained);
      });

      expect(restartParam("subtitleDelay")).toBe("-0.5");
    },
  );

  test("gives a reloaded item the delay its route carries", async () => {
    mockParams.subtitleDelay = "-0.5";
    await openPlayer();
    await announceTracks();

    expect(mockPlayer.setSubtitleDelay).toHaveBeenLastCalledWith(-0.5);
    expect(mockControlsProps?.subtitleDelay).toBe(-0.5);
  });

  // A switch can keep this page and mount a new MPV for the stream, which
  // starts without the delay the menu still shows.
  test("reapplies the latest delay when MPV announces tracks in the same batch", async () => {
    await openPlayer();
    const retainedTracksReady = mockPlayerProps?.onTracksReady;
    await act(async () => {
      mockControlsProps?.onSubtitleDelayChange?.(1);
      retainedTracksReady?.({ nativeEvent: {} } as Parameters<
        NonNullable<MpvPlayerViewProps["onTracksReady"]>
      >[0]);
    });

    expect(mockPlayer.setSubtitleDelay.mock.calls).toEqual([[1], [1]]);
  });

  // The native player starts every other item at no delay.
  test("starts the next item at no delay when the page stays", async () => {
    await openPlayer();
    await pickDelay(-0.5);
    const previousPick = mockControlsProps?.onSubtitleDelayChange;

    mockParams.itemId = "item-2";
    mockParams.playbackPosition = "";
    await screen.rerender(<DirectPlayerPage />);
    await waitFor(() => expect(mockPlayerMounts).toBe(2));
    await waitFor(() => expect(startReports()).toHaveLength(2));
    await act(async () => previousPick?.(2));
    await announceTracks();

    expect(mockControlsProps?.subtitleDelay).toBe(0);
    expect(mockPlayer.setSubtitleDelay).toHaveBeenLastCalledWith(0);
  });

  // ExoPlayer (Android TV) has no subtitle delay: the menu would do nothing.
  // The native player hides it on that engine too.
  test("offers no delay when ExoPlayer plays", async () => {
    stubReactNative({ OS: "android", isTV: true });
    mockSettings.videoPlayer = VideoPlayer.ExoPlayer;
    mockSettings.nativeVideoPlayerAndroidTV = false;
    await openPlayer();
    await announceTracks();

    expect(mockControlsProps).not.toBeNull();
    expect(mockControlsProps?.onSubtitleDelayChange).toBeUndefined();
    expect(mockPlayer.setSubtitleDelay).not.toHaveBeenCalled();
  });
});

// ExoPlayer stops loading the film while the subtitle on screen gets no answer:
// it plays what it had buffered, then freezes. mpv opens each file on its own.
describe("a subtitle file the server is slow to send, on Android TV", () => {
  const sidecar = (index: number, lang: string): MediaStream => ({
    Type: "Subtitle",
    Index: index,
    Language: lang,
    DeliveryMethod: "External",
    DeliveryUrl: `/Videos/item-1/source-1/Subtitles/${index}/0/Stream.srt`,
  });
  const playerTrack = (id: number, lang: string, index: number) => ({
    id,
    lang,
    title: "",
    codec: "subrip",
    external: true,
    externalFilename: `${api.basePath}/Videos/item-1/source-1/Subtitles/${index}/0/Stream.srt`,
  });
  const fetchFile = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
  const file = () =>
    ({
      ok: true,
      body: new ReadableStream({ start: (controller) => controller.close() }),
    }) as unknown as Response;
  /** Holds the next file asked for until the server sends it. */
  const holdFile = () => {
    let send: () => void = () => {};
    fetchFile.mockImplementationOnce(
      (_url, init) =>
        new Promise((resolve, reject) => {
          send = () => resolve(file());
          init?.signal?.addEventListener("abort", () => reject(new Error()));
        }),
    );
    return () => act(async () => send());
  };
  const askedFiles = () => fetchFile.mock.calls.map(([url]) => url);
  /** Not awaited: a pick lasts as long as its file is on its way. */
  const pick = (index: number) =>
    act(async () => {
      mockControlsProps?.onSubtitleIndexChange?.(index);
    });
  const announceTracks = () =>
    act(async () => {
      mockPlayerProps?.onTracksReady?.({ nativeEvent: {} } as Parameters<
        NonNullable<MpvPlayerViewProps["onTracksReady"]>
      >[0]);
    });
  const embeddedTracks = mockPlayer.getSubtitleTracks.getMockImplementation();

  beforeEach(() => {
    stubReactNative({ OS: "android", isTV: true });
    jest.spyOn(console, "log").mockImplementation(() => {});
    mockSettings.videoPlayer = undefined;
    mockParams.subtitleIndex = "2";
    mockMediaStreams = [sidecar(2, "fre"), sidecar(3, "eng")];
    mockPlayer.getSubtitleTracks.mockImplementation(async () => [
      playerTrack(1, "fre", 2),
      playerTrack(2, "eng", 3),
    ]);
    mockRouter.replace.mockClear();
    mockPlayer.setSubtitleTrack.mockClear();
    mockPlayer.disableSubtitles.mockClear();
    fetchFile.mockReset().mockImplementation(async () => file());
    jest.spyOn(globalThis, "fetch").mockImplementation(fetchFile);
    api.mock.reset();
    api.mock.onGet(/\/Items\/item-1/).reply(200, {
      Id: "item-1",
      Type: "Movie",
      RunTimeTicks: RUNTIME_TICKS,
    });
    api.mock.onPost(/\/Sessions\/Playing/).reply(204);
  });

  afterEach(async () => {
    await screen.unmount();
    const played = new Set(
      startReports().map((request) => JSON.parse(request.data).ItemId),
    );
    await waitFor(() => expect(stopReports()).toHaveLength(played.size));
    stubReactNative();
    mockNextItem = null;
    mockPreviousItem = null;
    mockTranscodingUrl = undefined;
    mockParams.subtitleIndex = "";
    mockMediaStreams = [];
    if (embeddedTracks)
      mockPlayer.getSubtitleTracks.mockImplementation(embeddedTracks);
    jest.restoreAllMocks();
  });

  test("is shown once the server has sent it", async () => {
    const send = holdFile();
    await openPlayer();
    await announceTracks();

    expect(askedFiles()).toEqual([playerTrack(1, "fre", 2).externalFilename]);
    expect(mockPlayer.setSubtitleTrack).not.toHaveBeenCalled();
    // A default text track of the file would show in its place meanwhile.
    expect(mockPlayer.disableSubtitles).toHaveBeenCalled();

    await send();
    expect(mockPlayer.setSubtitleTrack.mock.calls).toEqual([[1]]);
  });

  test("is left off after two errors, and stays the pick", async () => {
    fetchFile.mockRejectedValueOnce(new Error());
    fetchFile.mockRejectedValueOnce(new Error());
    await openPlayer();
    await announceTracks();

    expect(askedFiles()).toHaveLength(2);
    expect(mockPlayer.setSubtitleTrack).not.toHaveBeenCalled();
    // Off here would also be what the next episode opens with.
    expect(mockControlsProps?.subtitleIndex).toBe(2);

    // Picked again, it gets another chance.
    await pick(2);
    expect(mockPlayer.setSubtitleTrack.mock.calls).toEqual([[1]]);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  test("is asked for at each pick: the server may have gone silent since", async () => {
    await openPlayer();
    await announceTracks();
    await pick(-1);
    mockPlayer.setSubtitleTrack.mockClear();
    holdFile();
    await pick(2);

    expect(askedFiles()).toHaveLength(2);
    expect(mockPlayer.setSubtitleTrack).not.toHaveBeenCalled();
  });

  test("is shown even when the player failed to turn the last one off", async () => {
    mockPlayer.disableSubtitles.mockRejectedValueOnce(new Error());
    await openPlayer();
    await announceTracks();

    expect(mockPlayer.setSubtitleTrack.mock.calls).toEqual([[1]]);
  });

  test("stays on screen when it is picked again", async () => {
    await openPlayer();
    await announceTracks();
    mockPlayer.disableSubtitles.mockClear();
    mockPlayer.getCurrentSubtitleTrack.mockResolvedValueOnce(1);
    await pick(2);

    expect(mockPlayer.disableSubtitles).not.toHaveBeenCalled();
    expect(askedFiles()).toHaveLength(1);
  });

  describe("picked again while the player is slow to say what is on screen", () => {
    /** Picks the subtitle again, and holds the player's answer. */
    const pickAgain = async () => {
      await openPlayer();
      await announceTracks();
      let answer!: (track: number) => void;
      let fail!: (error: Error) => void;
      mockPlayer.getCurrentSubtitleTrack.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            answer = resolve;
            fail = reject;
          }),
      );
      await pick(2);
      mockPlayer.setSubtitleTrack.mockClear();
      return {
        nothing: () => act(async () => answer(0)),
        anError: () => act(async () => fail(new Error())),
      };
    };

    test.each(["nothing", "anError"] as const)(
      "does not come back once subtitles are turned off, on %s",
      async (reply) => {
        const answers = await pickAgain();
        await pick(-1);

        await answers[reply]();
        expect(mockPlayer.setSubtitleTrack).not.toHaveBeenCalled();
        expect(mockControlsProps?.subtitleIndex).toBe(-1);
        expect(askedFiles()).toHaveLength(1);
      },
    );

    test("does not come back over a later pick", async () => {
      const answers = await pickAgain();
      await pick(3);

      await answers.nothing();
      expect(mockPlayer.setSubtitleTrack.mock.calls).toEqual([[2]]);
      expect(mockControlsProps?.subtitleIndex).toBe(3);
    });

    test("does not reach the player of the next episode", async () => {
      const answers = await pickAgain();
      api.mock.onGet(/\/Items\/item-2/).reply(200, {
        Id: "item-2",
        Type: "Movie",
        RunTimeTicks: RUNTIME_TICKS,
      });
      const mounts = mockPlayerMounts;
      mockParams.itemId = "item-2";
      try {
        await screen.rerender(<DirectPlayerPage />);
        await waitFor(() => expect(mockPlayerMounts).toBe(mounts + 1));
        await waitFor(() => expect(startReports()).toHaveLength(2));
        await answers.nothing();

        expect(mockPlayer.setSubtitleTrack).not.toHaveBeenCalled();
        expect(askedFiles()).toHaveLength(1);
      } finally {
        mockParams.itemId = "item-1";
      }
    });

    // The replaced player answers with an error and has no track any more.
    test.each<[string, () => unknown]>([
      [
        "a subtitle burned into the picture",
        () => mockControlsProps?.onSubtitleIndexChange?.(4),
      ],
      ["a new quality", () => mockControlsProps?.onBitrateChange?.(4_000_000)],
      ["the next episode", () => mockControlsProps?.goToNextItem?.()],
      ["the previous episode", () => mockControlsProps?.goToPreviousItem?.()],
      // An audio file of its own is not in the stream.
      [
        "an external audio track",
        () => mockControlsProps?.onAudioIndexChange?.(5),
      ],
    ])("does not start the film again over %s", async (_, change) => {
      mockNextItem = { Id: "item-2", Type: "Episode" };
      mockPreviousItem = { Id: "item-0", Type: "Episode" };
      mockMediaStreams = [
        sidecar(2, "fre"),
        { Type: "Subtitle", Index: 4, DeliveryMethod: "Encode" },
        { Type: "Audio", Index: 5, IsExternal: true },
      ];
      const answers = await pickAgain();
      await act(async () => {
        change();
      });
      mockPlayer.getSubtitleTracks.mockImplementation(async () => []);

      await answers.anError();
      expect(mockRouter.replace).toHaveBeenCalledTimes(1);
      expect(askedFiles()).toHaveLength(1);
    });

    test("is shown when another subtitle is still on screen", async () => {
      await openPlayer();
      await announceTracks();
      // The first pick never gets as far as turning the last subtitle off.
      mockPlayer.getSubtitleTracks.mockImplementationOnce(
        () => new Promise(() => {}),
      );
      await pick(3);
      mockPlayer.setSubtitleTrack.mockClear();
      mockPlayer.getCurrentSubtitleTrack.mockResolvedValueOnce(1);
      await pick(3);

      expect(mockPlayer.setSubtitleTrack.mock.calls).toEqual([[2]]);
    });

    test("is shown when nothing else was picked", async () => {
      const answers = await pickAgain();

      await answers.nothing();
      expect(mockPlayer.setSubtitleTrack.mock.calls).toEqual([[1]]);
    });
  });

  // The player left behind lists no track any more.
  test.each<[string, () => unknown]>([
    ["the next episode", () => mockControlsProps?.goToNextItem?.()],
    ["the previous episode", () => mockControlsProps?.goToPreviousItem?.()],
    [
      "another audio track of a converted film",
      () => mockControlsProps?.onAudioIndexChange?.(1),
    ],
  ])(
    "does not start the film again over %s, its track still looked for",
    async (change, leave) => {
      mockNextItem = { Id: "item-2", Type: "Episode" };
      mockPreviousItem = { Id: "item-0", Type: "Episode" };
      if (change.includes("converted"))
        mockTranscodingUrl = "/videos/item-1/master.m3u8";
      await openPlayer();
      await announceTracks();
      let list: (tracks: ReturnType<typeof playerTrack>[]) => void = () => {};
      mockPlayer.getSubtitleTracks.mockImplementationOnce(
        () => new Promise((resolve) => (list = resolve)),
      );
      await pick(3);
      await act(async () => {
        leave();
      });

      await act(async () => list([]));
      expect(mockRouter.replace).toHaveBeenCalledTimes(1);
      expect(askedFiles()).toHaveLength(1);
    },
  );

  // ExoPlayer leaves out a file whose format its address does not tell.
  test("starts the film again at once when the player has no track for it", async () => {
    await openPlayer();
    await announceTracks();
    mockPlayer.getSubtitleTracks.mockImplementation(async () => []);
    holdFile();
    await pick(3);

    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    expect(askedFiles()).toHaveLength(1);
  });

  test("does not come back once subtitles are turned off", async () => {
    const send = holdFile();
    await openPlayer();
    await announceTracks();
    await pick(-1);

    await send();
    expect(mockPlayer.setSubtitleTrack).not.toHaveBeenCalled();
    expect(mockControlsProps?.subtitleIndex).toBe(-1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  // The page stays up when there is no screen to go back to.
  test("is no longer asked for once a remote Stop ended the film", async () => {
    holdFile();
    await openPlayer();
    await announceTracks();
    const request = fetchFile.mock.calls[0][1];
    expect(request?.signal?.aborted).toBe(false);

    await act(async () => mockSocketCommands.stopPlayback?.());
    expect(request?.signal?.aborted).toBe(true);
    expect(mockPlayer.setSubtitleTrack).not.toHaveBeenCalled();
  });

  // Nothing to download: only the wait for the track list can hold it up.
  test("does not come back once subtitles are turned off, inside the film itself", async () => {
    mockMediaStreams = [
      { Type: "Subtitle", Index: 2, Language: "fre", DeliveryMethod: "Embed" },
    ];
    const inTheFilm = [{ id: 1, lang: "fre", title: "", codec: "subrip" }];
    mockPlayer.getSubtitleTracks.mockImplementation(async () => inTheFilm);
    await openPlayer();
    await announceTracks();
    expect(mockPlayer.setSubtitleTrack.mock.calls).toEqual([[1]]);
    mockPlayer.setSubtitleTrack.mockClear();
    let list: (tracks: typeof inTheFilm) => void = () => {};
    mockPlayer.getSubtitleTracks.mockImplementationOnce(
      () => new Promise((resolve) => (list = resolve)),
    );
    await pick(2);
    await pick(-1);

    await act(async () => list(inTheFilm));
    expect(mockPlayer.setSubtitleTrack).not.toHaveBeenCalled();
    expect(mockControlsProps?.subtitleIndex).toBe(-1);
  });

  test("does not come back over a later pick", async () => {
    const send = holdFile();
    await openPlayer();
    await announceTracks();
    await pick(3);

    await send();
    expect(mockPlayer.setSubtitleTrack.mock.calls).toEqual([[2]]);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  test("does not turn off a later pick shown before its own track is found", async () => {
    await openPlayer();
    await announceTracks();
    let list: (tracks: ReturnType<typeof playerTrack>[]) => void = () => {};
    mockPlayer.getSubtitleTracks.mockImplementationOnce(
      () => new Promise((resolve) => (list = resolve)),
    );
    await pick(2);
    await pick(3);
    mockPlayer.disableSubtitles.mockClear();
    await act(async () => list([playerTrack(1, "fre", 2)]));

    expect(mockPlayer.disableSubtitles).not.toHaveBeenCalled();
    expect(mockPlayer.setSubtitleTrack).toHaveBeenLastCalledWith(2);
  });

  test.each<[string, () => unknown]>([
    [
      "added on",
      () => mockControlsProps?.addSubtitleFile?.("file:///saved/ger.srt"),
    ],
    [
      "picked among those of",
      () => mockControlsProps?.onSubtitleIndexChange?.(localSubtitleIndex(0)),
    ],
  ])("does not come back over a file %s the TV", async (_, show) => {
    const send = holdFile();
    await openPlayer();
    await announceTracks();
    await act(async () => {
      show();
    });

    await send();
    expect(mockPlayer.setSubtitleTrack).not.toHaveBeenCalled();
  });

  // The player is gone, or about to be: the page would start the film again on
  // the choices it had before, or show a track by its number in the old player.
  test.each<[string, () => unknown, { replaces?: boolean }?]>([
    [
      "a new quality",
      () => mockControlsProps?.onBitrateChange?.(4_000_000),
      { replaces: true },
    ],
    [
      "the next episode",
      () => mockControlsProps?.goToNextItem?.(),
      { replaces: true },
    ],
    [
      "a refresh of its tracks",
      () => {
        mockStreamHold.held = true;
        mockControlsProps?.onRefreshSubtitleTracks?.();
      },
    ],
    [
      "a new server address",
      () => {
        mockStreamHold.held = true;
        getDefaultStore().set(apiAtom, new Proxy(api, {}));
      },
    ],
    [
      "another audio track of a converted film",
      () => mockControlsProps?.onAudioIndexChange?.(1),
      { replaces: true },
    ],
    ["the end of the page", () => screen.unmount()],
  ])(
    "does not start the film again over %s",
    async (change, leave, { replaces = false } = {}) => {
      mockNextItem = { Id: "item-2", Type: "Episode" };
      if (change.includes("converted"))
        mockTranscodingUrl = "/videos/item-1/master.m3u8";
      await openPlayer();
      await announceTracks();
      const send = holdFile();
      await pick(3);
      mockPlayer.getSubtitleTracks.mockImplementation(async () => []);
      mockPlayer.setSubtitleTrack.mockClear();
      await act(async () => {
        leave();
      });
      expect(mockRouter.replace).toHaveBeenCalledTimes(replaces ? 1 : 0);
      mockRouter.replace.mockClear();

      await send();
      expect(mockRouter.replace).not.toHaveBeenCalled();
      // A replaced player is destroyed by then, and ignores it.
      if (!replaces) expect(mockPlayer.setSubtitleTrack).not.toHaveBeenCalled();
      mockStreamHold.held = false;
      await act(async () => mockStreamHold.release?.());
      mockStreamHold.release = undefined;
      await act(async () => getDefaultStore().set(apiAtom, api));
    },
  );

  test("is applied again by the tracks of a refreshed stream", async () => {
    await openPlayer();
    await announceTracks();
    mockPlayer.setSubtitleTrack.mockClear();
    holdFile();
    await pick(3);
    await act(async () => {
      mockControlsProps?.onRefreshSubtitleTracks?.();
    });
    await announceTracks();

    expect(mockPlayer.setSubtitleTrack.mock.calls).toEqual([[2]]);
  });

  test("goes straight to mpv", async () => {
    mockSettings.videoPlayer = VideoPlayer.MPV;
    await openPlayer();
    await announceTracks();

    expect(askedFiles()).toEqual([]);
    expect(mockPlayer.setSubtitleTrack.mock.calls).toEqual([[1]]);
  });
});

// iOS keeps the back swipe off for the player (playerRouteOptions): the screens
// shown before it has a stream were left with no way out on an iPhone.
describe("direct player before it has a stream", () => {
  beforeEach(() => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    mockRouter.back.mockClear();
    api.mock.reset();
    api.mock.onGet(/\/Items\/item-1/).reply(200, {
      Id: "item-1",
      Type: "Episode",
      RunTimeTicks: RUNTIME_TICKS,
    });
  });

  afterEach(() => {
    screen.unmount();
    mockStreamHold.held = false;
    mockStreamHold.release = undefined;
    stubReactNative();
    jest.restoreAllMocks();
  });

  const itemRequestFails = () => {
    api.mock.onGet(/\/Items\/item-1/).reply(500);
  };
  const streamOnItsWay = () => {
    mockStreamHold.held = true;
  };

  test.each([
    [
      "the item request failed",
      itemRequestFails,
      () => screen.findByText("player.error"),
    ],
    [
      "the stream is still on its way",
      streamOnItsWay,
      () => waitFor(() => expect(mockStreamHold.release).toBeDefined()),
    ],
  ])("fills the player route when %s", async (_state, arrange, ready) => {
    arrange();
    await render(<DirectPlayerPage />);
    await ready();

    const root = screen.toJSON();
    if (!root || Array.isArray(root))
      throw new Error("Expected one player root");
    const { flex, width, height } = StyleSheet.flatten(root.props.style);
    expect({ flex, width, height }).toEqual({
      flex: 1,
      width: undefined,
      height: undefined,
    });
  });

  test.each([
    ["the item request failed", itemRequestFails],
    ["the stream is still on its way", streamOnItsWay],
  ])("offers a close button when %s", async (_state, arrange) => {
    arrange();
    await render(<DirectPlayerPage />);

    fireEvent.press(await screen.findByLabelText("common.close"));

    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });

  // The remote's back key leaves it, and a button would take the focus.
  test("offers none on TV", async () => {
    stubReactNative({ isTV: true });
    itemRequestFails();
    await render(<DirectPlayerPage />);

    await waitFor(() => expect(api.mock.history.get.length).toBeGreaterThan(0));
    expect(screen.queryByLabelText("common.close")).toBeNull();
  });
});

describe("a player left while its stream is negotiated", () => {
  beforeEach(() => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    api.mock.reset();
    api.mock.onGet(/\/Items\/item-1/).reply(200, {
      Id: "item-1",
      Type: "TvChannel",
    });
    api.mock.onPost().reply(204);
    mockStreamHold.held = true;
    mockStreamHold.liveStreamId = "live-1";
  });

  afterEach(() => {
    mockStreamHold.held = false;
    mockStreamHold.release = undefined;
    mockStreamHold.liveStreamId = undefined;
    mockStreamHold.requiredHttpHeaders = undefined;
    mockStreamHold.remote = undefined;
    mockStreamHold.url = undefined;
    jest.restoreAllMocks();
  });

  // The live stream the server opened for it came back after the page was
  // gone: nothing closed it, and it held its tuner until the server reaped it.
  test("closes the live stream that comes back after it", async () => {
    await render(<DirectPlayerPage />);
    await waitFor(() => expect(mockStreamHold.release).toBeDefined());
    await screen.unmount();

    await act(async () => mockStreamHold.release?.());

    await waitFor(() =>
      expect(
        api.mock.history.post.map((request) => request.url ?? ""),
      ).toContainEqual(
        expect.stringContaining("/LiveStreams/Close?liveStreamId=live-1"),
      ),
    );
    expect(startReports()).toHaveLength(0);
  });
});

// A forced original leaves out what it cannot draw: the stream lists subtitle
// 3 of the item's source, not 2, the French one the route picks.
describe("direct player, a pick the stream does not list", () => {
  const subtitle = (Index: number, Language: string): MediaStream => ({
    Type: "Subtitle",
    Index,
    Language,
    Codec: "subrip",
    DeliveryMethod: "Embed",
  });

  beforeEach(() => {
    stubReactNative({ isTV: true });
    jest.spyOn(console, "log").mockImplementation(() => {});
    mockRouter.replace.mockClear();
    mockParams.subtitleIndex = "2";
    mockParams.bitrateValue = "max";
    mockSettings.neverTranscodeAtMax = true;
    mockMediaStreams = [subtitle(3, "eng")];
    api.mock.reset();
    api.mock.onGet(/\/Items\/item-1/).reply(200, {
      Id: "item-1",
      Type: "Movie",
      RunTimeTicks: RUNTIME_TICKS,
      MediaSources: [
        {
          Id: "source-1",
          MediaStreams: [subtitle(2, "fre"), subtitle(3, "eng")],
        },
      ],
    });
    api.mock.onPost(/\/Sessions\/Playing/).reply(204);
  });

  afterEach(async () => {
    await screen.unmount();
    await waitFor(() => expect(stopReports()).toHaveLength(1));
    stubReactNative();
    mockParams.subtitleIndex = "";
    mockParams.bitrateValue = "";
    mockMediaStreams = [];
    mockNextItem = null;
    mockRealAutoSubtitles = false;
    mockMuted = false;
    delete mockSettings.neverTranscodeAtMax;
    delete mockSettings.rememberSubtitleSelections;
    delete mockSettings.subtitlesOnMute;
    jest.restoreAllMocks();
  });

  test("reports no subtitle", async () => {
    await openPlayer();

    expect(JSON.parse(startReports()[0].data).SubtitleStreamIndex).toBe(-1);
  });

  // ExoPlayer otherwise shows a default text track of the file by itself.
  test("tells the player there is none", async () => {
    await openPlayer();
    mockPlayer.disableSubtitles.mockClear();

    await act(async () => {
      mockPlayerProps?.onTracksReady?.({ nativeEvent: {} } as Parameters<
        NonNullable<MpvPlayerViewProps["onTracksReady"]>
      >[0]);
    });

    expect(mockPlayer.disableSubtitles).toHaveBeenCalled();
  });

  test("asks for the pick again at another quality", async () => {
    await openPlayer();

    await act(async () => mockControlsProps?.onBitrateChange?.(4_000_000));

    expect(restartParam("subtitleIndex")).toBe("2");
  });

  // Turning the automatic subtitle off with the sound back dropped the pick, and
  // the next quality asked for no subtitle.
  test("keeps the pick across a mute and its return", async () => {
    mockRealAutoSubtitles = true;
    mockSettings.subtitlesOnMute = true;
    const setMuted = async (muted: boolean) => {
      mockMuted = muted;
      await screen.rerender(<DirectPlayerPage />);
    };
    await openPlayer();
    await act(async () => {
      mockPlayerProps?.onTracksReady?.({ nativeEvent: {} } as Parameters<
        NonNullable<MpvPlayerViewProps["onTracksReady"]>
      >[0]);
    });

    await setMuted(true);
    await waitFor(() =>
      expect(mockPlayer.setSubtitleTrack).toHaveBeenCalledWith(1),
    );
    mockPlayer.disableSubtitles.mockClear();
    await setMuted(false);
    await waitFor(() => expect(mockPlayer.disableSubtitles).toHaveBeenCalled());
    expect(mockRouter.replace).not.toHaveBeenCalled();

    await act(async () => mockControlsProps?.onBitrateChange?.(4_000_000));

    expect(restartParam("subtitleIndex")).toBe("2");
  });

  test("carries the pick to the next item", async () => {
    mockSettings.rememberSubtitleSelections = true;
    mockNextItem = {
      Id: "item-2",
      Type: "Movie",
      MediaSources: [
        {
          Id: "source-2",
          MediaStreams: [subtitle(5, "fre"), subtitle(6, "eng")],
        },
      ],
    };
    await openPlayer();

    await act(async () => mockControlsProps?.goToNextItem?.());

    expect(restartParam("subtitleIndex")).toBe("5");
  });
});

// UIKit closes a pushed screen on Menu before JavaScript hears of it.
describe("direct player, Menu on Apple TV", () => {
  beforeEach(() => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    api.mock.reset();
    api.mock.onGet(/\/Items\/item-1/).reply(200, {
      Id: "item-1",
      Type: "Movie",
      RunTimeTicks: RUNTIME_TICKS,
    });
    api.mock.onPost(/\/Sessions\/Playing/).reply(204);
  });

  afterEach(async () => {
    mockIsFocused = true;
    await screen.unmount();
    await waitFor(() => expect(stopReports()).toHaveLength(1));
    stubReactNative();
    jest.restoreAllMocks();
  });

  const setShown = (shown: boolean) =>
    act(async () => mockControlsProps?.setShowControls(shown));

  test("the video view takes it only while the controls are shown", async () => {
    stubReactNative({ isTV: true });
    await openPlayer();
    expect(mockPlayerProps?.takesMenuPress).toBe(true);

    await setShown(false);
    expect(mockPlayerProps?.takesMenuPress).toBe(false);

    await setShown(true);
    expect(mockPlayerProps?.takesMenuPress).toBe(true);
  });

  test("a sheet over the player keeps it", async () => {
    stubReactNative({ isTV: true });
    await openPlayer();

    mockIsFocused = false;
    await screen.rerender(<DirectPlayerPage />);

    expect(mockPlayerProps?.takesMenuPress).toBe(false);
  });

  test("the press goes to the controls", async () => {
    stubReactNative({ isTV: true });
    await openPlayer();
    const hide = jest.fn();
    if (mockControlsProps?.menuPressRef)
      mockControlsProps.menuPressRef.current = hide;

    await act(async () => mockPlayerProps?.onMenuPress?.());

    expect(hide).toHaveBeenCalledTimes(1);
  });

  // Back reaches the controls there, and ExoPlayer has no such prop.
  test.each([
    ["Android TV", { OS: "android", isTV: true }],
    ["a phone", { OS: "ios", isTV: false }],
  ] as const)("%s is left as it was", async (_name, platform) => {
    stubReactNative(platform);
    await openPlayer();

    expect(mockPlayerProps).not.toHaveProperty("takesMenuPress");
    expect(mockPlayerProps).not.toHaveProperty("onMenuPress");
  });
});
