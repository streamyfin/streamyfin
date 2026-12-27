import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getUserDataApi } from "@jellyfin/sdk/lib/utils/api";
import type { Query } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useCallback } from "react";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { logAndCaptureError } from "@/utils/log";
import type { ItemPages } from "@/utils/music/longestCachedList";

const isRandomOrder = ({ queryKey }: Pick<Query, "queryKey">) =>
  queryKey.includes("Random");

/** The server may already hold a newer play than the one it just answered. */
const isPlayedSince = (item: BaseItemDto, date: string) =>
  Date.parse(item.UserData?.LastPlayedDate ?? "") >= Date.parse(date);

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
      const LastPlayedDate = new Date().toISOString();
      try {
        // Only the date: Played would mark the playlist itself as watched.
        await getUserDataApi(api).updateItemUserData({
          itemId: playlistId,
          userId: user.Id,
          updateUserItemDataDto: { LastPlayedDate },
        });
        await queryClient.invalidateQueries({
          queryKey: ["music-playlists"],
          predicate: (query) => !isRandomOrder(query),
        });
        // A random order would be drawn anew under the user's finger: there only
        // the date changes, and only for who played it: another account may have
        // signed in while the server answered.
        queryClient.setQueriesData<ItemPages>(
          {
            queryKey: ["music-playlists"],
            predicate: (query) =>
              isRandomOrder(query) && query.queryKey.includes(user.Id),
          },
          (list) =>
            list && {
              ...list,
              pages: list.pages.map((page) => ({
                ...page,
                items: page.items.map((item) =>
                  item.Id === playlistId &&
                  item.UserData &&
                  !isPlayedSince(item, LastPlayedDate)
                    ? {
                        ...item,
                        UserData: { ...item.UserData, LastPlayedDate },
                      }
                    : item,
                ),
              })),
            },
        );
      } catch (error) {
        // The music plays on. The playlist keeps its place in the list.
        logAndCaptureError("Dating a played playlist failed", error);
      }
    },
    [api, user?.Id, queryClient],
  );
};
