import {
  CastIdleReason,
  CastMediaPlayerState,
  type CastMediaStatus,
} from "@/modules/mpv-player/src/cast/Cast.types";

export type FinishedCastItemStep =
  | { action: "check"; key: string }
  | { action: "cancel" }
  | { action: "none" };

const PLAYING_STATES = new Set<string>([
  CastMediaPlayerState.LOADING,
  CastMediaPlayerState.BUFFERING,
  CastMediaPlayerState.PLAYING,
  CastMediaPlayerState.PAUSED,
]);

/**
 * The Jellyfin receiver empties its record of an item before it reports that item's end, so the server refuses the
 * stop of the last one and keeps it "playing" for minutes. A new end has the phone check the server for it; the
 * check is keyed by playback, the receiver sending its idle status again on a volume change. Something playing
 * again cancels it. An empty or unknown status is no news: the receiver drops its media session once it finished.
 */
export const finishedCastItemStep = (
  status: CastMediaStatus | null,
  item: { itemId?: string; playSessionId?: string },
  checkedKey: string | undefined,
): FinishedCastItemStep => {
  if (status && PLAYING_STATES.has(status.playerState)) {
    return { action: "cancel" };
  }
  const key = item.playSessionId ?? item.itemId;
  const finished =
    status?.playerState === CastMediaPlayerState.IDLE &&
    status.idleReason === CastIdleReason.FINISHED;
  return finished && key && key !== checkedKey
    ? { action: "check", key }
    : { action: "none" };
};
