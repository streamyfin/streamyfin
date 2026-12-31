import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SharedValue } from "react-native-reanimated";
import { NEXT_EPISODE_COUNTDOWN_MS } from "@/constants/Playback";
import { useSettings } from "@/utils/atoms/settings";
import {
  decideStillWatchingOnce,
  isStillWatchingDueAtEnd,
  peekStillWatchingDecision,
  previewStillWatchingDecision,
  releaseStillWatchingDecision,
} from "@/utils/stillWatching";
import { CONTROLS_CONSTANTS } from "../constants";

interface UseStillWatchingPromptProps {
  item: BaseItemDto;
  nextItem?: BaseItemDto | null;
  /** Live playback position, in ms. */
  progress: SharedValue<number>;
  max: SharedValue<number>;
  maxMs: number;
  /** The position feed kept live near the end, see useVideoTime. */
  currentTime: number;
  remainingTime: number;
  isOutroActive: boolean;
  playbackSpeed?: number;
  /** Paused by the viewer: the prompt waits for playback to resume. */
  staysPaused?: boolean;
  pause: () => void;
}

/**
 * Whether the Classic player goes on to the next episode by itself, on the
 * phone and on the TV: the autoplay setting, and "Still watching?" when the
 * session is long enough to ask.
 */
export function useStillWatchingPrompt({
  item,
  nextItem,
  progress,
  max,
  maxMs,
  currentTime,
  remainingTime,
  isOutroActive,
  playbackSpeed,
  staysPaused,
  pause,
}: UseStillWatchingPromptProps) {
  const { settings } = useSettings();
  // The "Still watching?" prompt itself waits for the end, so it never covers a video that is
  // still playing.
  const [stillWatchingVisible, setStillWatchingVisible] = useState(false);

  const autoPlayWanted = !!nextItem && settings.autoPlayNextEpisode !== false;
  const inCountdownWindow = remainingTime < NEXT_EPISODE_COUNTDOWN_MS;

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
      remainingMs: max.get() - progress.get(),
      playbackRate: playbackSpeed,
      tracksInput: true,
    });
  const inDecisionWindow = isOutroActive || inCountdownWindow;
  // Armed: a tick from this episode's own playback has been seen, not the 0/0
  // a freshly mounted item starts from. Unarmed, a decision already taken for
  // this episode (before a remount, such as a track change) still holds the
  // countdown back, but nothing is decided or released on placeholder values,
  // and only an armed player shows the prompt.
  const stillWatchingArmed = stillWatchingArmedRef.current;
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
    if (!stillWatchingArmed || !item.Id) return;
    if (inDecisionWindow) {
      decideStillWatchingOnce(item.Id, isDueNow);
    } else {
      // Leaving the window (a seek back) lets go, so the end is judged again.
      releaseStillWatchingDecision(item.Id);
    }
  });

  // Reset whenever the item changes. direct-player remounts Controls on an
  // episode switch today, so this mostly covers the mount itself.
  // biome-ignore lint/correctness/useExhaustiveDependencies(item.Id): a new item starts unarmed, with no prompt
  useEffect(() => {
    stillWatchingArmedRef.current = false;
    setStillWatchingVisible(false);
  }, [item.Id]);

  useEffect(() => {
    if (stillWatchingVisible || maxMs <= 0) {
      return;
    }
    if (
      currentTime > 0 &&
      remainingTime > CONTROLS_CONSTANTS.STILL_WATCHING_EOF_WINDOW_MS
    ) {
      stillWatchingArmedRef.current = true;
      return;
    }
    if (
      stillWatchingRequired &&
      !staysPaused &&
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
    staysPaused,
    maxMs,
    currentTime,
    remainingTime,
    pause,
    item.Id,
  ]);

  // A real tick, not the 0/0 a freshly mounted item starts from.
  const isInLastMoments =
    currentTime > 0 &&
    maxMs > 0 &&
    remainingTime <= CONTROLS_CONSTANTS.STILL_WATCHING_EOF_WINDOW_MS;

  // A due or unanswered prompt holds autoplay, whoever asks for it; a tap on
  // the shown prompt can make it no longer due.
  const holdsAutoplay = stillWatchingRequired || stillWatchingVisible;

  return {
    stillWatchingVisible,
    inCountdownWindow,
    holdsAutoplay,
    // Whether the "Next Episode" countdown can be rendered at all. The Skip
    // Credits button yields to it only when this is true; if autoplay is
    // disabled or the prompt is due, Skip Credits must stay available. A shown
    // prompt keeps it away even after a touch makes the prompt no longer due,
    // or the countdown would auto-advance under an unanswered prompt.
    willShowNextEpisode: autoPlayWanted && !holdsAutoplay,
    /** This episode has played, and is in its last moments. */
    isAtEnd: stillWatchingArmed && isInLastMoments,
    /** The same, also for one opened there. */
    isInLastMoments,
    /** For every navigation, before it. */
    disarmStillWatching: useCallback(() => {
      stillWatchingArmedRef.current = false;
    }, []),
  };
}
