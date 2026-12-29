import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { hasNoSource } from "@/utils/jellyfin/media/isPlayableItem";

/**
 * Picks the episode a series-level Play action should target.
 *
 * Episodes must be supplied in playback order. A resumable episode wins,
 * followed by the first unplayed episode, then the first episode when the
 * series is complete. A missing episode has no file to play, and is never it.
 */
export const getSeriesPlaybackTarget = (
  episodes: readonly BaseItemDto[],
): BaseItemDto | undefined => {
  const playable = episodes.filter((episode) => !hasNoSource(episode));
  return (
    playable.find(
      (episode) =>
        !episode.UserData?.Played &&
        (episode.UserData?.PlaybackPositionTicks ?? 0) > 0,
    ) ??
    playable.find((episode) => !episode.UserData?.Played) ??
    playable[0]
  );
};
