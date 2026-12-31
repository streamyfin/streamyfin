import { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client";
import { useKeyEventListener } from "expo-key-event";
import { useLocalSearchParams } from "expo-router";
import {
  type FC,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
  Easing,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import ContinueWatchingOverlay from "@/components/video-player/controls/ContinueWatchingOverlay";
import { NEXT_EPISODE_COUNTDOWN_MS } from "@/constants/Playback";
import useRouter from "@/hooks/useAppRouter";
import { useHaptic } from "@/hooks/useHaptic";
import { useMediaSegments } from "@/hooks/useMediaSegments";
import { usePlaybackManager } from "@/hooks/usePlaybackManager";
import { useScreenReaderEnabled } from "@/hooks/useScreenReaderEnabled";
import { useServerVersion } from "@/hooks/useServerVersion";
import { useTrickplay } from "@/hooks/useTrickplay";
import type { TechnicalInfo } from "@/modules/mpv-player";
import { useDownload } from "@/providers/DownloadProvider";
import { DownloadedItem } from "@/providers/Downloads/types";
import { useOfflineMode } from "@/providers/OfflineModeProvider";
import { useSettings } from "@/utils/atoms/settings";
import { hasChapterMarkers } from "@/utils/chapters";
import { routeTrackSelection } from "@/utils/directPlayer/routeTrackIndexes";
import { resolveStartTicks } from "@/utils/directPlayer/sessionPosition";
import { listedMediaSource } from "@/utils/downloads/listedMediaSource";
import { recordedTracks } from "@/utils/downloads/recordedTracks";
import {
  getAdjacentStartTicks,
  getDefaultPlaySettings,
} from "@/utils/jellyfin/getDefaultPlaySettings";
import { getPlayingRunTimeTicks } from "@/utils/jellyfin/mediaSourceVersion";
import { sourceListingSubtitle } from "@/utils/jellyfin/subtitleUtils";
import { SEGMENT_SKIP_KEY, useSegments } from "@/utils/segments";
import {
  decideStillWatchingOnce,
  isStillWatchingDueAtEnd,
  markStillWatchingInput,
  peekStillWatchingDecision,
  previewStillWatchingDecision,
  recordStillWatchingAutoplay,
  releaseStillWatchingDecision,
  resetStillWatchingSession,
} from "@/utils/stillWatching";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";
import { burnedInDownloadSubtitle } from "@/utils/subtitles/trackMenu";
import { ticksToMs } from "@/utils/time";
import { BottomControls } from "./BottomControls";
import { CenterControls } from "./CenterControls";
import { CONTROLS_CONSTANTS } from "./constants";
import { ControlsHoldProvider } from "./contexts/ControlsHoldContext";
import { usePlayerContext } from "./contexts/PlayerContext";
import { AndroidSubtitleScaleOverlay } from "./dropdown/DropdownView";
import { EpisodeList } from "./EpisodeList";
import { GestureOverlay } from "./GestureOverlay";
import { HeaderControls } from "./HeaderControls";
import { useChapterNavigation } from "./hooks/useChapterNavigation";
import { useRemoteControl } from "./hooks/useRemoteControl";
import { useVideoNavigation } from "./hooks/useVideoNavigation";
import { useVideoSlider } from "./hooks/useVideoSlider";
import { useVideoTime } from "./hooks/useVideoTime";
import { SegmentSkippedNotice } from "./SegmentSkippedNotice";
import { SkipSegmentOverlay } from "./SkipSegmentOverlay";
import { TechnicalInfoOverlay } from "./TechnicalInfoOverlay";
import { useControlsTimeout } from "./useControlsTimeout";
import { PlaybackSpeedScope } from "./utils/playback-speed-settings";
import { type AspectRatio } from "./VideoScalingModeSelector";

interface Props {
  item: BaseItemDto;
  isPlaying: boolean;
  /** The item played to its end and its file is closed. Only iOS says so. */
  hasEnded?: boolean;
  isSeeking: SharedValue<boolean>;
  cacheProgress: SharedValue<number>;
  progress: SharedValue<number>;
  isBuffering: boolean;
  showControls: boolean;
  enableTrickplay?: boolean;
  togglePlay: () => void;
  setShowControls: (shown: boolean) => void;
  mediaSource?: MediaSourceInfo | null;
  seek: (ticks: number) => void;
  /** Another item was picked: said before the router is asked for it. */
  onGoToItem?: (itemId: string, isAutoPlay: boolean) => void;
  startPictureInPicture?: () => Promise<void>;
  play: () => void;
  pause: () => void;
  aspectRatio?: AspectRatio;
  isZoomedToFill?: boolean;
  onZoomToggle?: () => void;
  api?: Api | null;
  downloadedFiles?: DownloadedItem[];
  // Playback speed props
  playbackSpeed?: number;
  setPlaybackSpeed?: (speed: number, scope: PlaybackSpeedScope) => void;
  subtitleDelay?: number;
  onSubtitleDelayChange?: (seconds: number) => void;
  onHoldSpeedStart?: () => void;
  onHoldSpeedEnd?: () => void;
  // Technical info props
  showTechnicalInfo?: boolean;
  onToggleTechnicalInfo?: () => void;
  getTechnicalInfo?: () => Promise<TechnicalInfo>;
  playMethod?: "DirectPlay" | "DirectStream" | "Transcode";
  transcodeReasons?: string[];
  autoQuality?: string;
}

const CONTROLS_ANIMATION_CONFIG = {
  duration: 300,
  easing: Easing.out(Easing.quad),
};

// Shares its duration with the scrim dim in GestureOverlay so both halves
// of the speed boost dim together
const HOLD_SPEED_DIM_CONFIG = {
  duration: CONTROLS_CONSTANTS.HOLD_SPEED_DIM_DURATION,
  easing: Easing.out(Easing.quad),
};

export const Controls: FC<Props> = ({
  item,
  seek,
  onGoToItem,
  startPictureInPicture,
  play,
  pause,
  togglePlay,
  isPlaying,
  hasEnded = false,
  isSeeking,
  progress,
  isBuffering,
  cacheProgress,
  showControls,
  setShowControls,
  mediaSource,
  aspectRatio = "default",
  isZoomedToFill = false,
  onZoomToggle,
  api = null,
  downloadedFiles = undefined,
  playbackSpeed = 1.0,
  setPlaybackSpeed,
  subtitleDelay = 0,
  onSubtitleDelayChange,
  onHoldSpeedStart,
  onHoldSpeedEnd,
  showTechnicalInfo = false,
  onToggleTechnicalInfo,
  getTechnicalInfo,
  playMethod,
  transcodeReasons,
  autoQuality,
}) => {
  const offline = useOfflineMode();
  const { downloadedItem } = usePlayerContext();
  const { getDownloadedItemById } = useDownload();
  const { settings } = useSettings();
  // Decides where a matched alternate version starts, see
  // getAdjacentStartTicks. Whatever is cached will do: a server does not go
  // back a major version.
  const serverVersion = useServerVersion({
    staleTime: Number.POSITIVE_INFINITY,
  });
  const router = useRouter();
  const lightHapticFeedback = useHaptic("light");

  const [episodeView, setEpisodeView] = useState(false);
  const [showAudioSlider, setShowAudioSlider] = useState(false);
  const [showSubtitleScale, setShowSubtitleScale] = useState(false);
  // The "Still watching?" prompt itself waits for the end, so it never covers a video that is
  // still playing.
  const [stillWatchingVisible, setStillWatchingVisible] = useState(false);

  const { height: windowHeight, width: windowWidth } = useWindowDimensions();
  const { previousItem, nextItem } = usePlaybackManager({
    item,
    isOffline: offline,
  });

  const { trickPlayUrl, calculateTrickplayUrl, trickplayInfo } = useTrickplay(
    item,
    mediaSource?.Id,
  );

  const min = useSharedValue(0);
  // Regular value for use during render (avoids Reanimated warning)
  // The playing version's runtime: seek limit, remaining time, countdown.
  const maxMs = ticksToMs(getPlayingRunTimeTicks(item, mediaSource));
  const max = useSharedValue(maxMs);

  // Animation values for controls
  const controlsOpacity = useSharedValue(showControls ? 1 : 0);
  const headerTranslateY = useSharedValue(showControls ? 0 : -50);
  const bottomTranslateY = useSharedValue(showControls ? 0 : 50);

  // Animate controls visibility
  useEffect(() => {
    controlsOpacity.value = withTiming(
      showControls ? 1 : 0,
      CONTROLS_ANIMATION_CONFIG,
    );
    headerTranslateY.value = withTiming(
      showControls ? 0 : -10,
      CONTROLS_ANIMATION_CONFIG,
    );
    bottomTranslateY.value = withTiming(
      showControls ? 0 : 10,
      CONTROLS_ANIMATION_CONFIG,
    );
  }, [showControls, controlsOpacity, headerTranslateY, bottomTranslateY]);

  // Dim the controls while a speed boost is held so the video stays readable
  const handleHoldSpeedStart = useCallback(() => {
    if (showControls) {
      controlsOpacity.value = withTiming(
        CONTROLS_CONSTANTS.HOLD_SPEED_DIM_OPACITY,
        HOLD_SPEED_DIM_CONFIG,
      );
    }
    onHoldSpeedStart?.();
  }, [showControls, controlsOpacity, onHoldSpeedStart]);

  const handleHoldSpeedEnd = useCallback(() => {
    if (showControls) {
      controlsOpacity.value = withTiming(1, HOLD_SPEED_DIM_CONFIG);
    }
    onHoldSpeedEnd?.();
  }, [showControls, controlsOpacity, onHoldSpeedEnd]);

  // Top edge of the rendered video, so overlays sit inside the frame
  // instead of in the letterbox bars
  const videoTopOffset = useMemo(() => {
    if (isZoomedToFill) return 0;
    const videoStream = mediaSource?.MediaStreams?.find(
      (s) => s.Type === "Video",
    );
    if (!videoStream?.Width || !videoStream?.Height) return 0;
    const videoAspect = videoStream.Width / videoStream.Height;
    const screenAspect = windowWidth / windowHeight;
    if (screenAspect >= videoAspect) return 0;
    return (windowHeight - windowWidth / videoAspect) / 2;
  }, [isZoomedToFill, mediaSource, windowWidth, windowHeight]);

  // Create animated styles
  const headerAnimatedStyle = useAnimatedStyle(() => ({
    opacity: controlsOpacity.value,
    transform: [{ translateY: headerTranslateY.value }],
    position: "absolute" as const,
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
  }));

  const centerAnimatedStyle = useAnimatedStyle(() => ({
    opacity: controlsOpacity.value,
    position: "absolute" as const,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 5,
  }));

  const bottomAnimatedStyle = useAnimatedStyle(() => ({
    opacity: controlsOpacity.value,
    transform: [{ translateY: bottomTranslateY.value }],
    position: "absolute" as const,
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 10,
  }));

  // Initialize progress values - MPV uses milliseconds
  useEffect(() => {
    if (item) {
      // Where the player starts, not the item's resume point: that is the
      // primary version's, and can lie past the end of a shorter cut.
      progress.value = ticksToMs(
        resolveStartTicks(
          playbackPositionRef.current,
          item.UserData?.PlaybackPositionTicks,
        ),
      );
    }
  }, [item, progress]);

  useEffect(() => {
    max.value = maxMs;
  }, [maxMs, max]);

  // Navigation hooks
  const {
    handleSeekBackward,
    handleSeekForward,
    handleSkipBackward,
    handleSkipForward,
  } = useVideoNavigation({
    progress,
    isPlaying,
    seek,
    play,
  });

  useKeyEventListener((e) => {
    if (e?.eventType !== "press") return;
    markStillWatchingInput();
    // Nothing may resume playback under the prompt but its own answer.
    if (episodeView || showAudioSlider || stillWatchingVisible) return;
    const key = e.key;

    if (key === " " || key === "Spacebar" || key === "Space") {
      togglePlay();
    } else if (!Platform.isTV && key === "ArrowLeft") {
      // Exclude TV platforms to prevent conflicts with the remote control,
      // which uses the same arrow keys for directional UI navigation.
      handleSkipBackward();
    } else if (!Platform.isTV && key === "ArrowRight") {
      handleSkipForward();
    }
  });

  // The root position feed serves the still-watching/countdown predicates
  // only — the time displays subscribe to the shared values on their own
  // (BottomControls, NextEpisodeCountDownButton). No per-second state updates
  // re-render this tree while the controls are hidden; liveNearEndMs keeps
  // the last seconds live because both predicates live in that window.
  const { currentTime, remainingTime } = useVideoTime({
    progress,
    max,
    isSeeking,
    enabled: false,
    liveNearEndMs: NEXT_EPISODE_COUNTDOWN_MS,
  });

  // Chapter navigation hook
  const {
    hasChapters,
    hasPreviousChapter,
    hasNextChapter,
    goToPreviousChapter,
    goToNextChapter,
  } = useChapterNavigation({
    chapters: item.Chapters,
    progress,
    maxMs,
    seek,
  });

  const toggleControls = useCallback(() => {
    lightHapticFeedback();
    if (showControls) {
      setShowAudioSlider(false);
      setShowControls(false);
    } else {
      setShowControls(true);
    }
  }, [showControls, setShowControls, lightHapticFeedback]);

  // Remote control hook
  const {
    remoteScrubProgress,
    isRemoteScrubbing,
    showRemoteBubble,
    isSliding: isRemoteSliding,
    time: remoteTime,
  } = useRemoteControl({
    progress,
    min,
    max,
    showControls,
    isPlaying,
    seek,
    play,
    togglePlay,
    toggleControls,
    calculateTrickplayUrl,
    handleSeekForward,
    handleSeekBackward,
  });

  // Slider hook
  const {
    isSliding,
    time,
    handleSliderStart,
    handleTouchStart,
    handleTouchEnd,
    handleSliderComplete,
    handleSliderChange,
    seekTo,
  } = useVideoSlider({
    progress,
    isSeeking,
    isPlaying,
    seek,
    play,
    pause,
    calculateTrickplayUrl,
    showControls,
  });

  const effectiveProgress = useSharedValue(0);

  // Recompute progress whenever remote scrubbing is active or when progress significantly changes
  useAnimatedReaction(
    () => ({
      isScrubbing: isRemoteScrubbing.value,
      scrub: remoteScrubProgress.value,
      actual: progress.value,
    }),
    (current, previous) => {
      // Always update if scrubbing state changed or we're currently scrubbing
      if (
        current.isScrubbing !== previous?.isScrubbing ||
        current.isScrubbing
      ) {
        effectiveProgress.value =
          current.isScrubbing && current.scrub != null
            ? current.scrub
            : current.actual;
      } else {
        // When not scrubbing, only update if progress changed significantly (1 second)
        // MPV uses milliseconds
        const progressUnit = CONTROLS_CONSTANTS.PROGRESS_UNIT_MS;
        const progressDiff = Math.abs(current.actual - effectiveProgress.value);
        if (progressDiff >= progressUnit) {
          effectiveProgress.value = current.actual;
        }
      }
    },
  );

  const { playbackPosition, bitrateValue, subtitleIndex, audioIndex } =
    useLocalSearchParams<{
      playbackPosition: string;
      bitrateValue: string;
      audioIndex: string;
      subtitleIndex: string;
    }>();
  // Read when the item changes only: the player rewrites the param as it goes.
  const playbackPositionRef = useRef(playbackPosition);
  playbackPositionRef.current = playbackPosition;

  // Fetch all segments for the current item
  const { data: segments } = useSegments(
    item.Id ?? "",
    offline,
    downloadedFiles,
    api,
  );

  // Unified segment orchestration (identical mechanism on mobile and TV):
  // overlap priority + a single auto-skip driver live in the shared hook.
  const {
    activeSegment,
    skipActiveSegment: onSkipSegment,
    showSkipButton: showSkipSegmentButton,
    isOutroActive: showSkipOutroButton,
    skipOutro: onSkipOutro,
    hasContentAfterCredits,
    skippedNotice,
  } = useMediaSegments({
    segments,
    progress,
    maxMs,
    seek,
    play,
    isPlaying,
    isBuffering,
  });

  const { t } = useTranslation();
  const skipSegmentButtonText = t(
    SEGMENT_SKIP_KEY[activeSegment?.type ?? "Intro"],
  );
  const skipOutroButtonText = t(SEGMENT_SKIP_KEY.Outro);

  // Same gate as the bookmark icon in BottomControls, so the skip overlay
  // only shifts left when the icon is actually shown.
  const showsChapterIcon = useMemo(
    () => hasChapterMarkers(item.Chapters, maxMs),
    [item.Chapters, maxMs],
  );

  const autoPlayWanted = !!nextItem && settings.autoPlayNextEpisode !== false;
  // An end the player reported is in the window wherever the last position fell.
  const inCountdownWindow =
    hasEnded || remainingTime < NEXT_EPISODE_COUNTDOWN_MS;

  // Autoplay would run at EOF but the session is long enough to ask "Still
  // watching?" there instead, with playback paused — mirroring the native
  // player's stillWatchingRequired flow.
  //
  // An autoplay records the episode synchronously while currentTime and
  // remainingTime still hold the outgoing episode's near-zero values (the
  // next item loads async), so "at EOF" alone would fire the prompt over the
  // incoming episode. Only a progress tick from mid-playback of the episode
  // itself arms the trigger, and every navigation disarms it.
  const stillWatchingArmedRef = useRef(false);
  // Set by every navigation, until the next item is in: the episode it leaves
  // has nothing left to ask.
  const hasLeftItemRef = useRef(false);
  // Decided once the credits or the countdown window start, so time passing
  // can't swap Skip Credits, the countdown and the prompt around under the
  // viewer; an input can only cancel a due prompt, as the idle rule needs. The decision lives
  // with the session, not this component, so a track change that remounts
  // the player keeps it. Taken without the autoplay gate, so a next item that
  // resolves late still gets the prompt.
  // Read the shared values, not the remainingTime state above: the decision
  // window opens at outro entry, which can sit minutes before the tail, and
  // there the gated feed would still hold the stale position from mount.
  const isDueNow = () =>
    isStillWatchingDueAtEnd({
      preset: settings.stillWatchingPreset,
      remainingMs: hasEnded ? 0 : max.get() - progress.get(),
      playbackRate: playbackSpeed,
      tracksInput: true,
    });
  const inDecisionWindow = showSkipOutroButton || inCountdownWindow;
  // Armed: a tick from this episode's own playback has been seen, not the 0/0
  // a freshly mounted item starts from. Unarmed, a decision already taken for
  // this episode (before a remount, such as a track change) still holds the
  // countdown back, but nothing is decided or released on placeholder values,
  // and only an armed player shows the prompt. An end the player reported arms
  // it too: back from picture in picture, no tick follows, and no decision yet
  // is not a decision to go on.
  const stillWatchingArmed =
    stillWatchingArmedRef.current || (hasEnded && !hasLeftItemRef.current);
  // Only read here: React may run a render and throw it away, and the
  // decision is shared with the native player and with the next mount. The
  // effect below takes it, for the render that was kept.
  const stillWatchingDue =
    !inDecisionWindow || !item.Id
      ? false
      : stillWatchingArmed
        ? previewStillWatchingDecision(item.Id, isDueNow)
        : (peekStillWatchingDecision(item.Id) ?? false);
  const stillWatchingRequired = autoPlayWanted && stillWatchingDue;

  // After every render, on purpose: the window, the arming and the inputs
  // that can make a "due" decision stale all move between two of them.
  useEffect(() => {
    if (!stillWatchingArmed || hasLeftItemRef.current || !item.Id) return;
    if (inDecisionWindow) {
      decideStillWatchingOnce(item.Id, isDueNow);
    } else {
      // Leaving the window (a seek back) lets go, so the end is judged again.
      releaseStillWatchingDecision(item.Id);
    }
  });

  // Whether the "Next Episode" countdown can be rendered at all. The Skip
  // Credits button yields to it only when this is true; if autoplay is
  // disabled or the prompt is due, Skip Credits must stay available. A shown
  // prompt keeps it away even after a touch makes the prompt no longer due,
  // or the countdown would auto-advance under an unanswered prompt.
  const willShowNextEpisode =
    autoPlayWanted && !stillWatchingRequired && !stillWatchingVisible;

  // Credits segment metadata (hasContentAfterCredits) can be wrong, so this
  // path only swaps Skip Credits for a manually-tappable Next Episode button
  // — it must never auto-advance on its own.
  const showNextEpisodeFromCredits =
    willShowNextEpisode && showSkipOutroButton && !hasContentAfterCredits;

  // Driven by actual playback position vs. duration, independent of segment
  // metadata, so it's safe to auto-advance from this trigger.
  const showNextEpisodeFromRemainingTime =
    willShowNextEpisode && inCountdownWindow;

  const showNextEpisode =
    showNextEpisodeFromCredits || showNextEpisodeFromRemainingTime;
  // Whether reaching the end of the item may advance on its own. Pausing is
  // not a reason to take that away: the countdown follows the remaining time,
  // which stops moving while playback does.
  const autoAdvanceNextEpisode = showNextEpisodeFromRemainingTime;

  // Reset whenever the item changes. direct-player remounts Controls on an
  // episode switch today, so this mostly covers the mount itself.
  useEffect(() => {
    stillWatchingArmedRef.current = false;
    hasLeftItemRef.current = false;
    setStillWatchingVisible(false);
  }, [item.Id]);

  useEffect(() => {
    if (stillWatchingVisible) return;
    // Nothing plays any more, however far from the end the last position was.
    if (hasEnded) {
      if (!stillWatchingRequired || hasLeftItemRef.current) return;
      setStillWatchingVisible(true);
      pause();
      return;
    }
    if (maxMs <= 0) return;
    if (
      currentTime > 0 &&
      remainingTime > CONTROLS_CONSTANTS.STILL_WATCHING_EOF_WINDOW_MS
    ) {
      stillWatchingArmedRef.current = true;
      hasLeftItemRef.current = false;
      return;
    }
    if (
      stillWatchingRequired &&
      // Or a real tick (not the 0/0 placeholder) after a remount inside the
      // last moments, where arming can't happen: the known decision held the
      // countdown back, so the prompt must come or the episode just stops.
      (stillWatchingArmedRef.current ||
        (currentTime > 0 &&
          !!item.Id &&
          peekStillWatchingDecision(item.Id) === true)) &&
      remainingTime <= CONTROLS_CONSTANTS.STILL_WATCHING_EOF_WINDOW_MS
    ) {
      setStillWatchingVisible(true);
      pause();
    }
  }, [
    stillWatchingVisible,
    stillWatchingRequired,
    hasEnded,
    maxMs,
    currentTime,
    remainingTime,
    pause,
    item.Id,
  ]);

  // goToItemCommon's `item` is the one it goes to; this one is playing.
  const playingItem = item;

  const goToItemCommon = useCallback(
    (item: BaseItemDto, isAutoPlay: boolean) => {
      if (!item || !settings) {
        return;
      }
      stillWatchingArmedRef.current = false;
      hasLeftItemRef.current = true;
      lightHapticFeedback();
      // What plays now, as the player and its menus resolve it: a download
      // opens with no track in its route and plays the ones its record names.
      const previousIndexes = routeTrackSelection({
        audioIndex,
        subtitleIndex,
        offline,
        downloaded: downloadedItem?.userData,
      });

      // Offline the next episode plays its own file, which can be another
      // version than the server's first, with the tracks its download recorded.
      const nextDownload =
        offline && item.Id ? getDownloadedItemById(item.Id) : undefined;
      const {
        mediaSource: newMediaSource,
        audioIndex: defaultAudioIndex,
        subtitleIndex: defaultSubtitleIndex,
        carried,
      } = getDefaultPlaySettings(
        nextDownload?.mediaSource
          ? { ...item, MediaSources: [listedMediaSource(nextDownload)] }
          : item,
        settings,
        {
          indexes: previousIndexes,
          source: sourceListingSubtitle(
            playingItem,
            mediaSource,
            previousIndexes.subtitleIndex,
          ),
          offline,
        },
      );
      // What does not carry over is what the download recorded.
      const recorded = recordedTracks(nextDownload?.userData);
      const nextAudioIndex =
        recorded && !carried?.audio
          ? recorded.audioStreamIndex
          : defaultAudioIndex;
      // The one it recorded can be missing: its file never reached the device.
      const recordedSubtitleMissing =
        recorded?.subtitleStreamIndex !== undefined &&
        recorded.subtitleStreamIndex !== SUBTITLES_OFF &&
        !newMediaSource?.MediaStreams?.some(
          ({ Type, Index }) =>
            Type === "Subtitle" && Index === recorded.subtitleStreamIndex,
        );
      // A subtitle burned into the next file shows whatever carries over:
      // another one would draw over it, with no row in the menu to turn it off.
      const nextSubtitleIndex =
        burnedInDownloadSubtitle(nextDownload)?.Index ??
        (recorded && !carried?.subtitle && !recordedSubtitleMissing
          ? recorded.subtitleStreamIndex
          : defaultSubtitleIndex);

      onGoToItem?.(item.Id ?? "", isAutoPlay);
      // Use setParams instead of replace to avoid unmounting/remounting the player,
      // which would create a new MPV native view and crash with "mp_initialize already initialized".
      router.setParams({
        ...(offline && { offline: "true" }),
        itemId: item.Id ?? "",
        audioIndex: nextAudioIndex?.toString() ?? "",
        subtitleIndex: nextSubtitleIndex?.toString() ?? "",
        mediaSourceId: newMediaSource?.Id ?? "",
        bitrateValue: bitrateValue?.toString(),
        playbackPosition:
          getAdjacentStartTicks(
            item,
            newMediaSource,
            offline,
            serverVersion,
          )?.toString() ?? "",
      });
    },
    [
      settings,
      subtitleIndex,
      audioIndex,
      downloadedItem,
      getDownloadedItemById,
      playingItem,
      mediaSource,
      bitrateValue,
      router,
      offline,
      serverVersion,
      onGoToItem,
    ],
  );

  // Any navigation the viewer picks is a play they started themselves: a new
  // session, as in jellyfin-web. Autoplay goes through goToItemCommon alone.
  const goToItemByUser = useCallback(
    (target: BaseItemDto) => {
      resetStillWatchingSession();
      goToItemCommon(target, false);
    },
    [goToItemCommon],
  );

  const goToPreviousItem = useCallback(() => {
    if (!previousItem) {
      return;
    }
    goToItemByUser(previousItem);
  }, [previousItem, goToItemByUser]);

  const goToNextItem = useCallback(
    ({ isAutoPlay }: { isAutoPlay?: boolean }) => {
      if (!nextItem) {
        return;
      }

      // "Continue watching" is a deliberate advance too.
      if (!isAutoPlay) {
        goToItemByUser(nextItem);
        return;
      }

      // A due or unanswered prompt holds autoplay, whoever asks for it; a tap
      // on the shown prompt can make it no longer due.
      if (stillWatchingRequired || stillWatchingVisible) return;
      recordStillWatchingAutoplay();
      goToItemCommon(nextItem, true);
    },
    [
      nextItem,
      goToItemCommon,
      goToItemByUser,
      stillWatchingRequired,
      stillWatchingVisible,
    ],
  );

  // Add a memoized handler for autoplay next episode
  const handleNextEpisodeAutoPlay = useCallback(() => {
    goToNextItem({ isAutoPlay: true });
  }, [goToNextItem]);

  // Add a memoized handler for manual next episode
  const handleNextEpisodeManual = useCallback(() => {
    goToNextItem({ isAutoPlay: false });
  }, [goToNextItem]);

  const hideControls = useCallback(() => {
    setShowControls(false);
    setShowAudioSlider(false);
  }, [setShowControls]);
  const openSubtitleScale = useCallback(() => setShowSubtitleScale(true), []);
  const closeSubtitleScale = useCallback(() => setShowSubtitleScale(false), []);

  const screenReaderEnabled = useScreenReaderEnabled();
  // The same conditions as the Native player's canAutoHide. What opens deeper
  // in the tree (the menu, a sheet, a slider) holds them through the context.
  const { handleControlsInteraction, holdControls, touchHandlers } =
    useControlsTimeout({
      showControls,
      isSliding: isSliding || isRemoteSliding,
      episodeView,
      onHideControls: hideControls,
      timeout: CONTROLS_CONSTANTS.TIMEOUT,
      disabled:
        !isPlaying ||
        isBuffering ||
        showSubtitleScale ||
        showTechnicalInfo ||
        screenReaderEnabled,
    });

  const switchOnEpisodeMode = useCallback(() => {
    setEpisodeView(true);
    if (isPlaying) {
      togglePlay();
    }
  }, [isPlaying, togglePlay]);

  const overlay = (
    <View
      style={styles.controlsContainer}
      pointerEvents='box-none'
      {...touchHandlers}
      // Any touch on the player counts as "still watching", the idle half of
      // the prompt's rule, and gives the controls their whole delay again. The
      // capture phase sees every touch before a child claims it, and returning
      // false leaves the touch to that child.
      onStartShouldSetResponderCapture={() => {
        markStillWatchingInput();
        handleControlsInteraction();
        return false;
      }}
    >
      {episodeView ? (
        <EpisodeList
          item={item}
          close={() => setEpisodeView(false)}
          goToItem={goToItemByUser}
        />
      ) : (
        <>
          <GestureOverlay
            showControls={showControls}
            onToggleControls={toggleControls}
            onSkipForward={handleSkipForward}
            onSkipBackward={handleSkipBackward}
            onHoldSpeedStart={handleHoldSpeedStart}
            onHoldSpeedEnd={handleHoldSpeedEnd}
            isPlaying={isPlaying}
            videoTopOffset={videoTopOffset}
          />
          {Platform.OS === "android" && (
            <AndroidSubtitleScaleOverlay
              visible={showSubtitleScale}
              onClose={closeSubtitleScale}
              onBackgroundPress={() => {
                lightHapticFeedback();
                hideControls();
              }}
            />
          )}
          {/* Technical Info Overlay - rendered outside animated views to stay visible */}
          {getTechnicalInfo && (
            <TechnicalInfoOverlay
              showControls={showControls}
              visible={showTechnicalInfo}
              getTechnicalInfo={getTechnicalInfo}
              playMethod={playMethod}
              transcodeReasons={transcodeReasons}
              autoQuality={autoQuality}
              mediaSource={mediaSource}
              item={item}
            />
          )}
          <Animated.View
            style={headerAnimatedStyle}
            pointerEvents={showControls ? "auto" : "none"}
          >
            <HeaderControls
              item={item}
              showControls={showControls}
              startPictureInPicture={startPictureInPicture}
              switchOnEpisodeMode={switchOnEpisodeMode}
              goToPreviousItem={goToPreviousItem}
              goToNextItem={goToNextItem}
              previousItem={previousItem}
              nextItem={nextItem}
              aspectRatio={aspectRatio}
              isZoomedToFill={isZoomedToFill}
              onZoomToggle={onZoomToggle}
              playbackSpeed={playbackSpeed}
              setPlaybackSpeed={setPlaybackSpeed}
              subtitleDelay={subtitleDelay}
              onSubtitleDelayChange={onSubtitleDelayChange}
              showTechnicalInfo={showTechnicalInfo}
              onToggleTechnicalInfo={onToggleTechnicalInfo}
              onOpenSubtitleScale={openSubtitleScale}
            />
          </Animated.View>
          <Animated.View
            style={centerAnimatedStyle}
            pointerEvents={showControls ? "box-none" : "none"}
          >
            <CenterControls
              showControls={showControls}
              isPlaying={isPlaying}
              isBuffering={isBuffering}
              showAudioSlider={showAudioSlider}
              setShowAudioSlider={setShowAudioSlider}
              togglePlay={togglePlay}
              handleSkipBackward={handleSkipBackward}
              handleSkipForward={handleSkipForward}
              hasChapters={hasChapters}
              hasPreviousChapter={hasPreviousChapter}
              hasNextChapter={hasNextChapter}
              goToPreviousChapter={goToPreviousChapter}
              goToNextChapter={goToNextChapter}
            />
          </Animated.View>
          <Animated.View
            style={bottomAnimatedStyle}
            pointerEvents={showControls ? "auto" : "none"}
          >
            <BottomControls
              item={item}
              chapters={item.Chapters}
              durationMs={maxMs}
              showControls={showControls}
              isSliding={isSliding}
              showRemoteBubble={showRemoteBubble}
              progress={progress}
              isSeeking={isSeeking}
              handleControlsInteraction={handleControlsInteraction}
              min={min}
              max={max}
              effectiveProgress={effectiveProgress}
              cacheProgress={cacheProgress}
              handleSliderStart={handleSliderStart}
              handleSliderComplete={handleSliderComplete}
              handleSliderChange={handleSliderChange}
              handleTouchStart={handleTouchStart}
              handleTouchEnd={handleTouchEnd}
              seekTo={seekTo}
              trickPlayUrl={trickPlayUrl}
              trickplayInfo={trickplayInfo}
              time={isSliding || showRemoteBubble ? time : remoteTime}
            />
          </Animated.View>
          {/* Skip Intro / Skip Credits float independently of the controls so
              they're visible (and tappable) without summoning the controls. */}
          <SkipSegmentOverlay
            showSkipButton={showSkipSegmentButton}
            skipButtonText={skipSegmentButtonText}
            showSkipCreditButton={showSkipOutroButton}
            skipCreditButtonText={skipOutroButtonText}
            hasContentAfterCredits={hasContentAfterCredits}
            willShowNextEpisode={willShowNextEpisode}
            showNextEpisode={showNextEpisode}
            autoAdvanceNextEpisode={autoAdvanceNextEpisode}
            progress={progress}
            max={max}
            isSeeking={isSeeking}
            isPlaying={isPlaying}
            hasEnded={hasEnded}
            itemId={item.Id}
            nextIsEpisode={nextItem?.Type === "Episode"}
            skipIntro={onSkipSegment}
            skipCredit={onSkipOutro}
            onNextEpisodeFinish={handleNextEpisodeAutoPlay}
            onNextEpisodePress={handleNextEpisodeManual}
            controlsVisible={showControls}
            hasChapters={showsChapterIcon}
          />
          <SegmentSkippedNotice segment={skippedNotice} />
        </>
      )}
      {stillWatchingVisible && (
        <ContinueWatchingOverlay goToNextItem={goToNextItem} />
      )}
    </View>
  );

  return (
    <ControlsHoldProvider value={holdControls}>{overlay}</ControlsHoldProvider>
  );
};

const styles = StyleSheet.create({
  controlsContainer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
});
