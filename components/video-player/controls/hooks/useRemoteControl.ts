import {
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Alert } from "react-native";
import { type SharedValue, useSharedValue } from "react-native-reanimated";
import { useTVBackPress } from "@/hooks/useTVBackPress";
import { useTVEventHandler } from "@/hooks/useTVEventHandler";
import i18n from "@/i18n";
import { useSettings } from "@/utils/atoms/settings";
import { markStillWatchingInput } from "@/utils/stillWatching";

interface UseRemoteControlProps {
  showControls: boolean;
  toggleControls: () => void;
  /** When true, the D-pad leaves playback alone (a sheet is open over the player) */
  disableSeeking?: boolean;
  /** Callback for back/menu button press (tvOS: menu, Android TV: back) */
  onBack?: () => void;
  /** Callback to hide controls (called on back press when controls are visible) */
  onHideControls?: () => void;
  /** Filled with what a Menu press does when the Apple TV's video view takes it */
  menuPressRef?: Ref<() => void>;
  /** Title of the video being played (shown in exit confirmation) */
  videoTitle?: string;
  /** Whether the progress bar currently has focus */
  isProgressBarFocused?: boolean;
  /** Callback for seeking left when progress bar is focused */
  onSeekLeft?: () => void;
  /** Callback for seeking right when progress bar is focused */
  onSeekRight?: () => void;
  /** Callback for seeking left when controls are hidden (minimal seek mode) */
  onMinimalSeekLeft?: () => void;
  /** Callback for seeking right when controls are hidden (minimal seek mode) */
  onMinimalSeekRight?: () => void;
  /** Callback for any interaction that should reset the controls timeout */
  onInteraction?: () => void;
  /** Callback when long press seek left starts (eventKeyAction: 0) */
  onLongSeekLeftStart?: () => void;
  /** Callback when long press seek right starts (eventKeyAction: 0) */
  onLongSeekRightStart?: () => void;
  /** Callback when long press seek ends (eventKeyAction: 1) */
  onLongSeekStop?: () => void;
  /** Callback when up/down D-pad pressed (to show controls with play button focused) */
  onVerticalDpad?: () => void;
  /** Called before the exit confirmation Alert is shown (e.g., to pause countdown) */
  onWillExit?: () => void;
  /** Called when the user cancels the exit confirmation Alert */
  onCancelExit?: () => void;
  // Legacy props - kept for backwards compatibility with mobile Controls.tsx
  // These are ignored in the simplified implementation
  progress?: SharedValue<number>;
  min?: SharedValue<number>;
  max?: SharedValue<number>;
  isPlaying?: boolean;
  seek?: (value: number) => void;
  play?: () => void;
  togglePlay?: () => void;
  /** Plays or pauses, whichever is asked: the keys of a remote that has both */
  setPlayback?: (playing: boolean) => void;
  calculateTrickplayUrl?: (progressInTicks: number) => void;
  handleSeekForward?: (seconds: number) => void;
  handleSeekBackward?: (seconds: number) => void;
}

/**
 * Hook to manage TV remote control interactions.
 * Simplified version - D-pad navigation is handled by native focus system.
 * This hook handles:
 * - Showing controls on any button press
 * - Play/pause button on TV remote
 */
export function useRemoteControl({
  showControls,
  togglePlay,
  setPlayback,
  disableSeeking = false,
  onBack,
  onHideControls,
  menuPressRef,
  videoTitle,
  isProgressBarFocused,
  onSeekLeft,
  onSeekRight,
  onMinimalSeekLeft,
  onMinimalSeekRight,
  onInteraction,
  onLongSeekLeftStart,
  onLongSeekRightStart,
  onLongSeekStop,
  onVerticalDpad,
  onWillExit,
  onCancelExit,
}: UseRemoteControlProps) {
  const { settings } = useSettings();
  const confirmBeforeStoppingRef = useRef(
    settings.confirmBeforeStoppingPlayback,
  );

  // Keep these for backward compatibility with the component
  const remoteScrubProgress = useSharedValue<number | null>(null);
  const isRemoteScrubbing = useSharedValue(false);
  const [showRemoteBubble] = useState(false);
  const [isSliding] = useState(false);
  const [time] = useState({ hours: 0, minutes: 0, seconds: 0 });

  // Use refs to avoid stale closures in BackHandler
  const showControlsRef = useRef(showControls);
  const onHideControlsRef = useRef(onHideControls);
  const onBackRef = useRef(onBack);
  const videoTitleRef = useRef(videoTitle);
  const onWillExitRef = useRef(onWillExit);
  const onCancelExitRef = useRef(onCancelExit);
  const onLongSeekStopRef = useRef(onLongSeekStop);
  const heldArrowRef = useRef<"left" | "right" | null>(null);

  useEffect(() => {
    showControlsRef.current = showControls;
    onHideControlsRef.current = onHideControls;
    onBackRef.current = onBack;
    videoTitleRef.current = videoTitle;
    onWillExitRef.current = onWillExit;
    onCancelExitRef.current = onCancelExit;
    onLongSeekStopRef.current = onLongSeekStop;
    confirmBeforeStoppingRef.current = settings.confirmBeforeStoppingPlayback;
  }, [
    showControls,
    onHideControls,
    onBack,
    videoTitle,
    onWillExit,
    onCancelExit,
    onLongSeekStop,
    settings.confirmBeforeStoppingPlayback,
  ]);

  // A hold that began before the sheet opened would keep seeking under it.
  useEffect(() => {
    if (!disableSeeking) return;
    heldArrowRef.current = null;
    onLongSeekStopRef.current?.();
  }, [disableSeeking]);

  /** Leaves the player, through "Stop playback?" when the viewer wants it. */
  const requestExit = useCallback(() => {
    if (!onBackRef.current) return;
    // Signal Controls that exit is imminent (pauses countdown, sets guard)
    onWillExitRef.current?.();

    if (!confirmBeforeStoppingRef.current) {
      onBackRef.current();
      return;
    }

    Alert.alert(
      i18n.t("player.stopPlayback"),
      videoTitleRef.current
        ? i18n.t("player.stopPlayingTitle", {
            title: videoTitleRef.current,
          })
        : i18n.t("player.stopPlayingConfirm"),
      [
        {
          text: i18n.t("common.cancel"),
          style: "cancel",
          onPress: () => onCancelExitRef.current?.(),
        },
        {
          text: i18n.t("common.stop"),
          style: "destructive",
          onPress: onBackRef.current,
        },
      ],
    );
  }, []);

  // BackHandler owns player exit: Android TV sends hardware back here. On Apple
  // TV, Menu comes here only when no page is under the player: UIKit takes it
  // otherwise, and closes the player.
  useTVBackPress(() => {
    markStillWatchingInput();
    if (showControlsRef.current && onHideControlsRef.current) {
      // Controls are visible, so the first back press only hides them.
      onHideControlsRef.current();
      return true;
    }
    if (!onBackRef.current) return false;
    requestExit();
    return true;
  }, [requestExit]);

  // Only hides: the controls may have timed out while the press was on its way,
  // and leaving is then the next one's to ask.
  useImperativeHandle(
    menuPressRef,
    () => () => {
      markStillWatchingInput();
      onHideControlsRef.current?.();
    },
    [],
  );

  // TV remote control handling (no-op on non-TV platforms)
  useTVEventHandler((evt) => {
    if (!evt) return;
    // Focus moves come here too, those the app makes included.
    if (evt.eventType !== "focus" && evt.eventType !== "blur") {
      markStillWatchingInput();
    }

    // Back/menu is handled by useTVBackPress above. Keep this handler focused
    // on remote-control events like play/pause, D-pad, and long seek.
    if (evt.eventType === "menu") {
      return;
    }

    // Handle play/pause button press on TV remote
    if (evt.eventType === "playPause") {
      togglePlay?.();
      onInteraction?.();
      return;
    }

    // Some Android TV remotes have a key for each
    if (evt.eventType === "play" || evt.eventType === "pause") {
      setPlayback?.(evt.eventType === "play");
      onInteraction?.();
      return;
    }

    // The remote's events reach the player under an open sheet too. There the
    // D-pad belongs to the sheet, and only keeps visible controls from timing
    // out while the viewer browses it.
    if (disableSeeking) {
      if (showControls) onInteraction?.();
      return;
    }

    // Handle long press D-pad for continuous seeking (works in both modes)
    // Must be checked BEFORE the showControls check to work when controls are hidden
    if (evt.eventType === "longLeft") {
      if (evt.eventKeyAction === 0 && onLongSeekLeftStart) {
        // Key pressed - start continuous seeking backward
        heldArrowRef.current = "left";
        onLongSeekLeftStart();
      } else if (evt.eventKeyAction === 1 && onLongSeekStop) {
        // Key released - stop seeking
        heldArrowRef.current = null;
        onLongSeekStop();
      }
      return;
    }

    if (evt.eventType === "longRight") {
      if (evt.eventKeyAction === 0 && onLongSeekRightStart) {
        // Key pressed - start continuous seeking forward
        heldArrowRef.current = "right";
        onLongSeekRightStart();
      } else if (evt.eventKeyAction === 1 && onLongSeekStop) {
        // Key released - stop seeking
        heldArrowRef.current = null;
        onLongSeekStop();
      }
      return;
    }

    // Android keeps one long press state for every arrow: releasing a second one
    // resets it, and the held arrow is then released as a short press.
    if (evt.eventKeyAction === 1 && evt.eventType === heldArrowRef.current) {
      heldArrowRef.current = null;
      onLongSeekStop?.();
      return;
    }

    // Handle D-pad when controls are hidden
    if (!showControls) {
      // Ignore select/enter events - let the native Pressable handle them
      // This prevents controls from showing when pressing buttons like skip intro
      if (evt.eventType === "select" || evt.eventType === "enter") {
        return;
      }
      // Minimal seek mode for left/right
      if (evt.eventType === "left" && onMinimalSeekLeft) {
        onMinimalSeekLeft();
        return;
      }
      if (evt.eventType === "right" && onMinimalSeekRight) {
        onMinimalSeekRight();
        return;
      }
      // Up/down shows controls with play button focused
      if (
        (evt.eventType === "up" || evt.eventType === "down") &&
        onVerticalDpad
      ) {
        onVerticalDpad();
        return;
      }
      // Ignore all other events (focus/blur, swipes, etc.)
      // User can press up/down to show controls
      return;
    }

    // Controls are showing - handle seeking when progress bar is focused
    if (isProgressBarFocused) {
      if (evt.eventType === "left" && onSeekLeft) {
        onSeekLeft();
        return;
      }
      if (evt.eventType === "right" && onSeekRight) {
        onSeekRight();
        return;
      }
    }

    // Reset the timeout on any D-pad navigation when controls are showing
    onInteraction?.();
  });

  return {
    requestExit,
    remoteScrubProgress,
    isRemoteScrubbing,
    showRemoteBubble,
    isSliding,
    time,
  };
}
