import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import {
  DEFAULT_PLAYLIST_SORT,
  playlistSortParams,
} from "@/utils/music/playlistSort";

const LIMIT = 20;

/** The last played playlists first, then the rest by name, for a row of them. */
export const useRecentPlaylists = () => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  return useQuery({
    // In the family of the Playlists tab: what refreshes that refreshes this.
    queryKey: ["music-playlists", "recent", user?.Id],
    queryFn: async () => {
      const response = await getLibraryApi(api!).getItems({
        userId: user?.Id,
        includeItemTypes: ["Playlist"],
        ...playlistSortParams(DEFAULT_PLAYLIST_SORT),
        limit: LIMIT,
        recursive: true,
        mediaTypes: ["Audio"],
        enableTotalRecordCount: false,
      });
      return response.data.Items || [];
    },
    enabled: Boolean(api && user?.Id),
  });
};
