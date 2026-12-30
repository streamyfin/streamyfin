import type { MediaStream } from "@jellyfin/sdk/lib/generated-client";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AppState } from "react-native";
import {
  type AutoSubtitleState,
  carryAutoSubtitleState,
  INITIAL_AUTO_SUBTITLE_STATE,
  resolveAutoSubtitleAction,
} from "@/utils/autoSubtitleOnMute";
import {
  findSubtitleTrackIdentity,
  listedSubtitleIndex,
  pickAutoSubtitleTrack,
} from "@/utils/jellyfin/subtitleUtils";
import type { AutoSubtitleNoticeKind } from "../AutoSubtitleNotice";

/**
 * Volume slides through zero while dragging a slider or holding a hardware key,
 * so let the value settle before acting on it.
 */
const MUTE_DEBOUNCE_MS = 400;

const isForeground = () => AppState.currentState === "active";
const subscribeToAppState = (listener: () => void) => {
  const subscription = AppState.addEventListener("change", listener);
  return () => subscription.remove();
};

type UseAutoSubtitlesOnMuteParams = {
  enabled: boolean;
  allowStreamRestart: boolean;
  isMuted: boolean;
  tracksReady: boolean;
  /**
   * The audio track playing is not listed yet, so `audioLanguage` is not its
   * own: a mute waits for it, since it picks the subtitle from that language.
   */
  awaitsAudioLanguage: boolean;
  isPipMode: boolean;
  itemId: string | undefined;
  currentSubtitleIndex: number;
  /** The user's pick: one the source does not list shows as off. */
  pickedSubtitleIndex: number;
  subtitleStreams: MediaStream[];
  isTranscoding: boolean;
  preferredLanguage: string | null | undefined;
  audioLanguage: string | null | undefined;
  onSelect: (index: number) => void;
  /** Keeps `index` as the pick, once `onSelect` has shown what of it is listed. */
  onPickRestored: (index: number) => void;
};

/**
 * Turn subtitles on while audio is muted and undo it when sound returns.
 *
 * All the policy lives in `resolveAutoSubtitleAction`, which is pure and unit
 * tested; this hook only feeds it debounced input and performs the action.
 */
export const useAutoSubtitlesOnMute = (
  params: UseAutoSubtitlesOnMuteParams,
) => {
  const [notice, setNotice] = useState<AutoSubtitleNoticeKind | null>(null);
  const stateRef = useRef<AutoSubtitleState>(INITIAL_AUTO_SUBTITLE_STATE);
  const wasMutedRef = useRef(false);
  // Read inputs through a ref so the debounced effect never restarts on a
  // stream or callback identity change, only on a real mute transition.
  const latest = useRef(params);
  // Assigned after commit, not during render: an abandoned render must not
  // leave the debounced effect acting on inputs that never became state.
  // Declared before the debounce effect so it always commits first.
  useEffect(() => {
    latest.current = params;
  });

  const { itemId, enabled, tracksReady, isPipMode, isMuted } = params;

  // A new item is a fresh session. Ownership of the active subtitle is the one
  // thing carried over: the app hands the previous selection to the next
  // episode, so a track we applied can arrive already active and would
  // otherwise never be turned back off. Keyed on itemId alone: the mute state
  // is read through the ref, at that instant, on purpose.
  useEffect(() => {
    stateRef.current = carryAutoSubtitleState(stateRef.current, {
      isMuted: latest.current.isMuted,
    });
    wasMutedRef.current = false;
  }, [itemId]);

  const foreground = useSyncExternalStore(subscribeToAppState, isForeground);
  const active = enabled && tracksReady && !isPipMode && foreground;
  // The sound coming back turns our subtitle off, which needs no language.
  const waits = active && isMuted && params.awaitsAudioLanguage;

  // A subtitle changed while a mute waits is the user's answer to that mute.
  const waitedIndexRef = useRef<number | null>(null);
  useEffect(() => {
    const before = waitedIndexRef.current;
    const now = params.currentSubtitleIndex;
    waitedIndexRef.current = waits ? (before ?? now) : null;
    if (before !== null && before !== now) wasMutedRef.current = true;
  }, [waits, params.currentSubtitleIndex]);

  useEffect(() => {
    if (!active || waits) return;

    const timer = setTimeout(() => {
      // AppState can change before React clears this timer.
      if (!isForeground()) return;
      const current = latest.current;
      const { action, state } = resolveAutoSubtitleAction({
        state: stateRef.current,
        isMuted: current.isMuted,
        wasMuted: wasMutedRef.current,
        currentSubtitleIndex: current.currentSubtitleIndex,
        currentTrack: findSubtitleTrackIdentity(
          current.subtitleStreams,
          current.currentSubtitleIndex,
        ),
        pickedSubtitleIndex: current.pickedSubtitleIndex,
        pick: () =>
          pickAutoSubtitleTrack({
            subtitleStreams: current.subtitleStreams,
            preferredLanguage: current.preferredLanguage,
            audioLanguage: current.audioLanguage,
            isTranscoding: current.isTranscoding,
            allowStreamRestart: current.allowStreamRestart,
          }),
      });

      stateRef.current = state;
      wasMutedRef.current = current.isMuted;

      if (action.kind === "apply") {
        current.onSelect(action.index);
        setNotice("enabled");
      } else if (action.kind === "revert") {
        current.onSelect(
          listedSubtitleIndex(current.subtitleStreams, action.index),
        );
        current.onPickRestored(action.index);
      } else if (action.kind === "notice") {
        setNotice(action.reason);
      }
    }, MUTE_DEBOUNCE_MS);

    return () => clearTimeout(timer);
    // `currentSubtitleIndex` is a dependency so a manual change while muted is
    // seen as a user override, and `itemId` because an episode change while the
    // sound stays off moves none of the other inputs (`tracksReady` is never
    // reset), which would otherwise skip the adoption of a carried-over track.
    // Everything else is read from `latest` inside the timeout, by which point
    // the new item's state has settled.
  }, [active, waits, isMuted, itemId, params.currentSubtitleIndex]);

  const clearNotice = useCallback(() => setNotice(null), []);

  return { notice, clearNotice };
};
