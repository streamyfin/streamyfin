import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";

/** The playlists a track can be added to, asked for while `enabled`: a picker is open. */
export const useMusicPlaylists = (enabled: boolean) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  return useQuery({
    queryKey: ["music-playlists-picker", user?.Id],
    queryFn: async () => {
      if (!api || !user?.Id) return [];

      const response = await getLibraryApi(api).getItems({
        userId: user.Id,
        includeItemTypes: ["Playlist"],
        sortBy: ["SortName"],
        sortOrder: ["Ascending"],
        recursive: true,
        mediaTypes: ["Audio"],
      });

      return response.data.Items || [];
    },
    enabled: Boolean(api && user?.Id && enabled),
  });
};
