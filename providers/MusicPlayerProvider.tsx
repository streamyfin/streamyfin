import type { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getSessionApi } from "@jellyfin/sdk/lib/utils/api";
import { useAtomValue } from "jotai";
import React, {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform } from "react-native";
import {
  RECEIVER_MAX_QUEUE_ITEMS,
  SWITCH_LOAD_WINDOW_MS,
} from "@/constants/Cast";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import {
  DEFAULT_MUSIC_NORMALIZATION_MODE,
  MUSIC_RESUME_END_MARGIN_SECONDS,
  PREVIOUS_RESTARTS_TRACK_AFTER_SECONDS,
} from "@/constants/Music";
import { PROGRESS_REPORT_INTERVAL } from "@/constants/Playback";
import { useMusicCast } from "@/hooks/useMusicCast";
import {
  type MusicCastRemoteView,
  useMusicCastRemote,
} from "@/hooks/useMusicCastRemote";
import {
  CastMediaPlayerState,
  CastState,
  onCastMediaStatusChanged,
  useRemoteTarget,
} from "@/modules/mpv-player/src/cast";
import {
  downloadTrack,
  getLocalPath,
  initAudioStorage,
  isDownloading,
  setMaxCacheSizeMB,
} from "@/providers/AudioStorage";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useNetworkStatus } from "@/providers/NetworkStatusProvider";
import { useWebSocketContext } from "@/providers/WebSocketProvider";
import {
  claimAudioOwner,
  getAudioOwner,
  hasAudiobookOptions,
  markMusicOptionsRestored,
  onAudioOwnerChange,
  releaseAudioOwner,
} from "@/services/audioOwner";
import {
  setMusicNormalizationMode,
  setMusicNormalizationTrack,
} from "@/services/MusicNormalization";
import { ensureTrackPlayerSetup } from "@/services/trackPlayerSetup";
import { settingsAtom } from "@/utils/atoms/settings";
import { queueWindow, receiverItemId } from "@/utils/cast/jellyfinReceiver";
import {
  currentPlayChoice,
  isPressForTargetHeld,
} from "@/utils/cast/playTarget";
import { markSwitchCarried, switchBackInFlight } from "@/utils/cast/switchBack";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { markExpectedError } from "@/utils/errors";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import {
  type MusicRepeatMode,
  parsePlaybackModeCommand,
  toJellyfinRepeatMode,
  toPlaybackOrder,
} from "@/utils/jellyfin/playbackModes";
import { logAndCaptureError, writeInfoLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { nativeQueueEnded, playNative } from "@/utils/music/nativePlay";
import {
  editNativeQueue,
  nativeIndexOf,
  nativeInsertIndexFor,
} from "@/utils/music/nativeQueue";
import { toTrackNormalizationGains } from "@/utils/music/normalization";
import { isVideoSessionOpen } from "@/utils/videoSession";

// Conditionally import TrackPlayer only on non-TV platforms
// This prevents the native module from being loaded on TV where it doesn't exist
const TrackPlayer = Platform.isTV
  ? null
  : require("react-native-track-player").default;

const TrackPlayerModule = Platform.isTV
  ? null
  : require("react-native-track-player");

// Extract types and enums from the module (only available on non-TV)
const Capability = TrackPlayerModule?.Capability;
const TPRepeatMode = TrackPlayerModule?.RepeatMode;
const TPEvent = TrackPlayerModule?.Event;
const TPState = TrackPlayerModule?.State;
type Track = NonNullable<typeof TrackPlayerModule>["Track"];
type Progress = NonNullable<typeof TrackPlayerModule>["Progress"];

// Storage keys
const STORAGE_KEYS = {
  QUEUE: "music_player_queue",
  QUEUE_INDEX: "music_player_queue_index",
  REPEAT_MODE: "music_player_repeat_mode",
  SHUFFLE_ENABLED: "music_player_shuffle_enabled",
  CURRENT_PROGRESS: "music_player_progress",
  // Which account the persisted queue belongs to, as `serverId:userId`.
  QUEUE_OWNER: "music_player_queue_owner",
} as const;

// A queue belongs to one account: same server, other user is a different queue.
const sessionKeyFor = (
  user?: { Id?: string | null; ServerId?: string | null } | null,
) => (user?.Id ? `${user.ServerId ?? ""}:${user.Id}` : null);

export type RepeatMode = MusicRepeatMode;

interface TrackMediaInfo {
  mediaSource: MediaSourceInfo | null;
  isTranscoding: boolean;
}

interface PreparedTrack {
  track: Track;
  sessionId: string | null;
  mediaSource: MediaSourceInfo | null;
  isTranscoding: boolean;
  mediaInfo: TrackMediaInfo | null;
}

interface MusicPlayerState {
  currentTrack: BaseItemDto | null;
  queue: BaseItemDto[];
  originalQueue: BaseItemDto[]; // Original order before shuffle
  queueIndex: number;
  isPlaying: boolean;
  isLoading: boolean;
  loadingTrackId: string | null; // Track ID being loaded
  progress: number;
  duration: number;
  streamUrl: string | null;
  playSessionId: string | null;
  repeatMode: RepeatMode;
  shuffleEnabled: boolean;
  mediaSource: MediaSourceInfo | null;
  isTranscoding: boolean;
  trackMediaInfoMap: Record<string, TrackMediaInfo>;
}

interface MusicPlayerContextType extends MusicPlayerState {
  // The native player exists. Nothing may poll it before this is true.
  isPlayerReady: boolean;

  // Playback control
  playTrack: (track: BaseItemDto, queue?: BaseItemDto[]) => void;
  playQueue: (queue: BaseItemDto[], startIndex?: number) => void;
  playAlbum: (albumId: string, startIndex?: number) => void;
  playPlaylist: (playlistId: string, startIndex?: number) => void;
  /**
   * For a play that has to ask the server for its queue first. Claimed at the
   * press, it returns whether that press is still the latest one: `playTrack`,
   * `playQueue`, a later claim, a stop and the end of the session all
   * supersede it.
   */
  claimPlay: () => () => boolean;
  pause: () => void;
  resume: () => void;
  togglePlayPause: () => void;
  next: () => void;
  previous: () => void;
  seek: (position: number) => void;
  stop: () => void;

  // Queue management
  addToQueue: (tracks: BaseItemDto | BaseItemDto[]) => void;
  playNext: (tracks: BaseItemDto | BaseItemDto[]) => void;
  removeFromQueue: (index: number) => void;
  moveInQueue: (fromIndex: number, toIndex: number) => void;
  reorderQueue: (newQueue: BaseItemDto[]) => void;
  clearQueue: () => void;
  jumpToIndex: (index: number) => void;
  /**
   * Whether tracks can be taken out of the queue, moved or shuffled: not while
   * a Cast receiver plays it, which has no command for any of those.
   */
  canEditQueue: boolean;

  // Modes
  setRepeatMode: (mode: RepeatMode) => void;
  toggleShuffle: () => void;

  // Internal setters (for playback engine)
  setProgress: (progress: number) => void;
  setDuration: (duration: number) => void;
  setIsPlaying: (isPlaying: boolean) => void;
  /** Offers a heartbeat; says whether it went out. */
  reportProgress: () => boolean;
  onTrackEnd: () => void;
  syncFromTrackPlayer: () => void;

  // Audio caching
  triggerLookahead: () => void;
}

const defaultState: MusicPlayerState = {
  currentTrack: null,
  queue: [],
  originalQueue: [],
  queueIndex: 0,
  isPlaying: false,
  isLoading: false,
  loadingTrackId: null,
  progress: 0,
  duration: 0,
  streamUrl: null,
  playSessionId: null,
  repeatMode: "off",
  shuffleEnabled: false,
  mediaSource: null,
  isTranscoding: false,
  trackMediaInfoMap: {},
};

// No-op function for TV stub
const noop = () => {};

const MusicPlayerContext = createContext<MusicPlayerContextType | undefined>(
  undefined,
);

export const useMusicPlayer = () => {
  const context = useContext(MusicPlayerContext);
  if (!context) {
    throw new Error("useMusicPlayer must be used within MusicPlayerProvider");
  }
  return context;
};

interface MusicPlayerProviderProps {
  children: ReactNode;
}

// Stub provider for tvOS - music playback is not supported
const TVMusicPlayerProvider: React.FC<MusicPlayerProviderProps> = ({
  children,
}) => {
  const value: MusicPlayerContextType = {
    ...defaultState,
    isPlayerReady: false,
    playTrack: noop,
    playQueue: noop,
    playAlbum: noop,
    playPlaylist: noop,
    claimPlay: () => () => false,
    pause: noop,
    resume: noop,
    togglePlayPause: noop,
    next: noop,
    previous: noop,
    seek: noop,
    stop: noop,
    addToQueue: noop,
    playNext: noop,
    removeFromQueue: noop,
    moveInQueue: noop,
    reorderQueue: noop,
    clearQueue: noop,
    jumpToIndex: noop,
    canEditQueue: false,
    setRepeatMode: noop,
    toggleShuffle: noop,
    setProgress: noop,
    setDuration: noop,
    setIsPlaying: noop,
    reportProgress: () => false,
    onTrackEnd: noop,
    syncFromTrackPlayer: noop,
    triggerLookahead: noop,
  };

  return (
    <MusicPlayerContext.Provider value={value}>
      {children}
    </MusicPlayerContext.Provider>
  );
};

// Persistence helpers
const saveQueueToStorage = (
  queue: BaseItemDto[],
  queueIndex: number,
  owner: string | null,
) => {
  try {
    storage.set(STORAGE_KEYS.QUEUE, JSON.stringify(queue));
    storage.set(STORAGE_KEYS.QUEUE_INDEX, queueIndex.toString());
    if (owner) storage.set(STORAGE_KEYS.QUEUE_OWNER, owner);
  } catch {
    // Silently fail
  }
};

const loadQueueFromStorage = (): {
  queue: BaseItemDto[];
  queueIndex: number;
} | null => {
  try {
    const queueJson = storage.getString(STORAGE_KEYS.QUEUE);
    const indexStr = storage.getString(STORAGE_KEYS.QUEUE_INDEX);

    if (queueJson && indexStr) {
      const queue = JSON.parse(queueJson) as BaseItemDto[];
      const queueIndex = parseInt(indexStr, 10);
      if (queue.length > 0 && queueIndex >= 0 && queueIndex < queue.length) {
        return { queue, queueIndex };
      }
    }
  } catch {
    // Silently fail
  }
  return null;
};

const clearPersistedQueue = () => {
  // Per key: one failing removal must not leave the others behind.
  for (const key of [
    STORAGE_KEYS.QUEUE,
    STORAGE_KEYS.QUEUE_INDEX,
    STORAGE_KEYS.CURRENT_PROGRESS,
    STORAGE_KEYS.QUEUE_OWNER,
  ]) {
    try {
      storage.remove(key);
    } catch {
      // Silently fail
    }
  }
};

const loadQueueOwner = (): string | null => {
  try {
    return storage.getString(STORAGE_KEYS.QUEUE_OWNER) ?? null;
  } catch {
    return null;
  }
};

const loadRepeatMode = (): RepeatMode => {
  try {
    const mode = storage.getString(STORAGE_KEYS.REPEAT_MODE);
    if (mode === "off" || mode === "all" || mode === "one") {
      return mode;
    }
  } catch {
    // Silently fail
  }
  return "off";
};

const loadShuffleEnabled = (): boolean => {
  try {
    return storage.getBoolean(STORAGE_KEYS.SHUFFLE_ENABLED) ?? false;
  } catch {
    return false;
  }
};

const saveProgress = (progress: number) => {
  try {
    storage.set(STORAGE_KEYS.CURRENT_PROGRESS, progress.toString());
  } catch {
    // Silently fail
  }
};

const loadProgress = (): number => {
  try {
    const progressStr = storage.getString(STORAGE_KEYS.CURRENT_PROGRESS);
    if (progressStr) {
      return parseFloat(progressStr);
    }
  } catch {
    // Silently fail
  }
  return 0;
};

// Shuffle array using Fisher-Yates
const shuffleArray = <T,>(array: T[], currentIndex: number): T[] => {
  const result = [...array];
  const currentItem = result[currentIndex];

  // Remove current item
  result.splice(currentIndex, 1);

  // Shuffle remaining
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }

  // Put current item at the beginning
  result.unshift(currentItem);

  return result;
};

// Turns shuffle on or off for a queue that is already loaded, keeping the
// current track current.
const applyShuffle = (
  prev: MusicPlayerState,
  shuffleEnabled: boolean,
): MusicPlayerState => {
  if (shuffleEnabled) {
    return {
      ...prev,
      shuffleEnabled: true,
      queue: shuffleArray(prev.queue, prev.queueIndex),
      queueIndex: 0,
    };
  }

  const currentTrackId = prev.currentTrack?.Id;
  const newIndex = prev.originalQueue.findIndex((t) => t.Id === currentTrackId);
  return {
    ...prev,
    shuffleEnabled: false,
    queue: prev.originalQueue,
    queueIndex: Math.max(newIndex, 0),
  };
};

// Filter queue to only include downloaded items (for offline playback)
const filterQueueForOffline = (
  queue: BaseItemDto[],
  startIndex: number,
): { queue: BaseItemDto[]; startIndex: number } => {
  const startItem = queue[startIndex];
  const downloadedOnly = queue.filter((item) => getLocalPath(item.Id) !== null);
  const newStartIndex = downloadedOnly.findIndex((t) => t.Id === startItem?.Id);
  return {
    queue: downloadedOnly,
    startIndex: Math.max(newStartIndex, 0),
  };
};

// The lock screen and notification buttons music offers. An audiobook sets
// its own (jumps instead of skips), so these go back on whenever music takes
// the native player over from one.
const applyMusicPlayerOptions = () =>
  TrackPlayer.updateOptions({
    capabilities: [
      Capability.Play,
      Capability.Pause,
      Capability.SkipToNext,
      Capability.SkipToPrevious,
      Capability.SeekTo,
      Capability.Stop,
    ],
    compactCapabilities: [
      Capability.Play,
      Capability.Pause,
      Capability.SkipToNext,
      Capability.SkipToPrevious,
    ],
  });

/**
 * Claims the native player for music; true while a book's buttons, repeat
 * mode and speed are on it, so music puts its own back. A stopped book gives
 * the player up to no one and leaves its own on it.
 */
const claimForMusic = () => {
  const fromBook = hasAudiobookOptions();
  claimAudioOwner("music");
  return fromBook;
};

const toTrackPlayerRepeatMode = (mode: RepeatMode) => {
  switch (mode) {
    case "one":
      return TPRepeatMode?.Track;
    case "all":
      return TPRepeatMode?.Queue;
    default:
      return TPRepeatMode?.Off;
  }
};

/**
 * Puts back what a book changed on the native player: music's buttons, its
 * repeat mode, and the normal speed, which Android's reset keeps. A book that
 * takes the player meanwhile keeps its own: each write checks the owner with
 * no wait before it.
 */
const restoreMusicPlayer = async (repeatMode: RepeatMode) => {
  await applyMusicPlayerOptions();
  if (getAudioOwner() !== "music") return;
  await TrackPlayer.setRepeatMode(toTrackPlayerRepeatMode(repeatMode));
  if (getAudioOwner() !== "music") return;
  await TrackPlayer.setRate(1);
  markMusicOptionsRestored();
};

// Convert BaseItemDto to TrackPlayer Track
const itemToTrack = (
  item: BaseItemDto,
  url: string,
  api: Api,
  preferLocalAudio = true,
): Track => {
  // Physical pixels, fixed: the lock screen and notification pick their own size.
  const artwork =
    getItemImageUrl(api, item, "album", {
      width: 512,
      height: 512,
      pixels: true,
    }) ?? undefined;
  const artworkHeaders = getJellyfinHeadersForUrl(artwork, api.basePath);

  // Check if track is cached locally (permanent downloads take precedence)
  // getLocalPath returns full file:// URI if cached, null otherwise
  const cachedUrl = preferLocalAudio ? getLocalPath(item.Id) : null;
  const finalUrl = cachedUrl || url;

  if (cachedUrl) {
    console.log(
      `[MusicPlayer] Using cached file for ${item.Name}: ${cachedUrl}`,
    );
  }

  const track: Track = {
    id: item.Id || "",
    url: finalUrl,
    title: item.Name || "Unknown",
    artist: item.Artists?.join(", ") || item.AlbumArtist || "Unknown Artist",
    album: item.Album || undefined,
    artwork:
      artwork && artworkHeaders
        ? { uri: artwork, headers: artworkHeaders }
        : artwork,
    duration: item.RunTimeTicks
      ? item.RunTimeTicks / JELLYFIN_TICKS_PER_SECOND
      : undefined,
    // The gains ride on the track itself: the playback service sets the volume
    // from them when the track becomes active, with no queue to look it up in.
    ...toTrackNormalizationGains(item),
  };

  // A local file needs no headers; a stream from a protected server does.
  const streamHeaders = cachedUrl
    ? undefined
    : getJellyfinHeadersForUrl(finalUrl, api.basePath);
  if (streamHeaders) track.headers = streamHeaders;

  return track;
};

// Adds a track where the app queue has it rather than at the end, for a native
// queue that was filled out of order. A track that is already there is left.
const addInQueueOrder = async (
  appQueue: BaseItemDto[],
  appIndex: number,
  track: Track,
  isStale: () => boolean,
) => {
  const nativeQueue: Track[] = await TrackPlayer.getQueue();
  // The read was a wait like any other: see the note on isStale at the caller.
  if (isStale()) return;
  if (nativeIndexOf(nativeQueue, track.id) >= 0) return;
  await TrackPlayer.add(
    track,
    nativeInsertIndexFor(appQueue, appIndex, nativeQueue),
  );
};

// Points the state at the track the native player was just moved to. By id:
// the two queues only share indexes once the native one is fully loaded. When
// they do line up at `nativeIndex`, that row is the one, which matters for a
// track that is queued twice.
const withCurrentTrack = (
  prev: MusicPlayerState,
  nativeQueue: Track[],
  nativeIndex: number,
): MusicPlayerState => {
  const trackId: string | undefined = nativeQueue[nativeIndex]?.id;
  if (!trackId) return prev;

  const index =
    prev.queue[nativeIndex]?.Id === trackId
      ? nativeIndex
      : prev.queue.findIndex((t) => t.Id === trackId);
  if (index < 0) return prev;

  const track = prev.queue[index];
  const mediaInfo = track.Id ? prev.trackMediaInfoMap[track.Id] : null;
  return {
    ...prev,
    queueIndex: index,
    currentTrack: track,
    // A skip starts the track from 0, not from where the last one was.
    progress: 0,
    mediaSource: mediaInfo?.mediaSource ?? null,
    isTranscoding: mediaInfo?.isTranscoding ?? false,
  };
};

// Moves a queue that exists only on screen — restored after a restart, with
// nothing loaded natively — to another one of its tracks.
const withRestoredTrack = (
  prev: MusicPlayerState,
  index: number,
): MusicPlayerState => {
  const track = prev.queue[index];
  if (!track) return prev;
  return {
    ...prev,
    queueIndex: index,
    currentTrack: track,
    progress: 0,
    duration: track.RunTimeTicks
      ? Math.floor(track.RunTimeTicks / JELLYFIN_TICKS_PER_SECOND)
      : 0,
    mediaSource: null,
    isTranscoding: false,
  };
};

// Full implementation for non-TV platforms
const MobileMusicPlayerProvider: React.FC<MusicPlayerProviderProps> = ({
  children,
}) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const settings = useAtomValue(settingsAtom);
  const { isConnected, serverConnected } = useNetworkStatus();
  const { subscribe } = useWebSocketContext();
  const isOffline = !isConnected || serverConnected === false;
  const {
    castQueue,
    castState,
    client: castClient,
  } = useMusicCast({ api, userId: user?.Id });
  // Offline, the downloaded tracks stay on the phone: the receiver streams.
  const castConnected = castState === CastState.CONNECTED && !isOffline;
  const initializedRef = useRef(false);
  // Shared by every caller that needs the native player, so setup runs once.
  const playerSetupRef = useRef<Promise<void> | null>(null);
  const playerReadyRef = useRef(false);
  const [isPlayerReady, setIsPlayerReady] = useState(false);

  // Identifies the account the player currently belongs to, and lets async work
  // notice that the session moved on while it was awaiting.
  const sessionKey = sessionKeyFor(user);
  const sessionKeyRef = useRef<string | null>(null);
  const sessionGenerationRef = useRef(0);
  // A playback start that is still waiting on the player loses to the next
  // one: they resume together when setup finishes, and only the last may
  // reach the native queue.
  const startSequenceRef = useRef(0);
  // The latest written position: a resume finishing its own waits seeks to
  // this, not to what its render saw.
  const progressRef = useRef(0);
  // Which start put the spinner up: two starts of the same track share its
  // loadingTrackId, so the id alone cannot tell them apart.
  const loadingStartSeqRef = useRef(0);
  // The start still on its way to playing on the phone, if any: a jump shows
  // the same spinner, so isLoading cannot tell them apart.
  const phoneStartRef = useRef<number | null>(null);
  // A book's parts, left on the native player once music took it from the
  // book, until music's own reset drops them: a start that fails before then
  // stops them, or they play on with no controls in the app.
  const bookPartsOnPlayerRef = useRef(false);

  // Set once jumpToIndex has loaded a track ahead of the background load. From
  // then on that load can no longer append: it has to place each track, and
  // skip the one that is already there. Read and written inside
  // editNativeQueue, so the load sees it together with the track it stands for.
  const loadedOutOfOrderRef = useRef(false);

  // Moves on whenever the native queue is dropped: another queue played, the
  // player stopped or the queue cleared. The background load of the queue
  // before then stops there instead of adding its tracks to what replaced it.
  const queueGenerationRef = useRef(0);

  const [state, setState] = useState<MusicPlayerState>({
    currentTrack: null,
    queue: [],
    originalQueue: [],
    queueIndex: 0,
    isPlaying: false,
    isLoading: false,
    loadingTrackId: null,
    progress: 0,
    duration: 0,
    streamUrl: null,
    playSessionId: null,
    repeatMode: loadRepeatMode(),
    shuffleEnabled: loadShuffleEnabled(),
    mediaSource: null,
    isTranscoding: false,
    trackMediaInfoMap: {},
  });

  useEffect(() => {
    progressRef.current = state.progress;
  }, [state.progress]);

  const lastReportRef = useRef<number>(0);

  // The server only knows the repeat and shuffle state a report told it, and a
  // remote control shows what the server knows. Read through a ref so a report
  // sent from a callback created earlier still carries the current modes.
  const playbackModes = {
    RepeatMode: toJellyfinRepeatMode(state.repeatMode),
    PlaybackOrder: toPlaybackOrder(state.shuffleEnabled),
  };
  const playbackModesRef = useRef(playbackModes);
  playbackModesRef.current = playbackModes;

  // Sets up TrackPlayer and AudioStorage on first need, not at launch: on
  // Android this binds `MusicService` and builds two ExoPlayers on the main
  // thread. A failed setup clears the memo so the next caller retries.
  const ensurePlayerReady = useCallback((): Promise<void> => {
    if (!TrackPlayer) return Promise.resolve();
    if (playerSetupRef.current) return playerSetupRef.current;

    const setup = (async () => {
      await initAudioStorage();
      // Shared with the audiobook player, see services/trackPlayerSetup.ts.
      await ensureTrackPlayerSetup();
      // A book the service played on may hold the player already: its buttons
      // stay, and music puts its own back when it takes the player.
      if (getAudioOwner() !== "audiobook") await applyMusicPlayerOptions();
      playerReadyRef.current = true;
      setIsPlayerReady(true);
    })().catch((error) => {
      playerSetupRef.current = null;
      throw error;
    });
    playerSetupRef.current = setup;
    return setup;
  }, []);

  const playerReadyForControl = useCallback(
    () =>
      ensurePlayerReady().then(
        () => true,
        () => false,
      ),
    [ensurePlayerReady],
  );

  // Update audio cache size when settings change
  useEffect(() => {
    if (settings?.audioMaxCacheSizeMB) {
      setMaxCacheSizeMB(settings.audioMaxCacheSizeMB);
    }
  }, [settings?.audioMaxCacheSizeMB]);

  // Hand the normalization mode to the playback service, which sets the volume
  // and outlives this provider.
  const normalizationMode =
    settings?.musicNormalizationMode ?? DEFAULT_MUSIC_NORMALIZATION_MODE;
  useEffect(() => {
    setMusicNormalizationMode(normalizationMode);
  }, [normalizationMode]);

  // Sync repeat mode to TrackPlayer. Not while an audiobook has the player:
  // a book's parts must never loop, and music sets it again on taking over.
  useEffect(() => {
    if (!TrackPlayer) return;

    const syncRepeatMode = async () => {
      if (!isPlayerReady || getAudioOwner() === "audiobook") return;
      await TrackPlayer.setRepeatMode(
        toTrackPlayerRepeatMode(state.repeatMode),
      );
    };

    syncRepeatMode();
  }, [state.repeatMode, isPlayerReady]);

  // Read by the audiobook takeover below, which puts back the repeat mode the
  // book replaced, and by the receiver once it plays a cast.
  const repeatModeRef = useRef(state.repeatMode);
  repeatModeRef.current = state.repeatMode;
  const takeOverFromAudiobook = useCallback(async () => {
    if (!claimForMusic()) return;
    bookPartsOnPlayerRef.current = true;
    await restoreMusicPlayer(repeatModeRef.current);
  }, []);

  // Restore queue on mount (when api is available)
  useEffect(() => {
    if (!api || !user?.Id || initializedRef.current) return;
    initializedRef.current = true;

    const saved = loadQueueFromStorage();
    if (saved && saved.queue.length > 0) {
      const currentTrack = saved.queue[saved.queueIndex];

      // A queue persisted by another account must not resurface here — its item
      // ids and stream URLs are meaningless on this one. The owner key covers
      // both cases (other server, other user on the same server); queues written
      // before that key existed are judged on their items' ServerId instead.
      const owner = loadQueueOwner();
      const foreignOwner = owner !== null && owner !== sessionKey;
      const foreignItem = saved.queue.some(
        (track) =>
          track.ServerId && user.ServerId && track.ServerId !== user.ServerId,
      );
      if (foreignOwner || foreignItem) {
        clearPersistedQueue();
        return;
      }

      const savedProgress = loadProgress();

      setState((prev) => ({
        ...prev,
        queue: saved.queue,
        originalQueue: saved.queue,
        queueIndex: saved.queueIndex,
        currentTrack,
        progress: savedProgress,
        duration: currentTrack?.RunTimeTicks
          ? Math.floor(currentTrack.RunTimeTicks / JELLYFIN_TICKS_PER_SECOND)
          : 0,
        isPlaying: false, // Don't auto-play on restore
      }));

      // On Android the service outlives a swipe-away and keeps playing. Reattach
      // to it now, or audio plays on with no way to pause it from the app's own
      // UI (the media notification still can). A failure here must not
      // surface: the next playback start retries the setup.
      ensurePlayerReady().catch((error) =>
        console.warn("[MusicPlayer] Failed to reattach on restore:", error),
      );
    }
  }, [api, user?.Id, user?.ServerId, sessionKey, ensurePlayerReady]);

  // Stop playback and drop the queue when the session moves to another
  // server/user or logs out — the previous server's tracks must not keep
  // playing (or resurface in the mini player) on the new session. No stopped
  // report is sent to the old server: its api instance is already replaced by
  // the time this runs, so that session ages out server-side instead.
  useEffect(() => {
    const prev = sessionKeyRef.current;
    sessionKeyRef.current = sessionKey;
    if (prev === null || prev === sessionKey) return;

    // Bump first and synchronously: work already in flight for the previous
    // account checks this before touching TrackPlayer or state, so it can no
    // longer re-add the old queue behind the reset below.
    sessionGenerationRef.current += 1;
    clearPersistedQueue();
    if (playerReadyRef.current) TrackPlayer.reset().catch(() => {});
    // A reattach still in flight ends with a live service: reset behind it.
    else
      playerSetupRef.current?.then(() => TrackPlayer.reset()).catch(() => {});
    setState((prevState) => ({
      ...defaultState,
      // Repeat/shuffle are user preferences, not server state — keep them.
      repeatMode: prevState.repeatMode,
      shuffleEnabled: prevState.shuffleEnabled,
    }));
  }, [sessionKey]);

  // An audiobook took the native player: what music had is gone from it, so
  // drop the queue here too, without touching the player the book now uses.
  // Starts and edits still waiting check the generation and give up.
  const endPhoneSessionRef = useRef<() => void>(() => {});
  useEffect(
    () =>
      onAudioOwnerChange((next) => {
        if (next !== "audiobook") return;
        // The queue is the book's own again.
        bookPartsOnPlayerRef.current = false;
        sessionGenerationRef.current += 1;
        endPhoneSessionRef.current();
        clearPersistedQueue();
        setState((prevState) => ({
          ...defaultState,
          repeatMode: prevState.repeatMode,
          shuffleEnabled: prevState.shuffleEnabled,
        }));
      }),
    [],
  );

  // Save queue whenever it changes.
  // The session teardown above clears storage and resets the state, but this
  // effect still runs once with the queue it had before that reset lands, so it
  // would write the previous account's queue straight back — with no owner when
  // logging out, or under the new owner when switching account. Only persist a
  // queue that still belongs to the signed-in session.
  useEffect(() => {
    if (!sessionKey || state.queue.length === 0) return;
    const first = state.queue[0];
    if (first?.ServerId && user?.ServerId && first.ServerId !== user.ServerId)
      return;
    saveQueueToStorage(state.queue, state.queueIndex, sessionKey);
  }, [state.queue, state.queueIndex, sessionKey, user?.ServerId]);

  // Save progress periodically
  useEffect(() => {
    if (state.progress > 0 && state.currentTrack) {
      saveProgress(state.progress);
    }
  }, [state.progress, state.currentTrack]);

  // Whether the server lists the phone playing, from a start it reported until its session ends: a new queue, a stop,
  // or the queue leaving for the receiver. A skip reports the track it leaves stopped, and the next one's heartbeats
  // keep the session listed. A downloaded track plays in such a session too, without a play session id.
  const phoneSessionOpenRef = useRef(false);
  // Whether the queue ran out and its session ended there, until the next start.
  const queueEndedRef = useRef(false);
  // The session generation the queue ended in: after a stop or an account switch, nothing of it plays again.
  const queueEndGenerationRef = useRef(0);
  // The last progress report, until the server answered it.
  const progressInFlightRef = useRef<Promise<unknown>>(Promise.resolve());
  // The handling of the queue's end, until its stop went out.
  const queueEndStopRef = useRef<Promise<unknown>>(Promise.resolve());
  // The stop of the track a skip left, until the server answered it.
  const skipStopRef = useRef<Promise<unknown>>(Promise.resolve());
  // Replay starts waiting for the end's stop to be answered.
  const replayStartsWaitingRef = useRef(0);
  const reportPlaybackStart = useCallback(
    async (
      track: BaseItemDto,
      sessionId: string | null,
      // A resume starts where the track stands, which the server shows until the next heartbeat, 10 s later.
      positionSeconds?: number,
    ) => {
      if (!api || !user?.Id || !track.Id) return;
      phoneSessionOpenRef.current = true;
      queueEndedRef.current = false;

      try {
        await getSessionApi(api).reportPlaybackStart({
          playbackStartInfo: {
            ItemId: track.Id,
            PlaySessionId: sessionId || undefined,
            ...(positionSeconds
              ? {
                  PositionTicks: Math.floor(
                    positionSeconds * JELLYFIN_TICKS_PER_SECOND,
                  ),
                }
              : {}),
            CanSeek: true,
            IsPaused: false,
            IsMuted: false,
            VolumeLevel: 100,
            PlayMethod: "DirectStream",
            ...playbackModesRef.current,
          },
        });
      } catch {
        // Silently fail
      }
    },
    [api, user?.Id],
  );

  const sendPlaybackProgress = useCallback(async () => {
    if (!api || !user?.Id || !state.currentTrack?.Id) return;

    try {
      const request = getSessionApi(api).reportPlaybackProgress({
        playbackProgressInfo: {
          ItemId: state.currentTrack.Id,
          PlaySessionId: state.playSessionId || undefined,
          PositionTicks: Math.floor(state.progress * JELLYFIN_TICKS_PER_SECOND),
          CanSeek: true,
          IsPaused: !state.isPlaying,
          IsMuted: false,
          VolumeLevel: 100,
          PlayMethod: "DirectStream",
          ...playbackModesRef.current,
        },
      });
      progressInFlightRef.current = request.catch(() => {});
      await request;
    } catch {
      // Silently fail
    }
  }, [
    api,
    user?.Id,
    state.currentTrack?.Id,
    state.playSessionId,
    state.progress,
    state.isPlaying,
  ]);

  // The heartbeat. Its throttle counts heartbeats only: a mode change reported
  // in between must not push the next one back. It says whether the heartbeat
  // went out, so the engine counts its next 10 s from one that did.
  const reportPlaybackProgress = useCallback((): boolean => {
    const now = Date.now();
    if (now - lastReportRef.current < PROGRESS_REPORT_INTERVAL) return false;
    // After the queue ran out the server heard its stop: no heartbeat until a
    // start opens a session again, not even the position's last tick at the end.
    // Nor while a replay's start waits for that stop: on a slow network the
    // heartbeat went first, and the server listed the replay before its start.
    // A queue started meanwhile opens its own session, and reports from there.
    if (
      queueEndedRef.current ||
      (replayStartsWaitingRef.current > 0 && !phoneSessionOpenRef.current)
    ) {
      return false;
    }
    lastReportRef.current = now;
    void sendPlaybackProgress();
    return true;
  }, [sendPlaybackProgress]);

  // A repeat or shuffle change is reported at once, whoever made it: a remote
  // control that just sent the command would otherwise keep showing the old
  // state until the next heartbeat. A queue restored from storage has no
  // stream yet and was never reported as playing, so it stays quiet: a
  // progress report for it would make the server list a session that is not
  // there. Nor does a queue whose session ended when it left for the receiver.
  const sendPlaybackProgressRef = useRef(sendPlaybackProgress);
  sendPlaybackProgressRef.current = sendPlaybackProgress;
  const hasLiveTrack = !!state.currentTrack && !!state.streamUrl;
  const hasLiveTrackRef = useRef(hasLiveTrack);
  hasLiveTrackRef.current = hasLiveTrack;
  useEffect(() => {
    if (!phoneSessionOpenRef.current || !hasLiveTrackRef.current) return;
    sendPlaybackProgressRef.current();
  }, [state.repeatMode, state.shuffleEnabled]);

  // A track the native player moved on to by itself, or a skip in the app moved to, reported at once: the server shows
  // the one before until the next report, a heartbeat 10 s in. iOS reported it by the pause its reload read as, until
  // that pause went. Counted, not read from the track's id: a skip to the next copy of a track, or to a lone track
  // repeating, keeps the id, and its stop left the server with nothing listed until that heartbeat.
  const [trackChanges, setTrackChanges] = useState(0);
  useEffect(() => {
    if (trackChanges === 0) return;
    // After the server answered the skip's stop: that stop clears whatever the session plays, the new track too. And
    // after the report on its way, a Play's of the track left: sent together, the server kept that one listed until
    // the next heartbeat (Android emulator, 08/12).
    void Promise.all([skipStopRef.current, progressInFlightRef.current]).then(
      () => {
        if (
          !phoneSessionOpenRef.current ||
          !hasLiveTrackRef.current ||
          queueEndedRef.current
        ) {
          return;
        }
        sendPlaybackProgressRef.current();
      },
    );
  }, [trackChanges]);

  // A pause or a play is reported at once, wherever it came from (the lock screen pauses the native player itself):
  // the heartbeat counts seconds of playback, and a paused track plays none, so the server showed it playing (n° 14).
  // Only within one phone play session: a start reports itself, and a queue on the receiver has no session here.
  const playEdgeRef = useRef({
    isPlaying: state.isPlaying,
    playSessionId: state.playSessionId,
  });
  // After the queue ran out the server heard its stop: a track that plays again, by Play, Previous, a jump or the lock
  // screen, is a start, reported as it plays, or a replay that ends within 10 s goes unheard. It is the native
  // player's track, from where that one stands: the app's state may not have caught up with a jump yet.
  const reportReplayStart = async () => {
    // A queue loading plays as it loads, and reports its own start: no track of the one that ended plays again.
    if (!TrackPlayer || phoneStartRef.current !== null) return;
    // Closing the player resets it, and iOS reads the reset as playing for a moment: no replay, the queue is gone.
    if (sessionGenerationRef.current !== queueEndGenerationRef.current) return;
    queueEndedRef.current = false;
    const generation = sessionGenerationRef.current;
    const startSequence = startSequenceRef.current;
    // Sent after it, the stop of the end would end the replay's session at the server. The track and its position are
    // read once it is answered: a jump during the wait plays another one.
    // Counted until then, so that no heartbeat goes out before the start: neither wait rejects, and nothing waits
    // between the count's end and the start.
    replayStartsWaitingRef.current += 1;
    // Where the replay began, and on which track: at the end when Play restarted the track there.
    const [beganOn, began] = await Promise.all([
      TrackPlayer.getActiveTrack().catch(() => undefined),
      TrackPlayer.getProgress().catch(() => undefined),
    ]);
    await queueEndStopRef.current;
    const [active, progress] = await Promise.all([
      TrackPlayer.getActiveTrack().catch(() => undefined),
      TrackPlayer.getProgress().catch(() => undefined),
    ]);
    replayStartsWaitingRef.current -= 1;
    // A stop or a new queue meanwhile reports what it ends or starts itself.
    if (
      generation !== sessionGenerationRef.current ||
      startSequence !== startSequenceRef.current
    ) {
      return;
    }
    // Paused meanwhile, its pause reached no session: the next Play reports the replay.
    if (!playEdgeRef.current.isPlaying) {
      queueEndedRef.current = true;
      return;
    }
    const track =
      state.queue.find((item) => item.Id === active?.id) ?? state.currentTrack;
    if (!track) return;
    const read: number = progress?.position ?? state.progress;
    // Begun within the margin of the end, where Play restarts the track (playNative), and not moved since, the read is
    // the end its seek leaves: iOS answers a seek as it asks for it, and moves its position only once it lands (iPhone,
    // 08/12, 90.1 s). A replay that went on from a seek after the end may play into that margin during the wait: it
    // reads where it plays (review of e952cd5c5), and so does a track jumped to during the wait (review of 3aff77e6a).
    const position =
      began &&
      beganOn?.id === active?.id &&
      began.duration > 0 &&
      began.duration - began.position <= MUSIC_RESUME_END_MARGIN_SECONDS &&
      read >= began.position
        ? 0
        : read;
    // The app still holds the end's position, and no read at 0 replaces it: a pause reported next would say the end
    // (Android emulator, 08/12, 64 s).
    setState((prev) => ({ ...prev, progress: position }));
    writeInfoLog(
      `Music: played again after the queue ended, start sent at ${position.toFixed(1)} s`,
      { itemId: track.Id },
    );
    void reportPlaybackStart(track, state.playSessionId, position);
  };
  useEffect(() => {
    const previous = playEdgeRef.current;
    playEdgeRef.current = {
      isPlaying: state.isPlaying,
      playSessionId: state.playSessionId,
    };
    if (!hasLiveTrackRef.current) return;
    if (previous.playSessionId !== state.playSessionId) return;
    if (previous.isPlaying === state.isPlaying) return;
    if (queueEndedRef.current) {
      if (state.isPlaying) void reportReplayStart();
      return;
    }
    if (!phoneSessionOpenRef.current) return;
    sendPlaybackProgressRef.current();
  }, [state.isPlaying, state.playSessionId]);

  const reportPlaybackStopped = useCallback(
    async (
      track: BaseItemDto,
      positionTicks: number,
      sessionId: string | null,
    ) => {
      if (!api || !user?.Id || !track.Id) return;

      try {
        await getSessionApi(api).reportPlaybackStopped({
          playbackStopInfo: {
            ItemId: track.Id,
            PlaySessionId: sessionId || undefined,
            PositionTicks: Math.floor(positionTicks),
          },
        });
      } catch {
        // Silently fail
      }
    },
    [api, user?.Id],
  );
  // A downloaded or replayed track has no play session id, and ends all the same.
  const endPhoneSession = useCallback(() => {
    const open = phoneSessionOpenRef.current;
    phoneSessionOpenRef.current = false;
    const sessionId = state.playSessionId;
    if (!state.currentTrack || (!sessionId && !open)) return;
    reportPlaybackStopped(
      state.currentTrack,
      state.progress * JELLYFIN_TICKS_PER_SECOND,
      sessionId,
    );
    if (!sessionId) return;
    setState((prev) =>
      prev.playSessionId === sessionId
        ? { ...prev, playSessionId: null }
        : prev,
    );
  }, [
    state.currentTrack,
    state.playSessionId,
    state.progress,
    reportPlaybackStopped,
  ]);
  endPhoneSessionRef.current = endPhoneSession;

  // Helper to prepare a single track - checks cache first, then fetches from server
  const prepareTrack = useCallback(
    async (
      item: BaseItemDto,
      preferLocal: boolean,
    ): Promise<PreparedTrack | null> => {
      if (!api || !user?.Id || !item.Id) return null;

      // Check for local/cached version first
      const cachedUrl = preferLocal ? getLocalPath(item.Id) : null;

      if (cachedUrl) {
        // Downloaded track - instant return, no API call needed
        return {
          track: itemToTrack(item, cachedUrl, api, false), // false to avoid redundant cache check
          sessionId: null,
          mediaSource: null,
          isTranscoding: false,
          mediaInfo: null,
        };
      }

      // Not downloaded - need to fetch stream URL from server
      try {
        const result = await getAudioStreamUrl(api, user.Id, item.Id);
        if (!result) return null;

        return {
          track: itemToTrack(item, result.url, api, false),
          sessionId: result.sessionId,
          mediaSource: result.mediaSource,
          isTranscoding: result.isTranscoding,
          mediaInfo: {
            mediaSource: result.mediaSource,
            isTranscoding: result.isTranscoding,
          },
        };
      } catch (error) {
        console.warn(
          `[MusicPlayer] Failed to prepare track ${item.Id}:`,
          error,
        );
        // If server unreachable, check for cached version as fallback
        const fallbackCached = getLocalPath(item.Id);
        if (fallbackCached) {
          return {
            track: itemToTrack(item, fallbackCached, api, false),
            sessionId: null,
            mediaSource: null,
            isTranscoding: false,
            mediaInfo: null,
          };
        }
        return null;
      }
    },
    [api, user?.Id],
  );

  // Load remaining tracks in the background without blocking playback
  const loadRemainingTracksInBackground = useCallback(
    async (queue: BaseItemDto[], startIndex: number, preferLocal: boolean) => {
      if (!api || !user?.Id || !TrackPlayer) return;

      // This runs for a long time, one network round trip per track. If the
      // session switches meanwhile, every remaining track belongs to an account
      // that is no longer signed in, so stop instead of adding them; a new
      // queue start supersedes this queue the same way, and if the queue is
      // dropped, the remaining tracks are not in what replaced it.
      // Checked again inside every turn on the native queue, right before the
      // call that adds: the turn may have waited behind another edit, and the
      // session teardown bumps the generation before it resets the player, so
      // an add that passes the check is ahead of that reset.
      const generation = sessionGenerationRef.current;
      const startSequence = startSequenceRef.current;
      const queueGeneration = queueGenerationRef.current;
      const isStale = () =>
        generation !== sessionGenerationRef.current ||
        startSequence !== startSequenceRef.current ||
        queueGeneration !== queueGenerationRef.current;

      const mediaInfoMap: Record<string, TrackMediaInfo> = {};
      const failedItemIds: string[] = []; // Track items that failed to prepare

      // Process tracks BEFORE the start index (insert at position 0, pushing current track forward)
      const beforeTracks: { track: Track; index: number }[] = [];
      for (let i = 0; i < startIndex; i++) {
        const item = queue[i];
        if (!item.Id) continue;

        const prepared = await prepareTrack(item, preferLocal);
        if (isStale()) return;
        if (prepared) {
          beforeTracks.push({ track: prepared.track, index: i });
          if (prepared.mediaInfo) {
            mediaInfoMap[item.Id] = prepared.mediaInfo;
          }
        } else {
          failedItemIds.push(item.Id);
        }
      }

      // Insert tracks before current track (they go at index 0)
      if (beforeTracks.length > 0) {
        const addedTogether = await editNativeQueue(async () => {
          if (isStale() || loadedOutOfOrderRef.current) return false;
          await TrackPlayer.add(
            beforeTracks.map(({ track }) => track),
            0,
          );
          return true;
        });
        if (!addedTogether) {
          for (const { track, index } of beforeTracks) {
            if (isStale()) return;
            await editNativeQueue(() =>
              addInQueueOrder(queue, index, track, isStale),
            );
          }
        }
        if (isStale()) return;
        // Update queue index since we inserted tracks before the current one,
        // unless a jump has moved playback off the track this load started on
        // and set the index itself.
        setState((prev) => ({
          ...prev,
          queueIndex:
            prev.currentTrack?.Id === queue[startIndex]?.Id
              ? beforeTracks.length
              : prev.queueIndex,
          trackMediaInfoMap: { ...prev.trackMediaInfoMap, ...mediaInfoMap },
        }));
      }

      // Process tracks AFTER the start index (append to end)
      for (let i = startIndex + 1; i < queue.length; i++) {
        const item = queue[i];
        if (!item.Id) continue;

        const prepared = await prepareTrack(item, preferLocal);
        if (isStale()) return;
        if (prepared) {
          await editNativeQueue(async () => {
            if (isStale()) return;
            if (loadedOutOfOrderRef.current) {
              await addInQueueOrder(queue, i, prepared.track, isStale);
            } else {
              await TrackPlayer.add(prepared.track); // Append to end
            }
          });
          if (isStale()) return;
          if (prepared.mediaInfo && item.Id) {
            setState((prev) => ({
              ...prev,
              trackMediaInfoMap: {
                ...prev.trackMediaInfoMap,
                [item.Id!]: prepared.mediaInfo!,
              },
            }));
          }
        } else {
          failedItemIds.push(item.Id);
        }
      }

      // Remove failed items from queue to keep it in sync with TrackPlayer
      if (failedItemIds.length > 0 && !isStale()) {
        console.log(
          `[MusicPlayer] Removing ${failedItemIds.length} unavailable tracks from queue`,
        );
        setState((prev) => {
          const newQueue = prev.queue.filter(
            (t) => !failedItemIds.includes(t.Id!),
          );
          const newOriginalQueue = prev.originalQueue.filter(
            (t) => !failedItemIds.includes(t.Id!),
          );
          // Recalculate queue index based on current track position in filtered queue
          const currentTrackId = prev.currentTrack?.Id;
          const newQueueIndex = currentTrackId
            ? newQueue.findIndex((t) => t.Id === currentTrackId)
            : 0;
          return {
            ...prev,
            queue: newQueue,
            originalQueue: newOriginalQueue,
            queueIndex: newQueueIndex >= 0 ? newQueueIndex : prev.queueIndex,
          };
        });
      }
    },
    [api, user?.Id, prepareTrack],
  );

  const loadAndPlayQueue = useCallback(
    async (queue: BaseItemDto[], startIndex: number) => {
      if (!api || !user?.Id || queue.length === 0 || !TrackPlayer) return;

      // Preparing a track is a network round trip; a session switch during it
      // would otherwise let this call re-add the previous account's track and
      // report a playback start against the wrong server. A later start
      // supersedes one still preparing: both would resume behind the same
      // setup and interleave their resets and adds.
      const generation = sessionGenerationRef.current;
      const startSequence = ++startSequenceRef.current;
      const isStale = () =>
        generation !== sessionGenerationRef.current ||
        startSequence !== startSequenceRef.current;

      const preferLocal = settings?.preferLocalAudio ?? true;

      // Apply offline filtering at the start to ensure state.queue matches TrackPlayer queue
      let finalQueue = queue;
      let finalIndex = startIndex;

      if (isOffline) {
        const filtered = filterQueueForOffline(queue, startIndex);
        finalQueue = filtered.queue;
        finalIndex = filtered.startIndex;

        if (finalQueue.length === 0) {
          console.warn(
            "[MusicPlayer] No downloaded tracks available for offline playback",
          );
          return;
        }
      }

      const targetItem = finalQueue[finalIndex];
      loadingStartSeqRef.current = startSequence;
      setState((prev) => ({
        ...prev,
        isLoading: true,
        loadingTrackId: targetItem?.Id ?? null,
      }));

      // A bail clears only the spinner this call put up: a superseding start
      // shows its own, which may be for the same track.
      const clearOwnLoading = () =>
        setState((prev) =>
          prev.loadingTrackId === (targetItem?.Id ?? null) &&
          loadingStartSeqRef.current === startSequence
            ? { ...prev, isLoading: false, loadingTrackId: null }
            : prev,
        );
      const bailIfStale = () => {
        if (!isStale()) return false;
        clearOwnLoading();
        return true;
      };

      // Claimed before the first wait: an audiobook lets go of the native
      // player at once, so nothing of it acts on this queue.
      const tookOver = claimForMusic();
      if (tookOver) bookPartsOnPlayerRef.current = true;

      phoneStartRef.current = startSequence;
      try {
        // Wait for the setup before preparing, not after: the starts waiting
        // on it resume together, and the sequence check drops all but the
        // last of them.
        await ensurePlayerReady();
        if (bailIfStale()) return;
        if (tookOver) {
          await restoreMusicPlayer(repeatModeRef.current);
          if (bailIfStale()) return;
        }

        // PHASE 1: Prepare and play the target track immediately
        const targetTrackResult = await prepareTrack(targetItem, preferLocal);
        if (bailIfStale()) return;

        if (!targetTrackResult) {
          clearOwnLoading();
          // The book let go of the player for this start or one before it:
          // its parts would play on with no controls in the app. Stopped,
          // unless a book took the player back meanwhile.
          if (bookPartsOnPlayerRef.current) {
            await editNativeQueue(async () => {
              if (isStale() || getAudioOwner() !== "music") return;
              await TrackPlayer.reset();
              bookPartsOnPlayerRef.current = false;
            });
          }
          return;
        }

        // Reset and start playback immediately with just the target track.
        // One turn on the native queue: a superseding or superseded start
        // cannot interleave between the reset and the add.
        loadedOutOfOrderRef.current = false;
        const played = await editNativeQueue(async () => {
          if (isStale()) return false;
          // The queue before this one is dropped here: its background load
          // stops instead of adding its tracks to this one.
          queueGenerationRef.current += 1;
          await TrackPlayer.reset();
          if (generation === sessionGenerationRef.current) {
            endPhoneSessionRef.current();
          }
          bookPartsOnPlayerRef.current = false;
          if (isStale()) return false;
          // Before the first sample: the track change event that also sets
          // the volume reaches JS only once the track is already loading.
          setMusicNormalizationTrack(targetTrackResult.track);
          await TrackPlayer.add(targetTrackResult.track);
          if (isStale()) return false;
          await TrackPlayer.play();
          if (!isStale()) return true;
          // Superseded during the play itself, by a tap cast to the receiver
          // say: the phone must not play beside it.
          await TrackPlayer.pause();
          return false;
        });
        if (!played) {
          bailIfStale();
          return;
        }

        // Update state for immediate playback
        setState((prev) => ({
          ...prev,
          queue: finalQueue,
          originalQueue: finalQueue,
          queueIndex: 0, // Target track is at index 0 in TrackPlayer initially
          currentTrack: targetItem,
          // From 0, not where the last track stood: its first reports carry it.
          progress: 0,
          isLoading: false,
          loadingTrackId: null,
          isPlaying: true,
          streamUrl: targetTrackResult.track.url || null,
          playSessionId: targetTrackResult.sessionId,
          duration: targetItem?.RunTimeTicks
            ? Math.floor(targetItem.RunTimeTicks / JELLYFIN_TICKS_PER_SECOND)
            : 0,
          mediaSource: targetTrackResult.mediaSource,
          isTranscoding: targetTrackResult.isTranscoding,
          trackMediaInfoMap:
            targetTrackResult.mediaInfo && targetItem.Id
              ? { [targetItem.Id]: targetTrackResult.mediaInfo }
              : {},
        }));

        reportPlaybackStart(targetItem, targetTrackResult.sessionId);

        // PHASE 2: Load remaining tracks in background (non-blocking)
        if (finalQueue.length > 1) {
          loadRemainingTracksInBackground(finalQueue, finalIndex, preferLocal);
        }
      } catch (error) {
        // Tapping a track just stops spinning when this fails. Android refuses
        // the setup while the app is backgrounded: an expected outcome.
        logAndCaptureError(
          "Loading music queue failed",
          (error as { code?: string } | null)?.code ===
            "android_cannot_setup_player_in_background"
            ? markExpectedError(error)
            : error,
        );
        setState((prev) => ({
          ...prev,
          isLoading: false,
          loadingTrackId: null,
        }));
      } finally {
        if (phoneStartRef.current === startSequence) {
          phoneStartRef.current = null;
        }
      }
    },
    [
      api,
      user?.Id,
      reportPlaybackStart,
      settings?.preferLocalAudio,
      prepareTrack,
      loadRemainingTracksInBackground,
      isOffline,
      ensurePlayerReady,
    ],
  );

  // When the session ends, the queue comes back to the phone paused where the
  // receiver was. Nothing loads: resume loads the track, as for a queue
  // restored at launch, and the native queue of before is dropped so next and
  // previous do not walk it. A phone that never played has no player to reset,
  // and a reset before setup rejects.
  // The phone's player lets go of its queue, which the receiver has or hands back: next and previous would walk it, and
  // its loads in the background would go on adding to it. A phone that never played has no player to reset, and a
  // reset before setup rejects.
  const releasePhonePlayer = useCallback(async () => {
    queueGenerationRef.current += 1;
    if (playerReadyRef.current) {
      await TrackPlayer?.reset().catch((error: unknown) =>
        logAndCaptureError("Resetting the player for the receiver", error),
      );
    } else {
      // A reattach still in flight ends with a live service: reset behind it.
      playerSetupRef.current?.then(() => TrackPlayer.reset()).catch(() => {});
    }
  }, []);

  // "Change" in the output sheet ends the session on the TV left before the next one starts
  // (cast-switch-ends-the-old-session): the queue the TV left was playing goes on on the next, from where it was, once
  // that session is ready. Taken at the hand back while the target still holds a Cast receiver, and dropped once it
  // holds none, so a later connection sends nothing on its own. A paused queue stays on the phone, as on a connection.
  const switchCarryRef = useRef<{
    generation: number;
    view: MusicCastRemoteView;
  } | null>(null);
  // The queue a switch sent to the next TV, while it loads: lost then, the TV left gets it (utils/cast/switchBack).
  const loadingCarryRef = useRef<{
    generation: number;
    view: MusicCastRemoteView;
    until: number;
  } | null>(null);
  // Played there, the queue is the next TV's: a later Change from it carries what it plays, not this. Another item
  // playing there (another phone's cast) is not the track carried.
  useEffect(() => {
    const subscription = onCastMediaStatusChanged((status) => {
      if (
        status?.playerState === CastMediaPlayerState.PLAYING &&
        receiverItemId(status) === loadingCarryRef.current?.view.currentTrack.Id
      )
        loadingCarryRef.current = null;
    });
    return () => subscription.remove();
  }, []);
  const remoteTarget = useRemoteTarget();
  const remoteTargetHeld =
    remoteTarget.state !== "none" && remoteTarget.target?.kind === "cast";
  useEffect(() => {
    if (remoteTargetHeld) return;
    // A Change the next TV never took goes back to the TV left: the queue goes there, unless that fails too.
    const wayBack = switchBackInFlight();
    const sent = loadingCarryRef.current;
    loadingCarryRef.current = null;
    if (!wayBack) {
      switchCarryRef.current = null;
      return;
    }
    // Lost while it loaded, the next TV goes back too: the queue sent to it does.
    if (!switchCarryRef.current && sent && Date.now() <= sent.until) {
      switchCarryRef.current = { generation: sent.generation, view: sent.view };
    }
    const carried = switchCarryRef.current;
    void wayBack.then((cameBack) => {
      if (!cameBack && switchCarryRef.current === carried)
        switchCarryRef.current = null;
    });
  }, [remoteTargetHeld]);

  const handBackFromReceiver = useCallback(
    (view: MusicCastRemoteView) => {
      // A way back on its way keeps the queue it carries.
      switchCarryRef.current =
        view.isPlaying && remoteTargetHeld
          ? { generation: sessionGenerationRef.current, view }
          : switchBackInFlight()
            ? switchCarryRef.current
            : null;
      void releasePhonePlayer();
      setState((prev) => ({
        ...prev,
        queue: view.queue,
        originalQueue: view.queue,
        queueIndex: view.queueIndex,
        currentTrack: view.currentTrack,
        isPlaying: false,
        isLoading: false,
        loadingTrackId: null,
        progress: view.progress,
        duration: view.duration,
        streamUrl: null,
        playSessionId: null,
        mediaSource: null,
        isTranscoding: false,
      }));
    },
    [releasePhonePlayer, remoteTargetHeld],
  );
  // The receiver plays on through a drop of the phone's own network: only the
  // end of the Cast session hands the queue back. iOS suspends the session
  // while the app is in the background, and the state reads not connected
  // until the SDK resumes it: a suspended session is still the receiver's.
  // The state and the target come as separate events, the state first on an
  // iPhone: a Cast target still connected holds the session until the target
  // says what became of it.
  const sessionHeld =
    castState === CastState.CONNECTED ||
    (remoteTarget.state === "connected" &&
      remoteTarget.target?.kind === "cast") ||
    (remoteTarget.state === "connecting" && remoteTarget.reconnecting);
  const remote = useMusicCastRemote({
    api,
    userId: user?.Id,
    ownerKey: sessionKey,
    connected: sessionHeld,
    repeatMode: state.repeatMode,
    onHandBack: handBackFromReceiver,
  });
  const { begin: beginOnReceiver, end: endOnReceiver } = remote;

  // A connected Cast session plays the music on the receiver, and the phone
  // stops so that one place plays. The player shows the queue from the send.
  // A hand-off ends the phone's play session once the receiver took the queue:
  // one it refuses stays on the phone, in the session the server still lists.
  const castOnReceiver = useCallback(
    async (
      queue: BaseItemDto[],
      startIndex: number,
      {
        startSeconds = 0,
        handOff = false,
        openMusicPlayer = true,
      }: {
        startSeconds?: number;
        handOff?: boolean;
        openMusicPlayer?: boolean;
      } = {},
    ) => {
      // Read before the pause: the account can switch while the phone stops.
      const generation = sessionGenerationRef.current;
      const isStale = () => generation !== sessionGenerationRef.current;
      if (TrackPlayer && state.isPlaying) {
        await TrackPlayer.pause();
        setState((prev) => ({ ...prev, isPlaying: false }));
      }
      if (isStale()) return;
      // The receiver gets at most RECEIVER_MAX_QUEUE_ITEMS tracks: the player
      // shows that same part, not tracks the receiver can never move on to.
      const part = queueWindow(queue, startIndex, RECEIVER_MAX_QUEUE_ITEMS);
      const sent = beginOnReceiver(part.items, part.startIndex, startSeconds);
      const started = await castQueue({
        queue: part.items,
        startIndex: part.startIndex,
        startPositionTicks: Math.round(
          startSeconds * JELLYFIN_TICKS_PER_SECOND,
        ),
        isStale,
        openMusicPlayer,
      });
      if (!started) {
        endOnReceiver(sent);
        return;
      }
      if (handOff || phoneSessionOpenRef.current) endPhoneSession();
      if (isStale()) return;
      // Taken by the receiver, the phone lets go rather than stay paused: a paused player stays on the lock screen,
      // the notification and the headset buttons, whose Play started the phone alongside the receiver. Until then it
      // is what plays if the receiver turns the queue down. A start of the phone's still on its way plays nothing.
      const sequence = ++startSequenceRef.current;
      await releasePhonePlayer();
      // A start of the phone's since (the receiver dropped, then a tap): the spinner and the stream are that one's.
      if (startSequenceRef.current !== sequence) return;
      setState((prev) => ({
        ...prev,
        isPlaying: false,
        isLoading: false,
        loadingTrackId: null,
        streamUrl: null,
        playSessionId: null,
        mediaSource: null,
        isTranscoding: false,
      }));
    },
    [
      castQueue,
      state.isPlaying,
      releasePhonePlayer,
      beginOnReceiver,
      endOnReceiver,
      endPhoneSession,
    ],
  );

  // Connecting while the phone plays moves the queue to the receiver. A queue
  // left paused, restored at launch say, stays: the session may be for a film.
  // The move waits for the session's client as well: iOS reports the state
  // connected before the session has started, and a send then had nothing to
  // go through while the phone had already stopped (iPhone simulator, 15/11).
  const castReady = castConnected && !!castClient;
  // A launch cancelled in the sheet still comes up, and the module ends it out
  // of the target's sight: only a session the target holds takes the queue the
  // phone plays, or the phone stopped for a cast that failed on the closed
  // channel (15/11).
  const moveReady = castReady && remoteTargetHeld;
  const wasCastReady = useRef(moveReady);
  // Picks cast to the receiver, and sessions that end: a move still reading the phone's player gives way to a pick
  // made meanwhile, and never pauses the phone for a session gone.
  const castPicksRef = useRef(0);
  // Resumes on their way on the phone: the session can get its client while
  // one still fetches the track, and the move then waits for it as for a load.
  const phoneResumesRef = useRef(0);
  // Moved by a Play cast to the receiver: a resume still on its way on the
  // phone stops there, and pauses a phone it already started.
  const resumeSequenceRef = useRef(0);
  useEffect(() => {
    if (!moveReady) {
      wasCastReady.current = false;
      castPicksRef.current += 1;
      return;
    }
    // A track still loading on the phone, tapped before the session had its
    // client, is judged once it plays: otherwise it would stay on the phone.
    if (wasCastReady.current || state.isLoading || phoneResumesRef.current > 0)
      return;
    wasCastReady.current = true;
    const carried = switchCarryRef.current;
    switchCarryRef.current = null;
    const playingHere = state.isPlaying && state.queue.length > 0;
    // What the phone plays meanwhile wins over the queue a switch carries.
    const carry =
      !playingHere && carried?.generation === sessionGenerationRef.current
        ? carried.view
        : null;
    if (!playingHere && !carry) {
      // A stream error stopped the phone while it meant to play, and the engine does not play it again for a Cast
      // session (#2551), or a Play loads it again with the network still down: the queue goes as one that plays. Only
      // the player tells that from a pause.
      if (!TrackPlayer || state.queue.length === 0) return;
      const generation = sessionGenerationRef.current;
      const pick = castPicksRef.current;
      const queue = state.queue;
      // The index first: a queue can hold the same track twice.
      const index =
        queue[state.queueIndex]?.Id === state.currentTrack?.Id
          ? state.queueIndex
          : queue.findIndex((t) => t.Id === state.currentTrack?.Id);
      void (async () => {
        const playback = await TrackPlayer.getPlaybackState();
        // Short of playing; a queue played to its end stays.
        const stalled = [TPState?.Error, TPState?.Buffering, TPState?.Loading];
        if (!stalled.includes(playback.state)) return;
        // Read last: a pause that lands while the state is read counts.
        const playWhenReady = await TrackPlayer.getPlayWhenReady();
        if (
          !playWhenReady ||
          generation !== sessionGenerationRef.current ||
          pick !== castPicksRef.current ||
          getAudioOwner() === "audiobook" ||
          isPressForTargetHeld()
        )
          return;
        // A stream that comes back would play the phone beside the receiver.
        void TrackPlayer.pause().catch(() => {});
        void castOnReceiver(queue, Math.max(index, 0), {
          startSeconds: progressRef.current,
          handOff: true,
        });
      })()
        // A player not set up yet (a queue restored at launch) has stopped on nothing.
        .catch(() => {});
      return;
    }
    // A Play pressed while connecting (a film, say) is for the receiver: the phone pauses for it, and the queue stays
    // here rather than replace it there.
    if (isPressForTargetHeld()) {
      if (playingHere && TrackPlayer) {
        void TrackPlayer.pause().catch(() => {});
        setState((prev) => ({ ...prev, isPlaying: false }));
      }
      return;
    }
    if (carry) {
      loadingCarryRef.current = {
        generation: sessionGenerationRef.current,
        view: carry,
        until: Date.now() + SWITCH_LOAD_WINDOW_MS,
      };
      // With its play choice: a Play chosen since (a film) wins over the queue, as over a film carried.
      markSwitchCarried(carry.currentTrack.Id, currentPlayChoice());
      // No press asked for the music player: the user stays on the sheet or the player.
      void castOnReceiver(carry.queue, carry.queueIndex, {
        startSeconds: carry.progress,
        openMusicPlayer: false,
      });
      return;
    }
    const index = state.queue.findIndex((t) => t.Id === state.currentTrack?.Id);
    // From where the phone is, as a Play on a paused queue: the ref, as the position would run the effect every second.
    void castOnReceiver(state.queue, Math.max(index, 0), {
      startSeconds: progressRef.current,
      handOff: true,
    });
  }, [
    moveReady,
    castOnReceiver,
    state.isLoading,
    state.isPlaying,
    state.queue,
    state.currentTrack,
  ]);

  // A tap cast to the receiver is the pick that counts: it spends the move
  // above, and a start still loading on the phone stops there, its spinner
  // with it. With none in flight the phone's queue keeps loading: it is what
  // plays if the TV turns the tap down.
  const castTapped = useCallback(
    (
      queue: BaseItemDto[],
      startIndex: number,
      startSeconds = 0,
      handOff = false,
    ) => {
      wasCastReady.current = true;
      castPicksRef.current += 1;
      // The move is spent here, so the queue a switch carried is too: kept, a later suspend and resume would send it.
      switchCarryRef.current = null;
      loadingCarryRef.current = null;
      if (phoneStartRef.current === startSequenceRef.current) {
        startSequenceRef.current += 1;
        setState((prev) => ({
          ...prev,
          isLoading: false,
          loadingTrackId: null,
        }));
      }
      void castOnReceiver(queue, startIndex, { startSeconds, handOff });
    },
    [castOnReceiver],
  );

  // Its own count, not the start sequence or the cast picks: those also move
  // when the phone hands its queue to a receiver, which supersedes no press.
  // The generation moves on a stop, another account and an audiobook, which do.
  const playClaimRef = useRef({ generation: 0 });
  const claimPlay = useCallback(() => {
    const claim = { generation: sessionGenerationRef.current };
    playClaimRef.current = claim;
    return () =>
      claim === playClaimRef.current &&
      claim.generation === sessionGenerationRef.current;
  }, []);
  // Picks that did start playing, where a claim may still wait for its songs.
  const playStartsRef = useRef(0);

  // Stop on the lock screen or a headset reaches the player through
  // PlaybackService, not through `stop`.
  useEffect(() => {
    if (!TrackPlayer || !TPEvent) return;
    const subscription = TrackPlayer.addEventListener(TPEvent.RemoteStop, () =>
      claimPlay(),
    );
    return () => subscription.remove();
  }, [claimPlay]);

  const playTrack = useCallback(
    (track: BaseItemDto, queue?: BaseItemDto[]) => {
      claimPlay();
      playStartsRef.current += 1;
      const newQueue = queue || [track];
      const queueIndex = newQueue.findIndex((t) => t.Id === track.Id);
      // Ready, not just connected: iOS reads connected before the session has
      // a client, and a cast then sent nothing. The phone plays meanwhile, and
      // the move above takes the queue to the receiver once it is ready.
      if (castReady) {
        castTapped(newQueue, Math.max(queueIndex, 0));
        return;
      }
      loadAndPlayQueue(newQueue, Math.max(queueIndex, 0));
    },
    [loadAndPlayQueue, castReady, castTapped, claimPlay],
  );

  const playQueue = useCallback(
    (queue: BaseItemDto[], startIndex = 0) => {
      if (queue.length === 0) return;
      claimPlay();

      let finalQueue = queue;
      let finalIndex = startIndex;

      // When offline, filter to downloaded items only
      if (isOffline) {
        const filtered = filterQueueForOffline(queue, startIndex);
        finalQueue = filtered.queue;
        finalIndex = filtered.startIndex;

        if (finalQueue.length === 0) {
          console.warn(
            "[MusicPlayer] No downloaded tracks available for offline playback",
          );
          return;
        }
      }

      playStartsRef.current += 1;

      // Apply shuffle if enabled
      if (state.shuffleEnabled) {
        finalQueue = shuffleArray(finalQueue, finalIndex);
        finalIndex = 0;
      }

      if (castReady) {
        castTapped(finalQueue, finalIndex);
        return;
      }
      loadAndPlayQueue(finalQueue, finalIndex);
    },
    [
      state.shuffleEnabled,
      loadAndPlayQueue,
      isOffline,
      castReady,
      castTapped,
      claimPlay,
    ],
  );

  const playAlbum = useCallback(
    async (albumId: string, startIndex = 0) => {
      if (!api || !user?.Id) return;

      try {
        const { getLibraryApi } = await import("@jellyfin/sdk/lib/utils/api");
        const response = await getLibraryApi(api).getItems({
          userId: user.Id,
          parentId: albumId,
          sortBy: ["IndexNumber"],
          sortOrder: ["Ascending"],
        });

        const tracks = response.data.Items || [];
        if (tracks.length > 0) {
          playQueue(tracks, startIndex);
        }
      } catch (error) {
        // Tapping play on an album does nothing at all when this fails.
        logAndCaptureError("Fetching album tracks for playback failed", error);
      }
    },
    [api, user?.Id, playQueue],
  );

  const playPlaylist = useCallback(
    async (playlistId: string, startIndex = 0) => {
      if (!api || !user?.Id) return;

      try {
        const { getLibraryApi } = await import("@jellyfin/sdk/lib/utils/api");
        const response = await getLibraryApi(api).getItems({
          userId: user.Id,
          parentId: playlistId,
          sortBy: ["SortName"],
          sortOrder: ["Ascending"],
        });

        const tracks = response.data.Items || [];
        if (tracks.length > 0) {
          playQueue(tracks, startIndex);
        }
      } catch (error) {
        // Tapping play on a playlist does nothing at all when this fails.
        logAndCaptureError(
          "Fetching playlist tracks for playback failed",
          error,
        );
      }
    },
    [api, user?.Id, playQueue],
  );

  const pause = useCallback(async () => {
    if (!TrackPlayer || !(await playerReadyForControl())) return;
    await TrackPlayer.pause();
    setState((prev) => ({ ...prev, isPlaying: false }));
  }, [playerReadyForControl]);

  const resumeQueue = useCallback(async () => {
    // As on Spotify: a connected session takes the paused queue, from the
    // track and the place it paused on, and the phone stays silent. Ready, not
    // just connected, as for a tap: before that the phone plays it, and the
    // move to the receiver takes it once the session has its client. A pick,
    // as a tap is: a start still loading on the phone stops there.
    if (castReady && state.queue.length > 0) {
      // The index first: a queue can hold the same track twice.
      const index =
        state.queue[state.queueIndex]?.Id === state.currentTrack?.Id
          ? state.queueIndex
          : state.queue.findIndex((t) => t.Id === state.currentTrack?.Id);
      // A resume still on its way on the phone, from a Play before the session
      // had its client, stops at its next check: the receiver takes the queue
      // once, and a refusal leaves it paused on the phone.
      resumeSequenceRef.current += 1;
      castTapped(state.queue, Math.max(index, 0), state.progress, true);
      return;
    }
    if (!TrackPlayer) return;
    const generation = sessionGenerationRef.current;
    const startSequence = startSequenceRef.current;
    const resumeSequence = resumeSequenceRef.current;
    // A newer queue start supersedes this resume too, and keeps the player: only a session switch resets it here.
    const isSwitched = () => generation !== sessionGenerationRef.current;
    const isCastTaken = () => resumeSequence !== resumeSequenceRef.current;
    const isStale = () =>
      isSwitched() ||
      isCastTaken() ||
      startSequence !== startSequenceRef.current;
    if (!(await playerReadyForControl()) || isStale()) return;
    if (!state.streamUrl && state.currentTrack && api && user?.Id) {
      // Need to load the track first (e.g., after app restart)
      const result = await getAudioStreamUrl(
        api,
        user.Id,
        state.currentTrack.Id!,
      );
      if (!result || isStale()) return;

      // An Android service that outlived a swipe-away can still hold a track
      // of the restored queue — maybe not the one this render saw last.
      // Playing what it holds is the resume the tap asked for; a reset would
      // restart the stream it still has. The live track's own url fills
      // streamUrl, which is what marks playback live for the remote commands.
      const activeTrack = await TrackPlayer.getActiveTrack();
      if (isStale()) return;
      const liveIndex = activeTrack?.id
        ? state.queue.findIndex((t) => t.Id === activeTrack.id)
        : -1;
      if (liveIndex >= 0) {
        await TrackPlayer.play();
        // The service may have played on after the app went: where it stands is where this start is.
        const { position } = await TrackPlayer.getProgress();
        if (isStale()) {
          if (isCastTaken()) await TrackPlayer.pause().catch(() => {});
          return;
        }
        // The server has heard of no play of this queue since the restart: this is its start.
        void reportPlaybackStart(
          state.queue[liveIndex],
          activeTrack?.id === state.currentTrack?.Id
            ? result.sessionId
            : state.playSessionId,
          position,
        );
        setState((prev) => {
          // prev.queue is the queue now: a shuffle during the waits may have
          // reordered the one this render captured.
          const index = activeTrack?.id
            ? prev.queue.findIndex((t) => t.Id === activeTrack.id)
            : -1;
          if (index < 0) return prev;
          const base =
            index === prev.queueIndex ? prev : withRestoredTrack(prev, index);
          return {
            ...base,
            streamUrl: activeTrack?.url ?? null,
            // The PlaybackInfo above opened a session for the track on screen:
            // when that is the live one, stop reports go under it.
            playSessionId:
              activeTrack?.id === state.currentTrack?.Id
                ? result.sessionId
                : prev.playSessionId,
            isPlaying: true,
          };
        });
        return;
      }

      const preferLocal = settings?.preferLocalAudio ?? true;
      const track = itemToTrack(
        state.currentTrack,
        result.url,
        api,
        preferLocal,
      );
      await takeOverFromAudiobook();
      if (isStale()) return;
      loadedOutOfOrderRef.current = false;
      // The native queue is dropped: a background load still adding to it stops.
      queueGenerationRef.current += 1;
      await TrackPlayer.reset();
      bookPartsOnPlayerRef.current = false;
      if (isStale()) return;
      setMusicNormalizationTrack(track);
      await TrackPlayer.add(track);
      // The ref, not the render's state: a seek during the waits above moved
      // the saved position this call has not seen.
      await TrackPlayer.seekTo(progressRef.current);
      if (isCastTaken()) return;
      await TrackPlayer.play();
      if (isStale()) {
        if (isSwitched()) await TrackPlayer.reset().catch(() => {});
        else if (isCastTaken()) await TrackPlayer.pause().catch(() => {});
        return;
      }
      setState((prev) => ({
        ...prev,
        streamUrl: result.url,
        playSessionId: result.sessionId,
        isPlaying: true,
      }));
      // A queue restored at launch was never reported as playing: without a start the server only saw its heartbeats
      // (iPhone simulator, 15/11).
      void reportPlaybackStart(
        state.currentTrack,
        result.sessionId,
        progressRef.current,
      );
      // The native queue holds this one track: load the rest of the restored
      // queue behind it, as a fresh start does, or next, previous and the end
      // of the track find nothing after it.
      if (state.queue.length > 1) {
        loadRemainingTracksInBackground(
          state.queue,
          state.queueIndex,
          preferLocal,
        );
      }
    } else {
      // A queue that ran out plays its last track again from its start.
      const played = await playNative();
      // A Pause from the lock screen came meanwhile: the player stays paused, and so does the app, at 0:00 if Play
      // took the track back there first.
      if (played === "rewound") setState((prev) => ({ ...prev, progress: 0 }));
      if (played === "cancelled" || played === "rewound") return;
      if (isCastTaken()) {
        await TrackPlayer.pause().catch(() => {});
        return;
      }
      setState((prev) => ({
        ...prev,
        isPlaying: true,
        ...(played === "restarted" ? { progress: 0 } : {}),
      }));
    }
  }, [
    api,
    user?.Id,
    state.streamUrl,
    state.currentTrack,
    state.queue,
    state.queueIndex,
    state.progress,
    state.playSessionId,
    settings?.preferLocalAudio,
    playerReadyForControl,
    loadRemainingTracksInBackground,
    takeOverFromAudiobook,
    reportPlaybackStart,
    castReady,
    castTapped,
  ]);

  // Counted until it lands, so the move to the receiver judges the queue once
  // it plays: the isPlaying it sets runs the move again.
  const resume = useCallback(async () => {
    phoneResumesRef.current += 1;
    try {
      await resumeQueue();
    } finally {
      phoneResumesRef.current -= 1;
    }
  }, [resumeQueue]);

  const togglePlayPause = useCallback(async () => {
    if (state.isPlaying) {
      await pause();
    } else {
      await resume();
    }
  }, [state.isPlaying, pause, resume]);

  const next = useCallback(async () => {
    if (!TrackPlayer) return;

    // A queue restored after a restart is only on screen until playback
    // resumes: it can be walked without the player, and must be when setup
    // is still running or has failed. A service that kept its tracks answers
    // getQueue with them and takes the native path below instead.
    const restoredOnly =
      !state.isLoading && !state.streamUrl && state.queue.length > 0;
    const advanceRestored = () => {
      let nextIndex = state.queueIndex + 1;
      if (nextIndex >= state.queue.length) {
        if (state.repeatMode !== "all") return;
        nextIndex = 0;
      }
      // The save effect skips a zero progress, so write it here or the
      // previous track's position survives onto this one.
      saveProgress(0);
      setState((prev) => withRestoredTrack(prev, nextIndex));
    };

    let nativeQueue: Track[];
    if (restoredOnly) {
      const ready = playerReadyRef.current || (await playerReadyForControl());
      nativeQueue = ready ? await TrackPlayer.getQueue() : [];
      if (nativeQueue.length === 0) {
        advanceRestored();
        return;
      }
    } else {
      if (!(await playerReadyForControl())) return;
      nativeQueue = await TrackPlayer.getQueue();
    }

    const currentIndex = await TrackPlayer.getActiveTrackIndex();
    const queueLength = nativeQueue.length;

    if (currentIndex !== undefined && currentIndex < queueLength - 1) {
      // Also in a session without a play session id: a downloaded track, or a replay after the queue ended.
      if (
        state.currentTrack &&
        (state.playSessionId || phoneSessionOpenRef.current)
      ) {
        skipStopRef.current = reportPlaybackStopped(
          state.currentTrack,
          state.progress * JELLYFIN_TICKS_PER_SECOND,
          state.playSessionId,
        );
      }
      await TrackPlayer.skipToNext();
      setTrackChanges((count) => count + 1);
      setState((prev) => withCurrentTrack(prev, nativeQueue, currentIndex + 1));
    } else if (state.repeatMode === "all" && queueLength > 0) {
      // Wrapping needs a native track to wrap to. A queue restored after a
      // restart is only on screen until playback resumes, and the native side
      // rejects a skip into an empty queue.
      if (
        state.currentTrack &&
        (state.playSessionId || phoneSessionOpenRef.current)
      ) {
        skipStopRef.current = reportPlaybackStopped(
          state.currentTrack,
          state.progress * JELLYFIN_TICKS_PER_SECOND,
          state.playSessionId,
        );
      }
      await TrackPlayer.skip(0);
      setTrackChanges((count) => count + 1);
      setState((prev) => withCurrentTrack(prev, nativeQueue, 0));
    }
  }, [
    state.currentTrack,
    state.playSessionId,
    state.progress,
    state.repeatMode,
    state.queue,
    state.queueIndex,
    state.isLoading,
    state.streamUrl,
    reportPlaybackStopped,
    playerReadyForControl,
  ]);

  const previous = useCallback(async () => {
    if (!TrackPlayer || !(await playerReadyForControl())) return;
    const position = await TrackPlayer.getProgress().then(
      (p: Progress) => p.position,
    );

    if (position > PREVIOUS_RESTARTS_TRACK_AFTER_SECONDS) {
      // A queue that ran out stands still on its last track: it plays again, as on Play.
      const ended = await nativeQueueEnded();
      await TrackPlayer.seekTo(0);
      if (ended) await TrackPlayer.play();
      setState((prev) => ({ ...prev, progress: 0 }));
      return;
    }

    const currentIndex = await TrackPlayer.getActiveTrackIndex();
    const nativeQueue: Track[] = await TrackPlayer.getQueue();

    if (currentIndex !== undefined && currentIndex > 0) {
      // Also in a session without a play session id: a downloaded track, or a replay after the queue ended.
      if (
        state.currentTrack &&
        (state.playSessionId || phoneSessionOpenRef.current)
      ) {
        skipStopRef.current = reportPlaybackStopped(
          state.currentTrack,
          state.progress * JELLYFIN_TICKS_PER_SECOND,
          state.playSessionId,
        );
      }
      await TrackPlayer.skipToPrevious();
      setTrackChanges((count) => count + 1);
      setState((prev) => withCurrentTrack(prev, nativeQueue, currentIndex - 1));
    } else if (state.repeatMode === "all") {
      // Wrap to the last track the native queue holds, not the last one on
      // screen: while the queue is still loading the native one is shorter,
      // and it rejects an index past its end.
      const lastIndex = nativeQueue.length - 1;
      if (lastIndex < 0) return;

      if (
        state.currentTrack &&
        (state.playSessionId || phoneSessionOpenRef.current)
      ) {
        skipStopRef.current = reportPlaybackStopped(
          state.currentTrack,
          state.progress * JELLYFIN_TICKS_PER_SECOND,
          state.playSessionId,
        );
      }
      await TrackPlayer.skip(lastIndex);
      setTrackChanges((count) => count + 1);
      setState((prev) => withCurrentTrack(prev, nativeQueue, lastIndex));
    }
  }, [
    state.currentTrack,
    state.playSessionId,
    state.progress,
    state.repeatMode,
    reportPlaybackStopped,
    playerReadyForControl,
  ]);

  const seek = useCallback(
    async (position: number) => {
      if (!TrackPlayer) return;
      // A restored queue has nothing loaded: resume seeds seekTo from
      // state.progress when it loads the track, so only state moves — even
      // while setup is still running or has failed. Once something is loaded
      // the native side says so, where streamUrl cannot: it stays null after
      // a reattach or a jumpToIndex load.
      if (!state.streamUrl && state.currentTrack) {
        // The save effect skips a zero progress, so write it directly — and
        // write before the wait: the labels and a resume that reads
        // state.progress see the new position even while setup runs, and no
        // stop can slip a clear in between.
        saveProgress(position);
        setState((prev) => ({ ...prev, progress: position }));
        const ready = playerReadyRef.current || (await playerReadyForControl());
        if (!ready || (await TrackPlayer.getActiveTrackIndex()) === undefined) {
          return;
        }
      } else if (!(await playerReadyForControl())) return;
      await TrackPlayer.seekTo(position);
      setState((prev) => ({ ...prev, progress: position }));
    },
    [playerReadyForControl, state.streamUrl, state.currentTrack],
  );

  // Empties the player and leaves the latest claim standing: `stop` drops it,
  // a stop the receiver answers late does not when it was made since.
  const emptyPlayer = useCallback(async () => {
    if (!TrackPlayer) return;
    // Starts and queue edits waiting behind a wait check the generation
    // before touching the player: a stop must cancel them too, or one behind
    // the setup would play after the queue it stood for is gone.
    sessionGenerationRef.current += 1;
    playClaimRef.current.generation = sessionGenerationRef.current;
    // A downloaded track, or one played again after the queue ended, plays in a session without a play session id.
    if (
      state.currentTrack &&
      (state.playSessionId || phoneSessionOpenRef.current)
    ) {
      // The phone's session ends here: a pause after the stop is no longer that session's.
      phoneSessionOpenRef.current = false;
      reportPlaybackStopped(
        state.currentTrack,
        state.progress * JELLYFIN_TICKS_PER_SECOND,
        state.playSessionId,
      );
    }

    queueGenerationRef.current += 1;
    // An audiobook holding the player is not this stop's to reset.
    if (getAudioOwner() !== "audiobook") {
      try {
        if (playerReadyRef.current) await TrackPlayer.reset();
        // A reattach still in flight ends with a live service: reset behind
        // it, in turn with a book's load, and not once a book took the player.
        else
          playerSetupRef.current
            ?.then(() =>
              editNativeQueue(async () => {
                if (getAudioOwner() === "audiobook") return;
                await TrackPlayer.reset();
              }),
            )
            .catch(() => {});
      } finally {
        // Even a failed reset must not leave a queue that restores on next launch.
        clearPersistedQueue();
        releaseAudioOwner("music");
      }
    } else {
      clearPersistedQueue();
    }

    setState({
      currentTrack: null,
      queue: [],
      originalQueue: [],
      queueIndex: 0,
      isPlaying: false,
      isLoading: false,
      loadingTrackId: null,
      progress: 0,
      duration: 0,
      streamUrl: null,
      playSessionId: null,
      repeatMode: state.repeatMode,
      shuffleEnabled: state.shuffleEnabled,
      mediaSource: null,
      isTranscoding: false,
      trackMediaInfoMap: {},
    });
  }, [
    state.currentTrack,
    state.playSessionId,
    state.progress,
    state.repeatMode,
    state.shuffleEnabled,
    reportPlaybackStopped,
  ]);

  const stop = useCallback(async () => {
    claimPlay();
    await emptyPlayer();
  }, [claimPlay, emptyPlayer]);

  // Queue management
  const addToQueue = useCallback(
    async (tracks: BaseItemDto | BaseItemDto[]) => {
      if (!api || !user?.Id || !TrackPlayer) return;

      const tracksArray = Array.isArray(tracks) ? tracks : [tracks];
      const preferLocal = settings?.preferLocalAudio ?? true;

      // The native queue holds a book's parts while one plays: queueing a song
      // there would play it inside the book. It starts a queue of its own.
      if (getAudioOwner() === "audiobook") {
        loadAndPlayQueue(tracksArray, 0);
        return;
      }

      const generation = sessionGenerationRef.current;
      const startSequence = startSequenceRef.current;
      // A stop or account switch bumps the generation; a new queue start
      // bumps the sequence. Both supersede an edit for what was playing.
      const isStale = () =>
        generation !== sessionGenerationRef.current ||
        startSequence !== startSequenceRef.current;
      if (!(await playerReadyForControl()) || isStale()) return;

      // Add to TrackPlayer queue
      for (const item of tracksArray) {
        if (!item.Id || isStale()) continue;
        const cachedUrl = getLocalPath(item.Id);
        const result = await getAudioStreamUrl(api, user.Id, item.Id);
        if (isStale()) continue;
        if (result) {
          await TrackPlayer.add(
            itemToTrack(item, result.url, api, preferLocal),
          );
        } else if (cachedUrl) {
          console.log(
            `[MusicPlayer] Using cached file (offline) for ${item.Name}: ${cachedUrl}`,
          );
          await TrackPlayer.add(itemToTrack(item, cachedUrl, api, true));
        }
      }

      if (isStale()) return;
      setState((prev) => ({
        ...prev,
        queue: [...prev.queue, ...tracksArray],
        originalQueue: [...prev.originalQueue, ...tracksArray],
      }));
    },
    [
      api,
      user?.Id,
      settings?.preferLocalAudio,
      playerReadyForControl,
      loadAndPlayQueue,
    ],
  );

  const playNext = useCallback(
    async (tracks: BaseItemDto | BaseItemDto[]) => {
      if (!api || !user?.Id || !TrackPlayer) return;

      const tracksArray = Array.isArray(tracks) ? tracks : [tracks];
      const preferLocal = settings?.preferLocalAudio ?? true;

      // See addToQueue: not into a book's queue.
      if (getAudioOwner() === "audiobook") {
        loadAndPlayQueue(tracksArray, 0);
        return;
      }

      const generation = sessionGenerationRef.current;
      const startSequence = startSequenceRef.current;
      // A stop or account switch bumps the generation; a new queue start
      // bumps the sequence. Both supersede an edit for what was playing.
      const isStale = () =>
        generation !== sessionGenerationRef.current ||
        startSequence !== startSequenceRef.current;
      if (!(await playerReadyForControl()) || isStale()) return;

      // Add to TrackPlayer queue after current track
      for (let i = tracksArray.length - 1; i >= 0; i--) {
        const item = tracksArray[i];
        if (!item.Id || isStale()) continue;
        const cachedUrl = getLocalPath(item.Id);
        const result = await getAudioStreamUrl(api, user.Id, item.Id);
        // Read where to insert after the network round trip, not before it: a
        // queue started or stopped meanwhile is shorter than a position taken
        // from the previous one, and the native side rejects that.
        const currentIndex = await TrackPlayer.getActiveTrackIndex();
        const insertIndex = (currentIndex ?? -1) + 1;
        // The state skips a superseded edit, so the native queue must too.
        if (isStale()) continue;
        if (result) {
          await TrackPlayer.add(
            itemToTrack(item, result.url, api, preferLocal),
            insertIndex,
          );
        } else if (cachedUrl) {
          console.log(
            `[MusicPlayer] Using cached file (offline) for ${item.Name}: ${cachedUrl}`,
          );
          await TrackPlayer.add(
            itemToTrack(item, cachedUrl, api, true),
            insertIndex,
          );
        }
      }

      if (isStale()) return;
      setState((prev) => {
        const stateInsertIndex = prev.queueIndex + 1;
        const newQueue = [...prev.queue];
        const newOriginalQueue = [...prev.originalQueue];

        newQueue.splice(stateInsertIndex, 0, ...tracksArray);
        newOriginalQueue.splice(stateInsertIndex, 0, ...tracksArray);

        return {
          ...prev,
          queue: newQueue,
          originalQueue: newOriginalQueue,
        };
      });
    },
    [
      api,
      user?.Id,
      settings?.preferLocalAudio,
      playerReadyForControl,
      loadAndPlayQueue,
    ],
  );

  const removeFromQueue = useCallback(
    async (index: number) => {
      if (!TrackPlayer || !(await playerReadyForControl())) return;
      const queueLength = (await TrackPlayer.getQueue()).length;
      const currentIndex = await TrackPlayer.getActiveTrackIndex();

      if (index < 0 || index >= queueLength) return;
      if (index === currentIndex) return; // Can't remove currently playing

      await TrackPlayer.remove(index);

      setState((prev) => {
        if (index < 0 || index >= prev.queue.length) return prev;
        if (index === prev.queueIndex) return prev;

        const newQueue = [...prev.queue];
        const removedTrack = newQueue.splice(index, 1)[0];

        const newOriginalQueue = prev.originalQueue.filter(
          (t) => t.Id !== removedTrack.Id,
        );

        const newIndex =
          index < prev.queueIndex ? prev.queueIndex - 1 : prev.queueIndex;

        return {
          ...prev,
          queue: newQueue,
          originalQueue: newOriginalQueue,
          queueIndex: newIndex,
        };
      });
    },
    [playerReadyForControl],
  );

  const moveInQueue = useCallback(
    async (fromIndex: number, toIndex: number) => {
      if (!TrackPlayer || !(await playerReadyForControl())) return;
      const queue = await TrackPlayer.getQueue();
      if (
        fromIndex < 0 ||
        fromIndex >= queue.length ||
        toIndex < 0 ||
        toIndex >= queue.length ||
        fromIndex === toIndex
      ) {
        return;
      }

      await TrackPlayer.move(fromIndex, toIndex);

      setState((prev) => {
        const newQueue = [...prev.queue];
        const [movedItem] = newQueue.splice(fromIndex, 1);
        newQueue.splice(toIndex, 0, movedItem);

        let newIndex = prev.queueIndex;
        if (fromIndex === prev.queueIndex) {
          newIndex = toIndex;
        } else if (fromIndex < prev.queueIndex && toIndex >= prev.queueIndex) {
          newIndex = prev.queueIndex - 1;
        } else if (fromIndex > prev.queueIndex && toIndex <= prev.queueIndex) {
          newIndex = prev.queueIndex + 1;
        }

        return {
          ...prev,
          queue: newQueue,
          queueIndex: newIndex,
        };
      });
    },
    [playerReadyForControl],
  );

  // Reorder queue with a new array (used by drag-to-reorder UI)
  const reorderQueue = useCallback(
    async (newQueue: BaseItemDto[]) => {
      if (!TrackPlayer || !(await playerReadyForControl())) return;
      // Find where the current track ended up in the new order
      const currentTrackId = state.currentTrack?.Id;
      const newIndex = currentTrackId
        ? newQueue.findIndex((t) => t.Id === currentTrackId)
        : 0;

      // Build the reordering operations for TrackPlayer
      // We need to match TrackPlayer's queue to the new order
      const tpQueue = await TrackPlayer.getQueue();

      // Create a map of trackId -> current TrackPlayer index
      const currentPositions = new Map<string, number>();
      tpQueue.forEach((track: Track, idx: number) => {
        currentPositions.set(track.id, idx);
      });

      // Move tracks one by one to match the new order
      // Work backwards to avoid index shifting issues
      for (let targetIdx = newQueue.length - 1; targetIdx >= 0; targetIdx--) {
        const trackId = newQueue[targetIdx].Id;
        if (!trackId) continue;

        const currentIdx = currentPositions.get(trackId);
        if (currentIdx !== undefined && currentIdx !== targetIdx) {
          await TrackPlayer.move(currentIdx, targetIdx);

          // Update positions map after move
          currentPositions.forEach((pos, id) => {
            if (currentIdx < targetIdx) {
              // Moving down: items between shift up
              if (pos > currentIdx && pos <= targetIdx) {
                currentPositions.set(id, pos - 1);
              }
            } else {
              // Moving up: items between shift down
              if (pos >= targetIdx && pos < currentIdx) {
                currentPositions.set(id, pos + 1);
              }
            }
          });
          currentPositions.set(trackId, targetIdx);
        }
      }

      setState((prev) => ({
        ...prev,
        queue: newQueue,
        queueIndex: Math.max(newIndex, 0),
        currentTrack: newIndex >= 0 ? newQueue[newIndex] : prev.currentTrack,
      }));
    },
    [state.currentTrack?.Id, playerReadyForControl],
  );

  const clearQueue = useCallback(async () => {
    if (!TrackPlayer || !(await playerReadyForControl())) return;
    // Before reading the queue: the background load stops adding to it.
    queueGenerationRef.current += 1;
    const currentIndex = await TrackPlayer.getActiveTrackIndex();
    const queue = await TrackPlayer.getQueue();

    if (currentIndex === undefined || queue.length === 0) return;

    // Remove all tracks except current
    const indicesToRemove = queue
      .map((_: Track, i: number) => i)
      .filter((i: number) => i !== currentIndex);

    // Remove in reverse order to not mess up indices
    for (const i of indicesToRemove.reverse()) {
      await TrackPlayer.remove(i);
    }

    setState((prev) => {
      if (!prev.currentTrack) return prev;

      return {
        ...prev,
        queue: [prev.currentTrack],
        originalQueue: [prev.currentTrack],
        queueIndex: 0,
      };
    });
  }, [playerReadyForControl]);

  const jumpToIndex = useCallback(
    async (index: number) => {
      // A session that switches account resets the player, and nothing of the
      // previous account may go back into it. Captured before the setup wait:
      // a switch during it hands this call the new generation. Checked after
      // every wait, and inside a turn on the native queue right before the
      // call that changes it: the teardown bumps the generation before it
      // resets the player, so a call that passes the check is ahead of that
      // reset.
      const generation = sessionGenerationRef.current;
      const isStale = () => generation !== sessionGenerationRef.current;
      if (!TrackPlayer || !(await playerReadyForControl()) || isStale()) return;
      if (
        index < 0 ||
        index >= state.queue.length ||
        index === state.queueIndex
      )
        return;

      const targetItem = state.queue[index];
      const targetId = targetItem?.Id;
      if (!targetId) return;
      // A queue that ran out does not play again on a skip alone, on iOS: the track tapped would stand at 0:00.
      const ended = await nativeQueueEnded().catch(() => false);
      if (isStale()) return;

      // `index` is a position in the queue on screen. The native queue only
      // holds what has been loaded so far, so look the track up there by id.
      // Finding it and skipping to it is one edit: the background load must
      // not put a track in front of it in between.
      const jumped = await editNativeQueue(async () => {
        const nativeQueue = await TrackPlayer.getQueue();
        if (isStale()) return false;
        const nativeIndex = nativeIndexOf(nativeQueue, targetId, index);
        if (nativeIndex >= 0) await TrackPlayer.skip(nativeIndex);
        return nativeIndex >= 0;
      });
      if (isStale()) return;

      if (!jumped) {
        // Track not loaded yet - need to load it first
        setState((prev) => ({
          ...prev,
          isLoading: true,
          loadingTrackId: targetId,
        }));

        try {
          const preferLocal = settings?.preferLocalAudio ?? true;
          const prepared = await prepareTrack(targetItem, preferLocal);
          if (!prepared || isStale()) return;

          const landed = await editNativeQueue(async () => {
            // Preparing was a network round trip, so read the queue again: the
            // background load may have added this very track meanwhile.
            const nativeQueue: Track[] = await TrackPlayer.getQueue();
            if (isStale()) return false;
            let nativeIndex = nativeIndexOf(nativeQueue, targetId, index);

            if (nativeIndex < 0) {
              const insertIndex = nativeInsertIndexFor(
                state.queue,
                index,
                nativeQueue,
              );
              loadedOutOfOrderRef.current = true;
              await TrackPlayer.add(prepared.track, insertIndex);
              if (isStale()) return false;
              nativeIndex = insertIndex ?? nativeQueue.length;
            }
            await TrackPlayer.skip(nativeIndex);
            return !isStale();
          });
          if (!landed) return;

          if (prepared.mediaInfo) {
            const mediaInfo = prepared.mediaInfo;
            setState((prev) => ({
              ...prev,
              trackMediaInfoMap: {
                ...prev.trackMediaInfoMap,
                [targetId]: mediaInfo,
              },
            }));
          }
        } finally {
          // Also when the load throws, or the row keeps its spinner for good.
          setState((prev) => ({
            ...prev,
            isLoading: false,
            loadingTrackId: null,
          }));
        }
      }

      if (ended) await TrackPlayer.play();

      // Report stop for the track that was playing. A replay's session has no play session id; a track that ended had
      // its stop there, even if the replay's start landed while Play above was on its way.
      if (
        state.currentTrack &&
        (state.playSessionId || (!ended && phoneSessionOpenRef.current))
      ) {
        skipStopRef.current = reportPlaybackStopped(
          state.currentTrack,
          state.progress * JELLYFIN_TICKS_PER_SECOND,
          state.playSessionId,
        );
      }

      setTrackChanges((count) => count + 1);
      setState((prev) => {
        const mediaInfo = prev.trackMediaInfoMap[targetId];
        return {
          ...prev,
          queueIndex: index,
          currentTrack: targetItem,
          // The track jumped to starts from 0: the next progress comes later, and a Cast connection may come first.
          progress: 0,
          mediaSource: mediaInfo?.mediaSource ?? null,
          isTranscoding: mediaInfo?.isTranscoding ?? false,
        };
      });
    },
    [
      state.queue,
      state.queueIndex,
      state.currentTrack,
      state.playSessionId,
      state.progress,
      reportPlaybackStopped,
      settings?.preferLocalAudio,
      prepareTrack,
      playerReadyForControl,
    ],
  );

  // Modes
  const setRepeatMode = useCallback((mode: RepeatMode) => {
    storage.set(STORAGE_KEYS.REPEAT_MODE, mode);
    setState((prev) => ({ ...prev, repeatMode: mode }));
  }, []);

  const toggleShuffle = useCallback(() => {
    setState((prev) => {
      const newShuffleEnabled = !prev.shuffleEnabled;
      storage.set(STORAGE_KEYS.SHUFFLE_ENABLED, newShuffleEnabled);
      return applyShuffle(prev, newShuffleEnabled);
    });
  }, []);

  // Remote control: another client names the mode it wants instead of
  // toggling, so a command that repeats the current one must change nothing,
  // least of all reshuffle a queue that is already shuffled. The session is
  // one for the whole app, so a command sent while a video plays lands here
  // too. The music player leaves it alone without a track of its own, and
  // also with one while a video is on screen: a song paused in the mini
  // player is not what that remote is controlling, and reporting its modes
  // would put the song in place of the video on the server.
  useEffect(
    () =>
      subscribe("GeneralCommand", (data) => {
        const change = parsePlaybackModeCommand(data);
        if (!change || !hasLiveTrackRef.current || isVideoSessionOpen()) {
          return;
        }

        if ("repeatMode" in change) {
          setRepeatMode(change.repeatMode);
          return;
        }
        setState((prev) => {
          if (prev.shuffleEnabled === change.shuffleEnabled) return prev;
          storage.set(STORAGE_KEYS.SHUFFLE_ENABLED, change.shuffleEnabled);
          return applyShuffle(prev, change.shuffleEnabled);
        });
      }),
    [subscribe, setRepeatMode],
  );

  const setProgress = useCallback((progress: number) => {
    setState((prev) => ({ ...prev, progress }));
  }, []);

  const setDuration = useCallback((duration: number) => {
    setState((prev) => ({ ...prev, duration }));
  }, []);

  const setIsPlaying = useCallback((isPlaying: boolean) => {
    setState((prev) => ({ ...prev, isPlaying }));
  }, []);

  // Sync state from TrackPlayer (called when active track changes)
  // Uses ID-based lookup instead of index to handle queue mismatches
  const syncFromTrackPlayer = useCallback(async () => {
    if (!TrackPlayer) return;
    const activeTrack = await TrackPlayer.getActiveTrack();
    if (!activeTrack?.id) return;

    // Find track by ID, not by index - handles cases where queues have different tracks
    const trackIndex = state.queue.findIndex((t) => t.Id === activeTrack.id);
    if (trackIndex >= 0) {
      if (activeTrack.id !== state.currentTrack?.Id) {
        setTrackChanges((count) => count + 1);
      }
      setState((prev) => ({
        ...prev,
        queueIndex: trackIndex,
        currentTrack: prev.queue[trackIndex],
        progress: activeTrack.id === prev.currentTrack?.Id ? prev.progress : 0,
      }));
    }
  }, [state.queue, state.currentTrack?.Id]);

  // The native player pauses on its last track when the queue runs out, and
  // says so with this event alone: no track change follows, so onTrackEnd
  // never hears of it. The phone's session ends there, as on the web client,
  // or the server lists the phone paused on that track for good. A native
  // queue shorter than the one on screen is still being loaded, and goes on.
  const endPhoneSessionAtQueueEnd = async (positionSeconds: number) => {
    if (!TrackPlayer || !phoneSessionOpenRef.current || !state.currentTrack) {
      return;
    }
    // Closed at once: the pause of the end, or the position's last tick, sent
    // during the waits below would reach the server after the stop and list
    // the phone again (Android emulator, 06/12).
    phoneSessionOpenRef.current = false;
    queueEndedRef.current = true;
    const generation = sessionGenerationRef.current;
    queueEndGenerationRef.current = generation;
    const startSequence = startSequenceRef.current;
    const queueGeneration = queueGenerationRef.current;
    // A stop or a new queue during a wait reports what it ends itself.
    const superseded = () =>
      generation !== sessionGenerationRef.current ||
      startSequence !== startSequenceRef.current ||
      queueGeneration !== queueGenerationRef.current;
    const nativeQueue: Track[] | null = await TrackPlayer.getQueue().catch(
      () => null,
    );
    if (superseded()) return;
    // Unread, the queue is not known to have ended either: the session goes on.
    if (!nativeQueue || nativeQueue.length < state.queue.length) {
      phoneSessionOpenRef.current = true;
      queueEndedRef.current = false;
      return;
    }
    // A report already on its way lands first: after the stop, it would list
    // the phone again.
    await progressInFlightRef.current;
    if (superseded()) return;
    const track = state.currentTrack;
    const sessionId = state.playSessionId;
    // The message goes to Sentry with crash reports: the id stays in the local log, no title goes out.
    writeInfoLog(
      `Music: the queue ended on the phone, stop sent at ${positionSeconds.toFixed(1)} s`,
      { itemId: track.Id },
    );
    const stopped = reportPlaybackStopped(
      track,
      positionSeconds * JELLYFIN_TICKS_PER_SECOND,
      sessionId,
    );
    // Closing the player afterwards finds no session to report again.
    if (sessionId) {
      setState((prev) =>
        prev.playSessionId === sessionId
          ? { ...prev, playSessionId: null }
          : prev,
      );
    }
    // Answered before a replay's start leaves: on its way with it, the stop could land last and end that session.
    await stopped;
  };
  const queueEndRef = useRef(endPhoneSessionAtQueueEnd);
  useEffect(() => {
    queueEndRef.current = endPhoneSessionAtQueueEnd;
  });
  useEffect(() => {
    if (!TrackPlayer || !TPEvent) return;
    const subscription = TrackPlayer.addEventListener(
      TPEvent.PlaybackQueueEnded,
      ({ position }: { position: number }) => {
        const ending = queueEndRef.current(position);
        queueEndStopRef.current = ending.catch(() => {});
        return ending;
      },
    );
    return () => subscription.remove();
  }, []);

  // Called by playback engine when track ends
  const onTrackEnd = useCallback(() => {
    if (!TrackPlayer || getAudioOwner() === "audiobook") return;
    if (state.repeatMode === "one") {
      TrackPlayer.seekTo(0);
      TrackPlayer.play();
    }
    // For other modes, TrackPlayer handles it via repeat mode setting
  }, [state.repeatMode]);

  // Look-ahead cache: pre-cache upcoming N tracks (excludes current track to avoid bandwidth competition)
  const triggerLookahead = useCallback(async () => {
    if (!TrackPlayer) return;
    // Check if caching is enabled in settings
    if (settings?.audioLookaheadEnabled === false) return;
    if (!api || !user?.Id) return;

    try {
      const tpQueue = await TrackPlayer.getQueue();
      const currentIdx = await TrackPlayer.getActiveTrackIndex();
      if (currentIdx === undefined || currentIdx < 0) return;

      // Cache next N tracks (from settings, default 1) - excludes current to avoid bandwidth competition
      const lookaheadCount = settings?.audioLookaheadCount ?? 1;
      const tracksToCache = tpQueue.slice(
        currentIdx + 1,
        currentIdx + 1 + lookaheadCount,
      );

      const generation = sessionGenerationRef.current;

      for (const track of tracksToCache) {
        const itemId = track.id;
        // Skip if already stored locally or currently downloading
        if (!itemId || getLocalPath(itemId) || isDownloading(itemId)) continue;

        // Get stream URL for this track
        const result = await getAudioStreamUrl(api, user.Id, itemId);
        // Session switched while awaiting: caching for the old account is waste.
        if (generation !== sessionGenerationRef.current) return;

        // Only cache direct streams (not transcoding - can't cache dynamic content)
        if (result?.url && !result.isTranscoding) {
          downloadTrack(itemId, result.url, {
            permanent: false,
            container: result.mediaSource?.Container || undefined,
            headers: getJellyfinHeadersForUrl(result.url, api?.basePath),
          }).catch(() => {
            // Silent fail - caching is best-effort
          });
        }
      }
    } catch {
      // Silent fail - look-ahead caching is best-effort
    }
  }, [
    api,
    user?.Id,
    settings?.audioLookaheadEnabled,
    settings?.audioLookaheadCount,
  ]);

  // While the receiver has the queue, it is the player the screens show and
  // drive. Queue edits stay on the phone's queue.
  const remoteView = remote.view;
  const remotePlaying = remoteView?.isPlaying ?? false;
  const remoteQueue = remoteView?.queue;
  const remoteIndex = remoteView?.queueIndex;
  // Read only once stopped, where it stands still: it moves on every tick
  // while the receiver plays.
  const remoteResumeAt = remote.stopped ? (remoteView?.progress ?? 0) : 0;
  const {
    stopped: stoppedOnReceiver,
    pause: pauseRemote,
    resume: resumeOnReceiver,
    next: nextRemote,
    previous: previousOnReceiver,
    seek: seekRemote,
    stop: stopOnReceiver,
    setRepeat: setRepeatOnReceiver,
    enqueue: enqueueOnReceiver,
  } = remote;
  // A receiver that stopped the queue plays nothing to resume: play sends the
  // queue again from where the player shows it stopped.
  const resumeRemote = useCallback(async () => {
    if (stoppedOnReceiver && remoteQueue && remoteIndex !== undefined) {
      // As for a pick in the queue: the cast settles once the receiver loads.
      // Pressed on the player that drives the receiver: the music player is already open.
      void castOnReceiver(remoteQueue, remoteIndex, {
        startSeconds: remoteResumeAt,
        openMusicPlayer: false,
      });
      return;
    }
    await resumeOnReceiver();
  }, [
    stoppedOnReceiver,
    remoteQueue,
    remoteIndex,
    remoteResumeAt,
    castOnReceiver,
    resumeOnReceiver,
  ]);
  // A receiver that stopped the queue ignores seek and PreviousTrack: send the
  // queue again from the start of this track past the restart threshold, or
  // from the previous track (wrapping on repeat all).
  const previousRemote = useCallback(async () => {
    if (stoppedOnReceiver && remoteQueue && remoteIndex !== undefined) {
      let targetIndex: number | undefined;
      if (remoteResumeAt > PREVIOUS_RESTARTS_TRACK_AFTER_SECONDS) {
        targetIndex = remoteIndex;
      } else if (remoteIndex > 0) {
        targetIndex = remoteIndex - 1;
      } else if (state.repeatMode === "all" && remoteQueue.length > 0) {
        targetIndex = remoteQueue.length - 1;
      }
      if (targetIndex !== undefined) {
        void castOnReceiver(remoteQueue, targetIndex, {
          openMusicPlayer: false,
        });
      }
      return;
    }
    await previousOnReceiver();
  }, [
    stoppedOnReceiver,
    remoteQueue,
    remoteIndex,
    remoteResumeAt,
    state.repeatMode,
    castOnReceiver,
    previousOnReceiver,
  ]);
  // The receiver failed to start the track at its position: the queue goes
  // again from the top of that track, once, as that send starts at 0.
  const failedStartId = remote.failedStartId;
  const retriedStartId = useRef<number | null>(null);
  useEffect(() => {
    if (failedStartId === null || retriedStartId.current === failedStartId) {
      return;
    }
    if (!remoteQueue || remoteIndex === undefined) return;
    retriedStartId.current = failedStartId;
    // No press behind it: nothing opens over what the user looks at.
    void castOnReceiver(remoteQueue, remoteIndex, {
      openMusicPlayer: false,
    });
  }, [failedStartId, remoteQueue, remoteIndex, castOnReceiver]);
  const togglePlayPauseRemote = useCallback(
    () => (remotePlaying ? pauseRemote() : resumeRemote()),
    [remotePlaying, pauseRemote, resumeRemote],
  );
  const stopRemote = useCallback(async () => {
    // Drops a waiting play now, not once the receiver answered: by then a newer
    // press may own the player, and it is not this stop's to end. One that only
    // waits for its songs keeps waiting, but the stopped queue goes all the
    // same: if nothing comes of that press, it would stay paused on the phone.
    claimPlay();
    const generation = sessionGenerationRef.current;
    const starts = playStartsRef.current;
    await stopOnReceiver();
    if (
      generation !== sessionGenerationRef.current ||
      starts !== playStartsRef.current
    ) {
      return;
    }
    await emptyPlayer();
  }, [stopOnReceiver, emptyPlayer, claimPlay]);
  // The mode shows once the receiver has it: a command held back or lost
  // would leave the player showing one the receiver does not play in.
  const setRepeatModeRemote = useCallback(
    async (mode: RepeatMode) => {
      if (await setRepeatOnReceiver(mode)) setRepeatMode(mode);
    },
    [setRepeatMode, setRepeatOnReceiver],
  );
  // The receiver keeps one repeat mode for as long as its app runs, whatever
  // it is sent to play: once it plays a cast, it is told the phone's.
  const reportedQueueId = remote.reportedQueueId;
  const setRepeatOnReceiverRef = useRef(setRepeatOnReceiver);
  setRepeatOnReceiverRef.current = setRepeatOnReceiver;
  useEffect(() => {
    if (reportedQueueId === null) return;
    void setRepeatOnReceiverRef.current(repeatModeRef.current);
  }, [reportedQueueId]);
  const playNextRemote = useCallback(
    (tracks: BaseItemDto | BaseItemDto[]) =>
      enqueueOnReceiver("PlayNext", Array.isArray(tracks) ? tracks : [tracks]),
    [enqueueOnReceiver],
  );
  const addToQueueRemote = useCallback(
    (tracks: BaseItemDto | BaseItemDto[]) =>
      enqueueOnReceiver("PlayLast", Array.isArray(tracks) ? tracks : [tracks]),
    [enqueueOnReceiver],
  );
  // The receiver has no command to take a track out, move one or shuffle its
  // queue: while it has the queue, those edits are left out.
  const ignoreOnReceiver = useCallback(() => {}, []);
  const jumpOnReceiver = useCallback(
    (index: number) => {
      if (!remoteQueue || index === remoteIndex) return;
      if (index < 0 || index >= remoteQueue.length) return;
      // Picked in Now Playing, which drives the receiver already.
      void castOnReceiver(remoteQueue, index, { openMusicPlayer: false });
    },
    [remoteQueue, remoteIndex, castOnReceiver],
  );

  const value = useMemo(
    () => ({
      ...state,
      ...(remoteView ?? {}),
      isPlayerReady,
      playTrack,
      playQueue,
      playAlbum,
      playPlaylist,
      claimPlay,
      pause: remoteView ? pauseRemote : pause,
      resume: remoteView ? resumeRemote : resume,
      togglePlayPause: remoteView ? togglePlayPauseRemote : togglePlayPause,
      next: remoteView ? nextRemote : next,
      previous: remoteView ? previousRemote : previous,
      seek: remoteView ? seekRemote : seek,
      stop: remoteView ? stopRemote : stop,
      addToQueue: remoteView ? addToQueueRemote : addToQueue,
      playNext: remoteView ? playNextRemote : playNext,
      removeFromQueue: remoteView ? ignoreOnReceiver : removeFromQueue,
      moveInQueue: remoteView ? ignoreOnReceiver : moveInQueue,
      reorderQueue: remoteView ? ignoreOnReceiver : reorderQueue,
      clearQueue: remoteView ? ignoreOnReceiver : clearQueue,
      jumpToIndex: remoteView ? jumpOnReceiver : jumpToIndex,
      canEditQueue: !remoteView,
      setRepeatMode: remoteView ? setRepeatModeRemote : setRepeatMode,
      toggleShuffle: remoteView ? ignoreOnReceiver : toggleShuffle,
      setProgress,
      setDuration,
      setIsPlaying,
      reportProgress: reportPlaybackProgress,
      onTrackEnd,
      syncFromTrackPlayer,
      triggerLookahead,
    }),
    [
      state,
      remoteView,
      isPlayerReady,
      playTrack,
      playQueue,
      playAlbum,
      playPlaylist,
      claimPlay,
      pause,
      resume,
      togglePlayPause,
      next,
      previous,
      seek,
      stop,
      pauseRemote,
      resumeRemote,
      togglePlayPauseRemote,
      nextRemote,
      previousRemote,
      seekRemote,
      stopRemote,
      addToQueue,
      playNext,
      removeFromQueue,
      moveInQueue,
      reorderQueue,
      clearQueue,
      jumpToIndex,
      jumpOnReceiver,
      setRepeatMode,
      setRepeatModeRemote,
      toggleShuffle,
      addToQueueRemote,
      playNextRemote,
      ignoreOnReceiver,
      setProgress,
      setDuration,
      setIsPlaying,
      reportPlaybackProgress,
      onTrackEnd,
      syncFromTrackPlayer,
      triggerLookahead,
    ],
  );

  return (
    <MusicPlayerContext.Provider value={value}>
      {children}
    </MusicPlayerContext.Provider>
  );
};

// Export the appropriate provider based on platform
export const MusicPlayerProvider: React.FC<MusicPlayerProviderProps> =
  Platform.isTV ? TVMusicPlayerProvider : MobileMusicPlayerProvider;
