import { getUserDataApi } from "@jellyfin/sdk/lib/utils/api";
import { useAtomValue } from "jotai";
import { useCallback } from "react";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { logAndCaptureError } from "@/utils/log";

/**
 * Tells the server that a playlist was just played. Jellyfin dates the songs
 * that play and never the playlist they were started from, so without this it
 * has nothing to sort playlists by when asked for the last played. The date is
 * the user's own data on the server: it holds on their other devices too.
 */
export const useStampPlaylistPlayed = () => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const queryClient = useNetworkAwareQueryClient();

  return useCallback(
    async (playlistId: string) => {
      if (!api || !user?.Id) return;
      try {
        // Only the date: Played would mark the playlist itself as watched.
        await getUserDataApi(api).updateItemUserData({
          itemId: playlistId,
          userId: user.Id,
          updateUserItemDataDto: { LastPlayedDate: new Date().toISOString() },
        });
        await queryClient.invalidateQueries({
          queryKey: ["music-playlists"],
          // A random order would be drawn anew under the user's finger.
          predicate: ({ queryKey }) => !queryKey.includes("Random"),
        });
      } catch (error) {
        // The music plays on. The playlist keeps its place in the list.
        logAndCaptureError("Dating a played playlist failed", error);
      }
    },
    [api, user?.Id, queryClient],
  );
};
