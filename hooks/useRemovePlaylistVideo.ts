import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getPlaylistApi } from "@jellyfin/sdk/lib/utils/api";
import { useAtomValue } from "jotai";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner-native";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import { useRemoveFromPlaylist } from "@/hooks/usePlaylistMutations";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";

/**
 * Takes a video out of the playlist a library page lists.
 *
 * The page's rows cannot name the entry to remove: `/Items` never returns a
 * `PlaylistItemId`, and lists a video once however often the playlist holds it.
 * So the entries are read when the user asks. Since Jellyfin 10.10.2 an entry's
 * id is its media id, and removing it takes every copy out. 10.10.0 and 10.10.1
 * give each entry an id of its own, and answer success to any other id while
 * removing nothing.
 */
export const useRemovePlaylistVideo = (playlistId: string) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const queryClient = useNetworkAwareQueryClient();
  const { t } = useTranslation();
  const { mutate } = useRemoveFromPlaylist();

  return useCallback(
    async (item: BaseItemDto) => {
      if (!api) return;
      const entryIds = await getPlaylistApi(api)
        .getPlaylistItems({
          playlistId,
          userId: user?.Id,
          enableImages: false,
          enableUserData: false,
        })
        .then(({ data }) =>
          (data.Items ?? []).flatMap((entry) =>
            entry.Id === item.Id && entry.PlaylistItemId
              ? [entry.PlaylistItemId]
              : [],
          ),
        )
        .catch(() => null);

      if (entryIds?.length) {
        mutate({ playlistId, entryIds: [...new Set(entryIds)] });
        return;
      }
      toast.error(t("music.playlists.failed_to_remove"));
      // Someone else took it out already: show the playlist as it is now.
      if (entryIds) {
        queryClient.invalidateQueries({
          queryKey: ["library-items", playlistId],
        });
      }
    },
    [api, user?.Id, playlistId, queryClient, mutate, t],
  );
};
