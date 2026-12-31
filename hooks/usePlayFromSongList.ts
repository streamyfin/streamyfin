import type { LibraryApiGetItemsRequest } from "@jellyfin/sdk/lib/generated-client/api/library-api";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useAtomValue } from "jotai";
import { useCallback, useRef } from "react";
import {
  MUSIC_PLAY_QUEUE_MAX_ITEMS,
  MUSIC_TAP_QUEUE_TIMEOUT_MS,
} from "@/constants/Music";
import { apiAtom } from "@/providers/JellyfinProvider";
import { useMusicPlayer } from "@/providers/MusicPlayerProvider";
import { useNetworkStatus } from "@/providers/NetworkStatusProvider";
import { followLocalStart } from "@/utils/audio/localStarts";
import { writeInfoLog } from "@/utils/log";
import type { SongListPage } from "@/utils/music/musicQueries";

/**
 * The part of a list a tapped song plays in: the whole list up to the cap, else
 * as many songs before the tapped one as after it, or the end of the list.
 */
const queueAround = (songs: BaseItemDto[], first: number) => {
  const start = Math.min(first, songs.length - MUSIC_PLAY_QUEUE_MAX_ITEMS);
  return start > 0
    ? songs.slice(start, start + MUSIC_PLAY_QUEUE_MAX_ITEMS)
    : songs.slice(0, MUSIC_PLAY_QUEUE_MAX_ITEMS);
};

/**
 * Plays a tapped song on through its list, past the pages the screen has
 * loaded: asks the server for the missing songs first, in the list's own order.
 * Offline, or when the answer fails or is slow, it plays the loaded ones.
 */
export const usePlayFromSongList = (
  songs: BaseItemDto[],
  hasMore: boolean,
  buildPage: (page: SongListPage) => LibraryApiGetItemsRequest,
  /** Where in the whole list `songs` starts, past 0 after a jump to a letter. */
  listStart = 0,
) => {
  const api = useAtomValue(apiAtom);
  const { playTrack, claimPlay } = useMusicPlayer();
  // A receiver can come or go while the songs are fetched: the answer goes to
  // the player of that moment, not to the one of the tap.
  const playTrackRef = useRef(playTrack);
  playTrackRef.current = playTrack;
  const { isConnected, serverConnected } = useNetworkStatus();
  const isOffline = !isConnected || serverConnected === false;

  const play = useCallback(
    async (track: BaseItemDto) => {
      const index = songs.findIndex((song) => song.Id === track.Id);
      const first = Math.max(0, index - MUSIC_PLAY_QUEUE_MAX_ITEMS / 2);
      const missing = first + MUSIC_PLAY_QUEUE_MAX_ITEMS - songs.length;
      if (!api || !hasMore || missing <= 0 || isOffline) {
        playTrack(track, queueAround(songs, first));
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
          buildPage({ startIndex: listStart + songs.length, limit: missing }),
          { signal: controller.signal },
        );
        rest = response.data.Items ?? [];
      } catch (error) {
        writeInfoLog("Playing the loaded songs only, the rest failed", error);
      } finally {
        clearTimeout(timer);
      }
      if (!isLatestPlay()) return;
      playTrackRef.current(track, queueAround([...songs, ...rest], first));
    },
    [
      api,
      songs,
      hasMore,
      buildPage,
      listStart,
      isOffline,
      playTrack,
      claimPlay,
    ],
  );
  return useCallback(
    (track: BaseItemDto) => followLocalStart(play(track)),
    [play],
  );
};
