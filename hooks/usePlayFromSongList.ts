import type { LibraryApiGetItemsRequest } from "@jellyfin/sdk/lib/generated-client/api/library-api";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useAtomValue } from "jotai";
import { useCallback } from "react";
import {
  MUSIC_PLAY_QUEUE_MAX_ITEMS,
  MUSIC_TAP_QUEUE_TIMEOUT_MS,
} from "@/constants/Music";
import { apiAtom } from "@/providers/JellyfinProvider";
import { useMusicPlayer } from "@/providers/MusicPlayerProvider";
import { useNetworkStatus } from "@/providers/NetworkStatusProvider";
import { writeInfoLog } from "@/utils/log";
import type { SongListPage } from "@/utils/music/musicQueries";

/**
 * Plays a tapped song on through its list, past the pages the screen has
 * loaded: asks the server for the missing songs first, in the list's own order.
 * Offline, or when the answer fails or is slow, it plays the loaded ones.
 */
export const usePlayFromSongList = (
  songs: BaseItemDto[],
  hasMore: boolean,
  buildPage: (page: SongListPage) => LibraryApiGetItemsRequest,
) => {
  const api = useAtomValue(apiAtom);
  const { playTrack, claimPlay } = useMusicPlayer();
  const { isConnected, serverConnected } = useNetworkStatus();
  const isOffline = !isConnected || serverConnected === false;

  return useCallback(
    async (track: BaseItemDto) => {
      // The cap leaves as many songs before the tapped one as after it, once
      // it is far enough down the list.
      const index = songs.findIndex((song) => song.Id === track.Id);
      const first = Math.max(0, index - MUSIC_PLAY_QUEUE_MAX_ITEMS / 2);
      const missing = first + MUSIC_PLAY_QUEUE_MAX_ITEMS - songs.length;
      if (!api || !hasMore || missing <= 0 || isOffline) {
        playTrack(track, songs);
        return;
      }

      const isLatestPlay = claimPlay();
      let rest: BaseItemDto[] = [];
      // Aborted by hand: the request's own timeout only counts idle time on
      // iOS, and a slow answer would keep going past it.
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        MUSIC_TAP_QUEUE_TIMEOUT_MS,
      );
      try {
        const response = await getLibraryApi(api).getItems(
          buildPage({ startIndex: songs.length, limit: missing }),
          { signal: controller.signal },
        );
        rest = response.data.Items ?? [];
      } catch (error) {
        writeInfoLog("Playing the loaded songs only, the rest failed", error);
      } finally {
        clearTimeout(timer);
      }
      if (!isLatestPlay()) return;
      playTrack(
        track,
        rest.length > 0
          ? [...songs, ...rest].slice(first, first + MUSIC_PLAY_QUEUE_MAX_ITEMS)
          : songs,
      );
    },
    [api, songs, hasMore, buildPage, isOffline, playTrack, claimPlay],
  );
};
