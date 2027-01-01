import { Ionicons } from "@expo/vector-icons";
import {
  type BaseItemDto,
  type MediaSourceInfo,
  type MediaStream,
  PlaybackOrder,
  PlaybackProgressInfo,
  RepeatMode,
} from "@jellyfin/sdk/lib/generated-client";
import { getLibraryApi, getSessionApi } from "@jellyfin/sdk/lib/utils/api";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { useIsFocused, useLocalSearchParams, useNavigation } from "expo-router";
import { useAtomValue } from "jotai";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  AppState,
  PixelRatio,
  Platform,
  StyleSheet,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import {
  runOnJS,
  useAnimatedReaction,
  useSharedValue,
} from "react-native-reanimated";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { AutoSubtitleNotice } from "@/components/video-player/controls/AutoSubtitleNotice";
import { Controls } from "@/components/video-player/controls/Controls";
import { Controls as TVControls } from "@/components/video-player/controls/Controls.tv";
import {
  HEADER_LAYOUT,
  ICON_SIZES,
} from "@/components/video-player/controls/constants";
import { PlayerProvider } from "@/components/video-player/controls/contexts/PlayerContext";
import { VideoProvider } from "@/components/video-player/controls/contexts/VideoContext";
import {
  useAutoSubtitlesOnMute,
  useMuteState,
} from "@/components/video-player/controls/hooks";
import {
  PlaybackSpeedScope,
  updatePlaybackSpeedSettings,
} from "@/components/video-player/controls/utils/playback-speed-settings";
import { VideoPlayerView } from "@/components/video-player/VideoPlayerView";
import {
  JELLYFIN_TICKS_PER_SECOND,
  STREAM_AUTHORIZATION,
} from "@/constants/Jellyfin";
import {
  AUTOPLAY_STARTED_INACTIVE_MS,
  NEXT_EPISODE_COUNTDOWN_MS,
  PAUSED_SEEK_TOLERANCE_MS,
  PROGRESS_REPORT_INTERVAL,
  REMOTE_SEEK_SETTLE_MS,
  UNREPORTED_END_MS,
} from "@/constants/Playback";
import useRouter from "@/hooks/useAppRouter";
import { useHaptic } from "@/hooks/useHaptic";
import { useLeavePlayer } from "@/hooks/useLeavePlayer";
import { useNetworkStatus } from "@/hooks/useNetworkStatus";
import { useOrientation } from "@/hooks/useOrientation";
import { usePlaybackManager } from "@/hooks/usePlaybackManager";
import usePlaybackSpeed from "@/hooks/usePlaybackSpeed";
import { usePlayerSpeed } from "@/hooks/usePlayerSpeed";
import { useInvalidatePlaybackProgressCache } from "@/hooks/useRevalidatePlaybackProgressCache";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useServerVersion } from "@/hooks/useServerVersion";
import { useWebSocket } from "@/hooks/useWebsockets";
import type {
  MpvOnErrorEventPayload,
  MpvOnPlaybackStateChangePayload,
  MpvOnProgressEventPayload,
  MpvPlayerViewRef,
  MpvVideoSource,
} from "@/modules";
import { getSystemVolumeAsync, setSystemVolume } from "@/modules/system-volume";
import { useDownload } from "@/providers/DownloadProvider";
import { DownloadedItem } from "@/providers/Downloads/types";
import { useInactivity } from "@/providers/InactivityProvider";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { OfflineModeProvider } from "@/providers/OfflineModeProvider";
import { getActivePlayerType, useSettings } from "@/utils/atoms/settings";
import { autoQualityLabel } from "@/utils/autoBitrateLabels";
import {
  type BitrateRequest,
  forcesOriginalFile,
  liveTvBitrateRequest,
  parseBitrateParam,
  withDefaultBitrate,
} from "@/utils/bitrate";
import {
  getJellyfinHeadersForUrl,
  hasHeaders,
  hasUrlLogin,
  isUrlForBaseUrl,
} from "@/utils/customHeaders";
import {
  type PausedRouteParams,
  pausedQuery,
  readPaused,
} from "@/utils/directPlayer/pausedParam";
import { useStopBeforeLeaving } from "@/utils/directPlayer/playerPage";
import {
  type AskedSeek,
  askSeek,
  remoteSkipOriginMs,
  remoteSkipTargetMs,
} from "@/utils/directPlayer/remoteCommands";
import { resolveRouteTrackIndexes } from "@/utils/directPlayer/routeTrackIndexes";
import {
  isPlaceholderTick,
  resolveSessionPositionTicks,
  resolveStartTicks,
} from "@/utils/directPlayer/sessionPosition";
import {
  readSubtitleDelay,
  type SubtitleDelayRouteParams,
  subtitleDelayQuery,
} from "@/utils/directPlayer/subtitleDelayParam";
import { receivesSubtitleFile } from "@/utils/directPlayer/subtitleFile";
import { createVolumeStepper } from "@/utils/directPlayer/volumeStepper";
import { isExpectedError } from "@/utils/errors";
import { withAcceptLanguageForUrl } from "@/utils/jellyfin/acceptLanguage";
import { autoBitrateOptions } from "@/utils/jellyfin/autoBitrateOptions";
import {
  getAdjacentStartTicks,
  getDefaultPlaySettings,
} from "@/utils/jellyfin/getDefaultPlaySettings";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { resolveMaxStreamingBitrate } from "@/utils/jellyfin/maxStreamingBitrate";
import { closeLiveStream } from "@/utils/jellyfin/media/closeLiveStream";
import { getStreamUrl } from "@/utils/jellyfin/media/getStreamUrl";
import { isLiveTvItem } from "@/utils/jellyfin/media/isLiveTvItem";
import { isPlayableItem } from "@/utils/jellyfin/media/isPlayableItem";
import { getPlayingRunTimeTicks } from "@/utils/jellyfin/mediaSourceVersion";
import {
  getPlayMethod,
  type PlayMethod,
  parseTranscodeReasons,
} from "@/utils/jellyfin/playMethod";
import {
  applyMpvSubtitleSelection,
  externalFilenameMatches,
  getExternalSubtitleUrl,
  getMpvAudioId,
  isBurnedInSubtitle,
  isImageBasedSubtitle,
  isPlayerAudioIndex,
  listedSubtitleIndex,
  type PlayerAudioTrack,
  playerAudioRowIndex,
  resolveAudioSwitch,
  serverAudioIndex,
  sourceListingSubtitle,
  withPlayerAudioTracks,
} from "@/utils/jellyfin/subtitleUtils";
import { logAndCaptureError, writeToLog } from "@/utils/log";
import { NativePlaybackReportQueue } from "@/utils/nativePlayer/playbackReportQueue";
import { onAppForeground } from "@/utils/onAppForeground";
import {
  getEffectiveSubtitleMarginY,
  getEffectiveSubtitleScale,
} from "@/utils/subtitles";
import {
  savedSubtitleFiles,
  savedSubtitleFor,
} from "@/utils/subtitles/savedSubtitles";
import {
  isLocalSubtitleIndex,
  localSubtitleIndex,
  SUBTITLES_OFF,
  toServerSubtitleIndex,
} from "@/utils/subtitles/subtitleIndex";
import {
  applySubtitleStyle,
  buildSubtitleStyle,
} from "@/utils/subtitles/subtitleStyle";
import { msToTicks, ticksToMs } from "@/utils/time";
import { useVideoSession } from "@/utils/videoSession";
import { generateDeviceProfile } from "../../../utils/profiles/native";

// Spec: utils/directPlayer/directPlayerPage.test.tsx. It cannot sit next to
// this file, Expo Router turns everything under app/ into a route.
export default function DirectPlayerPage() {
  const videoRef = useRef<MpvPlayerViewRef>(null);
  const user = useAtomValue(userAtom);
  const api = useAtomValue(apiAtom);
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const safeAreaInsets = useSafeAreaInsets();
  const { settings, updateSettings } = useSettings();
  // Decides where a matched alternate version starts, see
  // getAdjacentStartTicks. Whatever is cached will do: a server does not go
  // back a major version.
  const serverVersion = useServerVersion({
    staleTime: Number.POSITIVE_INFINITY,
  });

  const { width: windowWidth, height: windowHeight } = useWindowDimensions();

  const [isPlaybackStopped, setIsPlaybackStopped] = useState(false);
  // Mirror of isPlaybackStopped that is already set when a report is built.
  // The MPV view keeps the onProgress it was last rendered with, so a tick
  // already in flight when the user leaves would still report progress after
  // the "stopped" report and bring the session back on the server.
  const isPlaybackStoppedRef = useRef(false);
  const markPlaybackStopped = useCallback(() => {
    isPlaybackStoppedRef.current = true;
    setIsPlaybackStopped(true);
  }, []);
  const [showControls, _setShowControls] = useState(true);
  const [isPipMode, setIsPipMode] = useState(false);
  // Android: the app was left while playing, and a window may follow or not.
  const [isPipExpected, setIsPipExpected] = useState(false);
  const [aspectRatio] = useState<"default" | "16:9" | "4:3" | "1:1" | "21:9">(
    "default",
  );
  const [isZoomedToFill, setIsZoomedToFill] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  // Mirror of isPlaying that is already correct when a report is built.
  // setIsPlaying only applies on the next render, so an MPV progress tick that
  // was already in flight when the user paused would carry the pre-transition
  // value, and MPV stops ticking while paused, so nothing would correct it.
  const isPlayingRef = useRef(false);
  const [isBuffering, setIsBuffering] = useState(true);
  // What the player last said of its loading. A tick or a play event can come
  // before the first image: neither ends the loader while this is true.
  const nativeLoadingRef = useRef(false);
  const [isVideoLoaded, setIsVideoLoaded] = useState(false);
  const [tracksReady, setTracksReady] = useState(false);
  // A ready event names no stream, so one left over from the previous stream
  // can set tracksReady before the new file is open: the count makes each
  // event read mpv's audio tracks again.
  const [readyEvents, setReadyEvents] = useState(0);
  const [hasPlaybackStarted, setHasPlaybackStarted] = useState(false);
  const [showTechnicalInfo, setShowTechnicalInfo] = useState(false);

  // TV audio/subtitle selection state (tracks current selection for dynamic changes)
  const [currentAudioIndex, setCurrentAudioIndex] = useState<
    number | undefined
  >(undefined);
  const [currentSubtitleIndex, setCurrentSubtitleIndex] = useState<number>(-1);

  // Device output volume plus the player's own mute, combined. Reported to the
  // server and consumed by the automatic subtitle feature below.
  const { isMuted, toggleMute, reapplyPlayerMute } = useMuteState({
    playerRef: videoRef,
  });

  const progress = useSharedValue(0);
  // The stream MPV has reported a position from. While it is not the current
  // one, `progress` is not a playback position (it is reset when an item
  // loads, and the controls seed it for the scrubber) and the session is where
  // it was told to start. Compared by identity, not by URL: every fetch sets a
  // new stream object and takes the MPV view off screen while it runs, so the
  // view that comes back loads from the start position again even when the
  // URL is the same (a downloaded file, a remote path).
  const livePositionStreamRef = useRef<Stream | null>(null);
  // The last seek asked for: a remote skip that follows at once adds to it.
  const askedSeekRef = useRef<AskedSeek | null>(null);
  // The last seek asked for while paused. mpv lands on the keyframe before it,
  // and a next step counted from there would drift further with every press.
  // `landedAt` is when it landed, Infinity while the player still loads.
  const pausedSeekRef = useRef<
    (AskedSeek & { landedAt: number; landedMs?: number }) | null
  >(null);
  // The last position the player itself reported. `progress` also takes what
  // the controls write: a seek's target, or where the route says to start.
  const reportedPositionRef = useRef<{
    stream: Stream;
    ms: number;
    /** When, in ms since the epoch. */
    at: number;
  } | null>(null);
  const isSeeking = useSharedValue(false);
  const cacheProgress = useSharedValue(0);
  const downloadUtils = useDownload();
  // Call directly instead of useMemo - the function reference doesn't change
  // when data updates, only when the provider initializes
  const downloadedFiles = downloadUtils.getDownloadedItems();

  // Inactivity timer controls (TV only)
  const { pauseInactivityTimer, resumeInactivityTimer } = useInactivity();

  const revalidateProgressCache = useInvalidatePlaybackProgressCache();

  const lightHapticFeedback = useHaptic("light");

  const setShowControls = useCallback((show: boolean) => {
    _setShowControls(show);
    lightHapticFeedback();
  }, []);

  const routeParams = useLocalSearchParams<
    {
      itemId: string;
      audioIndex: string;
      subtitleIndex: string;
      mediaSourceId: string;
      bitrateValue: string;
      offline: string;
      /** Playback position in ticks. */
      playbackPosition?: string;
      /** The path of the saved subtitle selected for playback. */
      subtitlePath?: string;
    } & SubtitleDelayRouteParams &
      PausedRouteParams
  >();
  const {
    itemId,
    audioIndex: audioIndexStr,
    subtitleIndex: subtitleIndexStr,
    mediaSourceId,
    bitrateValue: bitrateValueStr,
    offline: offlineStr,
    playbackPosition: playbackPositionFromUrl,
    subtitlePath,
  } = routeParams;
  // Whether the viewer paused this item: a stream asked for again (another
  // quality or track, a new server address) opens paused then. Not the
  // opposite of isPlaying, which is false too while the first one loads.
  const pausedRef = useRef(readPaused(routeParams));
  const getIsPaused = useCallback(() => pausedRef.current, []);
  // The viewer paused, or sought while paused, here or from another device.
  // isPlaying alone can't tell: the engines pause at the end by themselves.
  const [staysPaused, setStaysPaused] = useState(() => readPaused(routeParams));
  const setPlaying = useCallback((playing: boolean, isRequested = true) => {
    isPlayingRef.current = playing;
    if (playing) pausedSeekRef.current = null;
    // Not for a play that a newer pause already replaced (only mpv says so).
    if (playing && isRequested) setStaysPaused(false);
    // A drag of the slider pauses the player too, and plays on by itself.
    if (playing || !isSeeking.get()) pausedRef.current = !playing;
    setIsPlaying(playing);
  }, []);
  // What the player last said of a stream that opens paused, until its file is
  // open: the page takes that on then. Null for any other stream.
  const openingRef = useRef<{ paused: boolean } | null>(null);
  // The stream whose file is open.
  const openStreamRef = useRef<Stream | null>(null);
  const { lockOrientation, unlockOrientation } = useOrientation();
  // A video is on screen for as long as this page is: the music player reads
  // it to leave a remote's shuffle or repeat command to the video.
  useVideoSession();
  const [reportQueue] = useState(() => new NativePlaybackReportQueue());

  const offline = offlineStr === "true";

  // A route that names no quality (a Play command from another client, a Top
  // Shelf tile) plays at the default one. Auto stays Auto in the route, so
  // every stream asked for, the next episode's included, is asked at what the
  // connection measures then.
  const bitrateValue = withDefaultBitrate(
    parseBitrateParam(bitrateValueStr),
    settings.defaultBitrate,
  );

  const [item, setItem] = useState<BaseItemDto | null>(null);
  // What this item plays at: live TV whose route names no quality plays
  // uncapped, whatever the default. A swap of the same item carries it; the
  // next and previous items carry the route's own.
  const effectiveBitrateValue = withDefaultBitrate(
    liveTvBitrateRequest(item, parseBitrateParam(bitrateValueStr)),
    settings.defaultBitrate,
  );

  const routeStartTicks = resolveStartTicks(
    playbackPositionFromUrl,
    item?.UserData?.PlaybackPositionTicks,
    item,
  );

  // A subtitle refresh reuses the fetch callback and remounts the player.
  // Snapshot the latest route position per stream so 30s route writebacks
  // leave the active videoSource and playback reports alone.
  const latestStartTicksRef = useRef(routeStartTicks);
  useEffect(() => {
    latestStartTicksRef.current = routeStartTicks;
  }, [routeStartTicks]);

  const [downloadedItem, setDownloadedItem] = useState<DownloadedItem | null>(
    null,
  );
  const [itemStatus, setItemStatus] = useState({
    isLoading: true,
    isError: false,
  });

  // Playback manager for progress reporting and adjacent items
  const playbackManager = usePlaybackManager({ item, isOffline: offline });
  const { nextItem, previousItem } = playbackManager;
  const { isConnected } = useNetworkStatus();

  // usePlaybackManager returns a new object on every render, so the reporters
  // below cannot list it as a dependency without being rebuilt constantly.
  // Mirror the manager instead: it closes over connectivity and the
  // api, and a handler captured while either was different would keep
  // reporting through the stale one for the rest of playback.
  const managerRef = useRef(playbackManager);
  useEffect(() => {
    managerRef.current = playbackManager;
  });
  const reportProgress = useCallback(
    (session: Stream, info: PlaybackProgressInfo) => {
      const manager = managerRef.current;
      manager.saveLocalPlaybackProgress(info);
      void reportQueue
        .enqueue(
          session,
          "progress",
          info,
          manager.reportRemotePlaybackProgress,
        )
        .catch(() => {});
    },
    [reportQueue],
  );

  const { audioIndex, subtitleIndex } = resolveRouteTrackIndexes({
    audioIndex: audioIndexStr,
    subtitleIndex: subtitleIndexStr,
    offline,
    downloaded: downloadedItem?.userData,
  });

  // Initialize TV audio/subtitle indices from URL params.
  // No undefined guard: when a new episode's URL omits audioIndex, reset to
  // undefined (media default) rather than leaking the previous episode's track.
  useEffect(() => {
    setCurrentAudioIndex(audioIndex);
  }, [audioIndex]);

  useEffect(() => {
    setCurrentSubtitleIndex(subtitleIndex);
  }, [subtitleIndex]);

  // Get the playback speed for this item based on settings
  const { playbackSpeed: initialPlaybackSpeed } = usePlaybackSpeed(
    item,
    settings,
  );
  const {
    speed: currentPlaybackSpeed,
    pickSpeed,
    onEngineLoad: applySpeed,
  } = usePlayerSpeed(videoRef, item?.Id, initialPlaybackSpeed);

  // Speed held during a long press. Applied to the player only, so it is
  // never written to the per media or per show settings
  const speedBeforeHoldRef = useRef<number | null>(null);

  // Handler for changing playback speed
  const handleSetPlaybackSpeed = useCallback(
    async (speed: number, scope: PlaybackSpeedScope) => {
      // A deliberate speed choice wins over a transient hold
      speedBeforeHoldRef.current = null;

      // Update settings based on scope
      updatePlaybackSpeedSettings(
        speed,
        scope,
        item ?? undefined,
        settings,
        updateSettings,
      );

      await pickSpeed(speed);
    },
    [item, settings, updateSettings, pickSpeed],
  );

  // Seconds, mpv's sub-delay: positive shows the subtitles later. Per item, as
  // in the native player: a reload of the same item carries it in the route.
  const [subtitleDelay, setSubtitleDelay] = useState(() =>
    readSubtitleDelay(routeParams),
  );
  // The TV sheet retains callbacks and can ask for a reload before the
  // render for a delay pick commits.
  const subtitleDelayRef = useRef({ itemId, seconds: subtitleDelay });
  useLayoutEffect(() => {
    if (subtitleDelayRef.current.itemId === itemId) return;
    subtitleDelayRef.current = { itemId, seconds: 0 };
    setSubtitleDelay(0);
    // Another item plays, whatever the last one was doing.
    pausedRef.current = false;
    setStaysPaused(false);
  }, [itemId]);
  const getSubtitleDelay = useCallback(
    () =>
      subtitleDelayRef.current.itemId === itemId
        ? subtitleDelayRef.current.seconds
        : 0,
    [itemId],
  );
  const handleSubtitleDelayChange = useCallback(
    async (seconds: number) => {
      if (subtitleDelayRef.current.itemId !== itemId) return;
      subtitleDelayRef.current.seconds = seconds;
      setSubtitleDelay(seconds);
      await videoRef.current?.setSubtitleDelay?.(seconds);
    },
    [itemId],
  );
  // ExoPlayer has no subtitle delay, so its menus leave the entry out, as the
  // native player does on that engine.
  const onSubtitleDelayChange =
    getActivePlayerType(settings) === "mpv"
      ? handleSubtitleDelayChange
      : undefined;

  const holdSpeed = settings?.holdToSpeedRate ?? 2.0;
  const handleHoldSpeedStart = useCallback(async () => {
    if (speedBeforeHoldRef.current !== null) return;
    speedBeforeHoldRef.current = currentPlaybackSpeed;
    await videoRef.current?.setSpeed?.(holdSpeed);
  }, [currentPlaybackSpeed, holdSpeed]);

  const handleHoldSpeedEnd = useCallback(async () => {
    const previousSpeed = speedBeforeHoldRef.current;
    if (previousSpeed === null) return;
    speedBeforeHoldRef.current = null;
    await videoRef.current?.setSpeed?.(previousSpeed);
  }, []);

  // A new item applies its own speed, so a release afterwards must not
  // restore the previous item's
  useEffect(() => {
    speedBeforeHoldRef.current = null;
  }, [item?.Id]);

  useEffect(() => {
    const fetchItemData = async () => {
      setItemStatus({ isLoading: true, isError: false });
      try {
        let fetchedItem: BaseItemDto | null = null;
        if (offline && !Platform.isTV) {
          const data = downloadUtils.getDownloadedItemById(itemId);
          if (data) {
            fetchedItem = data.item as BaseItemDto;
            setDownloadedItem(data);
          }
        } else {
          // Guard against api being null (e.g., during logout)
          if (!api) {
            setItemStatus({ isLoading: false, isError: false });
            return;
          }
          const res = await getLibraryApi(api).getItem({
            itemId,
            userId: user?.Id,
          });
          fetchedItem = res.data;
        }
        setItem(fetchedItem);
        setItemStatus({ isLoading: false, isError: false });
      } catch (error) {
        logAndCaptureError("Failed to fetch item for player", error, {
          offline,
        });
        setItemStatus({ isLoading: false, isError: true });
      }
    };

    if (itemId) {
      setItem(null);
      setDownloadedItem(null);
      // Clear the previous episode's stream so the loader gate stays closed
      // until the new item's stream resolves (avoids a stale MPV source frame).
      setTracksReady(false);
      setStream(null);
      // Scope the started flag and the position to the item being played. The
      // component is reused across an in-place item switch, and both are read
      // by the progress report below: left as-is, the new item is reported at
      // the previous one's position before its own playback has even started.
      setHasPlaybackStarted(false);
      progress.set(0);
      livePositionStreamRef.current = null;
      fetchItemData();
    }
  }, [itemId, offline, api, user?.Id, progress]);

  // Lock orientation based on user settings
  useEffect(() => {
    if (settings?.defaultVideoOrientation) {
      lockOrientation(settings.defaultVideoOrientation);
    }

    return () => {
      unlockOrientation();
    };
  }, [settings?.defaultVideoOrientation, lockOrientation, unlockOrientation]);

  interface Stream {
    startTicks: number;
    startPaused: boolean;
    mediaSource: MediaSourceInfo;
    sessionId: string;
    url: string;
    requiredHttpHeaders?: Record<string, string>;
    /** What the server was asked for; none for a download. */
    bitrateValue?: BitrateRequest;
    maxStreamingBitrate?: number;
  }

  const [stream, setStream] = useState<Stream | null>(null);
  const startedStream = useRef<Stream | null>(null);
  const pendingStart = useRef<{ stream: Stream; cancelled: boolean } | null>(
    null,
  );

  // The audio tracks mpv found, for a source that lists fewer (a server that
  // names tracks from the file name). Kept apart from `stream` so adding them
  // to the menus never reloads the player's source.
  const [playerAudioTracks, setPlayerAudioTracks] = useState<
    PlayerAudioTrack[]
  >([]);
  // mpv listed them, or will not (it failed to, or plays a download). An empty
  // list is one read before the file is open: more will come.
  const [audioTracksSettled, setAudioTracksSettled] = useState(false);
  useEffect(() => {
    if (!tracksReady || offline || !videoRef.current) {
      setPlayerAudioTracks([]);
      setAudioTracksSettled(tracksReady);
      return;
    }
    let cancelled = false;
    videoRef.current
      .getAudioTracks()
      .then((tracks) => {
        if (cancelled) return;
        setPlayerAudioTracks(tracks ?? []);
        if (tracks?.length) setAudioTracksSettled(true);
      })
      .catch(() => {
        if (!cancelled) setAudioTracksSettled(true);
      });
    return () => {
      cancelled = true;
    };
  }, [tracksReady, readyEvents, offline]);
  // What the menus and the audio switch read; the player source stays as is.
  const trackMediaSource = useMemo(
    () =>
      stream?.mediaSource &&
      withPlayerAudioTracks(stream.mediaSource, playerAudioTracks),
    [stream?.mediaSource, playerAudioTracks],
  );
  // A stream re-negotiated for a subtitle or a bitrate is asked for without
  // a track the server does not list (serverAudioIndex), so mpv starts it on
  // the default track: put it back on the selected one once the merged list
  // says which that is. A track the route carries by its position may be
  // listed by the server since, even in a list with nothing to merge: the
  // count of tracks mpv found tells. Each new list mpv gives puts it back on
  // the selected track: one may follow FILE_LOADED, where mpv goes back to the
  // stream's initial track, and setting the track it plays changes nothing.
  useEffect(() => {
    if (!tracksReady || currentAudioIndex === undefined) return;
    const index = playerAudioRowIndex(
      trackMediaSource,
      currentAudioIndex,
      playerAudioTracks.length,
    );
    if (index !== currentAudioIndex) {
      setCurrentAudioIndex(index);
      // The phone's controls read the route.
      router.setParams({ audioIndex: String(index) });
    }
    const target = resolveAudioSwitch(trackMediaSource, index);
    // A switch mpv refuses leaves it on the track it plays.
    if (!target.reload) {
      videoRef.current?.setAudioTrack?.(target.mpvId).catch(() => {});
    }
  }, [trackMediaSource, playerAudioTracks]);
  // A transcode carries only the track the server encoded into it, so a
  // track only mpv found falls back to the server's default, in the route
  // too: the phone's controls re-negotiate from it.
  useEffect(() => {
    if (
      stream?.mediaSource?.TranscodingUrl &&
      isPlayerAudioIndex(currentAudioIndex)
    ) {
      setCurrentAudioIndex(undefined);
      router.setParams({ audioIndex: "" });
    }
  }, [stream, currentAudioIndex]);
  const [streamStatus, setStreamStatus] = useState({
    isLoading: true,
    isError: false,
  });

  // The subtitle whose file is on its way. Dropped by a later pick, and with
  // the player it was made for: the next one applies the selection itself.
  const subtitlePickRef = useRef<AbortController | null>(null);
  const dropSubtitlePick = useCallback(() => {
    subtitlePickRef.current?.abort();
    subtitlePickRef.current = null;
  }, []);
  useEffect(() => dropSubtitlePick, [itemId, dropSubtitlePick]);

  // Ref to store the stream fetch function for refreshing subtitle tracks
  const refetchStreamRef = useRef<(() => Promise<Stream | null>) | null>(null);

  // Live TV opens a server-side live stream via autoOpenLiveStream. If it is
  // never closed, Jellyfin's M3U tuner limit fills up and every channel then
  // fails with "simultaneous stream limit has been reached". The effect below
  // is the one place that gives it back, once per negotiation: the stop report
  // no longer names it, since the server shares a channel's stream and a
  // second release cuts it for others.
  const apiRef = useRef(api);
  useEffect(() => {
    apiRef.current = api;
  }, [api]);

  // Read connectivity without making it a dependency of the start report: a
  // network flap mid-playback would otherwise fire a second PlaybackStart and
  // move the server session back to the position playback began at.
  const isConnectedRef = useRef(isConnected);
  useEffect(() => {
    isConnectedRef.current = isConnected;
  }, [isConnected]);

  // The item the player is on as of the last commit. The MPV view holds the
  // callbacks it was last rendered with, and on an in-place switch those close
  // over the outgoing item for both the loaded item and the route param, so
  // they agree with each other and pass a comparison between the two.
  const currentItemIdRef = useRef(itemId);
  // The item the route was last asked for, set by the phone controls before the
  // router: it shows an in-place switch a few renders later, and merges what is
  // written meanwhile into the next item's params.
  const routeItemIdRef = useRef(itemId);
  useEffect(() => {
    currentItemIdRef.current = itemId;
    routeItemIdRef.current = itemId;
  }, [itemId]);
  // The episode autoplay went on to, until it has played in the app.
  const autoPlayedItemIdRef = useRef<string | null>(null);

  /** Whether MPV has reported a position for the current stream. */
  const hasLivePosition = useCallback(
    () => !!stream && livePositionStreamRef.current === stream,
    [stream],
  );

  /** Position (ticks) a report carries: where MPV is once it has reported a
   * position for this stream, where the session starts until then. A stop or
   * progress report at 0 makes the server clear the item's resume point. */
  const getSessionPositionTicks = useCallback(
    () =>
      resolveSessionPositionTicks({
        hasLivePosition: hasLivePosition(),
        positionMs: progress.get(),
        startTicks: stream?.startTicks ?? latestStartTicksRef.current,
      }),
    [hasLivePosition, progress, stream],
  );

  const releaseLiveStream = useCallback(
    (liveStreamId: string | null) => {
      if (!liveStreamId || !apiRef.current || offline) return;
      // Best effort: a failed close must not break teardown. Nothing else
      // gives the reference back, the server only reaps a stream that a
      // progress report named, and none does: closeLiveStream retries a
      // close that got no answer.
      closeLiveStream(apiRef.current, liveStreamId).catch(() => {});
    },
    [offline],
  );

  // One release per negotiation. Keyed on the stream, not its LiveStreamId: a
  // shared channel keeps the same id across negotiations, and the server
  // counts each of them, so a stream negotiated again in place (a subtitle
  // refresh, a server URL change) still gives its reference back. stop()
  // releases the stream it ends, the effect cleanup the one a new stream
  // replaces or the player unmounts with: whichever comes first gives it back.
  const releasedStreamRef = useRef<Stream | null>(null);
  const releaseStream = useCallback(
    (negotiated: Stream | null) => {
      if (!negotiated || releasedStreamRef.current === negotiated) return;
      releasedStreamRef.current = negotiated;
      releaseLiveStream(negotiated.mediaSource?.LiveStreamId ?? null);
    },
    [releaseLiveStream],
  );

  useEffect(() => {
    return () => {
      if (stream) reportQueue.closeSession(stream);
      releaseStream(stream);
    };
  }, [stream, releaseStream, reportQueue]);

  // A decoder failure while the app is away waits for the viewer: no alert
  // opens from the background, and once playing nothing else says why the
  // window froze. Only for the stream that failed, still playing.
  const backgroundFailureRef = useRef<Stream | null>(null);
  useEffect(
    () =>
      onAppForeground(() => {
        const failed = backgroundFailureRef.current;
        backgroundFailureRef.current = null;
        if (!failed || failed !== stream || isPlaybackStoppedRef.current)
          return;
        Alert.alert(
          t("player.error"),
          t("player.an_error_occurred_while_playing_the_video"),
        );
      }),
    [stream, t],
  );

  useEffect(() => {
    // False once the page is left or the effect runs again (a new api on a
    // Wi-Fi change, a new quality): this run's answer, which Auto's measure
    // can hold up for seconds, then neither plays nor fails anything.
    let current = true;
    const fetchStreamData = async (): Promise<Stream | null> => {
      dropSubtitlePick();
      // A remote Stop can end playback with the page still up, when there is
      // no screen to go back to: a stopped page negotiates nothing more.
      if (isPlaybackStoppedRef.current) return null;
      setHasPlaybackStarted(false);
      setStreamStatus({ isLoading: true, isError: false });
      try {
        // Don't attempt to fetch stream data if item is not available
        if (!item?.Id) {
          console.log("Item not loaded yet, skipping stream data fetch");
          setStreamStatus({ isLoading: false, isError: false });
          return null;
        }

        // Ensure item matches the current itemId to avoid race conditions
        if (item.Id !== itemId) {
          setStreamStatus({ isLoading: false, isError: false });
          return null;
        }

        const startTicks = latestStartTicksRef.current;
        let result: Stream | null = null;
        if (offline && downloadedItem?.mediaSource) {
          const url = downloadedItem.videoFilePath;
          if (item) {
            result = {
              startTicks,
              startPaused: getIsPaused(),
              mediaSource: downloadedItem.mediaSource,
              sessionId: "",
              url: url,
            };
          }
        } else {
          // Validate required parameters before calling getStreamUrl
          if (!api) {
            console.warn("API not available for streaming");
            setStreamStatus({ isLoading: false, isError: true });
            return null;
          }
          if (!user?.Id) {
            console.warn("User not authenticated for streaming");
            setStreamStatus({ isLoading: false, isError: true });
            return null;
          }

          const maxStreamingBitrate = await resolveMaxStreamingBitrate(
            api,
            effectiveBitrateValue,
            autoBitrateOptions(settings),
          );
          if (!current || isPlaybackStoppedRef.current) return null;
          const res = await getStreamUrl({
            api,
            item,
            startTimeTicks: startTicks,
            userId: user.Id,
            // The server knows no track only mpv found. Any other index goes
            // through: it can come from a stream that lists more than the item.
            audioStreamIndex: serverAudioIndex(audioIndex),
            maxStreamingBitrate,
            forceOriginal: forcesOriginalFile(
              effectiveBitrateValue,
              settings,
              item,
            ),
            mediaSourceId: mediaSourceId,
            // A subtitle saved on the TV is no server stream: the stream
            // comes without one and the preload below plays the file.
            subtitleStreamIndex: toServerSubtitleIndex(subtitleIndex),
            // Match the device profile to the player that will render the
            // stream so the server picks a codec/container the player can
            // actually decode.
            deviceProfile: generateDeviceProfile({
              player: getActivePlayerType(settings),
              audioMode: settings.audioTranscodeMode,
            }),
            player: getActivePlayerType(settings),
          });
          if (!current || isPlaybackStoppedRef.current) {
            // The server opened it for a page that is gone, or for playback a
            // remote Stop ended meanwhile: nothing else closes it. After a
            // Stop the loader stays up: clearing it mounts the player again,
            // and it plays.
            releaseLiveStream(res?.mediaSource?.LiveStreamId ?? null);
            return null;
          }
          if (!res) {
            // Without flipping isError this path used to leave the loading
            // spinner up forever.
            logAndCaptureError("getStreamUrl returned no stream", null, {
              itemType: item.Type,
              player: getActivePlayerType(settings),
            });
            setStreamStatus({ isLoading: false, isError: true });
            return null;
          }
          const { mediaSource, sessionId, url, requiredHttpHeaders } = res;

          if (!sessionId || !mediaSource || !url) {
            logAndCaptureError("Stream response incomplete", null, {
              itemType: item.Type,
              player: getActivePlayerType(settings),
              hasSessionId: !!sessionId,
              hasMediaSource: !!mediaSource,
              hasUrl: !!url,
            });
            if (AppState.currentState === "active")
              Alert.alert(
                t("player.error"),
                t("player.failed_to_get_stream_url"),
              );
            setStreamStatus({ isLoading: false, isError: true });
            return null;
          }
          result = {
            startTicks,
            startPaused: getIsPaused(),
            mediaSource,
            sessionId,
            url,
            requiredHttpHeaders,
            bitrateValue: effectiveBitrateValue,
            maxStreamingBitrate,
          };
        }
        setTracksReady(false);
        openingRef.current = result?.startPaused ? { paused: true } : null;
        setStream(result);
        setStreamStatus({ isLoading: false, isError: false });
        return result;
      } catch (error) {
        if (!current || isPlaybackStoppedRef.current) return null;
        logAndCaptureError("Failed to fetch stream", error, {
          itemType: item?.Type,
          player: getActivePlayerType(settings),
          offline,
        });
        if (AppState.currentState === "active" && isExpectedError(error)) {
          // The server itself declined to produce a stream (NoCompatibleStream
          // and friends), or the item has none to give (a Book or a Season
          // that got here through a deep link or a remote Play command): say
          // so instead of only flipping the error state.
          Alert.alert(
            t("player.error"),
            item && !isPlayableItem(item)
              ? t("player.unsupported_item_type")
              : t("player.failed_to_get_stream_url"),
          );
        }
        setStreamStatus({ isLoading: false, isError: true });
        return null;
      }
    };

    // Store the fetch function in ref for use by refresh handler
    refetchStreamRef.current = fetchStreamData;
    fetchStreamData();
    return () => {
      current = false;
    };
  }, [
    itemId,
    mediaSourceId,
    effectiveBitrateValue,
    api,
    item,
    user?.Id,
    downloadedItem,
    offline,
    dropSubtitlePick,
  ]);

  useEffect(() => {
    // Gate on connectivity rather than on the offline flag: a downloaded item
    // played with the server reachable still reports progress and, since the
    // stop report is connectivity-based too, would otherwise close a session
    // it never opened, which the server's playback history then discards.
    if (!stream || !api || !isConnectedRef.current) return;
    // A new API can render with the outgoing stream before its Stop cleanup.
    if (startedStream.current === stream) return;
    const progressInfo = currentPlayStateInfo();
    if (!progressInfo) return;
    const pending = { stream, cancelled: false };
    pendingStart.current = pending;
    const start = {
      ...progressInfo,
      // This runs once the stream resolves, before MPV has produced a
      // frame: the live state still says paused at 0:00. Describe the
      // session that is starting instead, or the dashboard shows "paused at
      // 0:00" until the first progress tick.
      IsPaused: stream.startPaused,
      PositionTicks: stream.startTicks,
    };
    reportQueue
      .enqueue(stream, "start", start, async (playbackStartInfo, signal) => {
        if (pending.cancelled || isPlaybackStoppedRef.current) return;
        pendingStart.current = null;
        startedStream.current = stream;
        await getSessionApi(api).reportPlaybackStart(
          { playbackStartInfo },
          { signal },
        );
      })
      .catch((error) => {
        writeToLog(
          "ERROR",
          "reportPlaybackStart failed",
          error instanceof Error ? error.message : String(error),
        );
      });
    return () => {
      pending.cancelled = true;
    };
  }, [stream, api, reportQueue]);

  // "Still watching?" is up on the TV: only its answer may resume playback, not
  // a key, nor another device.
  const isAskingRef = useRef<boolean>(null);
  const togglePlay = async () => {
    if (isAskingRef.current) return;
    lightHapticFeedback();
    // Read the ref so two taps inside one render cycle don't both see the same
    // stale state and cancel each other out.
    const wasPlaying = isPlayingRef.current;
    setPlaying(!wasPlaying);
    if (wasPlaying) {
      setStaysPaused(true);
      await videoRef.current?.pause();
    } else {
      videoRef.current?.play();
    }
  };

  /** Not a toggle: Pause on a paused film must not play it. */
  const setPlayback = (playing: boolean) => {
    if (playing !== isPlayingRef.current) {
      void togglePlay();
      return;
    }
    // Not playing yet, but about to: the film opens paused from here on.
    if (!playing && !hasPlaybackStarted && !pausedRef.current) {
      if (openStreamRef.current === stream) setHasPlaybackStarted(true);
      else openingRef.current = { paused: true };
      setStaysPaused(true);
      setPlaying(false);
      void videoRef.current?.pause();
    }
  };

  /**
   * On Android the play button has the focus as the film opens, so a second OK
   * on the film lands on it: nothing to pause or play until the file is open.
   * By address: the same one handed again is not loaded again.
   */
  const pressPlayButton = () => {
    if (Platform.OS === "android" && openStreamRef.current?.url !== stream?.url)
      return;
    void togglePlay();
  };

  // Key of the last "stopped" report, to dedupe the double teardown. The
  // PlaySessionId when there is one, the item id otherwise (see stopKey below).
  const reportedStopRef = useRef<{ key: string; retry: boolean } | null>(null);

  const reportPlaybackStopped = useCallback(async () => {
    if (stream) reportQueue.closeSession(stream);
    // Stop carries the closing position even when Start is still queued.
    if (pendingStart.current?.stream === stream) {
      pendingStart.current.cancelled = true;
    }
    if (!item?.Id || !stream || !api || !isConnected) return;
    // Leaving the player reports "stopped" twice: once from the beforeRemove
    // listener (via stop()) and once from the unmount cleanup backstop. Dedupe
    // per session — not a plain boolean, since the component survives in-place
    // item switches and the next session must report again. Downloaded items
    // have no PlaySessionId, so fall back to the item id.
    const stopKey = stream.sessionId || item.Id;
    if (reportedStopRef.current?.key === stopKey) {
      // Unmount can precede even the first POST while it waits for Start.
      reportedStopRef.current.retry = true;
      return;
    }
    const stop = { key: stopKey, retry: false };
    reportedStopRef.current = stop;
    const currentTimeInTicks = getSessionPositionTicks();
    // Android suspends the queue's timeout in the background. Even the
    // previous episode's unanswered Stop can hold this position back.
    if (Platform.OS === "android" && AppState.currentState === "background") {
      reportQueue.cancelInFlight();
    }
    try {
      await reportQueue.enqueue(
        stream,
        "stop",
        {
          ItemId: item.Id,
          MediaSourceId: mediaSourceId,
          PositionTicks: currentTimeInTicks,
          PlaySessionId: stream.sessionId || undefined,
          // No LiveStreamId: releaseLiveStream gives the stream back when the
          // player unmounts or the stream changes. Named here, it is released
          // a second time, and a channel's stream is shared, so that cuts it
          // from under another device on the channel.
        },
        (playbackStopInfo, signal) =>
          getSessionApi(api).reportPlaybackStopped(
            { playbackStopInfo },
            { signal },
          ),
        () => stop.retry && reportedStopRef.current === stop,
      );
    } catch (error) {
      // Un-mark the session so a later teardown path can retry: e.g. a failed
      // report from a WebSocket remote-stop (player still mounted) must not
      // suppress the report when the user then navigates away. Callers are
      // fire-and-forget, so swallow instead of rethrowing unhandled.
      if (reportedStopRef.current === stop) {
        reportedStopRef.current = null;
      }
      writeToLog(
        "ERROR",
        "reportPlaybackStopped failed",
        error instanceof Error ? error.message : String(error),
      );
    }
  }, [
    api,
    item,
    mediaSourceId,
    stream,
    getSessionPositionTicks,
    isConnected,
    reportQueue,
  ]);

  const stop = useCallback(() => {
    // Update URL with final playback position before stopping
    if (AppState.currentState === "active") {
      router.setParams({
        playbackPosition: getSessionPositionTicks().toString(),
      });
    }
    reportPlaybackStopped();
    // A remote Stop leaves the page up when there is no screen to go back
    // to: the stream would otherwise stay held until the user leaves it.
    releaseStream(stream);
    // On Android nothing else closes the picture in picture window: a remote
    // Stop there left it up with the last frame once MPV was gone. Asked
    // without waiting for the window's event, which can still be on its way;
    // once only, or the page's removal could send the app back to Home.
    if (Platform.OS === "android" && !isPlaybackStoppedRef.current) {
      videoRef.current?.stopPictureInPicture().catch(() => {});
      // The native side stops watching for the window once asked to close it,
      // so no event says it closed: a page left up would keep its controls hidden.
      setIsPipMode(false);
    }
    markPlaybackStopped();
    // Synchronously destroy the mpv instance + decoder + surface buffers
    // BEFORE the screen unmounts. Otherwise the next screen (or the next
    // episode's player) mounts while the old 4K decoder is still alive,
    // causing OOM on low-RAM devices. Native stop() is idempotent so the
    // later React unmount cleanup is still safe.
    dropSubtitlePick();
    videoRef.current?.destroy().catch(() => {});
    // Pre-libmpv-1.0 used `stop()`:
    // videoRef.current?.stop();
    revalidateProgressCache();
    // Resume inactivity timer when leaving player (TV only)
    resumeInactivityTimer();
    // Release the keep-awake wakelock acquired during playback so it
    // doesn't follow us back to the home screen and block the TV
    // screensaver. activateKeepAwakeAsync() is tag-scoped to this module
    // and only released on the "paused" event; without this, navigating
    // away mid-play leaves FLAG_KEEP_SCREEN_ON set on the window.
    deactivateKeepAwake();
  }, [
    videoRef,
    reportPlaybackStopped,
    dropSubtitlePick,
    releaseStream,
    stream,
    markPlaybackStopped,
    getSessionPositionTicks,
    resumeInactivityTimer,
  ]);

  // Keep refs to the latest stop / stopped-report so the effects below don't
  // need these churning callbacks in their dependency arrays. Reporting
  // "stopped" from an effect cleanup that re-runs during playback (e.g. when
  // the 30s router.setParams position write mutates navigation state) caused a
  // spurious PlaybackStopped every URL_UPDATE_INTERVAL.
  const stopRef = useRef(stop);
  const reportPlaybackStoppedRef = useRef(reportPlaybackStopped);

  useEffect(() => {
    stopRef.current = stop;
    reportPlaybackStoppedRef.current = reportPlaybackStopped;
  }, [stop, reportPlaybackStopped]);

  // Report playback stopped only on a real source switch or unmount.
  // itemId (the route param) is listed alongside the loaded item so the report
  // runs in the same commit as an in-place switch, before the effect that
  // resets the shared position for the incoming item: keyed on item.Id alone,
  // the report could land a commit later and carry a position of zero.
  useEffect(() => {
    return () => {
      reportPlaybackStoppedRef.current();
    };
  }, [itemId, item?.Id, stream?.sessionId, mediaSourceId]);

  const isUnderNextFilm = useStopBeforeLeaving(stopRef, isPlaybackStoppedRef);

  const currentPlayStateInfo = useCallback(():
    | PlaybackProgressInfo
    | undefined => {
    if (!stream || !item?.Id) return;

    return {
      ItemId: item.Id,
      // Report the live selection so server-side session/resume state reflects
      // mid-playback track changes. Note: index 0 is valid (don't treat as
      // falsy); -1 means "off" and is reported as-is.
      AudioStreamIndex: serverAudioIndex(currentAudioIndex),
      SubtitleStreamIndex: listedSubtitleIndex(
        stream.mediaSource?.MediaStreams,
        currentSubtitleIndex,
      ),
      MediaSourceId: mediaSourceId,
      PositionTicks: getSessionPositionTicks(),
      // Read through the ref, not the isPlaying state: this is called from
      // handlers that may have been created before the last transition, and a
      // report must describe the state at the moment it is built.
      IsPaused: !isPlayingRef.current,
      PlayMethod: getPlayMethod(stream, offline),
      PlaySessionId: stream.sessionId,
      IsMuted: isMuted,
      // A channel has nowhere to seek to: other devices offer no bar for it.
      CanSeek: !isLiveTvItem(item),
      RepeatMode: RepeatMode.RepeatNone,
      PlaybackOrder: PlaybackOrder.Default,
    };
  }, [
    stream,
    item?.Id,
    currentAudioIndex,
    currentSubtitleIndex,
    mediaSourceId,
    getSessionPositionTicks,
    isMuted,
    offline,
  ]);

  // Report after the state commits. Deliberately excludes playbackManager:
  // usePlaybackManager returns a new object every render, which would fire this
  // on every render.
  useEffect(() => {
    if (!item?.Id || !stream || !hasPlaybackStarted) return;
    // Destroying the player emits a last paused event, which lands here: read
    // the ref so the transition report doesn't follow the "stopped" report.
    if (isPlaybackStoppedRef.current) return;
    // currentPlayStateInfo() returns undefined without a stream, and
    // reportPlaybackProgress dereferences its argument immediately. Read it
    // instead of casting so a gap between the item and its stream can't reject.
    const progressInfo = currentPlayStateInfo();
    if (!progressInfo) return;
    reportProgress(stream, progressInfo);
    // isPlaying is what makes a transition land here: currentPlayStateInfo now
    // reads the play state through a ref, so its identity no longer changes
    // when the user pauses or resumes.
  }, [
    currentPlayStateInfo,
    isPlaying,
    item?.Id,
    stream,
    hasPlaybackStarted,
    reportProgress,
  ]);

  // What onProgress holds its intervals with stays on the JS thread, in refs.
  // A shared value written from JS is applied later, on the UI thread, while
  // a read answers with what the UI thread holds: ticks handled back to back
  // after the JS thread was held up each read the time from before the first
  // of them, and every one reported progress and wrote the route.
  const lastUrlUpdateTimeRef = useRef(0);
  const lastProgressReportTimeRef = useRef(0);
  const wasJustSeekingRef = useRef(false);
  const URL_UPDATE_INTERVAL = 30000; // Update URL every 30 seconds instead of every second

  const markSeekEnded = useCallback(() => {
    wasJustSeekingRef.current = true;
  }, []);

  // Track when seeking ends to update URL immediately
  useAnimatedReaction(
    () => isSeeking.get(),
    (currentSeeking, previousSeeking) => {
      if (previousSeeking && !currentSeeking) {
        // Seeking just ended
        runOnJS(markSeekEnded)();
      }
    },
  );

  /** Progress handler for MPV - position in seconds */
  const onProgress = useCallback(
    async (data: { nativeEvent: MpvOnProgressEventPayload }) => {
      if (isSeeking.get() || isPlaybackStoppedRef.current) return;

      // An in-place episode switch clears the stream and resets the position
      // while MPV can still emit one last tick for the previous episode.
      // Bail before touching shared state: writing that position into the URL
      // would make it the next episode's start position, and reporting it
      // after the switch already reported "stopped" would put the outgoing
      // episode back in the server session.
      if (!item?.Id || item.Id !== itemId || !stream) return;
      if (item.Id !== currentItemIdRef.current) return;

      const { position, cacheSeconds } = data.nativeEvent;

      // A tick at 0:00 before MPV has reached a position is not one. Taking
      // it would move a resumed session to the start: reported as progress,
      // written to the URL below and carried by the stop report if the user
      // leaves before playback begins. The MPV renderer seeds its position
      // from the start position, but this view also renders the ExoPlayer
      // engine and relays mpv's own time-pos, and neither promises that the
      // first tick of a resumed stream is past 0.
      if (isPlaceholderTick(position, stream.startTicks, hasLivePosition())) {
        return;
      }
      livePositionStreamRef.current = stream;

      // MPV reports position in seconds, convert to ms
      const reportedMs = position * 1000;
      const pausedSeek = pausedSeekRef.current;
      // Once that seek has landed, only another one moves a paused film: one
      // the page did not ask for, from the lock screen or a headset.
      const hasMovedSince =
        pausedSeek?.landedMs !== undefined &&
        Date.now() - pausedSeek.landedAt >= REMOTE_SEEK_SETTLE_MS &&
        Math.abs(reportedMs - pausedSeek.landedMs) >= PAUSED_SEEK_TOLERANCE_MS;
      if (pausedSeek?.playback !== stream || hasMovedSince)
        pausedSeekRef.current = null;
      else pausedSeek.landedMs = reportedMs;
      const currentTime = pausedSeekRef.current?.positionMs ?? reportedMs;

      // Either way: it can open on an image before its resume point.
      const movedMs = Math.abs(currentTime - ticksToMs(stream.startTicks));
      if (
        item.Id === autoPlayedItemIdRef.current &&
        (AppState.currentState === "active"
          ? movedMs > 0
          : movedMs >= AUTOPLAY_STARTED_INACTIVE_MS)
      )
        autoPlayedItemIdRef.current = null;

      if (isBuffering && !nativeLoadingRef.current) {
        setIsBuffering(false);
      }

      progress.set(currentTime);
      reportedPositionRef.current = {
        stream,
        ms: reportedMs,
        at: Date.now(),
      };

      // Update cache progress (current position + buffered seconds ahead)
      if (cacheSeconds !== undefined && cacheSeconds > 0) {
        const cacheEnd = currentTime + cacheSeconds * 1000;
        cacheProgress.set(cacheEnd);
      }

      // Update URL immediately after seeking, or every 30 seconds during normal playback
      const now = Date.now();
      const shouldUpdateUrl = wasJustSeekingRef.current;
      wasJustSeekingRef.current = false;

      if (
        routeItemIdRef.current === itemId &&
        (shouldUpdateUrl ||
          now - lastUrlUpdateTimeRef.current > URL_UPDATE_INTERVAL)
      ) {
        router.setParams({
          playbackPosition: msToTicks(currentTime).toString(),
        });
        lastUrlUpdateTimeRef.current = now;
      }

      // Reporting every tick meant one request per second per player, and for
      // a downloaded item the whole downloads database was serialized and
      // written to storage on each one (plus two query invalidations). Report
      // right after a seek, since the position jumped, otherwise heartbeat.
      const shouldReportProgress =
        shouldUpdateUrl ||
        now - lastProgressReportTimeRef.current >= PROGRESS_REPORT_INTERVAL;
      if (!shouldReportProgress) return;
      lastProgressReportTimeRef.current = now;

      const progressInfo = currentPlayStateInfo();
      if (!progressInfo) return;
      reportProgress(stream, progressInfo);
    },
    [
      // Depend on the builder itself rather than re-listing what it reads: it
      // also covers the mute state, which this list used to miss.
      currentPlayStateInfo,
      reportProgress,
      item?.Id,
      itemId,
      currentAudioIndex,
      currentSubtitleIndex,
      mediaSourceId,
      stream,
      hasLivePosition,
      isSeeking,
      isBuffering,
    ],
  );

  /** Prepare metadata for iOS native media controls (Control Center, Lock Screen) */
  // Fast forward and rewind from a headset, a car or the notification skip
  // what the on-screen buttons do.
  const sessionSkipSeconds = useMemo(
    () => ({
      forward: settings.forwardSkipTime,
      backward: settings.rewindSkipTime,
    }),
    [settings.forwardSkipTime, settings.rewindSkipTime],
  );

  const nowPlayingMetadata = useMemo(() => {
    if (!item || !api) return undefined;

    const artworkUri = getItemImageUrl(api, item, "primary", {
      width: 500,
      pixels: true,
    });

    return {
      title: item.Name || "",
      artist:
        item.Type === "Episode"
          ? item.SeriesName || ""
          : item.AlbumArtist || "",
      albumTitle:
        item.Type === "Episode" && item.SeasonName
          ? item.SeasonName
          : undefined,
      artworkUri: artworkUri || undefined,
      artworkHeaders: getJellyfinHeadersForUrl(artworkUri, api.basePath),
    };
  }, [item, api]);

  /** Build video source config for MPV */
  const videoSource = useMemo<MpvVideoSource | undefined>(() => {
    if (!stream?.url) return undefined;

    const mediaSource = stream.mediaSource;
    const isTranscoding = Boolean(mediaSource?.TranscodingUrl);

    // Get external subtitle URLs — getExternalSubtitleUrl is the shared source
    // of truth with identity matching (online: basePath + DeliveryUrl unless
    // IsExternalUrl; offline: local file path stored in DeliveryUrl).
    const externalSubs = mediaSource?.MediaStreams?.filter(
      (s) => s.Type === "Subtitle" && s.DeliveryMethod === "External",
    )
      .map((s) =>
        getExternalSubtitleUrl(s, { offline, basePath: api?.basePath }),
      )
      .filter((u): u is string => !!u);

    // Audio maps by position among the file's own tracks (getMpvAudioId leaves
    // out the external ones Jellyfin lists ahead of them). The subtitle
    // selection is applied later, once MPV's real track list is known — see
    // applySubtitleSelection / onTracksReady.
    const initialAudioId = getMpvAudioId(
      mediaSource,
      audioIndex,
      isTranscoding,
    );

    // Not rounded to the second: the controls count from the exact position. A
    // player that starts behind it takes a card at its limit off the screen.
    const startPos = stream.startTicks / JELLYFIN_TICKS_PER_SECOND;

    // Build source config - headers only needed for online streaming
    const source: MpvVideoSource = {
      url: stream.url,
      startPosition: startPos,
      isLive: isLiveTvItem(item),
      autoplay: !stream.startPaused,
      initialAudioId,
      // Pass cache/buffer settings from user preferences
      cacheConfig: {
        enabled: settings.mpvCacheEnabled,
        cacheSeconds: settings.mpvCacheSeconds,
        maxBytes: settings.mpvDemuxerMaxBytes,
        maxBackBytes: settings.mpvDemuxerMaxBackBytes,
      },
      // Pass VO driver setting (Android only)
      voDriver: settings.mpvVoDriver,
    };

    // Add external subtitles only for online playback
    if (externalSubs && externalSubs.length > 0) {
      source.externalSubtitles = externalSubs;
    }

    // Add headers for online streaming (not for local file:// URLs)
    if (!offline) {
      const headers: Record<string, string> = {};
      const isRemoteStream =
        mediaSource?.IsRemote && mediaSource?.Protocol === "Http";

      // What the source requires is for whoever fetches it: the server, unless
      // the player streams the source's own Path (remote and not transcoded).
      const required =
        isRemoteStream && !mediaSource?.TranscodingUrl
          ? stream.requiredHttpHeaders
          : undefined;
      // Only for what the Jellyfin server serves, a remote source it transcodes
      // included, and never next to headers the source requires or to the login
      // in its address.
      if (
        !isRemoteStream ||
        (!hasHeaders(required) &&
          !hasUrlLogin(stream.url) &&
          isUrlForBaseUrl(stream.url, api?.basePath ?? ""))
      ) {
        headers.Authorization = STREAM_AUTHORIZATION;
      }

      // Custom proxy auth headers, but only when the stream really comes from
      // the Jellyfin server: MPV applies headers to every request it makes, so
      // sending them with a remote/external stream would leak them.
      Object.assign(
        headers,
        getJellyfinHeadersForUrl(stream.url, api?.basePath) ?? {},
      );

      Object.assign(headers, required);

      // Last, so a custom or required header of the same name is kept as is.
      const withLanguage = withAcceptLanguageForUrl(
        headers,
        stream.url,
        api?.basePath,
      );
      if (Object.keys(withLanguage).length > 0) {
        source.headers = withLanguage;
      }
    }

    return source;
  }, [
    stream?.url,
    stream?.mediaSource,
    stream?.requiredHttpHeaders,
    stream?.startTicks,
    stream?.startPaused,
    item?.Type,
    api?.basePath,
    audioIndex,
    offline,
    settings.mpvCacheEnabled,
    settings.mpvCacheSeconds,
    settings.mpvDemuxerMaxBytes,
    settings.mpvDemuxerMaxBackBytes,
    settings.mpvVoDriver,
  ]);

  // Commands a server sends back to back each make a step: covered by
  // utils/directPlayer/volumeStepper.test.ts.
  const remoteVolume = useMemo(
    () => createVolumeStepper(getSystemVolumeAsync, setSystemVolume),
    [],
  );

  const volumeUpCb = useCallback(async () => {
    if (Platform.isTV) return;
    await remoteVolume.step(0.1);
  }, [remoteVolume]);
  // Mutes the player, not the device. The previous implementation zeroed the
  // system volume and kept the old value in component state, so leaving the
  // player while muted stranded the device at zero with nothing to restore it.
  // VolumeUp/VolumeDown/SetVolume below still drive the system volume.
  const toggleMuteCb = useCallback(async () => {
    toggleMute();
  }, [toggleMute]);

  const volumeDownCb = useCallback(async () => {
    if (Platform.isTV) return;
    await remoteVolume.step(-0.1);
  }, [remoteVolume]);

  const setVolumeCb = useCallback(
    async (newVolume: number) => {
      if (Platform.isTV) return;
      remoteVolume.set(Math.max(0, Math.min(newVolume, 100)) / 100);
    },
    [remoteVolume],
  );

  /** Playback state handler for MPV */
  const onPlaybackStateChanged = useCallback(
    async (e: { nativeEvent: MpvOnPlaybackStateChangePayload }) => {
      const {
        isPaused,
        isPlaying: playing,
        isLoading,
        isRequested,
      } = e.nativeEvent;
      if (isLoading !== undefined) {
        nativeLoadingRef.current = isLoading;
        const seek = pausedSeekRef.current;
        // Later than that, it is another seek that loads.
        if (seek && Date.now() - seek.landedAt < REMOTE_SEEK_SETTLE_MS)
          seek.landedAt = isLoading ? Number.POSITIVE_INFINITY : Date.now();
      }

      if (playing) {
        setPlaying(true, isRequested);
        if (!nativeLoadingRef.current) setIsBuffering(false);
        setHasPlaybackStarted(true);
        // Pause inactivity timer during playback (TV only)
        pauseInactivityTimer();
        await activateKeepAwakeAsync();
        return;
      }

      if (isPaused) {
        setPlaying(false);
        // Resume inactivity timer when paused (TV only)
        resumeInactivityTimer();
        await deactivateKeepAwake();
        return;
      }

      if (isLoading !== undefined) {
        setIsBuffering(isLoading);
      }
    },
    [setPlaying, pauseInactivityTimer, resumeInactivityTimer],
  );

  const onPlayerState = useCallback(
    async (e: { nativeEvent: MpvOnPlaybackStateChangePayload }) => {
      if (item?.Id !== currentItemIdRef.current) {
        const handled = onPlaybackStateChanged(e);
        // The outgoing item's player pauses on its way out: the next one plays.
        pausedRef.current = false;
        return handled;
      }
      const {
        isPaused,
        isPlaying: playing,
        isReadyToSeek,
        isRequested,
      } = e.nativeEvent;
      if (isReadyToSeek) openStreamRef.current = stream;
      const opening = openingRef.current;
      if (!opening) return onPlaybackStateChanged(e);

      // A headset or the lock screen can play the film while it opens. Left out:
      // mpv playing until the pause it opens with reaches it, and that pause,
      // which would undo a play just asked for on screen. One the page already
      // shows counts, however late: the next one is news then.
      if (
        isPaused !== undefined &&
        (isRequested !== false || isPaused === pausedRef.current) &&
        isPaused !== opening.paused
      ) {
        opening.paused = isPaused;
        setPlaying(!isPaused);
      }
      if (!isReadyToSeek) {
        if (playing === undefined && isPaused === undefined)
          await onPlaybackStateChanged(e);
        return;
      }
      openingRef.current = null;
      // No "playing" lifts the loader of a film that stays paused.
      setHasPlaybackStarted(true);
      // Nothing awaited in between: a newer event would be undone.
      void onPlaybackStateChanged(e);
      return onPlaybackStateChanged({
        nativeEvent: { isPaused: opening.paused, isPlaying: !opening.paused },
      });
    },
    [item?.Id, onPlaybackStateChanged, setPlaying, stream],
  );

  // Behind a picture in picture window the controls, which see to the end on
  // screen, are not up: the session of a video that is over ends here, or its
  // window stays, black. Only iOS reports the end.
  // Under a page a link or a notification opened, this one leaves once it is
  // back on screen (useStopBeforeLeaving).
  const navigation = useNavigation();
  const leavePlayer = useLeavePlayer(() => navigation.isFocused());
  const endedStreamRef = useRef<Stream | null>(null);
  // The stream that played to its item's end: the phone's controls go on to the
  // next episode. mpv ends one the network cut short as well, so this is judged
  // where it ended, not where the slider is dragged afterwards.
  const [endedStream, setEndedStream] = useState<Stream | null>(null);
  const hasReachedItemEnd = () => {
    if (!stream) return false;
    const durationMs = ticksToMs(
      getPlayingRunTimeTicks(item ?? {}, stream.mediaSource),
    );
    if (durationMs <= 0) return false;
    const reported = reportedPositionRef.current;
    // A position that comes right after a seek can date from before it: until a
    // later one, only where the seek went tells. A seek to the last moments can
    // end the file before any report, one away from them has left the end.
    const asked = askedSeekRef.current;
    if (
      asked?.playback === stream &&
      !(reported && reported.at - asked.at >= UNREPORTED_END_MS)
    ) {
      const askedLeftMs = durationMs - asked.positionMs;
      const speed =
        speedBeforeHoldRef.current === null ? currentPlaybackSpeed : holdSpeed;
      if (askedLeftMs <= UNREPORTED_END_MS * speed) return true;
      if (askedLeftMs > NEXT_EPISODE_COUNTDOWN_MS) return false;
    }
    const reportedMs =
      reported?.stream === stream ? reported.ms : ticksToMs(stream.startTicks);
    return durationMs - reportedMs <= NEXT_EPISODE_COUNTDOWN_MS;
  };
  const stopEndedInWindow = useCallback(() => {
    if (!stream || endedStreamRef.current !== stream) return;
    // Another item was asked for, and this stream is still up until the page
    // lets go of it: a stop here would keep that item from playing. The route
    // can still name this one.
    if (item?.Id !== itemId || routeItemIdRef.current !== itemId) return;
    if (isPlaybackStoppedRef.current) return;
    stop();
    leavePlayer();
  }, [stream, item?.Id, itemId, stop, leavePlayer]);

  // The app left as the episode ended, before iOS opened its window: the one
  // autoplay goes on to has none, and would play behind another app, sound
  // only. The session ends, as it does in the window. Only once iOS says
  // "background": "inactive" is also Control Center, a notification or a call.
  const endAutoPlayLeftBehind = useCallback(() => {
    autoPlayedItemIdRef.current = null;
    if (isPlaybackStoppedRef.current) return;
    writeToLog("INFO", "Next episode not played: the app left at the end");
    stopRef.current();
    leavePlayer();
  }, [leavePlayer]);
  // The stream that ended as the app went to the background, for an autoplay
  // that only runs after that. Not one that ends later, behind a locked screen.
  const leftEndedStreamRef = useRef<Stream | null>(null);
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "background") return;
      leftEndedStreamRef.current = endedStreamRef.current;
      if (autoPlayedItemIdRef.current) endAutoPlayLeftBehind();
    });
    return () => subscription.remove();
  }, [endAutoPlayLeftBehind]);

  const handleGoToItem = useCallback(
    (nextItemId: string, isAutoPlay: boolean) => {
      routeItemIdRef.current = nextItemId;
      autoPlayedItemIdRef.current = isAutoPlay ? nextItemId : null;
      if (
        isAutoPlay &&
        AppState.currentState === "background" &&
        stream &&
        leftEndedStreamRef.current === stream
      )
        endAutoPlayLeftBehind();
    },
    [stream, endAutoPlayLeftBehind],
  );

  const _onPictureInPictureChange = useCallback(
    (e: { nativeEvent: { isActive: boolean; isExpected?: boolean } }) => {
      const { isActive, isExpected = false } = e.nativeEvent;
      // Sent before the Stop that closed the window, and nothing follows it.
      if (
        Platform.OS === "android" &&
        (isActive || isExpected) &&
        isPlaybackStoppedRef.current
      )
        return;
      setIsPipMode(isActive);
      setIsPipExpected(isExpected);
      if (isActive) {
        _setShowControls(false);
        stopEndedInWindow();
      }
    },
    [stopEndedInWindow],
  );

  // Back in the app, nothing is expected any more. The native view says so too,
  // but not one mounted meanwhile for a new stream, nor one a Stop freed.
  useEffect(() => onAppForeground(() => setIsPipExpected(false)), []);

  const [isMounted, setIsMounted] = useState(false);

  // Add useEffect to handle mounting
  useEffect(() => {
    setIsMounted(true);
    return () => setIsMounted(false);
  }, []);

  const hasControls = isMounted && !isPipMode && !isUnderNextFilm;

  // UIKit closes the player on Menu before JavaScript hears of it. While the
  // controls are up and no sheet is over them, the video view takes the press.
  const isFocused = useIsFocused();
  const menuPressRef = useRef<(() => void) | null>(null);
  const menuPressProps = Platform.isTV &&
    Platform.OS === "ios" && {
      takesMenuPress: hasControls && showControls && isFocused,
      onMenuPress: () => menuPressRef.current?.(),
    };

  // Memoize video ref functions to prevent unnecessary re-renders
  const startPictureInPicture = useCallback(async () => {
    // Hide controls BEFORE entering PiP so the window captures a clean view
    _setShowControls(false);
    setIsPipMode(true);
    return videoRef.current?.startPictureInPicture?.();
  }, []);

  const play = useCallback(() => {
    videoRef.current?.play?.();
  }, []);

  const pause = useCallback(() => {
    videoRef.current?.pause?.();
  }, []);

  const seek = useCallback(
    (askedPosition: number) => {
      // A remote can ask for less than the start: the player stops there.
      const position = Math.max(0, askedPosition);
      if (!isPlayingRef.current) setStaysPaused(true);
      // A seek made before MPV has reported a position is where the session
      // is now. Without this a seek to 0:00 is lost: the tick it produces is
      // indistinguishable from the one MPV sends before it has a position,
      // and nothing follows it while the player is paused.
      if (stream && !hasLivePosition()) {
        progress.set(position);
        livePositionStreamRef.current = stream;
      }
      if (stream) {
        // The player stops at the end, and no later report would say so. A
        // channel's length is only its programme's.
        const endMs = isLiveTvItem(item)
          ? 0
          : ticksToMs(getPlayingRunTimeTicks(item ?? {}, stream.mediaSource));
        const asked = askSeek(
          stream,
          endMs > 0 ? Math.min(position, endMs) : position,
        );
        askedSeekRef.current = asked;
        pausedSeekRef.current = isPlayingRef.current
          ? null
          : {
              ...asked,
              landedAt: nativeLoadingRef.current
                ? Number.POSITIVE_INFINITY
                : asked.at,
            };
      }
      // MPV expects seconds, convert from ms
      videoRef.current?.seekTo?.(position / 1000);
    },
    [stream, item, hasLivePosition, progress],
  );

  const skipRemotely = (command: "Rewind" | "FastForward") => {
    if (isLiveTvItem(item)) return;
    const durationMs = ticksToMs(
      getPlayingRunTimeTicks(item ?? {}, stream?.mediaSource),
    );
    seek(
      remoteSkipTargetMs(
        command,
        remoteSkipOriginMs(
          askedSeekRef.current,
          stream,
          ticksToMs(getSessionPositionTicks()),
          durationMs,
        ),
        durationMs,
        settings,
      ),
    );
  };

  useWebSocket({
    isPlaying: () => isPlayingRef.current,
    isPlaybackStopped,
    hasStopped: () => isPlaybackStoppedRef.current,
    togglePlay: togglePlay,
    stopPlayback: stop,
    offline,
    seekPlayback: (ticks) => {
      if (!isLiveTvItem(item)) seek(ticksToMs(ticks));
    },
    rewindPlayback: () => skipRemotely("Rewind"),
    fastForwardPlayback: () => skipRemotely("FastForward"),
    toggleMute: toggleMuteCb,
    volumeUp: volumeUpCb,
    volumeDown: volumeDownCb,
    setVolume: setVolumeCb,
  });

  // TV audio track change handler
  const handleAudioIndexChange = useCallback(
    async (index: number) => {
      setCurrentAudioIndex(index);

      // A transcoded stream only carries the audio track the server encoded
      // into it, and a direct stream never carries an external audio file —
      // either needs the stream re-negotiated with the new index (like the
      // mobile menu's replacePlayer), not an mpv aid change.
      const target = resolveAudioSwitch(trackMediaSource, index);
      if (target.reload) {
        const queryParams = new URLSearchParams({
          itemId: item?.Id ?? "",
          audioIndex: String(index),
          // A local (client-downloaded) sub only exists in the dying mpv
          // instance — the server must be asked for "none" (-1) instead.
          subtitleIndex: String(toServerSubtitleIndex(currentSubtitleIndex)),
          mediaSourceId: stream?.mediaSource?.Id ?? "",
          bitrateValue: effectiveBitrateValue.toString(),
          playbackPosition: getSessionPositionTicks().toString(),
          ...subtitleDelayQuery(getSubtitleDelay()),
          ...pausedQuery(getIsPaused()),
        }).toString();
        // Destroy the current mpv instance BEFORE navigating, same rationale as
        // goToNextItem/goToPreviousItem: Expo Router briefly holds two players
        // during the transition, and two simultaneous decoders OOM-kill low-RAM
        // devices. Resume is preserved via the playbackPosition param.
        dropSubtitlePick();
        videoRef.current?.destroy().catch(() => {});
        router.replace(`player/direct-player?${queryParams}` as any);
        return;
      }

      await videoRef.current?.setAudioTrack?.(target.mpvId);
    },
    [
      trackMediaSource,
      stream?.mediaSource,
      item?.Id,
      currentSubtitleIndex,
      effectiveBitrateValue,
      router,
      getSessionPositionTicks,
      getSubtitleDelay,
      getIsPaused,
      dropSubtitlePick,
    ],
  );

  const playsWithExoPlayer = getActivePlayerType(settings) === "exoplayer";

  // TV subtitle track change handler
  /**
   * Resolve a Jellyfin subtitle index against MPV's *real* track list and apply
   * it. Identity-based (external by filename, embedded by language/title) so it
   * stays correct across external/embedded reordering and server-hidden embedded
   * subs — unlike positional mapping. Reused for initial selection (onTracksReady,
   * fired again after each external sub-add) and runtime changes.
   */
  const applySubtitleSelection = useCallback(
    async (jellyfinSubtitleIndex: number, { pickedAgain = false } = {}) => {
      dropSubtitlePick();
      const pick = new AbortController();
      subtitlePickRef.current = pick;
      const { signal } = pick;
      const subtitleStreams = stream?.mediaSource?.MediaStreams?.filter(
        (s) => s.Type === "Subtitle",
      );
      const getExpectedExternalUrl = (s: MediaStream) =>
        getExternalSubtitleUrl(s, { offline, basePath: api?.basePath });
      // ExoPlayer stops loading the film while the file of the subtitle it
      // shows is on its way, and freezes once its buffer is played. So the
      // server has to send the file once before ExoPlayer asks for it. mpv
      // opens each file on a thread of its own.
      const canShow = async (trackId: number) => {
        // Dropped while the player listed its tracks.
        if (signal.aborted) return false;
        const sub = subtitleStreams?.find(
          (s) => s.Index === jellyfinSubtitleIndex,
        );
        const url =
          sub?.DeliveryMethod === "External"
            ? getExpectedExternalUrl(sub)
            : undefined;
        if (!api || !sub || !url?.startsWith("http")) return true;
        if (pickedAgain) {
          const shown = await videoRef.current
            ?.getCurrentSubtitleTrack?.()
            .catch(() => 0);
          // On screen already: its file, asked for again, would take it off.
          if (shown === trackId) return false;
        }
        // A later pick may be on screen already.
        if (signal.aborted) return false;
        // Not turned off, the last subtitle only stays a little longer.
        await videoRef.current?.disableSubtitles?.().catch(() => {});
        const received = await receivesSubtitleFile({ sub, url, api, signal });
        // The pick stays, as with mpv: the next episode asks for it too.
        return received && !signal.aborted;
      };
      return applyMpvSubtitleSelection(videoRef.current, {
        subtitleStreams,
        jellyfinSubtitleIndex,
        getExpectedExternalUrl,
        isTranscoding: Boolean(stream?.mediaSource?.TranscodingUrl),
        canShow: playsWithExoPlayer ? canShow : undefined,
      });
    },
    [stream?.mediaSource, offline, api, playsWithExoPlayer, dropSubtitlePick],
  );

  // Saved files given to mpv again because it had not kept them, this item.
  const savedSubtitlesAddedAgainRef = useRef(new Set<string>());
  // A file added in the player, by the index it was given: the saved list may
  // not hold it, and the index then names another row.
  const playerAddedSubtitleRef = useRef<{ index: number; path: string } | null>(
    null,
  );

  /**
   * Selects the saved file a sidecar row points at, by its path. iOS and tvOS
   * report the load as soon as it is asked for, so the preload reaches mpv
   * before the file is loaded: mpv refuses the add, or the renderer turns the
   * subtitles off once the file is loaded. Run on each track list, after that.
   */
  const reselectSavedSubtitle = useCallback(
    async (index: number) => {
      const player = videoRef.current;
      const added = playerAddedSubtitleRef.current;
      const path =
        added?.index === index
          ? added.path
          : savedSubtitleFor(
              itemId,
              index,
              index === subtitleIndex ? subtitlePath : undefined,
            )?.filePath;
      if (!player || !path) return;
      try {
        const tracks = (await player.getSubtitleTracks?.()) ?? [];
        // A re-download keeps the name: the newest copy is listed last.
        const track = [...tracks]
          .reverse()
          .find(
            (t) =>
              t.external && externalFilenameMatches(t.externalFilename, path),
          );
        if (track) {
          await player.setSubtitleTrack?.(track.id);
          return;
        }
        if (savedSubtitlesAddedAgainRef.current.has(path)) return;
        savedSubtitlesAddedAgainRef.current.add(path);
        await player.addSubtitleFile?.(path, true);
      } catch {
        // Fire and forget, like the server track re-apply.
      }
    },
    [itemId, subtitleIndex, subtitlePath],
  );

  // Re-negotiate the stream with new track params (server re-processes it,
  // e.g. to burn an image sub in or out). Same-item mirror of VideoContext's
  // replacePlayer, resuming at the live position.
  const replaceWithTrackSelection = useCallback(
    (params: {
      subtitleIndex?: string;
      subtitlePath?: string;
      audioIndex?: string;
      bitrateValue?: string;
    }) => {
      // A remote mute can trigger automatic subtitles after the app leaves,
      // or on a page a Stop is taking down: neither may start a stream.
      if (AppState.currentState !== "active" || isPlaybackStoppedRef.current)
        return;
      dropSubtitlePick();
      const queryParams = new URLSearchParams({
        itemId: item?.Id ?? "",
        audioIndex: params.audioIndex ?? String(currentAudioIndex ?? ""),
        subtitleIndex:
          params.subtitleIndex ??
          String(toServerSubtitleIndex(currentSubtitleIndex)),
        mediaSourceId: stream?.mediaSource?.Id ?? "",
        bitrateValue: params.bitrateValue ?? effectiveBitrateValue.toString(),
        playbackPosition: getSessionPositionTicks().toString(),
        ...subtitleDelayQuery(getSubtitleDelay()),
        ...pausedQuery(getIsPaused()),
        ...(params.subtitlePath && { subtitlePath: params.subtitlePath }),
      }).toString();
      // Destroy the current mpv instance before re-navigating, same rationale as
      // goToNextItem: Expo Router briefly holds two players during the
      // transition and two decoders/surfaces OOM-kill low-RAM devices.
      videoRef.current?.destroy().catch(() => {});
      router.replace(`player/direct-player?${queryParams}` as any);
    },
    [
      item?.Id,
      currentAudioIndex,
      currentSubtitleIndex,
      stream?.mediaSource?.Id,
      effectiveBitrateValue,
      router,
      getSessionPositionTicks,
      getSubtitleDelay,
      getIsPaused,
      dropSubtitlePick,
    ],
  );

  // TV quality (max bitrate) change handler. A bitrate change always requires
  // re-negotiating the stream with the server, so it goes through the same
  // player-replace path as track changes while transcoding.
  const handleBitrateChange = useCallback(
    (bitrate: BitrateRequest | undefined) => {
      replaceWithTrackSelection({ bitrateValue: bitrate?.toString() ?? "" });
    },
    [replaceWithTrackSelection],
  );

  // Subtitle changes from TV menus and automatic selection on mute.
  const handleSubtitleIndexChange = useCallback(
    async (
      index: number,
      {
        localPath,
        updateRoute = false,
      }: { localPath?: string; updateRoute?: boolean } = {},
    ) => {
      if (currentItemIdRef.current !== itemId) return;
      const subs = stream?.mediaSource?.MediaStreams?.filter(
        (s) => s.Type === "Subtitle",
      );
      const isTranscoding = Boolean(stream?.mediaSource?.TranscodingUrl);
      const target = subs?.find((s) => s.Index === index);
      const current = subs?.find((s) => s.Index === currentSubtitleIndex);
      // Burned-in subs are pixels, not tracks: switching TO one and switching
      // AWAY from an active one both need the server to rebuild the stream.
      const needsReplace =
        !offline &&
        [target, current].some(
          (sub) =>
            sub &&
            (isBurnedInSubtitle(sub) ||
              (isTranscoding && isImageBasedSubtitle(sub))),
        );
      if (needsReplace) {
        replaceWithTrackSelection({
          subtitleIndex: String(index),
          subtitlePath: localPath,
        });
        return;
      }

      dropSubtitlePick();
      setCurrentSubtitleIndex(index);
      if (updateRoute) router.setParams({ subtitleIndex: String(index) });
      if (isLocalSubtitleIndex(index)) {
        if (localPath) {
          playerAddedSubtitleRef.current = { index, path: localPath };
          await videoRef.current?.addSubtitleFile?.(localPath, true);
        }
        return;
      }

      const result = await applySubtitleSelection(index, {
        pickedAgain: index === currentSubtitleIndex,
      });
      // Safety net: a menu-listed sub the player can't select (server-burned
      // Encode, sidecar never sub-added) needs the server to re-process the
      // stream with it.
      if (
        !offline &&
        // None once the pick was dropped with its player.
        subtitlePickRef.current &&
        currentItemIdRef.current === itemId &&
        (result.kind === "notFound" || result.kind === "burnedIn")
      ) {
        replaceWithTrackSelection({ subtitleIndex: String(index) });
      }
    },
    [
      applySubtitleSelection,
      dropSubtitlePick,
      replaceWithTrackSelection,
      stream?.mediaSource,
      currentSubtitleIndex,
      itemId,
      offline,
      router,
    ],
  );

  const handleTvSubtitleSelection = useCallback(
    (index: number, localPath?: string) =>
      handleSubtitleIndexChange(index, { localPath, updateRoute: true }),
    [handleSubtitleIndexChange],
  );

  const subtitleStreams = useMemo(
    () =>
      stream?.mediaSource?.MediaStreams?.filter((s) => s.Type === "Subtitle") ??
      [],
    [stream?.mediaSource],
  );

  // Language of the audio actually playing. `currentAudioIndex` is undefined
  // until an explicit selection is made, so fall back to whatever the media
  // source declares as its default — otherwise the automatic subtitle picker
  // would never see the spoken language and could choose the wrong one.
  const currentAudioLanguage = useMemo(() => {
    const audioStreams =
      trackMediaSource?.MediaStreams?.filter((s) => s.Type === "Audio") ?? [];
    if (audioStreams.length === 0) return undefined;

    const selected =
      currentAudioIndex !== undefined
        ? audioStreams.find((s) => s.Index === currentAudioIndex)
        : undefined;
    if (selected) return selected.Language;

    const defaultIndex = stream?.mediaSource?.DefaultAudioStreamIndex;
    return (
      audioStreams.find((s) => s.Index === defaultIndex)?.Language ??
      audioStreams.find((s) => s.IsDefault)?.Language ??
      audioStreams[0]?.Language
    );
  }, [trackMediaSource, currentAudioIndex]);

  // The pick as in effect: what the player and the automation are told.
  const listedSubtitle = listedSubtitleIndex(
    stream?.mediaSource?.MediaStreams,
    currentSubtitleIndex,
  );

  const { notice: autoSubtitleNotice, clearNotice: clearAutoSubtitleNotice } =
    useAutoSubtitlesOnMute({
      enabled: settings.subtitlesOnMute,
      allowStreamRestart: settings.subtitlesOnMuteAllowRestart,
      isMuted,
      tracksReady,
      // A track only mpv found is selected, and mpv has yet to list it.
      awaitsAudioLanguage:
        !audioTracksSettled && isPlayerAudioIndex(currentAudioIndex),
      isPipMode,
      itemId: item?.Id ?? undefined,
      currentSubtitleIndex: listedSubtitle,
      pickedSubtitleIndex: currentSubtitleIndex,
      subtitleStreams,
      isTranscoding: Boolean(stream?.mediaSource?.TranscodingUrl),
      preferredLanguage:
        settings.defaultSubtitleLanguage?.ThreeLetterISOLanguageName,
      audioLanguage: currentAudioLanguage,
      onSelect: handleSubtitleIndexChange,
      onPickRestored: setCurrentSubtitleIndex,
    });

  // Technical info toggle handler
  const handleToggleTechnicalInfo = useCallback(() => {
    setShowTechnicalInfo((prev) => !prev);
  }, []);

  // Get technical info from the player
  const getTechnicalInfo = useCallback(async () => {
    return (await videoRef.current?.getTechnicalInfo?.()) ?? {};
  }, []);

  // Determine play method based on stream URL and media source
  const playMethod = useMemo<PlayMethod | undefined>(() => {
    if (!stream?.url) return undefined;
    return getPlayMethod(stream, offline);
  }, [stream, offline]);

  // Extract transcode reasons from the TranscodingUrl
  const transcodeReasons = useMemo<string[]>(
    () => parseTranscodeReasons(stream?.mediaSource?.TranscodingUrl),
    [stream?.mediaSource?.TranscodingUrl],
  );
  const autoQuality = useMemo(
    () => (stream ? autoQualityLabel(t, i18n.language, stream) : undefined),
    [stream, t, i18n.language],
  );

  const handleZoomToggle = useCallback(async () => {
    const newZoomState = !isZoomedToFill;
    await videoRef.current?.setZoomedToFill?.(newZoomState);
    setIsZoomedToFill(newZoomState);
  }, [isZoomedToFill]);

  // TV: Navigate to previous item
  const goToPreviousItem = useCallback(() => {
    if (!previousItem || !settings) return;

    const {
      mediaSource: newMediaSource,
      audioIndex: defaultAudioIndex,
      subtitleIndex: defaultSubtitleIndex,
    } = getDefaultPlaySettings(previousItem, settings, {
      indexes: {
        // Use the live selection, not the stale URL params (see goToNextItem).
        subtitleIndex: currentSubtitleIndex,
        audioIndex: currentAudioIndex,
      },
      source: sourceListingSubtitle(
        item,
        stream?.mediaSource,
        currentSubtitleIndex,
      ),
      offline,
    });

    const queryParams = new URLSearchParams({
      itemId: previousItem.Id ?? "",
      audioIndex: defaultAudioIndex?.toString() ?? "",
      subtitleIndex: defaultSubtitleIndex?.toString() ?? "",
      mediaSourceId: newMediaSource?.Id ?? "",
      bitrateValue: bitrateValue?.toString() ?? "",
      playbackPosition:
        getAdjacentStartTicks(
          previousItem,
          newMediaSource,
          offline,
          serverVersion,
        )?.toString() ?? "",
    }).toString();

    // Free the current mpv instance before navigating, matching goToNextItem —
    // otherwise two decoders/surfaces overlap during the transition and can
    // OOM-kill low-RAM devices.
    dropSubtitlePick();
    videoRef.current?.destroy().catch(() => {});
    router.replace(`player/direct-player?${queryParams}` as any);
  }, [
    previousItem,
    settings,
    currentSubtitleIndex,
    currentAudioIndex,
    stream?.mediaSource,
    item,
    bitrateValue,
    router,
    offline,
    serverVersion,
    dropSubtitlePick,
  ]);

  // TV: Add subtitle file to player (for client-side downloaded subtitles)
  const addSubtitleFile = useCallback(
    async (path: string) => {
      // Set the live index to the new local sub's REAL index BEFORE the add:
      // encode the downloaded path's position, not a blanket sentinel, which
      // would collide with the first local sub and mis-record the selection.
      // The onTracksReady re-apply selects this file by its path, kept with
      // the index: a path the saved list does not hold yet still gets row 0.
      const locals = itemId ? savedSubtitleFiles(itemId) : [];
      const pos = locals.findIndex((s) => s.filePath === path);
      const index = localSubtitleIndex(Math.max(pos, 0));
      playerAddedSubtitleRef.current = { index, path };
      dropSubtitlePick();
      setCurrentSubtitleIndex(index);
      await videoRef.current?.addSubtitleFile?.(path, true);
    },
    [itemId, dropSubtitlePick],
  );

  // TV: Refresh subtitle tracks after server-side subtitle download
  // Re-fetches the media source to pick up newly downloaded subtitles
  const handleRefreshSubtitleTracks = useCallback(async (): Promise<
    MediaStream[]
  > => {
    if (!refetchStreamRef.current) return [];

    setTracksReady(false);
    const newStream = await refetchStreamRef.current();

    // Check if component is still mounted before updating state
    // This callback may be invoked from a modal after the player unmounts
    if (!isMounted) return [];

    if (newStream) {
      setStream(newStream);
      return (
        newStream.mediaSource?.MediaStreams?.filter(
          (s) => s.Type === "Subtitle",
        ) ?? []
      );
    }
    return [];
  }, [isMounted]);

  // TV: Navigate to next item
  const goToNextItem = useCallback(() => {
    if (!nextItem || !settings || isPlaybackStopped) return;

    const {
      mediaSource: newMediaSource,
      audioIndex: defaultAudioIndex,
      subtitleIndex: defaultSubtitleIndex,
    } = getDefaultPlaySettings(nextItem, settings, {
      indexes: {
        // Use the live selection (updated when the user changes tracks
        // mid-playback), not the stale URL params the episode started with.
        subtitleIndex: currentSubtitleIndex,
        audioIndex: currentAudioIndex,
      },
      source: sourceListingSubtitle(
        item,
        stream?.mediaSource,
        currentSubtitleIndex,
      ),
      offline,
    });

    const queryParams = new URLSearchParams({
      itemId: nextItem.Id ?? "",
      audioIndex: defaultAudioIndex?.toString() ?? "",
      subtitleIndex: defaultSubtitleIndex?.toString() ?? "",
      mediaSourceId: newMediaSource?.Id ?? "",
      bitrateValue: bitrateValue?.toString() ?? "",
      playbackPosition:
        getAdjacentStartTicks(
          nextItem,
          newMediaSource,
          offline,
          serverVersion,
        )?.toString() ?? "",
    }).toString();

    // Destroy the current mpv instance BEFORE navigating so the old 4K
    // decoder + surface buffers are freed before the new player screen
    // mounts. Without this, Expo Router briefly holds two simultaneous
    // mpv instances during the transition (~768 MB of surface buffers
    // for two 4K HDR10+ decoders) and OOM-kills the app on low-RAM
    // devices. Native stop() is idempotent so the subsequent React
    // unmount cleanup is still safe.
    dropSubtitlePick();
    videoRef.current?.destroy().catch(() => {});

    router.replace(`player/direct-player?${queryParams}` as any);
  }, [
    nextItem,
    settings,
    currentSubtitleIndex,
    currentAudioIndex,
    stream?.mediaSource,
    item,
    bitrateValue,
    router,
    isPlaybackStopped,
    videoRef,
    offline,
    serverVersion,
    dropSubtitlePick,
  ]);

  // Apply subtitle settings after MPV has enumerated tracks; applying them on
  // load is too early for ASS override/alignment on Android.
  useEffect(() => {
    if (!tracksReady || !videoRef.current) return;
    const videoStream = stream?.mediaSource?.MediaStreams?.find(
      (mediaStream) => mediaStream.Type === "Video",
    );
    const effectiveMarginY =
      settings.subtitleMarginY === undefined
        ? undefined
        : getEffectiveSubtitleMarginY(settings.subtitleMarginY);
    const effectiveScale = getEffectiveSubtitleScale(
      settings.subtitleSize,
      videoStream?.Width,
      videoStream?.Height,
      windowWidth * PixelRatio.get(),
      windowHeight * PixelRatio.get(),
      getActivePlayerType(settings),
    );
    void applySubtitleStyle(
      videoRef.current,
      buildSubtitleStyle(settings, {
        scale: effectiveScale,
        marginY: effectiveMarginY,
        subtitle: stream?.mediaSource?.MediaStreams?.find(
          (s) => s.Type === "Subtitle" && s.Index === currentSubtitleIndex,
        ),
      }),
    ).catch((error: unknown) => {
      console.error("Failed to apply subtitle settings:", error);
    });
  }, [
    tracksReady,
    settings,
    stream?.mediaSource,
    currentSubtitleIndex,
    windowWidth,
    windowHeight,
  ]);

  // TV only: Pre-load locally downloaded subtitles when video loads
  // This adds them to MPV's track list without auto-selecting them
  useEffect(() => {
    if (!Platform.isTV || !isVideoLoaded || !videoRef.current || !itemId)
      return;

    const preloadLocalSubtitles = async () => {
      savedSubtitlesAddedAgainRef.current.clear();
      playerAddedSubtitleRef.current = null;
      const files = savedSubtitleFiles(itemId);
      // Resolve the pick by its saved path in case the list has shifted.
      const picked = savedSubtitleFor(itemId, subtitleIndex, subtitlePath);
      if (isLocalSubtitleIndex(subtitleIndex)) {
        // The menu lists today's files. A picked file gone since plays no
        // subtitle, as in the native player: the track re-apply turns off
        // whichever file mpv selected.
        const row = files.findIndex((f) => f.filePath === picked?.filePath);
        setCurrentSubtitleIndex(
          row >= 0 ? localSubtitleIndex(row) : SUBTITLES_OFF,
        );
      }
      // mpv selects a file added with select off too ("cached"): the last one
      // added plays, so the picked one goes last.
      for (const saved of files) {
        if (saved.filePath === picked?.filePath) continue;
        await videoRef.current?.addSubtitleFile?.(saved.filePath, false);
      }
      if (picked)
        await videoRef.current?.addSubtitleFile?.(picked.filePath, true);
    };

    preloadLocalSubtitles();
  }, [isVideoLoaded, itemId]);

  // The loader takes the player down: the next one opens its file again, at the
  // same address or not.
  useEffect(() => {
    if (itemStatus.isLoading || streamStatus.isLoading)
      openStreamRef.current = null;
  }, [itemStatus.isLoading, streamStatus.isLoading]);

  const hasError = itemStatus.isError || streamStatus.isError;
  if (
    hasError ||
    itemStatus.isLoading ||
    streamStatus.isLoading ||
    !item ||
    !stream
  ) {
    // iOS keeps the back swipe off for the player (playerRouteOptions), so the
    // screens shown before it has a stream carry their own way out. TV leaves
    // through the remote's back key.
    const closeBeforePlayback = Platform.isTV ? null : (
      <TouchableOpacity
        onPress={() => router.back()}
        accessibilityRole='button'
        accessibilityLabel={t("common.close")}
        className='absolute aspect-square items-center justify-center rounded-xl'
        style={{
          top: safeAreaInsets.top + HEADER_LAYOUT.CONTAINER_PADDING,
          right: safeAreaInsets.right + HEADER_LAYOUT.CONTAINER_PADDING,
          padding: HEADER_LAYOUT.CONTAINER_PADDING,
        }}
      >
        <Ionicons name='close' size={ICON_SIZES.HEADER} color='white' />
      </TouchableOpacity>
    );

    return (
      <View
        className='items-center justify-center bg-black'
        style={{ flex: 1 }}
      >
        {hasError ? (
          <Text className='text-white'>{t("player.error")}</Text>
        ) : (
          <Loader />
        )}
        {closeBeforePlayback}
      </View>
    );
  }

  return (
    <OfflineModeProvider isOffline={offline}>
      <PlayerProvider
        playerRef={videoRef}
        item={item}
        mediaSource={trackMediaSource}
        isVideoLoaded={isVideoLoaded}
        tracksReady={tracksReady}
        downloadedItem={downloadedItem}
      >
        <VideoProvider
          getSubtitleDelay={getSubtitleDelay}
          getSessionPositionTicks={getSessionPositionTicks}
          getIsPaused={getIsPaused}
          onTvSubtitleSelect={
            Platform.isTV ? handleTvSubtitleSelection : undefined
          }
        >
          <View
            style={{
              flex: 1,
              backgroundColor: "black",
              height: "100%",
              width: "100%",
            }}
          >
            <View
              style={{
                display: "flex",
                width: "100%",
                height: "100%",
                position: "relative",
                flexDirection: "column",
                justifyContent: "center",
              }}
            >
              <VideoPlayerView
                ref={videoRef}
                source={videoSource}
                style={{ width: "100%", height: "100%" }}
                nowPlayingMetadata={nowPlayingMetadata}
                // Not on TV: the remote's keys go to JS there, and an active
                // session took Play/Pause again and undid the toggle.
                backgroundPlayback={!Platform.isTV}
                sessionSkipSeconds={sessionSkipSeconds}
                liveStream={
                  item?.Type === "Program" || item?.Type === "TvChannel"
                }
                {...menuPressProps}
                onProgress={onProgress}
                onPlaybackStateChange={onPlayerState}
                onPictureInPictureChange={_onPictureInPictureChange}
                onPlaybackEnd={(e) => {
                  endedStreamRef.current = stream;
                  // Not once another episode was asked for: the route can
                  // still name this one, and it would go on a second time.
                  if (routeItemIdRef.current === itemId && hasReachedItemEnd())
                    setEndedStream(stream);
                  // iOS is opening the window by itself: the controls go, as
                  // they do when the button asks for it, and come back if it
                  // does not open.
                  if (e.nativeEvent.isPictureInPictureStarting) {
                    setIsPipMode(true);
                    leftEndedStreamRef.current = stream;
                  }
                  if (e.nativeEvent.isInPictureInPicture) stopEndedInWindow();
                }}
                onLoad={() => {
                  setIsVideoLoaded(true);
                  applySpeed();
                }}
                onError={(e: { nativeEvent: MpvOnErrorEventPayload }) => {
                  console.error("Video Error:", e.nativeEvent);
                  if (
                    !hasPlaybackStarted &&
                    releasedStreamRef.current !== stream
                  )
                    setStreamStatus({ isLoading: false, isError: true });
                  if (AppState.currentState === "active")
                    Alert.alert(
                      t("player.error"),
                      t("player.an_error_occurred_while_playing_the_video"),
                    );
                  else backgroundFailureRef.current = stream;
                  // Attach the negotiation and decode facts that make a
                  // player error diagnosable; the native probe is
                  // best-effort and must never block or swallow the error
                  // path — a wedged player may never settle the promise, so
                  // it races a timeout.
                  void (async () => {
                    const technical = await Promise.race([
                      getTechnicalInfo().catch(() => ({})),
                      new Promise<Record<string, never>>((resolve) =>
                        setTimeout(() => resolve({}), 2000),
                      ),
                    ]);
                    logAndCaptureError(
                      "Video playback error",
                      e.nativeEvent?.error ?? e.nativeEvent,
                      {
                        playMethod,
                        transcodeReasons,
                        container: stream?.mediaSource?.Container,
                        offline,
                        technical,
                      },
                    );
                  })();
                }}
                onTracksReady={() => {
                  if (subtitleDelayRef.current.itemId !== itemId) return;
                  setTracksReady(true);
                  setReadyEvents((count) => count + 1);
                  // A mute asked for while the player was still mounting never
                  // reached a native handle; this is the first moment one
                  // exists.
                  reapplyPlayerMute();
                  // Same for the subtitle delay: an MPV mounted for a reload
                  // or a new stream starts at none.
                  if (onSubtitleDelayChange)
                    void videoRef.current?.setSubtitleDelay?.(
                      getSubtitleDelay(),
                    );
                  // Fired after embedded tracks enumerate and again after each
                  // external sub-add; re-resolve so the final fire (full track
                  // list) selects the right track by identity.
                  if (isLocalSubtitleIndex(currentSubtitleIndex))
                    void reselectSavedSubtitle(currentSubtitleIndex);
                  // Off for a pick the source does not list, or ExoPlayer
                  // shows a default text track of the file by itself.
                  else void applySubtitleSelection(listedSubtitle);
                }}
              />
              <AutoSubtitleNotice
                notice={autoSubtitleNotice}
                onDismiss={clearAutoSubtitleNotice}
              />
              {!hasPlaybackStarted && (
                <View
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    backgroundColor: "black",
                    justifyContent: "center",
                    alignItems: "center",
                  }}
                >
                  <Loader />
                </View>
              )}
            </View>
            {hasControls && item && (
              // Hidden, not unmounted, while a window is only expected: the
              // automatic skips live in the controls, and mounting them again
              // sets the position back to the route's.
              <View
                // Flattened when visible, its children would change parents.
                collapsable={false}
                pointerEvents={isPipExpected ? "none" : "box-none"}
                style={[
                  StyleSheet.absoluteFill,
                  { opacity: isPipExpected ? 0 : 1 },
                ]}
              >
                {Platform.isTV ? (
                  <TVControls
                    mediaSource={trackMediaSource}
                    item={item}
                    togglePlay={togglePlay}
                    setPlayback={setPlayback}
                    onPlayButtonPress={pressPlayButton}
                    isPlaying={isPlaying}
                    staysPaused={staysPaused}
                    isAskingRef={isAskingRef}
                    isSeeking={isSeeking}
                    progress={progress}
                    cacheProgress={cacheProgress}
                    isBuffering={isBuffering}
                    showControls={showControls}
                    setShowControls={setShowControls}
                    menuPressRef={menuPressRef}
                    play={play}
                    pause={pause}
                    seek={seek}
                    audioIndex={currentAudioIndex}
                    subtitleIndex={currentSubtitleIndex}
                    onAudioIndexChange={handleAudioIndexChange}
                    onSubtitleIndexChange={handleTvSubtitleSelection}
                    onBitrateChange={handleBitrateChange}
                    isMuted={isMuted}
                    onToggleMute={toggleMute}
                    playbackSpeed={currentPlaybackSpeed}
                    subtitleDelay={subtitleDelay}
                    onSubtitleDelayChange={onSubtitleDelayChange}
                    previousItem={previousItem}
                    nextItem={nextItem}
                    goToPreviousItem={goToPreviousItem}
                    goToNextItem={goToNextItem}
                    onRefreshSubtitleTracks={handleRefreshSubtitleTracks}
                    addSubtitleFile={addSubtitleFile}
                    showTechnicalInfo={showTechnicalInfo}
                    onToggleTechnicalInfo={handleToggleTechnicalInfo}
                    getTechnicalInfo={getTechnicalInfo}
                    playMethod={playMethod}
                    transcodeReasons={transcodeReasons}
                    autoQuality={autoQuality}
                    downloadedFiles={downloadedFiles}
                  />
                ) : (
                  <Controls
                    mediaSource={trackMediaSource}
                    item={item}
                    togglePlay={togglePlay}
                    isPlaying={isPlaying}
                    // Not once the route has moved on to another episode, nor
                    // once the end closed the window and stopped the session.
                    hasEnded={
                      endedStream === stream &&
                      item.Id === itemId &&
                      !isPlaybackStopped
                    }
                    isSeeking={isSeeking}
                    progress={progress}
                    cacheProgress={cacheProgress}
                    isBuffering={isBuffering}
                    showControls={showControls}
                    setShowControls={setShowControls}
                    startPictureInPicture={startPictureInPicture}
                    play={play}
                    pause={pause}
                    seek={seek}
                    onGoToItem={handleGoToItem}
                    enableTrickplay={true}
                    aspectRatio={aspectRatio}
                    isZoomedToFill={isZoomedToFill}
                    onZoomToggle={handleZoomToggle}
                    api={api}
                    downloadedFiles={downloadedFiles}
                    playbackSpeed={currentPlaybackSpeed}
                    setPlaybackSpeed={handleSetPlaybackSpeed}
                    subtitleDelay={subtitleDelay}
                    onSubtitleDelayChange={onSubtitleDelayChange}
                    onHoldSpeedStart={handleHoldSpeedStart}
                    onHoldSpeedEnd={handleHoldSpeedEnd}
                    showTechnicalInfo={showTechnicalInfo}
                    onToggleTechnicalInfo={handleToggleTechnicalInfo}
                    getTechnicalInfo={getTechnicalInfo}
                    playMethod={playMethod}
                    transcodeReasons={transcodeReasons}
                    autoQuality={autoQuality}
                  />
                )}
              </View>
            )}
          </View>
        </VideoProvider>
      </PlayerProvider>
    </OfflineModeProvider>
  );
}
