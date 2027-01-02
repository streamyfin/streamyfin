import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import {
  PlaybackOrder,
  type PlaybackProgressInfo,
  RepeatMode,
} from "@jellyfin/sdk/lib/generated-client";
import {
  getLibraryApi,
  getSessionApi,
  getShowApi,
} from "@jellyfin/sdk/lib/utils/api";
import { useAtomValue, useStore } from "jotai";
import type React from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Alert, AppState, BackHandler, Platform } from "react-native";
import { SystemBars } from "react-native-edge-to-edge";
import {
  PlaybackSpeedScope,
  updatePlaybackSpeedSettings,
} from "@/components/video-player/controls/utils/playback-speed-settings";
import {
  ADAPTIVE_CACHE_TARGET_SECONDS,
  ADAPTIVE_STALL_CHECK_MS,
  AUTO_BITRATE_VALUE,
  AUTO_STREAM_CACHED_TO_END_SLACK_SECONDS,
} from "@/constants/Bitrate";
import {
  JELLYFIN_TICKS_PER_MS,
  JELLYFIN_TICKS_PER_SECOND,
} from "@/constants/Jellyfin";
import {
  NEXT_EPISODE_COUNTDOWN_MS,
  PROGRESS_REPORT_INTERVAL,
  SUBTITLE_BACKGROUND_PER_SUBTITLE_MS,
} from "@/constants/Playback";
import { useNetworkStatus } from "@/hooks/useNetworkStatus";
import { useOrientation } from "@/hooks/useOrientation";
import { usePlaybackManager } from "@/hooks/usePlaybackManager";
import {
  type SubtitleSearchResult,
  useRemoteSubtitles,
} from "@/hooks/useRemoteSubtitles";
import { useInvalidatePlaybackProgressCache } from "@/hooks/useRevalidatePlaybackProgressCache";
import { useServerVersion } from "@/hooks/useServerVersion";
import {
  addNativePlayerListener,
  applyNativePlayerSyncPlayCommand,
  cancelNativePlayerSyncPlayCommands,
  dismissNativePlayer,
  isNativePlayerModuleAvailable,
  isNativePlayerPresented,
  isNativePlayerSyncPlayAvailable,
  loadNativePlayerStream,
  type NativePlayerConfig,
  type NativePlayerDismissReason,
  type NativePlayerEpisodeListItem,
  type NativePlayerNextEpisode,
  nativePlayerAddExternalSubtitle,
  nativePlayerDisableSubtitles,
  nativePlayerGetAudioTracks,
  nativePlayerGetSubtitleTracks,
  nativePlayerPause,
  nativePlayerPlay,
  nativePlayerSeekTo,
  nativePlayerSetAudioTrack,
  nativePlayerSetSpeed,
  nativePlayerSetSubtitleAssOverride,
  nativePlayerSetSubtitleTrack,
  nativePlayerShowNotice,
  nativePlayerToggleMute,
  presentNativePlayer,
  showNativePlayer,
  updateNativePlayerEpisodeList,
  updateNativePlayerNextEpisode,
  updateNativePlayerSegments,
  updateNativePlayerSubtitleSearch,
  updateNativePlayerSyncPlay,
  updateNativePlayerTrackMenus,
} from "@/modules/mpv-player";
import { remoteTarget } from "@/modules/mpv-player/src/cast";
// The TV-safe wrapper, NOT expo-screen-orientation directly: the native
// module is absent from TV binaries and a top-level import crashes on launch.
import { OrientationLock } from "@/packages/expo-screen-orientation";
import { useDownload } from "@/providers/DownloadProvider";
import { useInactivity } from "@/providers/InactivityProvider";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { useWebSocketContext } from "@/providers/WebSocketProvider";
import { receiveRemotePlay } from "@/services/audio/remotePlay";
import {
  type AdaptiveAction,
  AdaptiveAuto,
  streamBitrateOf,
} from "@/utils/adaptiveAuto";
import { remoteForeignAtom, remotePlayAtom } from "@/utils/atoms/remotePlayer";
import {
  getActivePlayerType,
  isNativeChromeActive,
  isNativePlayerSupported,
  isNativePlayerSupportedAndroidTV,
  isNativePlayerSupportedTV,
  type Settings,
  useSettings,
} from "@/utils/atoms/settings";
import { autoQualityLabel } from "@/utils/autoBitrateLabels";
import {
  type AutoSubtitleState,
  carryAutoSubtitleState,
  INITIAL_AUTO_SUBTITLE_STATE,
  resolveAutoSubtitleAction,
} from "@/utils/autoSubtitleOnMute";
import {
  type BitrateRequest,
  bitrateLabel,
  forcesOriginalFile,
  fromNativeQualityIndex,
} from "@/utils/bitrate";
import { buildOutputPickerStrings } from "@/utils/cast/outputPickerStrings";
import {
  choosePlay,
  currentPlayChoice,
  isLatestPlayChoice,
} from "@/utils/cast/playTarget";
import { openPlayerPage } from "@/utils/directPlayer/playerPage";
import {
  type AskedSeek,
  askSeek,
  blockRemotePlayForDownload,
  canHandleRemoteCommand,
  canPlayRemotely,
  remoteSkipOriginMs,
  remoteSkipTargetMs,
} from "@/utils/directPlayer/remoteCommands";
import { adjacentDownloadTracks } from "@/utils/downloads/adjacentDownloadTracks";
import { listedMediaSource } from "@/utils/downloads/listedMediaSource";
import { episodeCode } from "@/utils/episodeLabel";
import { autoBitrateOptions } from "@/utils/jellyfin/autoBitrateOptions";
import { detectBitrate, keepPlaybackRate } from "@/utils/jellyfin/bitrateTest";
import {
  getAdjacentStartTicks,
  getDefaultPlaySettings,
} from "@/utils/jellyfin/getDefaultPlaySettings";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { closeLiveStream } from "@/utils/jellyfin/media/closeLiveStream";
import { isLiveTvItem } from "@/utils/jellyfin/media/isLiveTvItem";
import { stopConversion } from "@/utils/jellyfin/media/resumePlaylist";
import { getPlayingRunTimeTicks } from "@/utils/jellyfin/mediaSourceVersion";
import { subtitleSearchErrorMessage } from "@/utils/jellyfin/subtitleSearchAccess";
import {
  applyMpvSubtitleSelection,
  findSubtitleTrackIdentity,
  getExternalSubtitleUrl,
  isImageBasedSubtitle,
  isPlayerAudioIndex,
  listedSubtitleIndex,
  type PlayerAudioTrack,
  pickAutoSubtitleTrack,
  playerAudioRowIndex,
  resolveAudioSwitch,
  type SubtitleSelectablePlayer,
  serverAudioIndex,
  sourceListingSubtitle,
  withPlayerAudioTracks,
} from "@/utils/jellyfin/subtitleUtils";
import { logAndCaptureError, writeErrorLog, writeToLog } from "@/utils/log";
import { applyLoadEvent } from "@/utils/nativePlayer/applyLoadEvent";
import { applyProgressTick } from "@/utils/nativePlayer/applyProgressTick";
import {
  buildNativePlayerConfig,
  buildNativePlayerStrings,
  buildTrackMenus,
  type NativePlayerSessionSeed,
  trackTagLabels,
} from "@/utils/nativePlayer/buildNativePlayerConfig";
import {
  clearSubtitlePrefetchCache,
  fetchExternalSubtitle,
} from "@/utils/nativePlayer/externalSubtitles";
import { NativePlaybackReportQueue } from "@/utils/nativePlayer/playbackReportQueue";
import type { PlayRequest } from "@/utils/nativePlayer/playRequest";
import {
  handOffToRemote,
  mayHandOff,
  stepAfterRefusal,
} from "@/utils/nativePlayer/resolveCastHandOff";
import { resolveFailedPresentation } from "@/utils/nativePlayer/resolveFailedPresentation";
import { resolveTeardownReport } from "@/utils/nativePlayer/resolveTeardownReport";
import {
  buildNativeSyncPlayState,
  dispatchNativeSyncPlayAction,
  type SyncPlayQueueDisplay,
} from "@/utils/nativePlayer/syncPlay";
import { NativeSyncPlayBufferingReporter } from "@/utils/nativePlayer/syncPlayBuffering";
import { warmUpcomingSubtitles } from "@/utils/nativePlayer/warmUpcomingSubtitles";
import { onAppForeground } from "@/utils/onAppForeground";
import { closePlayerScreens } from "@/utils/player/closeAudioScreen";
import { waitForClosingNativePlayer } from "@/utils/player/waitForClosingPlayer";
import { generateDeviceProfile } from "@/utils/profiles/native";
import { forgetRemotePlay } from "@/utils/remotePlayer/playOnRemote";
import {
  fetchAndParseSegments,
  getSegmentsForItem,
  type SegmentBuckets,
  toNativeSegments,
} from "@/utils/segments";
import {
  type RememberTrackSettings,
  rememberSeriesTrackFromRow,
} from "@/utils/seriesTrackMemory";
import {
  decideStillWatchingOnce,
  isStillWatchingDueAtEnd,
  recordStillWatchingAutoplay,
  resetStillWatchingSession,
  revertStillWatchingAutoplay,
} from "@/utils/stillWatching";
import { savedSubtitleFor } from "@/utils/subtitles/savedSubtitles";
import {
  isLocalSubtitleIndex,
  localSubtitleIndex,
  SUBTITLES_OFF,
} from "@/utils/subtitles/subtitleIndex";
import { mapSearchResults } from "@/utils/subtitles/subtitleSearchResults";
import { subtitleAssOverride } from "@/utils/subtitles/subtitleStyle";
import { burnedInDownloadSubtitle } from "@/utils/subtitles/trackMenu";
import {
  syncPlayQueuePosterUrl,
  syncPlayQueueSubtitle,
} from "@/utils/syncplay/queueDisplay";
import { syncPlayLookupKey } from "@/utils/syncplay/queueItems";
import { msToTicks, ticksToMs, ticksToSeconds } from "@/utils/time";
import { enterVideoSession } from "@/utils/videoSession";

const NEXT_EPISODE_COUNTDOWN_SECONDS = NEXT_EPISODE_COUNTDOWN_MS / 1000;

/** The server's source plus the audio tracks only mpv found: what the menus and the audio switch read. */
const trackSource = (session: NativeSession) =>
  withPlayerAudioTracks(session.stream.mediaSource, session.playerAudioTracks);

/** The selected audio track is one only mpv found, and mpv has yet to list it. */
const awaitsAudioLanguage = (session: NativeSession) =>
  !session.audioTracksSettled && isPlayerAudioIndex(session.currentAudioIndex);

/**
 * Puts mpv on the selected audio track when the stream carries it. A switch
 * mpv refuses leaves it on the track it plays.
 */
const putMpvOnAudio = async (
  mediaSource: NativeSession["stream"]["mediaSource"],
  index: number | undefined,
) => {
  if (index === undefined) return;
  const target = resolveAudioSwitch(mediaSource, index);
  if (!target.reload) {
    await nativePlayerSetAudioTrack(target.mpvId).catch(() => {});
  }
};

/** Tells Auto the track changed. ExoPlayer loads nothing again for it, mpv may. */
const noteTrackChange = (session: NativeSession) => {
  if (session.engine === "exoplayer") return;
  session.adaptive?.trackChanged(Date.now());
};

/**
 * One presented native-player session. Mirrors the ref discipline of
 * direct-player.tsx: everything the event handlers read must live here, not
 * in React state, so a tick already in flight can't observe a stale value.
 */
interface NativeSession extends NativePlayerSessionSeed {
  isReady: boolean;
  isBuffering: boolean;
  /** The engine the player opened with: a swap keeps it, a changed setting too. */
  engine: NativePlayerConfig["engine"];
  /** Auto adapting the stream it asked for; none for a quality the user picked. */
  adaptive?: AdaptiveAuto;
  /** Looks at a stall while it lasts: the player sends nothing meanwhile. */
  stallWatch?: ReturnType<typeof setInterval>;
  syncPlaylistItemId?: string;
  currentAudioIndex: number | undefined;
  currentSubtitleIndex: number;
  /**
   * The audio tracks mpv found when the server listed fewer. `stream` keeps
   * the server's own source, which is what a re-negotiation and the progress
   * reports may name tracks from; the menus read {@link trackSource}.
   */
  playerAudioTracks: PlayerAudioTrack[];
  positionMs: number;
  isPlaying: boolean;
  hasPlaybackStarted: boolean;
  /**
   * Paused or playing once open, as asked: what isPlaying cannot tell while
   * awaitingLoad.
   */
  opensPaused: boolean;
  /**
   * What another device's Play or Pause asked for, until the player answers:
   * isPlaying still tells the state before it.
   */
  askedPaused?: boolean;
  /** A Start waiting in the report queue, cleared as soon as it goes out. */
  pendingStart?: { cancelled: boolean };
  /** Dedupe key of the last "stopped" report (sessionId || itemId). */
  reportedStopKey: string | null;
  /** Set once releaseLiveStream has given this session's reference back. */
  liveStreamReleased: boolean;
  /**
   * True from session creation until the new stream's onLoad arrives. The
   * engine is swapped in place, so events from the OUTGOING stream can still
   * arrive after sessionRef points at the new session — the handlers that
   * write playback state drop events while this is set (the fix for the
   * class of races direct-player guards with currentItemIdRef). onDismiss
   * still tears the session down, but the position it carries belongs to
   * the outgoing stream, so a committed session's teardown reports the
   * tracked position instead and an uncommitted one reports nothing
   * (resolveTeardownReport).
   */
  awaitingLoad: boolean;
  /**
   * The player's cache holds the stream to its end, or the stream ended: it
   * downloads nothing more, and a swap over it leaves Auto the link.
   */
  cachedToEnd: boolean;
  /**
   * Set on the edge where the present/load promise resolved with sessionRef
   * still pointing here: the start report goes out on that edge, and only a
   * committed session sends the final progress and stop reports at teardown.
   * A session torn down before it committed never took the player, so a stop
   * for it would describe a playback the server never saw start and
   * overwrite the item's resume position with wherever the outgoing stream
   * was. Not derived from awaitingLoad: on Android present() and load()
   * resolve before onLoad, so every swap passes through a committed but
   * still loading moment. On iOS onLoad comes first.
   */
  committed: boolean;
  pendingPresentation?: Promise<void>;
  lastProgressReportAt: number;
  /** Results of the last remote-subtitle search — download taps key into it. */
  subtitleSearchResults: SubtitleSearchResult[] | null;
  /** Monotonic per-search token: only the newest in-flight search may push. */
  subtitleSearchToken: number;
  /**
   * Client-side downloaded sidecar subtitle (OpenSubtitles fallback). It only
   * exists on the live mpv handle, never in the Jellyfin media source; while
   * active, the server-facing subtitle index reports -1.
   */
  localSubtitle: { path: string; label: string; active: boolean } | null;
  /** Consecutive sidecar-lookup misses on onTracksReady (see self-heal). */
  localSubtitleMisses: number;
  /**
   * Last mute state the native player reported: the device output volume
   * hitting zero, or the player's own mute where the volume is invisible
   * (Apple TV over HDMI, Android boxes on a receiver).
   */
  isMuted: boolean;
  /**
   * Automatic-subtitles-on-mute policy state. The rules live in
   * `utils/autoSubtitleOnMute`, shared verbatim with the JS player controls so
   * both players pick the same track and undo the same way.
   */
  autoSubtitle: AutoSubtitleState;
  /** Mute value the policy last acted on; mirror of the JS hook's wasMutedRef. */
  autoSubtitleWasMuted: boolean;
  /**
   * Sidecar fetches in flight for this session, by Jellyfin stream index:
   * the background delivery of the config's undelivered externals, plus any
   * re-pick retries. While an index is here its selection stays instead of
   * snapping off, and a second delivery request for it dedupes away.
   */
  subtitleDeliveryInFlight: number[];
  /**
   * Tail of this session's sidecar fetch queue. Jellyfin's first-time
   * extraction races with itself under concurrent requests and can serve a
   * corrupted file, so the background loop and a re-pick share one download
   * at a time; a re-pick queues behind the one running.
   */
  subtitleDeliveryTail: Promise<void>;
  /**
   * True once onTracksReady has fired for this session. A sidecar fetch that
   * finishes before then leaves attaching to onTracksReady, because the native
   * engine drops addSubtitleFile calls that arrive before its load finishes.
   */
  subtitleTracksReady: boolean;
  /**
   * mpv listed the audio tracks of this stream, or failed to: waiting longer
   * would not tell the language of the one selected.
   */
  audioTracksSettled: boolean;
  /**
   * The selected audio track was carried over a swap whose request did not
   * name it: mpv starts on another one until it is put on this one.
   */
  carriesAudio: boolean;
}

/** Whether the film is paused, or will be once its stream has loaded. */
const isPaused = (session: NativeSession) =>
  session.askedPaused ??
  (session.awaitingLoad ? session.opensPaused : !session.isPlaying);

interface NativePlayerContextValue {
  /**
   * Fetch the item, negotiate the stream and present the native player.
   * Resolves false when it declined (unsupported platform, config-build
   * failure, a native throw with the player still up) so the caller can fall
   * back to the JS route. Resolves true when the request was taken,
   * including when the player was closed while it was in flight: there is
   * nothing to fall back to for an item the user just closed. A request
   * overtaken by a newer one (or a Stop) resolves true as well, before or
   * after it took the player: the newer one owns playback, and a fallback to
   * the JS route would play under it.
   */
  presentFromRequest: (
    req: PlayRequest,
    /**
     * `item`: the server's whole answer for the item, which the player then does not fetch again.
     * `staysInWindow`: nobody here asked for this item, so a player whose screen closed for picture in picture
     * plays it in its window, as it does the next episode.
     * `signal`: aborted once the viewer left the page that asked, which drops a play no player took yet.
     */
    options?: {
      isCurrent?: () => boolean;
      signal?: AbortSignal;
      item?: BaseItemDto;
      staysInWindow?: boolean;
      remotePlay?: boolean;
    },
  ) => Promise<boolean>;
  /**
   * Brings back a player whose screen closed for picture in picture, where it
   * is, if it plays this item. False with nothing to bring back.
   * `whenLoaded`: the viewer started the item in their SyncPlay group, which
   * may not have launched it yet: the player comes back once it plays it.
   */
  returnToPlayer: (
    itemId: string | undefined,
    options?: { whenLoaded?: boolean },
  ) => boolean;
  /** Closes a player whose screen closed for picture in picture, and only that one. */
  closePictureInPicture: () => Promise<void>;
  isActive: boolean;
}

const NativePlayerContext = createContext<NativePlayerContextValue>({
  presentFromRequest: async () => false,
  returnToPlayer: () => false,
  closePictureInPicture: async () => {},
  isActive: false,
});

export const useNativePlayer = (): NativePlayerContextValue =>
  useContext(NativePlayerContext);

/** SubtitleSelectablePlayer facade over the module-level track functions. */
const nativePlayerSubtitleFacade: SubtitleSelectablePlayer = {
  getSubtitleTracks: nativePlayerGetSubtitleTracks,
  setSubtitleTrack: nativePlayerSetSubtitleTrack,
  disableSubtitles: nativePlayerDisableSubtitles,
};

/**
 * True for the subtitle a transcoded download burned in: it is the picture
 * itself, its row is the menu's only one, and picking it changes nothing.
 */
const isBurnedInRow = (session: NativeSession, jellyfinIndex: number) =>
  session.offline &&
  burnedInDownloadSubtitle(session.downloadedItem)?.Index === jellyfinIndex;

/**
 * Persist a deliberate in-player track pick as the series preference (stored
 * by language — indexes differ between episode files). Client-side sidecar
 * selections carry no server-side identity and are skipped, and so is the
 * burned-in row, as in the JS player's menu.
 */
const rememberSeriesSelection = (
  session: NativeSession,
  kind: "audio" | "subtitle",
  jellyfinIndex: number,
  settings: RememberTrackSettings | null | undefined,
) => {
  // A sidecar has no server-side stream to read a language off, so there is
  // nothing to remember for the next episode.
  if (isLocalSubtitleIndex(jellyfinIndex)) return;
  if (kind === "subtitle" && isBurnedInRow(session, jellyfinIndex)) return;
  const stream = trackSource(session).MediaStreams?.find(
    (s) =>
      s.Index === jellyfinIndex &&
      s.Type === (kind === "audio" ? "Audio" : "Subtitle"),
  );
  rememberSeriesTrackFromRow({
    item: session.item,
    kind,
    row:
      kind === "subtitle" && jellyfinIndex === -1
        ? { kind: "off" }
        : {
            kind: "server",
            language: stream?.Language ?? undefined,
            forced: stream?.IsForced === true,
          },
    settings,
  });
};

/**
 * Auto adapting a stream it asked for, the one carried over a swap of the
 * same item or a new one, told the stream starts. None for a quality the
 * user picked, offline, in a SyncPlay group, whose members a swap would
 * hold, or with the setting off.
 */
const adaptiveAutoFor = (
  seed: NativePlayerSessionSeed,
  settings: Settings,
  carried: AdaptiveAuto | undefined,
  syncPlay: boolean,
): AdaptiveAuto | undefined => {
  if (
    seed.offline ||
    syncPlay ||
    seed.bitrateValue !== AUTO_BITRATE_VALUE ||
    settings.autoBitrateAdapt === false
  ) {
    return undefined;
  }
  const adaptive =
    carried ??
    new AdaptiveAuto({
      ceiling: seed.maxStreamingBitrate,
      ratio: autoBitrateOptions(settings).ratio,
    });
  adaptive.startStream({
    now: Date.now(),
    playMethod: seed.playMethod,
    cap: seed.maxStreamingBitrate,
    streamBitrate: streamBitrateOf(seed.playMethod, seed.stream.mediaSource),
    mediaBitrate: seed.stream.mediaSource.Bitrate ?? undefined,
    cacheTarget: settings.mpvCacheSeconds ?? ADAPTIVE_CACHE_TARGET_SECONDS,
  });
  return adaptive;
};

export const NativePlayerProvider: React.FC<{
  children: React.ReactNode;
}> = ({ children }) => {
  // Apple TV mounts the coordinator too — whether a play actually goes
  // native is decided per-request by isNativeChromeActive (the TV opt-in
  // toggle); the inner WS "Play" handler already respects it.
  const enabled =
    (isNativePlayerSupported ||
      isNativePlayerSupportedTV ||
      isNativePlayerSupportedAndroidTV) &&
    isNativePlayerModuleAvailable();

  if (!enabled) {
    // The server-initiated "Play" command still needs a handler on platforms
    // without the native player (Android, stale iOS binaries) — the app
    // advertises the "Play" command everywhere.
    return <PlayCommandRouteFallback>{children}</PlayCommandRouteFallback>;
  }

  return <NativePlayerProviderInner>{children}</NativePlayerProviderInner>;
};

/** Routes WS "Play" commands to the JS player route (pre-native behavior). */
const PlayCommandRouteFallback: React.FC<{
  children: React.ReactNode;
}> = ({ children }) => {
  const { subscribe } = useWebSocketContext();

  useEffect(
    () =>
      subscribe("Play", async (data: unknown, message) => {
        if (message.receivedInBackground || !canPlayRemotely()) return;
        const video = await receiveRemotePlay(data, { subscribe });
        if (!video) return;
        // Someone chose this play, from another client: a new session.
        resetStillWatchingSession();
        openPlayerPage(video.req);
        video.opened();
      }),
    [subscribe],
  );

  return <>{children}</>;
};

const NativePlayerProviderInner: React.FC<{
  children: React.ReactNode;
}> = ({ children }) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const { t, i18n } = useTranslation();
  const store = useStore();
  const { settings, updateSettings, pluginSettings } = useSettings();
  const { isConnected } = useNetworkStatus();
  const { lockOrientation, unlockOrientation } = useOrientation();
  const downloadUtils = useDownload();
  // A new object on every progress of a download: a ref keeps the episode
  // change, and the listeners that use it, as they are.
  const downloadUtilsRef = useRef(downloadUtils);
  downloadUtilsRef.current = downloadUtils;
  const revalidateProgressCache = useInvalidatePlaybackProgressCache();
  const { subscribe, retainInBackground } = useWebSocketContext();
  const syncPlay = useSyncPlay();
  const syncRef = useRef(syncPlay);
  syncRef.current = syncPlay;
  // TV only: a playing video holds the sign-out after inactivity, as the JS
  // player does. The controls change with the timeout setting, so they ride a
  // ref; the hold ref keeps each pause and resume to one call.
  const inactivity = useInactivity();
  const inactivityRef = useRef(inactivity);
  inactivityRef.current = inactivity;
  const holdsInactivityRef = useRef(false);
  const holdInactivity = useCallback((hold: boolean) => {
    if (holdsInactivityRef.current === hold) return;
    holdsInactivityRef.current = hold;
    if (hold) inactivityRef.current.pauseInactivityTimer();
    else inactivityRef.current.resumeInactivityTimer();
  }, []);
  const [syncBufferingReporter] = useState(
    () =>
      new NativeSyncPlayBufferingReporter((buffering) => {
        if (syncRef.current.enabled) syncRef.current.notifyBuffering(buffering);
      }),
  );
  useEffect(() => () => syncBufferingReporter.reset(), [syncBufferingReporter]);
  const [syncDisplay, setSyncDisplay] = useState<SyncPlayQueueDisplay>({});
  const nativeSyncState = useMemo(
    () => buildNativeSyncPlayState(syncPlay, syncDisplay, t),
    [syncPlay, syncDisplay, t],
  );
  const nativeSyncStateRef = useRef(nativeSyncState);
  nativeSyncStateRef.current = nativeSyncState;
  const syncIds = syncPlayLookupKey(syncPlay.playlist);
  useEffect(() => {
    let current = true;
    if (!syncIds) {
      setSyncDisplay({});
      return;
    }
    void syncPlay
      .resolveVideos(syncIds.split(","))
      .then((items) => {
        if (current)
          setSyncDisplay(
            Object.fromEntries(
              items.map((item) => [
                item.Id,
                {
                  title: item.Name || "",
                  subtitle: syncPlayQueueSubtitle(item),
                  imageUrl:
                    syncPlayQueuePosterUrl(apiRef.current, item) || undefined,
                },
              ]),
            ),
          );
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [syncIds, syncPlay.resolveVideos]);

  const sessionRef = useRef<NativeSession | null>(null);
  const leaveVideoSessionRef = useRef<(() => void) | null>(null);
  const reportQueue = useRef(new NativePlaybackReportQueue()).current;
  // A measure can end after the provider is gone, its session still in the ref.
  const aliveRef = useRef(true);
  // Android can background before present resolves. Hold the socket from
  // the moment the session takes the player through commit and online swaps.
  const releaseRemoteControlRef = useRef<(() => void) | null>(null);
  const setSession = useCallback(
    (session: NativeSession | null) => {
      if (!aliveRef.current) return;
      if (session?.offline !== sessionRef.current?.offline) {
        releaseRemoteControlRef.current?.();
        releaseRemoteControlRef.current = session
          ? session.offline
            ? blockRemotePlayForDownload()
            : retainInBackground()
          : null;
      }
      sessionRef.current = session;
      if (session) {
        leaveVideoSessionRef.current ??= enterVideoSession();
      } else {
        leaveVideoSessionRef.current?.();
        leaveVideoSessionRef.current = null;
      }
    },
    [retainInBackground],
  );
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      preparationRef.current?.abort();
      const session = sessionRef.current;
      if (session) {
        reportQueue.closeSession(session);
        if (session.pendingStart) session.pendingStart.cancelled = true;
      }
      leaveVideoSessionRef.current?.();
      leaveVideoSessionRef.current = null;
      releaseRemoteControlRef.current?.();
      releaseRemoteControlRef.current = null;
    };
  }, [reportQueue]);
  // Monotonic id per beginSession call: the config build awaits a PlaybackInfo
  // round trip, so overlapping play requests (double-fired next-episode, WS
  // Play mid-swap, fast taps) can interleave — only the newest may commit.
  const playRequestTokenRef = useRef(0);
  const preparationRef = useRef<AbortController | null>(null);
  /** The play still negotiating, if any, gives way: nobody waits for its stream. */
  const supersedePlayRequest = useCallback(() => {
    preparationRef.current?.abort();
    preparationRef.current = new AbortController();
    return ++playRequestTokenRef.current;
  }, []);
  const [activeSession, setActiveSession] = useState<Pick<
    NativeSession,
    "item" | "offline"
  > | null>(null);
  const activeItem = activeSession?.item ?? null;
  const isActive = activeSession !== null;
  const nativePipRef = useRef(false);
  // iOS: the player's screen is closed while its video plays in the picture in
  // picture window, over the page it covered (onPlayerScreenChange).
  const screenAwayRef = useRef(false);
  // The item returnToPlayer still waits for, to bring that screen back, and
  // the last play request when it was asked for.
  const returnForItemRef = useRef<{ itemId: string; token: number } | null>(
    null,
  );
  useEffect(() => {
    if (!syncPlay.enabled) returnForItemRef.current = null;
  }, [syncPlay.enabled]);
  // The last seek a remote client asked for, which the position follows later.
  const askedSeekRef = useRef<AskedSeek | null>(null);
  // The orientation the player holds: the setting's, or its rotate button's.
  const playerOrientationRef =
    useRef<Settings["defaultVideoOrientation"]>(undefined);
  // How the last session's player closed, for a request that was meant to
  // swap into it (beginSession).
  const lastDismissalRef = useRef<{
    session: NativeSession;
    reason: NativePlayerDismissReason;
  } | null>(null);

  useEffect(() => {
    if (
      activeSession?.offline === false &&
      sessionRef.current?.offline === false &&
      isNativePlayerSyncPlayAvailable()
    )
      void updateNativePlayerSyncPlay(nativeSyncState).catch(() => {});
  }, [activeSession?.offline, nativeSyncState]);

  // Dropped from the group (socket lost, playback failed) the player is left
  // paused with no SyncPlay state to carry the reason, so it is said here.
  // Only an error that arrives while the player is up: one left behind by
  // the sheet says nothing about a video played later.
  const noticedSyncErrorRef = useRef<string | null>(null);
  useEffect(() => {
    const error = syncPlay.error;
    if (
      isActive &&
      canPlayRemotely() &&
      !syncPlay.enabled &&
      error &&
      error !== noticedSyncErrorRef.current
    )
      void nativePlayerShowNotice(error);
    noticedSyncErrorRef.current = error;
  }, [isActive, syncPlay.enabled, syncPlay.error]);

  useEffect(() => {
    if (!isNativePlayerSyncPlayAvailable()) return;
    let commandId = 0;
    return syncPlay.registerPlayer({
      // MPV releases its file at EOF; queue restarts need a fresh stream and
      // session identity even when another entry refers to the same media.
      reloadOnQueueRestart: true,
      getState: () => {
        const session = sessionRef.current;
        return {
          itemId: session?.item.Id || null,
          positionTicks: session
            ? Math.round(session.positionMs * JELLYFIN_TICKS_PER_MS)
            : 0,
          isPlaying: session?.isPlaying ?? false,
          isReady: !!session && !session.awaitingLoad && session.isReady,
          isBuffering: session?.isBuffering ?? false,
          // The native player leaves a Seek on a channel unapplied.
          canSeek: !isLiveTvItem(session?.item),
        };
      },
      pause: async () => {
        if (sessionRef.current?.offline) return;
        await nativePlayerPause();
      },
      resume: async () => {
        if (sessionRef.current?.offline) return;
        await nativePlayerPlay();
      },
      seek: async (ticks) => {
        const session = sessionRef.current;
        if (session?.offline || isLiveTvItem(session?.item)) return;
        if (session) session.positionMs = ticks / JELLYFIN_TICKS_PER_MS;
        await nativePlayerSeekTo(ticks / JELLYFIN_TICKS_PER_SECOND);
      },
      stop: async () => {
        if (sessionRef.current?.offline) return;
        supersedePlayRequest();
        await dismissNativePlayer();
      },
      cancelScheduledCommands: () => {
        void cancelNativePlayerSyncPlayCommands().catch(() => {});
      },
      scheduleCommand: async (command, executeAtMs) => {
        if (sessionRef.current?.offline) return;
        if (command.Command === "Stop") supersedePlayRequest();
        if (command.Command === "Stop" && !sessionRef.current) return;
        const applied = await applyNativePlayerSyncPlayCommand({
          commandId: String(++commandId),
          groupId: command.GroupId,
          playlistItemId:
            command.PlaylistItemId ||
            syncRef.current.currentPlaylistItemId ||
            "",
          command: command.Command,
          executeAtMs,
          positionSec: (command.PositionTicks || 0) / JELLYFIN_TICKS_PER_SECOND,
        });
        if (!applied) throw new Error("Native SyncPlay command canceled");
      },
    });
  }, [syncPlay.registerPlayer]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (
        state !== "background" ||
        !syncRef.current.enabled ||
        // Nobody waits for a member who is not watching, so there is nothing
        // to step out of. A socket lost in the background is rejoined.
        !syncRef.current.watching ||
        nativePipRef.current ||
        // Native lifecycle callbacks can distinguish PiP from a real stop.
        // AppState reaches background before Android's PiP event reaches JS.
        (sessionRef.current && isNativePlayerSyncPlayAvailable())
      )
        return;
      void syncRef.current.suspendGroup().catch(() => {});
      void nativePlayerPause().catch(() => {});
    });
    return () => subscription.remove();
  }, []);

  const playbackManager = usePlaybackManager({
    item: activeItem,
    isOffline: sessionRef.current?.offline ?? false,
  });

  // usePlaybackManager returns a fresh object per render; handlers below live
  // in refs, so mirror the pieces they need (same pattern as direct-player).
  const saveLocalProgressRef = useRef(
    playbackManager.saveLocalPlaybackProgress,
  );
  const reportRemoteProgressRef = useRef(
    playbackManager.reportRemotePlaybackProgress,
  );
  const nextItemRef = useRef<BaseItemDto | null>(playbackManager.nextItem);
  const previousItemRef = useRef<BaseItemDto | null>(
    playbackManager.previousItem,
  );
  useEffect(() => {
    saveLocalProgressRef.current = playbackManager.saveLocalPlaybackProgress;
    reportRemoteProgressRef.current =
      playbackManager.reportRemotePlaybackProgress;
    nextItemRef.current = playbackManager.nextItem;
    previousItemRef.current = playbackManager.previousItem;
  });

  // Decides where a matched alternate version starts, see
  // getAdjacentStartTicks. Whatever is cached will do: a server does not go
  // back a major version.
  const serverVersion = useServerVersion({
    staleTime: Number.POSITIVE_INFINITY,
  });
  const serverVersionRef = useRef(serverVersion);
  const apiRef = useRef(api);
  const settingsRef = useRef(settings);
  const pluginSettingsRef = useRef(pluginSettings);
  const userRef = useRef(user);
  const isConnectedRef = useRef(isConnected);
  useEffect(() => {
    serverVersionRef.current = serverVersion;
    apiRef.current = api;
    settingsRef.current = settings;
    pluginSettingsRef.current = pluginSettings;
    userRef.current = user;
    isConnectedRef.current = isConnected;
  });

  // Remote subtitle search/download for the native search sheet (Jellyfin
  // server plugin first, client-side OpenSubtitles fallback when an API key
  // is configured — same backend logic as the TV subtitle modal).
  const remoteSubtitles = useRemoteSubtitles({
    itemId: activeItem?.Id ?? "",
    item: activeItem ?? ({} as BaseItemDto),
  });
  const remoteSubtitlesRef = useRef(remoteSubtitles);
  useEffect(() => {
    remoteSubtitlesRef.current = remoteSubtitles;
  });

  // MARK: - Session reporting

  const buildProgressInfo = useCallback(
    (session: NativeSession): PlaybackProgressInfo => ({
      ItemId: session.item.Id!,
      // Live selections so server-side session/resume state reflects
      // mid-playback track changes; 0 is valid, -1 means "off".
      AudioStreamIndex: serverAudioIndex(session.currentAudioIndex),
      SubtitleStreamIndex: listedSubtitleIndex(
        session.stream.mediaSource.MediaStreams,
        session.currentSubtitleIndex,
      ),
      MediaSourceId: session.mediaSourceId,
      PositionTicks: msToTicks(session.positionMs),
      IsPaused: !session.isPlaying,
      PlayMethod: session.playMethod,
      PlaySessionId: session.stream.sessionId,
      IsMuted: session.isMuted,
      // A channel has nowhere to seek to: other devices offer no bar for it.
      CanSeek: !isLiveTvItem(session.item),
      RepeatMode: syncRef.current.enabled
        ? syncRef.current.repeatMode
        : RepeatMode.RepeatNone,
      PlaybackOrder:
        syncRef.current.enabled && syncRef.current.shuffleMode === "Shuffle"
          ? PlaybackOrder.Shuffle
          : PlaybackOrder.Default,
    }),
    [],
  );

  const reportPlaybackStart = useCallback(
    (session: NativeSession, startsPaused: boolean) => {
      const currentApi = apiRef.current;
      // Gate on connectivity, not on the offline flag: a downloaded item
      // played with the server reachable still reports (direct-player.tsx).
      if (!currentApi || !isConnectedRef.current) return;
      const playbackStartInfo = {
        ...buildProgressInfo(session),
        // The stream just resolved; describe the session that is starting
        // (as it was asked to play) instead of "paused at 0:00". On iOS it can
        // play before this report, and be paused by then: nothing would
        // correct the server afterwards.
        IsPaused:
          syncRef.current.enabled ||
          (session.hasPlaybackStarted ? !session.isPlaying : startsPaused),
        PositionTicks: session.startTicks,
      };
      const playstate = getSessionApi(currentApi);
      const pending = { cancelled: false };
      session.pendingStart = pending;
      reportQueue
        .enqueue(session, "start", playbackStartInfo, async (info, signal) => {
          if (pending.cancelled) return;
          session.pendingStart = undefined;
          await playstate.reportPlaybackStart(
            { playbackStartInfo: info },
            { signal },
          );
        })
        .catch((error) => {
          writeToLog(
            "ERROR",
            "NativePlayer reportPlaybackStart failed",
            error instanceof Error ? error.message : String(error),
          );
        });
    },
    [buildProgressInfo, reportQueue],
  );

  const reportNativeProgress = useCallback(
    (session: NativeSession, info: PlaybackProgressInfo, final = false) => {
      // The downloads database is written here, not in the queue: the resume
      // position of a downloaded item must not wait for a server that has
      // stopped answering.
      saveLocalProgressRef.current(info);
      // Let Stop carry the closing position unless it fails. Progress can
      // mark a film as playing even when its Start was cancelled.
      if (final && session.pendingStart) return Promise.resolve();
      return reportQueue.enqueue(
        session,
        final ? "final-progress" : "progress",
        info,
        reportRemoteProgressRef.current,
      );
    },
    [reportQueue],
  );

  const releaseLiveStream = useCallback(
    (
      session: Pick<NativeSession, "api" | "stream" | "offline"> & {
        liveStreamReleased?: boolean;
        committed?: boolean;
      },
    ) => {
      const liveStreamId = session.stream.mediaSource?.LiveStreamId;
      const currentApi = apiRef.current;
      // Never played, so no stop report ends the conversion started for it
      // ahead of the player.
      if (session.api && session.stream.serverUrl && !session.committed) {
        stopConversion(session.api, session.stream.sessionId);
      }
      if (!liveStreamId || !currentApi || session.offline) return;
      // Once per negotiation: a swap, its failure path and the teardown can
      // all reach here for the same session, and the server counts one
      // reference per negotiation on a stream it shares between sessions.
      // A close that got no answer is retried inside closeLiveStream; one the
      // server answered is never sent again, even when it failed.
      if (session.liveStreamReleased) return;
      session.liveStreamReleased = true;
      closeLiveStream(currentApi, liveStreamId).catch(() => {});
    },
    [],
  );

  const reportPlaybackStopped = useCallback(
    async (session: NativeSession, finalProgress?: PlaybackProgressInfo) => {
      reportQueue.closeSession(session);
      // Cancel before checking connectivity. A queued Start can outlive an offline close.
      if (session.pendingStart) session.pendingStart.cancelled = true;
      const currentApi = apiRef.current;
      if (!session.item.Id || !currentApi || !isConnectedRef.current) return;
      // No start report went out for a session that never committed; a stop
      // would still overwrite the item's resume position on the server.
      if (!session.committed) return;
      // Dedupe per session: dismissal and stream replacement can both try to
      // close the same session (sessionId, or item id for downloads).
      const stopKey = session.stream.sessionId || session.item.Id;
      if (session.reportedStopKey === stopKey) return;
      session.reportedStopKey = stopKey;
      const playbackStopInfo = {
        ItemId: session.item.Id,
        MediaSourceId: session.mediaSourceId,
        PositionTicks:
          finalProgress?.PositionTicks ?? msToTicks(session.positionMs),
        PlaySessionId: session.stream.sessionId || undefined,
        // No LiveStreamId: releaseLiveStream gives the session's reference
        // back after every stop report. Named here, the stream is released
        // a second time, and a channel's stream is shared, so that cuts it
        // from under another device on the channel, or a swap's new stream.
      };
      const playstate = getSessionApi(currentApi);
      try {
        const stopped = reportQueue.enqueue(
          session,
          "stop",
          playbackStopInfo,
          (info, signal) =>
            playstate.reportPlaybackStopped(
              { playbackStopInfo: info },
              { signal },
            ),
        );
        if (session.pendingStart && finalProgress) {
          // Reserve the fallback before yielding so a newer Start cannot
          // overtake it, even if Stop times out.
          const reportProgress = reportRemoteProgressRef.current;
          await reportQueue.enqueue(
            session,
            "final-progress",
            finalProgress,
            (info, signal) => stopped.catch(() => reportProgress(info, signal)),
          );
        }
        await stopped;
      } catch (error) {
        // Un-mark so a later teardown path can retry.
        if (session.reportedStopKey === stopKey) {
          session.reportedStopKey = null;
        }
        writeToLog(
          "ERROR",
          "NativePlayer reportPlaybackStopped failed",
          error instanceof Error ? error.message : String(error),
        );
      }
    },
    [reportQueue],
  );

  // MARK: - Aux data pushes (segments / next episode / episode list)

  const pushSegments = useCallback(async (session: NativeSession) => {
    try {
      const currentApi = apiRef.current;
      let segments: SegmentBuckets;
      if (session.offline && session.downloadedItem) {
        segments = getSegmentsForItem(session.downloadedItem);
      } else if (currentApi && session.item.Id) {
        segments = await fetchAndParseSegments(session.item.Id, currentApi);
      } else {
        return;
      }
      if (sessionRef.current !== session) return;

      // The skip modes are resolved here rather than natively, so the native
      // player never reads settings and stays in step with the JS players.
      const mapped = toNativeSegments(segments, settingsRef.current);
      await updateNativePlayerSegments(mapped);
    } catch {
      // Segments are progressive enhancement — never fail playback for them.
    }
  }, []);

  // Sessions whose countdown already advanced; see onNextEpisodeRequested.
  const [countdownAdvanced] = useState(() => new WeakSet<NativeSession>());
  const countdownAdvancedRef = useRef(countdownAdvanced);
  // Items whose subtitles a background warm already started; one negotiation
  // per item, not one per payload push.
  const warmedSubtitleItemIdsRef = useRef(new Set<string>());

  const buildNextEpisodePayload = useCallback(
    (session: NativeSession, next: BaseItemDto): NativePlayerNextEpisode => {
      const currentSettings = settingsRef.current;
      const autoplayWanted = currentSettings?.autoPlayNextEpisode ?? false;
      // The swap attaches sidecars already in the cache at config time and
      // fetches the rest after the player is up; warming now means the next
      // episode's subtitle shows from its first frame instead of a few seconds
      // in. Best effort and once per item.
      const api = apiRef.current;
      // Only the ExoPlayer engine uses this cache (mpv fetches its own sidecars).
      if (
        api &&
        !session.offline &&
        !syncRef.current.enabled &&
        getActivePlayerType(currentSettings) === "exoplayer" &&
        next.Id &&
        !warmedSubtitleItemIdsRef.current.has(next.Id)
      ) {
        const nextId = next.Id;
        warmedSubtitleItemIdsRef.current.add(nextId);
        // Resolved as playAdjacentItem resolves the swap (version matched to
        // the playing one, tracks carried, the session's bitrate cap), so the
        // warm negotiates the very source and sidecars the swap will ask for.
        const nextSettings = getDefaultPlaySettings(next, currentSettings, {
          indexes: {
            subtitleIndex: session.currentSubtitleIndex,
            audioIndex: session.currentAudioIndex,
          },
          source: sourceListingSubtitle(
            session.item,
            session.stream.mediaSource,
            session.currentSubtitleIndex,
          ),
          offline: session.offline,
        });
        void warmUpcomingSubtitles({
          api,
          item: next,
          userId: userRef.current?.Id,
          mediaSourceId: nextSettings.mediaSource?.Id,
          audioStreamIndex: nextSettings.audioIndex,
          subtitleStreamIndex: nextSettings.subtitleIndex,
          maxStreamingBitrate: session.maxStreamingBitrate,
          forceOriginal: forcesOriginalFile(
            session.bitrateValue,
            currentSettings,
            next,
          ),
          deviceProfile: generateDeviceProfile({
            player: getActivePlayerType(currentSettings),
            audioMode: currentSettings?.audioTranscodeMode,
          }),
          player: getActivePlayerType(currentSettings),
        }).then((complete) => {
          // A sidecar is still off disk: the next payload push tries again.
          if (!complete) warmedSubtitleItemIdsRef.current.delete(nextId);
        });
      }
      // Decided once per episode, against its projected end at 1x. A pause
      // makes the prompt come an episode late; a faster speed can bring it
      // early.
      const stillWatchingRequired =
        autoplayWanted &&
        decideStillWatchingOnce(session.item.Id ?? "", () =>
          isStillWatchingDueAtEnd({
            preset: currentSettings?.stillWatchingPreset,
            // The playing version's runtime: another cut ends elsewhere.
            remainingMs:
              ticksToMs(
                getPlayingRunTimeTicks(
                  session.item,
                  session.stream.mediaSource,
                ),
              ) - session.positionMs,
            // The native chrome reports no touches to JS, so idle time is
            // unknown and only the episode count can trip the prompt.
            tracksInput: false,
          }),
        );
      const autoplayAllowed = autoplayWanted && !stillWatchingRequired;
      return {
        itemId: next.Id ?? "",
        title: next.Name ?? "",
        subtitle: [next.SeriesName, episodeCode(next)]
          .filter(Boolean)
          .join(" · "),
        imageUrl:
          getItemImageUrl(apiRef.current, next, "primary", {
            width: 300,
            pixels: true,
          }) ?? undefined,
        countdownSeconds: autoplayAllowed ? NEXT_EPISODE_COUNTDOWN_SECONDS : 0,
        // Autoplay would have run but the session is long enough to ask:
        // EOF shows the "Still watching?" card instead.
        stillWatchingRequired,
      };
    },
    [],
  );

  const pushEpisodeList = useCallback(
    async (session: NativeSession) => {
      const item = session.item;
      if (item.Type !== "Episode" || !item.SeriesId) {
        await updateNativePlayerEpisodeList([]);
        return;
      }
      try {
        let episodes: BaseItemDto[] = [];
        if (session.offline) {
          episodes = (downloadUtils.getDownloadedItems() ?? [])
            .filter((d) => d.item.SeriesId === item.SeriesId)
            .map((d) => d.item as BaseItemDto)
            .sort(
              (a, b) =>
                (a.ParentIndexNumber ?? 0) - (b.ParentIndexNumber ?? 0) ||
                (a.IndexNumber ?? 0) - (b.IndexNumber ?? 0),
            );
        } else if (apiRef.current) {
          const res = await getShowApi(apiRef.current).getEpisodes({
            seriesId: item.SeriesId,
            seasonId: item.SeasonId ?? undefined,
            userId: userRef.current?.Id,
          });
          episodes = res.data.Items ?? [];
        }
        if (sessionRef.current !== session) return;
        const mapped: NativePlayerEpisodeListItem[] = episodes
          .filter((ep) => ep.LocationType !== "Virtual")
          .map((ep) => ({
            itemId: ep.Id ?? "",
            title: ep.Name ?? "",
            indexNumber: ep.IndexNumber ?? undefined,
            imageUrl:
              getItemImageUrl(apiRef.current, ep, "primary", {
                width: 300,
                pixels: true,
              }) ?? undefined,
            progressPercent: ep.UserData?.PlayedPercentage ?? 0,
            isCurrent: ep.Id === item.Id,
          }));
        await updateNativePlayerEpisodeList(mapped);
      } catch {
        // Episode list is progressive enhancement.
      }
    },
    [downloadUtils],
  );

  // Push the next-episode preview whenever the adjacent-items query resolves.
  useEffect(() => {
    const session = sessionRef.current;
    if (!isActive || !session) return;
    if (syncRef.current.enabled) {
      void updateNativePlayerNextEpisode(null);
      return;
    }
    const next = playbackManager.nextItem;
    if (next?.Id) {
      void updateNativePlayerNextEpisode(
        buildNextEpisodePayload(session, next),
      );
    } else {
      void updateNativePlayerNextEpisode(null);
    }
  }, [
    playbackManager.nextItem,
    isActive,
    buildNextEpisodePayload,
    syncPlay.enabled,
  ]);

  // MARK: - Track selection

  /** Which styles of its own a subtitle keeps depends on the one that is shown. */
  const applySubtitleOverride = useCallback(
    async (
      session: NativeSession,
      subtitle?: Parameters<typeof subtitleAssOverride>[1],
    ) => {
      // A stream loaded while the track was being set brought its own.
      if (sessionRef.current !== session || !settingsRef.current) return;
      await nativePlayerSetSubtitleAssOverride(
        subtitleAssOverride(settingsRef.current, subtitle),
      ).catch(() => {});
    },
    [],
  );

  const applySubtitleSelection = useCallback(
    async (session: NativeSession, jellyfinIndex: number) => {
      const subtitleStreams = session.stream.mediaSource.MediaStreams?.filter(
        (s) => s.Type === "Subtitle",
      );
      const result = await applyMpvSubtitleSelection(
        nativePlayerSubtitleFacade,
        {
          subtitleStreams,
          jellyfinSubtitleIndex: jellyfinIndex,
          getExpectedExternalUrl: (s) =>
            getExternalSubtitleUrl(s, {
              offline: session.offline,
              basePath: apiRef.current?.basePath,
            }),
          isTranscoding: Boolean(session.stream.mediaSource.TranscodingUrl),
        },
      );
      if (result.kind === "select") {
        await applySubtitleOverride(
          session,
          subtitleStreams?.find((s) => s.Index === jellyfinIndex),
        );
      }
      return result;
    },
    [applySubtitleOverride],
  );

  const pushTrackMenus = useCallback(
    (session: NativeSession) => {
      void updateNativePlayerTrackMenus(
        buildTrackMenus({
          mediaSource: trackSource(session),
          audioIndex: session.currentAudioIndex,
          // While the local sidecar is active no server stream (nor "Off")
          // may show a checkmark — a sidecar index matches no server row.
          subtitleIndex: session.localSubtitle?.active
            ? localSubtitleIndex(0)
            : session.currentSubtitleIndex,
          offline: session.offline,
          downloadedItem: session.downloadedItem,
          offLabel: buildNativePlayerStrings(t).off ?? "None",
          originalLabel: t("common.original_audio"),
          burnedInLabel: (subtitle) =>
            t("player.menu.subtitle_burned_in", { subtitle }),
          qualityLabel: (bitrate) => bitrateLabel(t, bitrate),
          bitrateValue: session.bitrateValue,
          trackTags: trackTagLabels(t),
          localSubtitle: session.localSubtitle
            ? {
                label: session.localSubtitle.label,
                selected: session.localSubtitle.active,
              }
            : undefined,
        }),
      );
    },
    [t],
  );

  // MARK: - Background sidecar delivery

  /**
   * Apply the outcome of one sidecar fetch. A landing after tracks are ready
   * is side-loaded and selected natively without reloading the stream
   * (`onTracksReady` does not fire again for it); an earlier landing is left
   * for `onTracksReady` because the engine drops adds before its load finishes.
   * A miss turns the selection off so the row stays unchecked in the menu for a
   * later re-pick. A selection the user already moved away from leaves the
   * cached file in place and changes nothing.
   */
  const settleSubtitleDelivery = useCallback(
    async (
      session: NativeSession,
      jellyfinIndex: number,
      fileUrl: string | null,
    ) => {
      if (sessionRef.current !== session) return;
      if (
        session.localSubtitle?.active ||
        session.currentSubtitleIndex !== jellyfinIndex
      ) {
        return;
      }
      if (fileUrl) {
        // The engine drops addSubtitleFile before its load enumerates tracks;
        // DeliveryUrl already points at the cached file so onTracksReady attaches it.
        if (!session.subtitleTracksReady) return;
        await nativePlayerAddExternalSubtitle(fileUrl);
        return;
      }
      const target = session.stream.mediaSource.MediaStreams?.find(
        (s) => s.Index === jellyfinIndex,
      );
      if (target?.DeliveryMethod === "External" && !target.DeliveryUrl) {
        session.currentSubtitleIndex = SUBTITLES_OFF;
        await applySubtitleSelection(session, SUBTITLES_OFF);
        pushTrackMenus(session);
      }
    },
    [applySubtitleSelection, pushTrackMenus],
  );

  /**
   * Fetch one delivery-plan sidecar and settle it. Deduplicates against an
   * identical fetch (initial delivery vs re-pick) via the in-flight list, and
   * serializes behind any other fetch of this session so first-time server
   * extraction never races with itself. When `retry` is set (the session's own
   * subtitle), a first failure retries once while that index stays selected.
   */
  const deliverOneSubtitle = useCallback(
    async (
      session: NativeSession,
      jellyfinIndex: number,
      remoteUrl: string,
      options?: { retry?: boolean },
    ) => {
      if (session.subtitleDeliveryInFlight.includes(jellyfinIndex)) return;
      const sub = session.stream.mediaSource.MediaStreams?.find(
        (s) => s.Type === "Subtitle" && s.Index === jellyfinIndex,
      );
      const api = apiRef.current;
      if (!sub || !api) return;
      session.subtitleDeliveryInFlight.push(jellyfinIndex);
      const attempts = options?.retry ? 2 : 1;
      const run = session.subtitleDeliveryTail.then(async () => {
        let fileUrl: string | null = null;
        for (let attempt = 0; attempt < attempts; attempt++) {
          // A close or swap while this fetch waited its turn abandons it: the
          // session it was picked for is gone, so the download would buy
          // nothing.
          if (sessionRef.current !== session) return;
          if (
            attempt > 0 &&
            (session.localSubtitle?.active ||
              session.currentSubtitleIndex !== jellyfinIndex)
          ) {
            return;
          }
          fileUrl = await fetchExternalSubtitle({
            sub,
            item: session.item,
            api,
            mediaSourceId: session.stream.mediaSource.Id,
            url: remoteUrl,
            timeoutMs: SUBTITLE_BACKGROUND_PER_SUBTITLE_MS,
          });
          if (fileUrl) break;
        }
        if (sessionRef.current !== session) return;
        await settleSubtitleDelivery(session, jellyfinIndex, fileUrl);
      });
      // A failed fetch must not wedge the queue for the rest of the session.
      session.subtitleDeliveryTail = run.catch(() => undefined);
      try {
        await run;
      } finally {
        session.subtitleDeliveryInFlight =
          session.subtitleDeliveryInFlight.filter(
            (index) => index !== jellyfinIndex,
          );
      }
    },
    [settleSubtitleDelivery],
  );

  /**
   * Fetch only the session's current subtitle after the player is up, with one
   * retry for slow first-time server extraction. Other plan entries stay in
   * `subtitleDelivery.remoteUrls` until the user picks them, avoiding extra
   * server extractions while the video fills its first buffer.
   */
  const deliverPendingSubtitles = useCallback(
    async (session: NativeSession) => {
      if (sessionRef.current !== session) return;
      const index = session.currentSubtitleIndex;
      const remoteUrl = session.subtitleDelivery?.remoteUrls?.[index];
      if (!remoteUrl) return;
      await deliverOneSubtitle(session, index, remoteUrl, { retry: true });
    },
    [deliverOneSubtitle],
  );

  // MARK: - Present / load

  const beginSession = useCallback(
    async (
      req: PlayRequest,
      options: {
        item?: BaseItemDto;
        replace: boolean;
        replaceSubtitle?: boolean;
        /** The session a swap is for, when the caller holds it. */
        over?: NativeSession;
        isCurrent?: () => boolean;
        /** Aborted once the viewer left the page that asked. */
        signal?: AbortSignal;
        remotePlay?: boolean;
        /** The cap of a same-item, same-quality swap, see the builder. */
        maxStreamingBitrate?: { value: number | undefined };
        /** Auto adapting the stream this swap replaces. */
        adaptive?: AdaptiveAuto;
        /** Asked by Auto, not by the user: not worth holding a SyncPlay group. */
        byAuto?: boolean;
        /** The same film on another stream: one the viewer paused stays paused. */
        keepsPause?: boolean;
        /** The audio track was picked for this swap, not carried over. */
        audioOverride?: boolean;
        /** Chosen by the viewer: it opens the player, out of its window too. */
        opensPlayer?: boolean;
      },
    ): Promise<boolean> => {
      const currentSettings = settingsRef.current;
      if (!currentSettings) return false;
      const mayPlay = () =>
        aliveRef.current &&
        options.isCurrent?.() !== false &&
        (!options.remotePlay || canPlayRemotely());
      const isCurrent = () => !options.signal?.aborted && mayPlay();
      if (!isCurrent()) return true;
      // Another session took the player before this swap got here (an episode
      // picked while its item was still being fetched, the player closed and
      // something else played): it is not this swap's to replace, nor to win
      // the play request token from.
      if (
        options.over &&
        sessionRef.current &&
        sessionRef.current !== options.over
      ) {
        return true;
      }
      syncBufferingReporter.reset();
      const token = supersedePlayRequest();
      const preparation = preparationRef.current;
      options.signal?.addEventListener("abort", () => preparation?.abort());
      // The session a swap is meant for: the caller's, or the one on screen
      // when it was asked for.
      const requestedOver = options.over ?? sessionRef.current;

      // A sidecar row of the item page is a subtitle saved on this device
      // (an OpenSubtitles download on TV), not a server stream: the server is
      // asked for none, and onLoad attaches the file.
      const savedSubtitle = savedSubtitleFor(
        req.itemId,
        req.subtitleIndex,
        req.subtitlePath,
      );
      const serverReq = isLocalSubtitleIndex(req.subtitleIndex)
        ? { ...req, subtitleIndex: SUBTITLES_OFF }
        : req;

      const built = await buildNativePlayerConfig({
        api: apiRef.current,
        userId: userRef.current?.Id,
        settings: currentSettings,
        subtitleSizeLocked:
          pluginSettingsRef.current?.subtitleSize?.locked === true,
        req: serverReq,
        getDownloadedItemById: downloadUtils.getDownloadedItemById,
        strings: buildNativePlayerStrings(t),
        originalLabel: t("common.original_audio"),
        qualityLabel: (bitrate) => bitrateLabel(t, bitrate),
        burnedInLabel: (subtitle) =>
          t("player.menu.subtitle_burned_in", { subtitle }),
        trackTags: trackTagLabels(t),
        item: options.item,
        maxStreamingBitrate: options.maxStreamingBitrate,
        // The stream on screen goes on downloading while this one is asked,
        // unless its cache already holds it to the end.
        linkInUse:
          !!requestedOver &&
          !requestedOver.offline &&
          !requestedOver.cachedToEnd,
        signal: preparation?.signal,
        outputPickerStrings: buildOutputPickerStrings(t),
      }).catch((error) => {
        logAndCaptureError("NativePlayer config build failed", error, {
          offline: req.offline,
        });
        return null;
      });
      // A newer play took over while this one's stream failed: not a
      // decline, or its caller would open the JS player under that one.
      if (!built) {
        return token !== playRequestTokenRef.current || !isCurrent();
      }
      if (!isCurrent()) {
        // The build may have opened a live stream nothing will play. Not a
        // decline either: the caller moved on.
        releaseLiveStream(built.seed);
        return true;
      }
      if (options.byAuto && syncRef.current.enabled) {
        // The player joined a SyncPlay group while Auto's stream was being
        // negotiated: loading it would hold every member. Dropped here, with
        // the stream on screen and its server session untouched. Auto no
        // longer waits for it: out of the group, it looks at the stream again.
        releaseLiveStream(built.seed);
        options.adaptive?.swapFailed(Date.now());
        return true;
      }
      // Written per stream: a swap Auto asks for brings its own limit.
      built.config.stream.autoQuality = autoQualityLabel(t, i18n.language, {
        ...built.seed,
        mediaSource: built.seed.stream.mediaSource,
      });
      if (syncRef.current.enabled && !req.offline) {
        built.config.syncPlay = nativeSyncStateRef.current || undefined;
        built.config.stream.autoplay = false;
        built.config.stream.startPositionSec =
          built.seed.startTicks / JELLYFIN_TICKS_PER_SECOND;
        built.config.nextEpisode = undefined;
        built.config.ui = {
          ...built.config.ui,
          initialPlaybackSpeed: 1,
          holdToSpeedEnabled: false,
        };
      }

      const session: NativeSession = {
        ...built.seed,
        isReady: false,
        isBuffering: true,
        engine: built.config.engine,
        syncPlaylistItemId: built.config.syncPlay?.currentPlaylistItemId,
        currentAudioIndex: built.seed.audioIndex,
        currentSubtitleIndex: built.seed.subtitleIndex,
        playerAudioTracks: [],
        positionMs: built.seed.startTicks / JELLYFIN_TICKS_PER_MS,
        isPlaying: false,
        hasPlaybackStarted: false,
        opensPaused: built.config.stream.autoplay === false,
        reportedStopKey: null,
        liveStreamReleased: false,
        awaitingLoad: true,
        cachedToEnd: false,
        committed: false,
        lastProgressReportAt: 0,
        subtitleSearchResults: null,
        subtitleSearchToken: 0,
        localSubtitle: savedSubtitle
          ? {
              path: savedSubtitle.filePath,
              label: savedSubtitle.name,
              active: true,
            }
          : null,
        localSubtitleMisses: 0,
        isMuted: false,
        autoSubtitle: INITIAL_AUTO_SUBTITLE_STATE,
        autoSubtitleWasMuted: false,
        subtitleDeliveryInFlight: [],
        subtitleDeliveryTail: Promise.resolve(),
        subtitleTracksReady: false,
        audioTracksSettled: false,
        carriesAudio: false,
      };

      if (token !== playRequestTokenRef.current || !isCurrent()) {
        // A newer play request started while this stream was negotiating —
        // abandon before touching sessionRef or the native player, and close
        // the live stream this build just opened on the server. Not a
        // decline: the newer request plays.
        releaseLiveStream(session);
        return true;
      }
      // Auto follows the new stream from here, not before: the old one still
      // sends its events while its stop is reported below.
      const showSession = () => {
        session.adaptive = adaptiveAutoFor(
          built.seed,
          currentSettings,
          options.adaptive,
          syncRef.current.enabled,
        );
        setSession(session);
      };

      const previous = sessionRef.current;

      // A swap whose player closed before the swap could happen. Closed
      // because its stream ended, a request for another item (an episode
      // picked in the last seconds, a remote Play) still plays, in a new
      // player. Closed any other way (the close button, an error, the sleep
      // timer) the request is dropped: presenting would reopen a player that
      // was just closed, and iOS refuses it while that one still fades out
      // (Sentry REACT-NATIVE-BR).
      const continuesAfterStreamEnd = (closed: NativeSession | null) =>
        closed !== null &&
        lastDismissalRef.current?.session === closed &&
        lastDismissalRef.current.reason === "playbackEnded" &&
        closed.item.Id !== session.item.Id;
      const dropSwap = () => {
        writeToLog(
          "INFO",
          "NativePlayer swap dropped: the player closed during negotiation",
        );
        releaseLiveStream(session);
      };
      if (
        options.replace &&
        !previous &&
        !continuesAfterStreamEnd(requestedOver)
      ) {
        dropSwap();
        return true;
      }

      // Same-item swaps keep the search results and, unless the viewer picked
      // another subtitle, the active sidecar. mpv drops added tracks on load,
      // so onLoad re-attaches the file.
      if (options.replace && previous && previous.item.Id === session.item.Id) {
        session.subtitleSearchResults = previous.subtitleSearchResults;
        if (
          previous.localSubtitle?.active &&
          !options.replaceSubtitle &&
          !session.localSubtitle
        ) {
          session.localSubtitle = previous.localSubtitle;
        }
      }
      // A track only mpv found has no server index, so the new stream was
      // asked for without one (replaceStream); the selection stays and
      // syncPlayerAudioTracks puts mpv back on it once it lists the tracks.
      // The same holds for one picked while the swap negotiated or its stop
      // report was pending, after the request had taken the earlier
      // selection. A transcode carries only the server's default, which it
      // falls back to.
      // Once it has carried one, a later pick of a listed track replaces it:
      // mpv is put on that one instead.
      const carryPlayerAudio = () => {
        if (!options.replace || !previous) return;
        // Offline plays the download record's track (syncPlayerAudioTracks
        // does not run).
        if (session.offline) return;
        if (previous.item.Id !== session.item.Id) return;
        // A player-only index is a position in one file.
        if (previous.stream.mediaSource.Id !== session.stream.mediaSource.Id) {
          return;
        }
        if (session.stream.mediaSource.TranscodingUrl) return;
        if (options.audioOverride) return;
        const latest = previous.currentAudioIndex;
        if (latest === undefined) return;
        session.carriesAudio ||= isPlayerAudioIndex(latest);
        if (session.carriesAudio) session.currentAudioIndex = latest;
      };
      carryPlayerAudio();

      if (previous) {
        // Mute belongs to the device and the engine, not to the item: it does
        // not reset when the next episode starts.
        session.isMuted = previous.isMuted;
        session.autoSubtitle =
          previous.item.Id === session.item.Id
            ? previous.autoSubtitle
            : // A new item: the app hands the previous subtitle selection over
              // (rememberSubtitleSelections), so a track this feature applied
              // can arrive already active and would otherwise never be turned
              // back off. onLoad adopts it while the sound is still off.
              carryAutoSubtitleState(previous.autoSubtitle, {
                isMuted: previous.isMuted,
              });
        session.autoSubtitleWasMuted =
          previous.item.Id === session.item.Id
            ? previous.autoSubtitleWasMuted
            : false;
      }

      // Into the player on screen (load), or into a new one (present).
      let swapIn = !!(options.replace && previous);
      try {
        if (swapIn && previous) {
          // Close the OLD server session only now that the new stream is
          // fully negotiated — a config-build failure above must leave the
          // old session playing and reportable.
          // A remote swap must close the old stream and load the new one in
          // the same foreground turn. The queue still orders Stop before Start.
          const stopped = reportPlaybackStopped(previous);
          if (!options.remotePlay) await stopped;
          releaseLiveStream(previous);
          // The old session took picks during that round trip.
          carryPlayerAudio();
          // A newer request started during that round trip: yield to it, as
          // the token check above does, so the newest request still wins.
          // A page left during it changes nothing: the old stream is over on
          // the server, and its player would be left on it.
          if (token !== playRequestTokenRef.current || !mayPlay()) {
            releaseLiveStream(session);
            return true;
          }
          // A dismiss landed during the round trip (teardownSession clears
          // sessionRef at once): there is no `previous` to swap out, and a
          // load issued now would land on a dismissing session. The rule
          // above decides between a new player and none.
          if (sessionRef.current !== previous) {
            if (!continuesAfterStreamEnd(previous)) {
              dropSwap();
              return true;
            }
            swapIn = false;
          }
        }
        if (swapIn && previous) {
          if (syncRef.current.enabled) {
            previous.isReady = false;
            previous.isBuffering = true;
            syncRef.current.notifyBuffering(true);
          }
          session.pendingPresentation =
            Platform.OS === "android"
              ? previous.pendingPresentation
              : undefined;
          // Read last: a pause or a play given while this stream was asked for
          // is the viewer's latest word, and the new stream would undo it.
          if (options.keepsPause && isPaused(previous)) {
            built.config.stream.autoplay = false;
            session.opensPaused = true;
            // No "playing" comes to say the film had started, and the seeks
            // made before it plays again would go unreported. Not read from
            // the previous stream: one paused before onLoad never said so.
            if (!syncRef.current.enabled) session.hasPlaybackStarted = true;
          }
          session.engine = previous.engine;
          showSession();
          const load = loadNativePlayerStream(built.config);
          if (session.pendingPresentation) {
            // Android can acknowledge load before setup, then cancel without onDismiss.
            const [presented, loaded] = await Promise.allSettled([
              session.pendingPresentation,
              load,
            ]);
            if (presented.status === "rejected") {
              swapIn = false;
              throw presented.reason;
            }
            if (loaded.status === "rejected") throw loaded.reason;
          } else {
            await load;
          }
        } else {
          // A play from elsewhere can come over the audio screen, or beside
          // the remote's panel.
          await closePlayerScreens(store);
          // iOS refuses a new player while the one that closed is still
          // fading out, after it has emitted onDismiss.
          await waitForClosingNativePlayer();
          if (token !== playRequestTokenRef.current || !isCurrent()) {
            releaseLiveStream(session);
            return true;
          }
          // Lock orientation BEFORE presenting: expo-screen-orientation owns
          // the window orientation mask, and presenting a landscape-only VC
          // against a portrait-only mask crashes with
          // UIApplicationInvalidInterfaceOrientation.
          playerOrientationRef.current =
            currentSettings.defaultVideoOrientation;
          if (currentSettings.defaultVideoOrientation !== undefined) {
            lockOrientation(currentSettings.defaultVideoOrientation);
          }
          screenAwayRef.current = false;
          returnForItemRef.current = null;
          showSession();
          session.pendingPresentation = presentNativePlayer(built.config);
          await session.pendingPresentation;
        }
      } catch (error) {
        // onLoad can queue progress before presentation fails.
        reportQueue.closeSession(session);
        const code = (error as { code?: string } | null)?.code;
        const hostLost = code === "PRESENT_HOST_LOST";
        const cancelled =
          hostLost ||
          code === "PRESENT_STOPPED" ||
          code === "PRESENT_CANCELLED";
        if (String(error).includes("NoActivePlayerException")) {
          // The user dismissed the player while the replace negotiation was
          // still in flight — a routine race, recovered below.
          writeErrorLog("NativePlayer load raced dismissal", {
            replace: !!options.replace,
          });
        } else if (cancelled) {
          // JS owns cleanup here because the player never opened and native
          // has no onDismiss to send.
          writeErrorLog("NativePlayer present raced dismissal");
        } else {
          logAndCaptureError("NativePlayer present/load failed", error, {
            replace: !!options.replace,
          });
        }
        const outcome = resolveFailedPresentation({
          sessionIsCurrent: sessionRef.current === session,
          swapped: swapIn,
          playerPresented: isNativePlayerPresented(),
          cancelled,
        });
        if (outcome === "restore") {
          // The swap failed with the player still up on the old stream: its
          // server session is already closed and the stream state is unknown,
          // so tear the whole player down (onDismiss handles the rest)
          // instead of leaving a half-dead session behind.
          releaseLiveStream(session);
          setSession(previous);
          void dismissNativePlayer();
        } else if (outcome === "player-gone") {
          // The player closed while the swap was in flight (a close tap, or
          // the outgoing stream reaching its end) and no onDismiss can be
          // relied on for this session: one may still be queued, but
          // dismiss() with nothing presented resolves silently. Restoring
          // `previous` here left a session nothing could clear once its own
          // teardown had finished, so every later play took the replace path
          // against no player and fell back to the JS player.
          releaseLiveStream(session);
          setSession(null);
          setActiveSession(null);
          revalidateProgressCache();
          unlockOrientation();
          holdInactivity(false);
        } else if (outcome === "unpresented" || outcome === "cancelled") {
          // Only a new player goes unpresented, with no session left behind:
          // a request whose own player closed has none to restore.
          releaseLiveStream(session);
          setSession(null);
          if (hostLost && syncRef.current.enabled)
            void syncRef.current.stopWatching().catch(() => {});
          unlockOrientation();
          holdInactivity(false);
        }
        // "closed": onDismiss or a newer request already moved sessionRef and
        // released this session's stream. It, "player-gone" and "cancelled"
        // resolve true: the player was closed under this request or a newer
        // request took it, and a false return would send the caller to the JS
        // player for an item the user just closed.
        return (
          outcome === "closed" ||
          outcome === "player-gone" ||
          outcome === "cancelled"
        );
      }

      session.pendingPresentation = undefined;
      // The player can go away while the native call is in flight (a close
      // tap, or the outgoing stream reaching its end; iOS load() still
      // resolves during the dismiss fade). onDismiss has already torn this
      // session down: a start report now would describe a player that no
      // longer exists, and a false return would send the caller to the JS
      // player for an item the user just closed.
      if (!aliveRef.current || sessionRef.current !== session) return true;
      session.committed = true;
      setActiveSession({ item: session.item, offline: session.offline });
      const wanted = returnForItemRef.current;
      const awaited = !!wanted && wanted.itemId === session.item.Id;
      // Another video the group asked for since takes the place of that one.
      const supplanted =
        !!wanted &&
        token > wanted.token &&
        session.item.Id !== previous?.item.Id;
      if (awaited || supplanted) returnForItemRef.current = null;
      if ((options.opensPlayer || awaited) && screenAwayRef.current)
        void showNativePlayer();
      reportPlaybackStart(session, !built.config.stream.autoplay);
      void pushSegments(session);
      void pushEpisodeList(session);
      // If the session's selected subtitle was not cached at config time, fetch
      // it here after the player is up so playback never blocks on extraction;
      // mpv sessions carry no plan.
      if (
        !session.offline &&
        apiRef.current &&
        built.seed.subtitleDelivery?.remoteUrls?.[session.currentSubtitleIndex]
      ) {
        void deliverPendingSubtitles(session);
      }
      // A stream swap of the same episode reloads native, which drops the
      // next-episode payload, and nextItem does not change to push it again.
      const next = nextItemRef.current;
      if (previous?.item.Id === session.item.Id && next?.Id) {
        void updateNativePlayerNextEpisode(
          buildNextEpisodePayload(session, next),
        );
      }
      return true;
    },
    [
      downloadUtils,
      t,
      i18n.language,
      lockOrientation,
      unlockOrientation,
      holdInactivity,
      reportPlaybackStart,
      reportPlaybackStopped,
      releaseLiveStream,
      revalidateProgressCache,
      pushSegments,
      pushEpisodeList,
      buildNextEpisodePayload,
      syncBufferingReporter,
      deliverPendingSubtitles,
      reportQueue,
      setSession,
      store,
    ],
  );

  const presentFromRequest = useCallback(
    async (
      req: PlayRequest,
      options?: {
        isCurrent?: () => boolean;
        signal?: AbortSignal;
        item?: BaseItemDto;
        staysInWindow?: boolean;
        remotePlay?: boolean;
      },
    ): Promise<boolean> => {
      // Present while a session is active (e.g. WS Play command) swaps in
      // place; beginSession closes the old server session once the new
      // stream is negotiated. A new player starts from an empty subtitle
      // cache (see clearSubtitlePrefetchCache) and warms its next items again.
      if (sessionRef.current === null) {
        clearSubtitlePrefetchCache();
        warmedSubtitleItemIdsRef.current.clear();
      }
      return beginSession(req, {
        item: options?.item,
        replace: sessionRef.current !== null,
        remotePlay: options?.remotePlay,
        isCurrent: options?.isCurrent,
        signal: options?.signal,
        audioOverride: req.audioIndex !== undefined,
        opensPlayer: !options?.staysInWindow,
      });
    },
    [beginSession],
  );

  const returnToPlayer = useCallback(
    (itemId: string | undefined, options?: { whenLoaded?: boolean }) => {
      const session = sessionRef.current;
      if (!session || !screenAwayRef.current) return false;
      if (itemId !== session.item.Id) {
        if (options?.whenLoaded)
          returnForItemRef.current = itemId
            ? { itemId, token: playRequestTokenRef.current }
            : null;
        return false;
      }
      void showNativePlayer();
      return true;
    },
    [],
  );

  const closePictureInPicture = useCallback(async () => {
    if (!sessionRef.current || !screenAwayRef.current) return;
    // The viewer moved on, as with the player's close button: the group does
    // not wait for this device (onDismiss says it for the closes of native).
    if (syncRef.current.enabled)
      void syncRef.current.stopWatching().catch(() => {});
    await dismissNativePlayer();
  }, []);

  /**
   * Same-item stream re-negotiation (tracks/bitrate), resuming in place.
   * Resolves false when the swap failed (beginSession swallows and reports
   * its own errors) — callers that promise success must check. A swap
   * abandoned because the player closed under it resolves true.
   */
  const replaceStream = useCallback(
    async (
      session: NativeSession,
      overrides: {
        audioIndex?: number;
        subtitleIndex?: number;
        positionTicks?: number;
        /** New quality. Omit to keep the current. */
        bitrateValue?: BitrateRequest;
        /** The cap Auto stepped to, keeping Auto. */
        cap?: { value: number | undefined };
        remotePlay?: boolean;
      },
    ): Promise<boolean> => {
      const req: PlayRequest = {
        itemId: session.item.Id!,
        audioIndex:
          overrides.audioIndex ?? serverAudioIndex(session.currentAudioIndex),
        subtitleIndex: overrides.subtitleIndex ?? session.currentSubtitleIndex,
        // The source the stream plays, not the one the request named: a channel's page names the channel's own,
        // which the server matches to none of its tuner's, and asked for none it picks another.
        mediaSourceId: session.stream.mediaSource.Id ?? session.mediaSourceId,
        bitrateValue: overrides.bitrateValue ?? session.bitrateValue,
        offline: session.offline,
        playbackPositionTicks:
          overrides.positionTicks ?? msToTicks(session.positionMs),
      };
      return beginSession(req, {
        item: session.item,
        replace: true,
        replaceSubtitle: overrides.subtitleIndex !== undefined,
        over: session,
        // The same quality: the cap the stream plays at, or the one Auto
        // stepped to, not a new measure.
        ...(overrides.bitrateValue === undefined && {
          maxStreamingBitrate: overrides.cap ?? {
            value: session.maxStreamingBitrate,
          },
          adaptive: session.adaptive,
        }),
        byAuto: overrides.cap !== undefined,
        keepsPause: true,
        audioOverride: overrides.audioIndex !== undefined,
        remotePlay: overrides.remotePlay,
      });
    },
    [beginSession],
  );

  /** Switch to another episode in place, carrying over live selections. */
  const playAdjacentItem = useCallback(
    async (session: NativeSession, target: BaseItemDto, remotePlay = false) => {
      const currentSettings = settingsRef.current;
      if (!currentSettings || !target.Id) return;

      // Offline the target plays its own file, which can be another version
      // than the server's first and lack some of its subtitles.
      const download = session.offline
        ? downloadUtilsRef.current.getDownloadedItemById(target.Id)
        : undefined;
      const resolved = getDefaultPlaySettings(
        download?.mediaSource
          ? { ...target, MediaSources: [listedMediaSource(download)] }
          : target,
        currentSettings,
        {
          indexes: {
            subtitleIndex: session.currentSubtitleIndex,
            audioIndex: session.currentAudioIndex,
          },
          source: sourceListingSubtitle(
            session.item,
            session.stream.mediaSource,
            session.currentSubtitleIndex,
          ),
          offline: session.offline,
        },
      );
      const { mediaSource: newMediaSource } = resolved;

      const req: PlayRequest = {
        itemId: target.Id,
        ...adjacentDownloadTracks(download, resolved, {
          download: session.downloadedItem,
          audioIndex: session.currentAudioIndex,
          subtitleIndex: session.currentSubtitleIndex,
        }),
        mediaSourceId: newMediaSource?.Id ?? undefined,
        bitrateValue: session.bitrateValue,
        offline: session.offline,
        playbackPositionTicks:
          getAdjacentStartTicks(
            target,
            newMediaSource,
            session.offline,
            serverVersionRef.current,
          ) ?? undefined,
      };
      // Target came from the adjacent-items query without full MediaSources —
      // let the builder refetch it online; offline uses the downloads DB.
      await beginSession(req, {
        item: session.offline ? target : undefined,
        replace: true,
        over: session,
        remotePlay,
      });
    },
    [beginSession],
  );

  const teardownSession = useCallback(
    async (session: NativeSession, finalPositionSec?: number) => {
      // Release the ref before the report round trips: a play request that
      // lands during them must see no session, or it takes the replace path
      // against a player that is already gone.
      if (sessionRef.current === session) {
        setSession(null);
        setActiveSession(null);
        // Not after the reports: they can wait for their timeout, and a JS
        // player that holds the count meanwhile would have it released.
        holdInactivity(false);
      }
      const positionMs = resolveTeardownReport(session, finalPositionSec);
      if (positionMs !== null) {
        session.positionMs = positionMs;
        // Final progress write first: it also lands in the downloads DB for
        // offline items (5%/90% thresholds), then close the server session.
        const info = buildProgressInfo(session);
        // Enqueue both before yielding: a newly presented session must not
        // start on the server before this outgoing session's Stop arrives.
        const finalProgress = reportNativeProgress(session, info, true);
        const stopped = reportPlaybackStopped(session, info);
        try {
          await finalProgress;
        } catch {}
        // Both reports carry the ticks resolved above; the stop report does
        // not re-read session.positionMs after the await.
        await stopped;
      } else {
        reportQueue.closeSession(session);
      }
      // The stream was negotiated on the server whether or not it loaded.
      releaseLiveStream(session);
      revalidateProgressCache();
      // A play request that landed during the report round trips owns the
      // player now and holds its own orientation lock.
      if (sessionRef.current === null) {
        unlockOrientation();
      }
    },
    [
      buildProgressInfo,
      reportNativeProgress,
      reportQueue,
      reportPlaybackStopped,
      releaseLiveStream,
      revalidateProgressCache,
      unlockOrientation,
      holdInactivity,
      setSession,
    ],
  );

  /** Select the client-side downloaded sidecar on the mpv handle by filename. */
  const applyLocalSubtitleSelection = useCallback(
    async (session: NativeSession) => {
      const local = session.localSubtitle;
      if (!local) return;
      const tracks = await nativePlayerGetSubtitleTracks();
      const fileName = local.path.split("/").pop();
      // Newest-first: a re-download with the same filename adds a SECOND
      // track with an identical external-filename — mpv ids grow, so the
      // last match is the fresh one.
      const track = [...tracks]
        .reverse()
        .find(
          (candidate) =>
            candidate.external &&
            typeof candidate.externalFilename === "string" &&
            (candidate.externalFilename === local.path ||
              (!!fileName && candidate.externalFilename.endsWith(fileName))),
        );
      if (track) {
        session.localSubtitleMisses = 0;
        await nativePlayerSetSubtitleTrack(track.id);
        await applySubtitleOverride(session);
      } else if (sessionRef.current === session && session.localSubtitle) {
        // Tolerate one miss — after a swap, the embedded tracks' onTracksReady
        // can fire before the re-added sidecar lands. Two consecutive misses
        // mean it's genuinely gone (failed re-add, cleared cache): stop
        // claiming it rather than leaving a dead checkmark with no subtitles
        // and no way back to the server selection.
        session.localSubtitleMisses += 1;
        if (session.localSubtitleMisses >= 2) {
          session.localSubtitle.active = false;
          pushTrackMenus(session);
        }
      }
    },
    [applySubtitleOverride, pushTrackMenus],
  );

  /**
   * Add the audio tracks mpv found to a source that listed fewer (a server
   * that names tracks from the file name), so the menu offers all of them,
   * and put mpv back on the selected one: a stream re-negotiated for a
   * subtitle or a bitrate is asked for without a track the server does not
   * list (serverAudioIndex), so mpv starts it on the default track. A no-op
   * once the tracks are known, so it is safe on every onTracksReady.
   */
  const syncPlayerAudioTracks = useCallback(
    async (session: NativeSession) => {
      if (session.offline) return;
      const listed = await nativePlayerGetAudioTracks().catch(() => null);
      if (sessionRef.current !== session) return;
      const tracks = listed ?? [];
      // An empty list is one read before the file is open: more will come.
      if (!listed || listed.length > 0) session.audioTracksSettled = true;
      // Known since a merge or a carried pick: this tracksReady may follow
      // FILE_LOADED, where mpv goes back to the stream's initial track. Not
      // awaited: the mute automation after this need not wait on it.
      if (tracks.length === session.playerAudioTracks.length) {
        if (tracks.length > 0) {
          void putMpvOnAudio(trackSource(session), session.currentAudioIndex);
        }
        return;
      }
      const mediaSource = withPlayerAudioTracks(
        session.stream.mediaSource,
        tracks,
      );
      // A track carried by its position may be listed by the server now.
      const selected = session.currentAudioIndex;
      const index =
        selected === undefined
          ? undefined
          : playerAudioRowIndex(mediaSource, selected, tracks.length);
      if (mediaSource === session.stream.mediaSource && index === selected) {
        // Nothing to merge, but the stream was asked for before a listed
        // track was picked: neither mpv nor the menu is on it.
        if (session.carriesAudio) {
          void putMpvOnAudio(mediaSource, selected);
          pushTrackMenus(session);
        }
        return;
      }
      session.playerAudioTracks = tracks;
      session.currentAudioIndex = index;
      // The menus and the mute automation after this go on whatever mpv did.
      await putMpvOnAudio(mediaSource, index);
      // Another play may have taken the player during that hop.
      if (sessionRef.current !== session) return;
      pushTrackMenus(session);
    },
    [pushTrackMenus],
  );

  const handleAudioSelection = useCallback(
    async (
      session: NativeSession,
      jellyfinIndex: number,
      positionSec: number,
      remotePlay = false,
    ) => {
      // A track the stream does not carry (any other on a transcode, an
      // external audio file on a direct stream) needs a re-negotiated stream
      // (mirror of handleAudioIndexChange).
      const target = resolveAudioSwitch(trackSource(session), jellyfinIndex);
      if (target.reload) {
        // A download holds no other track: a reload reopens the same file.
        if (session.offline) {
          pushTrackMenus(session);
          return;
        }
        // A row of an earlier stream's menu (a track only mpv found, tapped
        // before a transcode replaced it) is no track the server can encode.
        if (isPlayerAudioIndex(jellyfinIndex)) return;
        await replaceStream(session, {
          audioIndex: jellyfinIndex,
          remotePlay,
          positionTicks: msToTicks(positionSec * 1000),
        });
        return;
      }
      const changed = jellyfinIndex !== session.currentAudioIndex;
      session.currentAudioIndex = jellyfinIndex;
      await nativePlayerSetAudioTrack(target.mpvId);
      // Another play may have taken the player during that hop.
      if (sessionRef.current !== session) return;
      if (changed) noteTrackChange(session);
      pushTrackMenus(session);
    },
    [replaceStream, pushTrackMenus],
  );

  const handleSubtitleSelection = useCallback(
    async (
      session: NativeSession,
      jellyfinIndex: number,
      positionSec: number,
      remotePlay = false,
    ) => {
      if (isLocalSubtitleIndex(jellyfinIndex)) {
        // Re-activating the client-side sidecar — an mpv-only selection.
        if (session.localSubtitle) {
          session.localSubtitle.active = true;
          session.currentSubtitleIndex = -1;
          await applyLocalSubtitleSelection(session);
          pushTrackMenus(session);
        }
        return;
      }
      const subs = session.stream.mediaSource.MediaStreams?.filter(
        (s) => s.Type === "Subtitle",
      );
      const isTranscoding = Boolean(session.stream.mediaSource.TranscodingUrl);
      const target = subs?.find((s) => s.Index === jellyfinIndex);
      const current = subs?.find(
        (s) => s.Index === session.currentSubtitleIndex,
      );
      // Burned-in subs are pixels, not tracks: switching TO one and switching
      // AWAY from an active one both need a server re-process. A download has
      // no server behind it, though it keeps the transcode URL it came from.
      const needsReplace =
        !session.offline &&
        isTranscoding &&
        ((target && isImageBasedSubtitle(target)) ||
          (current && isImageBasedSubtitle(current)));
      if (needsReplace) {
        await replaceStream(session, {
          subtitleIndex: jellyfinIndex,
          remotePlay,
          positionTicks: msToTicks(positionSec * 1000),
        });
        return;
      }

      const previousIndex = session.currentSubtitleIndex;
      const activeLocal = session.localSubtitle?.active
        ? session.localSubtitle
        : null;
      if (activeLocal) activeLocal.active = false;
      session.currentSubtitleIndex = jellyfinIndex;
      const result = await applySubtitleSelection(session, jellyfinIndex);
      // The native round trip is not session-bound: a swap landing during it
      // makes `session` the outgoing one, and a newer pick or a local sidecar
      // makes this one stale.
      if (
        sessionRef.current !== session ||
        session.currentSubtitleIndex !== jellyfinIndex ||
        session.localSubtitle?.active
      ) {
        return;
      }
      if (
        result.kind === "select" &&
        (activeLocal || jellyfinIndex !== previousIndex)
      ) {
        noteTrackChange(session);
      }
      if (result.kind === "notFound" || result.kind === "burnedIn") {
        // A sidecar the config could not deliver has no track yet. One that
        // landed in the cache while another subtitle was selected is already
        // on disk but was never side-loaded: attach it, no reload needed. If
        // its remote URL is known (the delivery plan) or a fetch is already
        // running, keep the pick and let the delivery land — a reload would
        // re-buffer the stream for a file the background fetch is already
        // bringing. Otherwise fall back to renegotiating, which negotiates a
        // fresh delivery plan for it.
        if (
          result.kind === "notFound" &&
          !session.offline &&
          target?.DeliveryMethod === "External"
        ) {
          if (target.DeliveryUrl?.startsWith("file://")) {
            try {
              await nativePlayerAddExternalSubtitle(target.DeliveryUrl);
              if (sessionRef.current !== session) return;
              pushTrackMenus(session);
              return;
            } catch {
              // The cached file went away under us: treat the sidecar as
              // undelivered and let the retry below fetch it again.
              target.DeliveryUrl = undefined;
            }
          }
          if (!target.DeliveryUrl) {
            const remoteUrl =
              session.subtitleDelivery?.remoteUrls?.[jellyfinIndex];
            if (
              remoteUrl ||
              session.subtitleDeliveryInFlight.includes(jellyfinIndex)
            ) {
              if (remoteUrl) {
                void deliverOneSubtitle(session, jellyfinIndex, remoteUrl);
              }
              pushTrackMenus(session);
              return;
            }
          }
        }
        // The old stream still shows the previous track if the reload is dropped.
        if (remotePlay || session.offline) {
          session.currentSubtitleIndex = previousIndex;
          if (activeLocal) activeLocal.active = true;
        }
        // Reloading a download reopens the same file, with the same subtitles.
        if (session.offline) {
          pushTrackMenus(session);
          return;
        }
        await replaceStream(session, {
          subtitleIndex: jellyfinIndex,
          remotePlay,
          positionTicks: msToTicks(positionSec * 1000),
        });
        return;
      }
      pushTrackMenus(session);
    },
    [
      applySubtitleSelection,
      applyLocalSubtitleSelection,
      replaceStream,
      pushTrackMenus,
      deliverOneSubtitle,
    ],
  );

  /**
   * Run the shared automatic-subtitles-on-mute policy for this session.
   *
   * Same rules and same track picker as the JS player controls
   * (`useAutoSubtitlesOnMute`): the only difference is where the mute signal
   * comes from and how a selection is applied.
   */
  const evaluateAutoSubtitle = useCallback(
    async (session: NativeSession, positionSec = session.positionMs / 1000) => {
      const settings = settingsRef.current;
      if (!settings?.subtitlesOnMute || AppState.currentState !== "active")
        return;
      // The pick needs the language of the track playing: onTracksReady
      // evaluates this mute again once mpv has listed it.
      if (session.isMuted && awaitsAudioLanguage(session)) return;

      const streams = trackSource(session).MediaStreams ?? [];
      const subtitleStreams = streams.filter((s) => s.Type === "Subtitle");
      // A client-side sidecar shows without a server index. Report it in the
      // sentinel block so the policy sees "a subtitle is already on" rather
      // than "off", exactly like the JS player does.
      const currentSubtitleIndex = session.localSubtitle?.active
        ? localSubtitleIndex(0)
        : listedSubtitleIndex(streams, session.currentSubtitleIndex);

      const audioStreams = streams.filter((s) => s.Type === "Audio");
      const audioLanguage = (
        audioStreams.find((s) => s.Index === session.currentAudioIndex) ??
        audioStreams.find(
          (s) => s.Index === session.stream.mediaSource.DefaultAudioStreamIndex,
        ) ??
        audioStreams.find((s) => s.IsDefault) ??
        audioStreams[0]
      )?.Language;

      const { isMuted, autoSubtitle, autoSubtitleWasMuted } = session;
      const { action, state } = resolveAutoSubtitleAction({
        state: autoSubtitle,
        isMuted,
        wasMuted: autoSubtitleWasMuted,
        currentSubtitleIndex,
        currentTrack: findSubtitleTrackIdentity(
          subtitleStreams,
          currentSubtitleIndex,
        ),
        pickedSubtitleIndex: session.currentSubtitleIndex,
        pick: () =>
          pickAutoSubtitleTrack({
            subtitleStreams,
            preferredLanguage:
              settings.defaultSubtitleLanguage?.ThreeLetterISOLanguageName,
            audioLanguage,
            isTranscoding: Boolean(session.stream.mediaSource.TranscodingUrl),
            allowStreamRestart: settings.subtitlesOnMuteAllowRestart,
          }),
      });

      session.autoSubtitle = state;
      session.autoSubtitleWasMuted = isMuted;

      if (action.kind === "apply" || action.kind === "revert") {
        // A revert can give back a pick the source does not list: the player
        // is told what of it shows.
        const index = listedSubtitleIndex(streams, action.index);
        await handleSubtitleSelection(
          session,
          index,
          positionSec,
          !session.offline,
        );
        const current = sessionRef.current;
        if (current?.autoSubtitle !== state) return;
        // A dropped restart leaves the old stream and track in place. Restore
        // the mute transition so foregrounding can retry it.
        if (
          current === session &&
          listedSubtitleIndex(streams, current.currentSubtitleIndex) ===
            currentSubtitleIndex
        ) {
          session.autoSubtitle = autoSubtitle;
          session.autoSubtitleWasMuted = autoSubtitleWasMuted;
        } else if (current.currentSubtitleIndex === index) {
          if (action.kind === "revert") {
            current.currentSubtitleIndex = action.index;
          } else if (AppState.currentState === "active") {
            void nativePlayerShowNotice(t("player.auto_subtitles_enabled"));
          }
        }
      } else if (action.kind === "notice") {
        void nativePlayerShowNotice(
          action.reason === "restart-required"
            ? t("player.auto_subtitles_restart_required")
            : t("player.auto_subtitles_none"),
        );
      }
    },
    [handleSubtitleSelection, t],
  );

  const handleMuteChanged = useCallback(
    (session: NativeSession, muted: boolean, positionSec: number) => {
      session.isMuted = muted;
      void evaluateAutoSubtitle(session, positionSec);
    },
    [evaluateAutoSubtitle],
  );

  useEffect(
    () =>
      onAppForeground(() => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad) return;
        void evaluateAutoSubtitle(session);
      }),
    [evaluateAutoSubtitle],
  );

  // MARK: - Remote subtitle search/download (native search sheet)

  const handleSubtitleSearch = useCallback(
    async (session: NativeSession, language: string) => {
      // Only the newest in-flight search may push — a slow response for a
      // previously picked language must not overwrite fresher results.
      const token = ++session.subtitleSearchToken;
      try {
        const results = await remoteSubtitlesRef.current.searchAsync({
          language,
        });
        if (
          sessionRef.current !== session ||
          session.subtitleSearchToken !== token
        ) {
          return;
        }
        session.subtitleSearchResults = results;
        await updateNativePlayerSubtitleSearch({
          status: "results",
          results: mapSearchResults(results),
        });
      } catch (error) {
        if (
          sessionRef.current !== session ||
          session.subtitleSearchToken !== token
        ) {
          return;
        }
        const message = subtitleSearchErrorMessage(
          error,
          remoteSubtitlesRef.current.hasOpenSubtitlesApiKey,
          t,
        );
        void updateNativePlayerSubtitleSearch({
          status: "error",
          results: [],
          errorMessage: message,
        });
      }
    },
    [t],
  );

  /**
   * A server-side download saves the file next to the media and refreshes the
   * item asynchronously — poll until a subtitle stream that wasn't in the
   * pre-download set appears, so the stream reload can select it.
   */
  const waitForNewServerSubtitle = useCallback(
    async (
      session: NativeSession,
      result: SubtitleSearchResult,
    ): Promise<number | undefined> => {
      const { mediaSource } = session.stream;
      // A forced original leaves out the subtitles it cannot draw: the item's
      // own version still lists them, and they are not new. Any other stream
      // lists them all, and the item can be out of date.
      const itemSource = session.forceOriginal
        ? session.item.MediaSources?.find((s) => s.Id === mediaSource.Id)
        : undefined;
      const before = new Set(
        [mediaSource, itemSource].flatMap(
          (source) =>
            source?.MediaStreams?.filter((s) => s.Type === "Subtitle").map(
              (s) => s.Index,
            ) ?? [],
        ),
      );
      for (let attempt = 0; attempt < 8; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        if (sessionRef.current !== session || !apiRef.current) return undefined;
        const res = await getLibraryApi(apiRef.current)
          .getItem({ itemId: session.item.Id!, userId: userRef.current?.Id })
          .catch(() => null);
        const source =
          res?.data?.MediaSources?.find(
            (s) => s.Id === session.mediaSourceId,
          ) ?? res?.data?.MediaSources?.[0];
        const fresh = source?.MediaStreams?.filter(
          (s) => s.Type === "Subtitle" && !before.has(s.Index),
        );
        if (fresh?.length) {
          const match =
            fresh.find((s) => s.Language === result.language) ?? fresh[0];
          return match.Index ?? undefined;
        }
      }
      return undefined;
    },
    [],
  );

  /** Push a download failure as an inline banner over the intact result list. */
  const pushDownloadFailure = useCallback(
    (session: NativeSession, message: string) => {
      void updateNativePlayerSubtitleSearch({
        status: "results",
        results: mapSearchResults(session.subtitleSearchResults ?? []),
        errorMessage: message,
      });
    },
    [],
  );

  const handleSubtitleDownload = useCallback(
    async (session: NativeSession, resultId: string) => {
      const result = session.subtitleSearchResults?.find(
        (r) => r.id === resultId,
      );
      if (!result) {
        void updateNativePlayerSubtitleSearch({ status: "idle", results: [] });
        return;
      }
      try {
        const downloaded =
          await remoteSubtitlesRef.current.downloadAsync(result);
        if (sessionRef.current !== session) return;
        if (downloaded.type === "server") {
          // The subtitle now lives in the server library — re-negotiate the
          // stream so the fresh PlaybackInfo carries it, selected when found.
          // Resume from the live position: playback kept running while the
          // download and the poll were in flight.
          const newIndex = await waitForNewServerSubtitle(session, result);
          if (sessionRef.current !== session) return;
          if (newIndex === undefined) {
            // Downloaded, but the server hasn't surfaced the stream yet —
            // don't reload into the old selection and call it a success.
            pushDownloadFailure(session, t("player.subtitle_apply_failed"));
            return;
          }
          const replaced = await replaceStream(session, {
            subtitleIndex: newIndex,
            positionTicks: msToTicks(session.positionMs),
          });
          if (!replaced) {
            if (sessionRef.current === session) {
              pushDownloadFailure(session, t("player.subtitle_apply_failed"));
            }
            return;
          }
          void updateNativePlayerSubtitleSearch({
            status: "applied",
            results: [],
          });
        } else if (downloaded.type === "local" && downloaded.path) {
          // Client-side OpenSubtitles file: attach the sidecar to the live
          // mpv handle. The server never learns about it, so the reported
          // subtitle index drops to "off".
          let target = session;
          const isTranscoding = Boolean(
            session.stream.mediaSource.TranscodingUrl,
          );
          const currentStream = session.stream.mediaSource.MediaStreams?.find(
            (s) =>
              s.Type === "Subtitle" && s.Index === session.currentSubtitleIndex,
          );
          if (
            isTranscoding &&
            currentStream &&
            isImageBasedSubtitle(currentStream)
          ) {
            // The active subtitle is burned into the transcode — without a
            // re-negotiation to plain video, both would render at once.
            const replaced = await replaceStream(session, {
              subtitleIndex: -1,
              positionTicks: msToTicks(session.positionMs),
            });
            const fresh = sessionRef.current;
            if (!replaced || !fresh || fresh.item.Id !== session.item.Id) {
              if (sessionRef.current === session) {
                pushDownloadFailure(session, t("player.subtitle_apply_failed"));
              }
              return;
            }
            target = fresh;
          }
          // Attach and VERIFY before committing any state — native swallows
          // mpv sub-add errors, and a silently failed add must not latch the
          // sidecar branch over the user's server selection.
          await nativePlayerAddExternalSubtitle(downloaded.path);
          const tracks = await nativePlayerGetSubtitleTracks();
          const fileName = downloaded.path.split("/").pop();
          const added = [...tracks]
            .reverse()
            .find(
              (candidate) =>
                candidate.external &&
                typeof candidate.externalFilename === "string" &&
                (candidate.externalFilename === downloaded.path ||
                  (!!fileName &&
                    candidate.externalFilename.endsWith(fileName))),
            );
          if (sessionRef.current !== target) return;
          if (!added) {
            pushDownloadFailure(target, t("player.subtitle_apply_failed"));
            return;
          }
          target.localSubtitle = {
            path: downloaded.path,
            label: result.name,
            active: true,
          };
          target.localSubtitleMisses = 0;
          target.currentSubtitleIndex = -1;
          await nativePlayerSetSubtitleTrack(added.id);
          await applySubtitleOverride(target);
          pushTrackMenus(target);
          void updateNativePlayerSubtitleSearch({
            status: "applied",
            results: [],
          });
        }
      } catch (error) {
        if (sessionRef.current !== session) return;
        pushDownloadFailure(
          session,
          error instanceof Error ? error.message : String(error),
        );
      }
    },
    [
      applySubtitleOverride,
      replaceStream,
      waitForNewServerSubtitle,
      pushTrackMenus,
      pushDownloadFailure,
      t,
    ],
  );

  // MARK: - Native event listeners

  useEffect(() => {
    /**
     * Does what Auto asked of the session still on screen: a stream at
     * another cap, or a measure whose bitrate goes back to it.
     */
    const adapt = (session: NativeSession, action: AdaptiveAction | null) => {
      const api = apiRef.current;
      if (!action || !api || sessionRef.current !== session) return;
      // In a SyncPlay group a swap holds every member: a stream that joined
      // one stops adapting, whatever it was about to do.
      if (syncRef.current.enabled) {
        session.adaptive = undefined;
        return;
      }
      const options = autoBitrateOptions(settingsRef.current);
      if (action.kind === "probe") {
        // The controller rides a same-quality swap: a measure that ends after
        // one is the new stream's to take, which may have joined it.
        const settle = (bitrate: number | undefined) => {
          if (!aliveRef.current || sessionRef.current !== session) return;
          adapt(
            session,
            session.adaptive?.probeResult(Date.now(), bitrate) ?? null,
          );
        };
        detectBitrate(api, true, options).then(settle, () => settle(undefined));
        return;
      }
      if (action.kind === "stepDown") {
        writeToLog("INFO", "Auto quality stepped down", {
          from: session.maxStreamingBitrate,
          to: action.cap,
          linkCarried: action.throughput,
        });
      } else {
        writeToLog("INFO", "Auto quality stepped up", {
          from: session.maxStreamingBitrate,
          to: action.cap,
          measured: action.measured,
        });
      }
      const controller = session.adaptive;
      void replaceStream(session, { cap: { value: action.cap } }).then(
        (replaced) => {
          // The stream asked for could not start: the one playing plays on.
          if (!replaced) {
            session.adaptive?.swapFailed(Date.now());
            return;
          }
          // A swap that was dropped resolves as one that happened: only the
          // stream now on screen, the one Auto asked for, says it did.
          const playing = sessionRef.current;
          if (
            action.kind !== "stepDown" ||
            !controller ||
            !playing ||
            playing === session ||
            playing.adaptive !== controller
          ) {
            return;
          }
          // The next playback on this network starts at the cap this one
          // stepped to: its share of what the link carried, never under the
          // lowest cap. A link that carried nothing reads as 0, which the
          // server takes for no cap at all.
          keepPlaybackRate(api, action.cap / options.ratio);
        },
      );
    };

    /** A stall sends no event while it lasts: Auto looks at it meanwhile. */
    const watchStall = (session: NativeSession) => {
      if (session.stallWatch) return;
      session.stallWatch = setInterval(() => {
        if (
          sessionRef.current !== session ||
          !session.isBuffering ||
          !session.adaptive
        ) {
          clearInterval(session.stallWatch);
          session.stallWatch = undefined;
          return;
        }
        adapt(session, session.adaptive.check(Date.now()));
      }, ADAPTIVE_STALL_CHECK_MS);
    };

    const subscriptions = [
      addNativePlayerListener("onSyncPlayAction", (payload) => {
        const session = sessionRef.current;
        if (payload.action === "ended") {
          if (
            !session?.isReady ||
            session.awaitingLoad ||
            session.syncPlaylistItemId !== syncRef.current.currentPlaylistItemId
          )
            return;
          payload = {
            ...payload,
            playlistItemId: session.syncPlaylistItemId,
          };
        }
        void dispatchNativeSyncPlayAction(syncRef.current, payload).catch(
          () => {
            if (syncRef.current.error && canPlayRemotely())
              void nativePlayerShowNotice(syncRef.current.error);
          },
        );
      }),
      addNativePlayerListener("onLoad", (payload) => {
        const session = sessionRef.current;
        if (!session) return;
        // An in-place swap can deliver the outgoing stream's onLoad late; in a
        // group it would report Ready for an item still loading, and solo its
        // progress would land on the new item.
        if (!applyLoadEvent(session, payload)) {
          // Without the URLs: they carry the access token. A session that
          // keeps waiting after this line never got its own load event.
          writeToLog(
            "INFO",
            "NativePlayer ignored a load event for another stream",
          );
          return;
        }
        // The state it opens in counts the orders given while it waited.
        session.askedPaused = undefined;
        holdInactivity(session.isPlaying);
        // Asked to play, it opened paused: the pause came while the stream
        // waited to open. The start said it plays, and no change of state
        // follows to correct the server. A group reports its own.
        if (
          payload.isPlaying === false &&
          !session.hasPlaybackStarted &&
          !syncRef.current.enabled
        ) {
          session.hasPlaybackStarted = true;
          void reportNativeProgress(session, buildProgressInfo(session)).catch(
            () => {},
          );
        }
        if (session.localSubtitle?.active) {
          // The swap's loadfile dropped the sub-added sidecar — re-attach it
          // (selection re-applies on onTracksReady) and restore its menu
          // entry, which the fresh config's menus lack.
          void nativePlayerAddExternalSubtitle(session.localSubtitle.path);
          pushTrackMenus(session);
        }
      }),

      addNativePlayerListener("onProgress", (payload) => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad) return;
        // A seek's own tick carries its target, not what the cache holds.
        if (!payload.trackingOnly && payload.duration > 0) {
          session.cachedToEnd =
            payload.position + payload.cacheSeconds >=
            payload.duration - AUTO_STREAM_CACHED_TO_END_SLACK_SECONDS;
        }
        const due = applyProgressTick(
          session,
          payload,
          Date.now(),
          PROGRESS_REPORT_INTERVAL,
        );
        const info = due ? buildProgressInfo(session) : null;
        if (syncRef.current.enabled && !payload.trackingOnly) {
          syncRef.current.notifyProgress();
        }
        if (info) void reportNativeProgress(session, info).catch(() => {});
        const { adaptive } = session;
        if (adaptive) {
          const { position, duration, cacheSeconds } = payload;
          const tick = { now: Date.now(), position, duration, cacheSeconds };
          if (payload.trackingOnly) {
            adaptive.seeked(tick.now);
          } else if (payload.didSeek) {
            adaptive.landed(tick);
          } else {
            adapt(session, adaptive.tick(tick));
          }
        }
      }),

      addNativePlayerListener("onPlaybackStateChange", (payload) => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad) return;
        // Android repeats isReadyToSeek with every state: only its first one
        // for a load is the file opening.
        const opened = payload.isReadyToSeek === true && !session.isReady;
        if (typeof payload.isReadyToSeek === "boolean") {
          session.isReady = payload.isReadyToSeek;
        }
        if (typeof payload.isLoading === "boolean") {
          session.isBuffering = payload.isLoading;
          if (syncRef.current.enabled)
            syncBufferingReporter.update(payload.isLoading, session.isReady);
        }
        if (session.adaptive) {
          const playing =
            payload.isPlaying ??
            (payload.isPaused === undefined
              ? session.isPlaying
              : !payload.isPaused);
          adapt(
            session,
            session.adaptive.state(Date.now(), playing, session.isBuffering),
          );
          if (playing && session.isBuffering) watchStall(session);
        }
        if (payload.isReadyToSeek === true) {
          if (syncRef.current.enabled) syncRef.current.notifyReady();
          if (opened && syncRef.current.enabled) syncRef.current.notifyOpened();
        }
        if (payload.isPlaying === undefined && payload.isPaused === undefined) {
          return;
        }
        const nowPlaying = payload.isPlaying ?? !payload.isPaused;
        const changed = session.isPlaying !== nowPlaying;
        session.isPlaying = nowPlaying;
        // Android repeats the play state with every loading event: the old one
        // said again is no answer to an order.
        if (changed || nowPlaying !== session.askedPaused) {
          session.askedPaused = undefined;
        }
        holdInactivity(nowPlaying);
        if (nowPlaying) session.hasPlaybackStarted = true;
        // Pause/resume transitions report immediately (mirror of the
        // state-transition effect in direct-player).
        if (changed && session.hasPlaybackStarted && !session.reportedStopKey) {
          void reportNativeProgress(session, buildProgressInfo(session)).catch(
            () => {},
          );
        }
      }),

      addNativePlayerListener("onTracksReady", async () => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad) return;
        session.subtitleTracksReady = true;
        // Re-apply the current selection on every fire — it fires again after
        // each external sub-add and the identity re-apply is idempotent.
        if (session.localSubtitle?.active) {
          // The active selection is the client-side sidecar, which the
          // Jellyfin-index resolver knows nothing about.
          void applyLocalSubtitleSelection(session);
        } else {
          // A sidecar still downloading resolves to notFound and is attached
          // by its settle; one that landed before the tracks were ready is
          // attached here.
          void (async () => {
            const index = session.currentSubtitleIndex;
            // A pick the source does not list is off: the player is told so, or
            // ExoPlayer shows a default text track of the file by itself.
            const result = await applySubtitleSelection(
              session,
              listedSubtitleIndex(
                session.stream.mediaSource.MediaStreams,
                index,
              ),
            );
            if (
              result.kind !== "notFound" ||
              sessionRef.current !== session ||
              session.localSubtitle?.active ||
              session.currentSubtitleIndex !== index
            ) {
              return;
            }
            const stream = session.stream.mediaSource.MediaStreams?.find(
              (s) => s.Type === "Subtitle" && s.Index === index,
            );
            if (
              stream?.DeliveryMethod === "External" &&
              stream.DeliveryUrl?.startsWith("file://")
            ) {
              await nativePlayerAddExternalSubtitle(stream.DeliveryUrl);
            }
          })();
        }
        // Before the automation: it picks the subtitle from the language of
        // the audio track playing, which the merge may be the only list of.
        await syncPlayerAudioTracks(session);
        if (sessionRef.current !== session) return;
        // Mirror of the JS player, which waits for tracksReady before letting
        // the automation act: a track picked before mpv has enumerated them
        // would resolve to notFound and pointlessly re-negotiate the stream.
        // Covers both a player opened muted and a track carried over from the
        // previous episode while the sound stayed off.
        void evaluateAutoSubtitle(session);
      }),

      // NO awaitingLoad gate on these two: they originate from sheet taps,
      // not from the outgoing stream, and sessionRef already points at the
      // new session during a swap. Dropping them would leave the sheet's
      // "searching"/"downloading" state spinning forever.
      addNativePlayerListener("onSubtitleSearchRequested", (payload) => {
        const session = sessionRef.current;
        if (!session) return;
        void handleSubtitleSearch(session, payload.language);
      }),

      addNativePlayerListener("onSubtitleDownloadRequested", (payload) => {
        const session = sessionRef.current;
        if (!session) return;
        void handleSubtitleDownload(session, payload.resultId);
      }),

      addNativePlayerListener("onTrackSelectionRequested", (payload) => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad) return;
        if (payload.kind === "audio") {
          rememberSeriesSelection(
            session,
            "audio",
            payload.jellyfinIndex,
            settingsRef.current,
          );
          void handleAudioSelection(
            session,
            payload.jellyfinIndex,
            payload.positionSec,
          );
        } else {
          // A manual pick takes ownership back from the mute automation, but
          // only when it had something to own: a pick made before the feature
          // ever acted must not disable it for the rest of the item.
          if (
            session.autoSubtitle.appliedIndex !== null ||
            session.autoSubtitle.carriedTrack !== null
          ) {
            session.autoSubtitle = {
              ...INITIAL_AUTO_SUBTITLE_STATE,
              released: true,
            };
          }
          // It also answers a mute still waiting to be evaluated.
          if (session.isMuted) session.autoSubtitleWasMuted = true;
          rememberSeriesSelection(
            session,
            "subtitle",
            payload.jellyfinIndex,
            settingsRef.current,
          );
          void handleSubtitleSelection(
            session,
            payload.jellyfinIndex,
            payload.positionSec,
          );
        }
      }),

      addNativePlayerListener("onMuteStateChanged", (payload) => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad) return;
        handleMuteChanged(session, payload.muted, payload.positionSec);
      }),

      addNativePlayerListener("onNextEpisodeRequested", (payload) => {
        const session = sessionRef.current;
        // awaitingLoad guard: the outgoing stream can reach EOF during an
        // in-place swap and re-request the next episode — advancing twice.
        if (!session || session.awaitingLoad) return;
        session.positionMs = payload.positionSec * 1000;
        if (syncRef.current.enabled) {
          void syncRef.current.requestNext().catch(() => {});
          return;
        }
        const next = nextItemRef.current;
        if (!next) {
          void dismissNativePlayer();
          return;
        }
        const currentSettings = settingsRef.current;
        const isAutoplay = payload.reason === "countdown";
        if (isAutoplay) {
          // A countdown fired twice for one session (before the swap lands)
          // is one autoplay, not two.
          if (countdownAdvancedRef.current.has(session)) return;
          countdownAdvancedRef.current.add(session);
          // Native only counts down on a payload that allowed autoplay, so
          // the prompt has had its say; only autoplay itself may refuse.
          if (!(currentSettings?.autoPlayNextEpisode ?? false)) {
            void dismissNativePlayer();
            return;
          }
          recordStillWatchingAutoplay();
        } else {
          // A deliberate tap, "Continue watching" included, starts a new
          // session.
          resetStillWatchingSession();
        }
        // Recorded before the swap, so the next episode's prompt is decided
        // with this autoplay counted; taken back when the swap does not take.
        const onSwapSettled = () => {
          if (sessionRef.current !== session) return;
          // Still on the episode that ended: a later countdown on this
          // session is a real request again, and no autoplay happened.
          countdownAdvancedRef.current.delete(session);
          if (isAutoplay) revertStillWatchingAutoplay();
        };
        playAdjacentItem(session, next).then(onSwapSettled, (error) => {
          // A swap that throws would otherwise leave the session marked as
          // advanced, and every later countdown on it ignored.
          logAndCaptureError("NativePlayer next episode swap failed", error, {
            itemId: next.Id,
          });
          onSwapSettled();
        });
      }),

      addNativePlayerListener("onPreviousEpisodeRequested", (payload) => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad) return;
        session.positionMs = payload.positionSec * 1000;
        if (syncRef.current.enabled) {
          void syncRef.current.requestPrevious().catch(() => {});
          return;
        }
        const previous = previousItemRef.current;
        if (!previous) return;
        resetStillWatchingSession();
        void playAdjacentItem(session, previous);
      }),

      addNativePlayerListener("onEpisodeSelected", (payload) => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad || !payload.itemId) return;
        session.positionMs = payload.positionSec * 1000;
        if (syncRef.current.enabled) {
          void syncRef.current
            .playItems([payload.itemId], 0, 0)
            .catch(() => {});
          return;
        }
        void (async () => {
          let target: BaseItemDto | undefined;
          if (session.offline) {
            target = downloadUtils.getDownloadedItemById(payload.itemId)
              ?.item as BaseItemDto | undefined;
          } else if (apiRef.current) {
            const res = await getLibraryApi(apiRef.current)
              .getItem({ itemId: payload.itemId, userId: userRef.current?.Id })
              .catch(() => null);
            target = res?.data;
          }
          if (!target) return;
          resetStillWatchingSession();
          await playAdjacentItem(session, target);
        })();
      }),

      addNativePlayerListener("onQualitySelected", (payload) => {
        const session = sessionRef.current;
        if (!session || session.awaitingLoad || session.offline) return;
        // "Auto" stays Auto, measured by the re-negotiation.
        const requested = fromNativeQualityIndex(payload.bitrateValue);
        if (requested === session.bitrateValue) return;
        // The user's pick goes first: this stream stops adapting while it is
        // asked for, and adapts again only if it could not start.
        const { adaptive } = session;
        session.adaptive = undefined;
        void replaceStream(session, {
          bitrateValue: requested,
          positionTicks: msToTicks(payload.positionSec * 1000),
        }).then((replaced) => {
          if (replaced || sessionRef.current !== session) return;
          session.adaptive = adaptive;
          adaptive?.swapFailed(Date.now());
        });
      }),

      addNativePlayerListener("onSubtitleScaleChange", (payload) => {
        const session = sessionRef.current;
        if (!session) return;
        // Global setting, same as the JS player's in-menu subtitle scale.
        // Native already applied it live on the engine.
        updateSettings({ subtitleSize: payload.scale });
      }),

      addNativePlayerListener("onOrientationChangeRequested", (payload) => {
        if (!sessionRef.current) return;
        // The in-player rotate button. The VC flipped its own mask, but when
        // the landscape-on-open setting armed a window-level
        // expo-screen-orientation lock, that mask outvotes the VC — re-lock
        // it to the requested orientation so the rotation actually happens.
        const orientation =
          payload.orientation === "portrait"
            ? OrientationLock.PORTRAIT_UP
            : OrientationLock.LANDSCAPE;
        playerOrientationRef.current = orientation;
        void lockOrientation(orientation);
      }),

      addNativePlayerListener("onSpeedChange", (payload) => {
        // Persist like the JS player's plain speed rows (scope "all") so the
        // next stream load resolves the same speed instead of a stale one.
        const session = sessionRef.current;
        const currentSettings = settingsRef.current;
        if (!session || session.awaitingLoad || !currentSettings) return;
        if (syncRef.current.enabled) {
          void nativePlayerSetSpeed(1);
          return;
        }
        updatePlaybackSpeedSettings(
          payload.speed,
          PlaybackSpeedScope.All,
          session.item,
          currentSettings,
          updateSettings,
        );
      }),

      addNativePlayerListener("onPictureInPictureChange", (payload) => {
        nativePipRef.current = payload.isActive;
        // Informational; reporting continues off onProgress either way.
      }),

      addNativePlayerListener("onPlayerScreenChange", ({ isShown }) => {
        if (!sessionRef.current) return;
        screenAwayRef.current = !isShown;
        if (isShown) returnForItemRef.current = null;
        // The page turns freely while the player is away, and the player takes
        // its own orientation back with its screen.
        if (!isShown) void unlockOrientation();
        else if (playerOrientationRef.current !== undefined)
          void lockOrientation(playerOrientationRef.current);
      }),

      addNativePlayerListener("onError", (payload) => {
        const session = sessionRef.current;
        // The error stops the video and its card waits for a tap, with no play
        // state on iOS or ExoPlayer. A video that plays on is held again by
        // its next play state.
        holdInactivity(false);
        logAndCaptureError("NativePlayer playback error", payload.error, {
          container: session?.stream?.mediaSource?.Container,
          transcoding: !!session?.stream?.mediaSource?.TranscodingUrl,
          offline: session?.offline,
          itemType: session?.item?.Type,
        });
      }),

      addNativePlayerListener("onPlaybackEnded", (payload) => {
        const session = sessionRef.current;
        // The outgoing stream's end during an in-place swap arrives here
        // first and its dismiss right behind it; the tracked position has to
        // survive intact for the teardown of a session whose own onLoad has
        // not arrived (resolveTeardownReport).
        if (!session || session.awaitingLoad) return;
        session.positionMs = payload.positionSec * 1000;
        session.cachedToEnd = true;
        if (
          syncRef.current.enabled &&
          session.isReady &&
          session.syncPlaylistItemId === syncRef.current.currentPlaylistItemId
        )
          syncRef.current.notifyEnded(session.syncPlaylistItemId);
      }),

      addNativePlayerListener("onDismiss", (payload) => {
        syncBufferingReporter.reset();
        const session = sessionRef.current;
        if (!session) return;
        nativePipRef.current = false;
        lastDismissalRef.current = { session, reason: payload.reason };
        // The swap still being prepared goes with its player, but for another
        // item after the end of the stream (continuesAfterStreamEnd).
        if (payload.reason !== "playbackEnded") preparationRef.current?.abort();
        // Closing the player is not leaving the group: only Leave is.
        if (syncRef.current.enabled && payload.reason !== "programmatic")
          void syncRef.current.stopWatching().catch(() => {});
        void teardownSession(session, payload.positionSec);
      }),
      // The output sheet handed the video off: the player closes and the remote player opens on the TV where it
      // paused, or it plays on when nothing can go.
      addNativePlayerListener(
        "onCastHandOffRequested",
        ({ positionSec, itemId, wasPlaying = true }) => {
          const session = sessionRef.current;
          const currentApi = apiRef.current;
          const userId = userRef.current?.Id;
          const target = remoteTarget();
          const request = {
            // None known is none named, whichever way the player said it.
            itemId: itemId ?? undefined,
            session,
            inSyncPlay: syncRef.current.enabled,
            receiverConnected: target.state === "connected",
            wasPlaying,
          };
          if (
            !session ||
            !currentApi ||
            !userId ||
            !target.target ||
            !mayHandOff(request)
          ) {
            if (stepAfterRefusal(request).kind === "resume")
              void nativePlayerPlay();
            return;
          }
          // A later hand-off or play, a group joined or another account by then: nothing goes to the TV.
          const choice = choosePlay();
          // Read as the player starts closing: a play this player is asked for while it closes (another Jellyfin
          // client's) owns the screen, and the play choice does not count it.
          const token = playRequestTokenRef.current;
          // Until the hand-off closes the player itself, a player closed or moved to another item is the user's.
          let closing = false;
          void handOffToRemote(
            {
              api: currentApi,
              userId,
              store,
              t,
              inGroup: () => syncRef.current.enabled,
              closeLocalPlayer: async () => {
                closing = true;
                // A dismissal that fails still hands off: native refuses the remote screen over a player still up,
                // which the failure below then says.
                await dismissNativePlayer().catch((error) =>
                  writeErrorLog(
                    "Cast hand-off: the player did not close",
                    error,
                  ),
                );
                await waitForClosingNativePlayer();
              },
            },
            session,
            positionSec,
            target.target,
            () =>
              !isLatestPlayChoice(choice) ||
              token !== playRequestTokenRef.current ||
              syncRef.current.enabled ||
              userRef.current?.Id !== userId ||
              (!closing && sessionRef.current !== session),
          ).then((result) => {
            if (result.localKept) {
              // Stopped with the player up: a failure says why and plays on, as at a refusal. A stale one leaves the
              // player to what overtook it (a later hand-off, a play from elsewhere), as develop's did.
              if (result.status !== "failed" || sessionRef.current !== session)
                return;
              void nativePlayerShowNotice(result.message);
              const step = stepAfterRefusal({
                ...request,
                inSyncPlay: syncRef.current.enabled,
              });
              if (step.kind === "resume") void nativePlayerPlay();
              return;
            }
            // The local player is gone: a remote screen that could not open is said here.
            if (result.status === "failed")
              Alert.alert(t("player.client_error"), result.message);
          });
        },
      ),
    ];

    // Listeners replaced while a stall lasts: the cleanup stopped looking at
    // it, these listeners look on, from the session's own state.
    const current = sessionRef.current;
    if (
      current?.adaptive &&
      !current.awaitingLoad &&
      current.isBuffering &&
      current.isPlaying
    ) {
      watchStall(current);
    }

    return () => {
      for (const subscription of subscriptions) {
        subscription?.remove();
      }
      const session = sessionRef.current;
      if (session?.stallWatch) {
        clearInterval(session.stallWatch);
        session.stallWatch = undefined;
      }
    };
  }, [
    buildProgressInfo,
    reportNativeProgress,
    applySubtitleSelection,
    applyLocalSubtitleSelection,
    syncPlayerAudioTracks,
    handleAudioSelection,
    handleSubtitleSelection,
    handleSubtitleSearch,
    handleSubtitleDownload,
    handleMuteChanged,
    evaluateAutoSubtitle,
    playAdjacentItem,
    pushTrackMenus,
    replaceStream,
    teardownSession,
    downloadUtils,
    updateSettings,
    lockOrientation,
    unlockOrientation,
    syncBufferingReporter,
    holdInactivity,
    store,
    t,
  ]);

  // MARK: - Remote control (Jellyfin WebSocket)

  // Server-initiated "Play me this item". Moved here from WebSocketProvider so
  // the native/route decision lives next to the session logic. Falls back to
  // the JS route when the native player declines.
  useEffect(
    () =>
      subscribe("Play", async (data: unknown, message) => {
        if (message.receivedInBackground || !canPlayRemotely()) return;
        const video = await receiveRemotePlay(data, {
          subscribe,
          isInGroup: () => syncRef.current.enabled,
          onSongs: supersedePlayRequest,
        });
        if (!video) return;
        const { req, item } = video;
        if (syncRef.current.enabled && !req.offline) {
          video.opened();
          void syncRef.current
            .playItems([req.itemId], 0, req.playbackPositionTicks || 0)
            .catch(() => {});
          return;
        }
        // Someone chose this play, from another client: a new session.
        resetStillWatchingSession();
        // A play chosen after this one, here or remotely, owns playback.
        const choice = currentPlayChoice();
        void (async () => {
          // The remote player is no player of this phone, and native presents one at a time: it goes first, as for
          // Play here, its play forgotten so that nothing on its way opens it again.
          if (store.get(remotePlayAtom) || store.get(remoteForeignAtom)) {
            const token = playRequestTokenRef.current;
            forgetRemotePlay(store);
            await dismissNativePlayer();
            await waitForClosingNativePlayer();
            // Stopped, or overtaken by a later play, while the remote player closed.
            if (
              token !== playRequestTokenRef.current ||
              !isLatestPlayChoice(choice)
            )
              return;
          }
          // The WS Play path must pick the same player the play button would.
          const useNative = isNativeChromeActive(settingsRef.current);
          const presented =
            useNative &&
            (await presentFromRequest(req, { item, remotePlay: true }));
          if (!presented) {
            // A player still on its session declined it: refused now, or
            // closing that player a moment later would open the item.
            if (sessionRef.current && isNativePlayerPresented()) return;
            const token = playRequestTokenRef.current;
            // iOS keeps a closing player presented through its fade-out, so
            // wait it out first, as a native present does.
            await closePlayerScreens(store);
            await waitForClosingNativePlayer();
            if (!isLatestPlayChoice(choice)) return;
            // A native player asked for since owns playback too: a SyncPlay
            // group start presents one with no play choice.
            if (token !== playRequestTokenRef.current) return;
            // Never stack the JS route under a still-presented native player.
            if (isNativePlayerPresented()) return;
            if (!canPlayRemotely()) return;
            openPlayerPage(req);
          }
        })().finally(video.opened);
      }),
    [subscribe, presentFromRequest, store, supersedePlayRequest],
  );

  // Remote control while the native player is up. The JS player route and a
  // native session are mutually exclusive, so handling these here cannot
  // double-handle with hooks/useWebsockets.
  //
  // Subscribed: the old single-slot lastMessage held only the newest frame
  // and a command could be overwritten before the effect ran — the remote
  // control looked like it worked and then quietly stopped.
  useEffect(() => {
    const handle = (
      command: string | undefined,
      args?: Record<string, any>,
    ) => {
      if (!command || !canHandleRemoteCommand(command)) return;
      const session = sessionRef.current;
      // A play still on its way gives way to a Stop sent after it: one waiting for a closing player, and one still
      // negotiating while the Stop closes the player it found.
      if (command === "Stop") supersedePlayRequest();
      if (!session) return;

      // From here on a Seek: a group moves together, a channel stays put.
      if (command === "Rewind" || command === "FastForward") {
        const durationMs = ticksToMs(
          getPlayingRunTimeTicks(session.item, session.stream.mediaSource),
        );
        const target = remoteSkipTargetMs(
          command,
          remoteSkipOriginMs(
            askedSeekRef.current,
            session,
            session.positionMs,
            durationMs,
          ),
          durationMs,
          settingsRef.current,
        );
        handle("Seek", { SeekPositionTicks: msToTicks(target) });
        return;
      }
      if (command === "Seek") {
        const ticks = Number(args?.SeekPositionTicks);
        if (Number.isFinite(ticks))
          askedSeekRef.current = askSeek(session, ticksToMs(ticks));
      }

      if (syncRef.current.enabled) {
        const sync = syncRef.current;
        switch (command) {
          case "PlayPause":
            void (
              session.isPlaying ? sync.requestPause() : sync.requestUnpause()
            ).catch(() => {});
            return;
          case "Pause":
            void sync.requestPause().catch(() => {});
            return;
          case "Unpause":
            void sync.requestUnpause().catch(() => {});
            return;
          case "Stop":
            void sync.requestStop().catch(() => {});
            return;
          case "Seek": {
            // A channel has nowhere to seek to, and the group's Seek would
            // reach every member.
            if (isLiveTvItem(session.item)) return;
            const ticks = Number(args?.SeekPositionTicks);
            if (Number.isFinite(ticks))
              void sync.requestSeek(ticks).catch(() => {});
            return;
          }
          case "NextTrack":
            void sync.requestNext().catch(() => {});
            return;
          case "PreviousTrack":
            void sync.requestPrevious().catch(() => {});
            return;
        }
      }

      switch (command) {
        case "PlayPause":
          session.askedPaused = !isPaused(session);
          void (session.askedPaused ? nativePlayerPause() : nativePlayerPlay());
          break;
        case "Pause":
          session.askedPaused = true;
          void nativePlayerPause();
          break;
        case "Unpause":
          session.askedPaused = false;
          void nativePlayerPlay();
          break;
        case "Stop":
          void dismissNativePlayer();
          break;
        case "ToggleMute":
          // Mutes the player, not the device: leaving the player while muted
          // must not strand the device at zero with nothing to restore it.
          void nativePlayerToggleMute();
          break;
        case "Seek": {
          const ticks = Number(args?.SeekPositionTicks);
          if (Number.isFinite(ticks)) {
            void nativePlayerSeekTo(ticksToSeconds(ticks));
          }
          break;
        }
        case "SetAudioStreamIndex": {
          const index = Number(args?.Index);
          if (Number.isFinite(index)) {
            void handleAudioSelection(
              session,
              index,
              session.positionMs / 1000,
              true,
            );
          }
          break;
        }
        case "SetSubtitleStreamIndex": {
          const index = Number(args?.Index);
          if (Number.isFinite(index)) {
            void handleSubtitleSelection(
              session,
              index,
              session.positionMs / 1000,
              true,
            );
          }
          break;
        }
        // Picked from another client: plays someone chose, new sessions.
        case "NextTrack":
        case "PreviousTrack": {
          const target =
            command === "NextTrack"
              ? nextItemRef.current
              : previousItemRef.current;
          if (!target) break;
          resetStillWatchingSession();
          void playAdjacentItem(session, target, true);
          break;
        }
        default:
          break;
      }
    };

    const unsubscribeGeneral = subscribe("GeneralCommand", (data: any) =>
      handle(data?.Name, data?.Arguments),
    );
    // Playstate carries its own payload flat rather than under Arguments.
    const unsubscribePlaystate = subscribe("Playstate", (data: any) =>
      handle(data?.Command, data),
    );
    return () => {
      unsubscribeGeneral();
      unsubscribePlaystate();
    };
  }, [
    subscribe,
    handleAudioSelection,
    handleSubtitleSelection,
    playAdjacentItem,
  ]);

  // Logout mid-playback tears the player down.
  useEffect(() => {
    if (!user && sessionRef.current) {
      void dismissNativePlayer();
    }
  }, [user]);

  // BackHandler for Android: hardware back button dismisses presented native player
  useEffect(() => {
    if (!isActive) return;
    const backSub = BackHandler.addEventListener("hardwareBackPress", () => {
      void dismissNativePlayer();
      return true;
    });
    return () => {
      backSub.remove();
    };
  }, [isActive]);

  const contextValue = useMemo(
    () => ({
      presentFromRequest,
      returnToPlayer,
      closePictureInPicture,
      isActive,
    }),
    [presentFromRequest, returnToPlayer, closePictureInPicture, isActive],
  );

  return (
    <NativePlayerContext.Provider value={contextValue}>
      {children}
      {/* The Android player overlays the current screen without navigating,
          so the layouts' <SystemBars hidden={false} /> stays mounted and
          react-native-edge-to-edge re-shows the bars on every bar-style
          re-apply, undoing NativePlayerSession's native hide(). Winning the
          SystemBars stack for the session's lifetime keeps them hidden. */}
      {isActive && Platform.OS === "android" && <SystemBars hidden />}
    </NativePlayerContext.Provider>
  );
};
