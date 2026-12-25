import { getLibraryApi, getPlaylistApi } from "@jellyfin/sdk/lib/utils/api";
import { useMutation } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import { toast } from "sonner-native";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import { apiAtom, userAtom } from "@/utils/atoms/api";

/** `toasts` is false for a caller that says the outcome itself: the audio screen, in its own panel. */
interface MutationOptions {
  toasts?: boolean;
}

/** What a track just added is said with. */
export const addedToPlaylistText = (t: TFunction, playlistName?: string) =>
  playlistName
    ? t("music.playlists.added_to", { name: playlistName })
    : t("music.playlists.added");

/**
 * Hook to create a new playlist
 */
export const useCreatePlaylist = ({ toasts = true }: MutationOptions = {}) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const queryClient = useNetworkAwareQueryClient();
  const { t } = useTranslation();

  const mutation = useMutation({
    mutationFn: async ({
      name,
      trackIds,
    }: {
      name: string;
      trackIds?: string[];
    }): Promise<string | undefined> => {
      if (!api || !user?.Id) {
        throw new Error("API not configured");
      }

      const response = await getPlaylistApi(api).createPlaylist({
        createPlaylistDto: {
          Name: name,
          Ids: trackIds,
          UserId: user.Id,
          MediaType: "Audio",
        },
      });

      return response.data.Id;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["music-playlists"],
        refetchType: "all",
      });
      if (toasts) toast.success(t("music.playlists.created"));
    },
    onError: (error: Error) => {
      if (!toasts) return;
      toast.error(error.message || t("music.playlists.failed_to_create"));
    },
  });

  return mutation;
};

/**
 * Hook to add a track to a playlist
 */
export const useAddToPlaylist = ({ toasts = true }: MutationOptions = {}) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const queryClient = useNetworkAwareQueryClient();
  const { t } = useTranslation();

  const mutation = useMutation({
    mutationFn: async ({
      playlistId,
      trackIds,
    }: {
      playlistId: string;
      trackIds: string[];
      playlistName?: string;
    }): Promise<void> => {
      if (!api || !user?.Id) {
        throw new Error("API not configured");
      }

      await getPlaylistApi(api).addItemToPlaylist({
        playlistId,
        ids: trackIds,
        userId: user.Id,
      });
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({
        queryKey: ["music-playlists"],
      });
      queryClient.invalidateQueries({
        queryKey: ["music-playlist", variables.playlistId],
      });
      if (toasts) toast.success(addedToPlaylistText(t, variables.playlistName));
    },
    onError: (error: Error) => {
      if (!toasts) return;
      toast.error(error.message || t("music.playlists.failed_to_add"));
    },
  });

  return mutation;
};

/**
 * Hook to remove a track from a playlist
 */
export const useRemoveFromPlaylist = () => {
  const api = useAtomValue(apiAtom);
  const queryClient = useNetworkAwareQueryClient();
  const { t } = useTranslation();

  const mutation = useMutation({
    mutationFn: async ({
      playlistId,
      entryIds,
    }: {
      playlistId: string;
      entryIds: string[];
      playlistName?: string;
    }): Promise<void> => {
      if (!api) {
        throw new Error("API not configured");
      }

      await getPlaylistApi(api).removeItemFromPlaylist({
        playlistId,
        entryIds,
      });
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({
        queryKey: ["music-playlists"],
      });
      queryClient.invalidateQueries({
        queryKey: ["music-playlist", variables.playlistId],
      });
      queryClient.invalidateQueries({
        queryKey: ["music-playlist-tracks", variables.playlistId],
      });
      // The library page lists a video playlist's entries under this key.
      queryClient.invalidateQueries({
        queryKey: ["library-items", variables.playlistId],
      });
      if (variables.playlistName) {
        toast.success(
          t("music.playlists.removed_from", { name: variables.playlistName }),
        );
      } else {
        toast.success(t("music.playlists.removed"));
      }
    },
    onError: (error: Error) => {
      toast.error(error.message || t("music.playlists.failed_to_remove"));
    },
  });

  return mutation;
};

/**
 * Hook to delete a playlist
 */
export const useDeletePlaylist = () => {
  const api = useAtomValue(apiAtom);
  const queryClient = useNetworkAwareQueryClient();
  const { t } = useTranslation();

  const mutation = useMutation({
    mutationFn: async ({
      playlistId,
    }: {
      playlistId: string;
    }): Promise<void> => {
      if (!api) {
        throw new Error("API not configured");
      }

      await getLibraryApi(api).deleteItem({
        itemId: playlistId,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["music-playlists"],
        refetchType: "all",
      });
      // A library's playlists tab lists them under this key.
      queryClient.invalidateQueries({ queryKey: ["library-items"] });
      toast.success(t("music.playlists.deleted"));
    },
    onError: (error: Error) => {
      toast.error(error.message || t("music.playlists.failed_to_delete"));
    },
  });

  return mutation;
};
