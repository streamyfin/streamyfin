import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useStore } from "jotai";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { toast } from "sonner-native";
import { AUDIO_PLAYER_PLAYLIST_ADDED_SHOWN_MS } from "@/constants/AudioPlayer";
import { useMusicPlaylists } from "@/hooks/useMusicPlaylists";
import {
  addedToPlaylistText,
  useAddToPlaylist,
  useCreatePlaylist,
} from "@/hooks/usePlaylistMutations";
import { nativePlayerShowNotice } from "@/modules/mpv-player/src/NativePlayerPresentation";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import {
  PLAYLIST_NEW_ID,
  PLAYLISTS_LIST_ID,
} from "@/utils/audioPlayer/audioPlayerList";
import {
  type AudioPlayerScreenState,
  LIST_CLOSED,
} from "@/utils/audioPlayer/buildAudioPlayerConfig";
import { writeErrorLog } from "@/utils/log";

const NO_PLAYLISTS: BaseItemDto[] = [];

/** The audio screen's state: `get` reads the latest, a change made since the last render included. */
export interface AudioPlayerScreenStore {
  get: () => AudioPlayerScreenState;
  change: (patch: Partial<AudioPlayerScreenState>) => void;
}

/**
 * Add to playlist on the audio screen: the playlists it lists, and what a pick
 * or a name typed there does. The panel alone says the outcome. An answer that
 * comes once it has moved on changes nothing there, what it was asked for being
 * no longer in the state: a toast says it instead, or the screen's own notice
 * on Android, where the screen is drawn over the toasts.
 */
export const useAudioPlayerPlaylists = (
  { get, change }: AudioPlayerScreenStore,
  open: boolean,
) => {
  const { t } = useTranslation();
  const store = useStore();
  const { data: playlists = NO_PLAYLISTS, status: playlistsStatus } =
    useMusicPlaylists(open);
  const addToPlaylist = useAddToPlaylist({ toasts: false });
  const createPlaylist = useCreatePlaylist({ toasts: false });

  const sayElsewhere = (kind: "success" | "error", text: string) => {
    if (Platform.OS === "android" && store.get(audioPlayerOpenAtom))
      void nativePlayerShowNotice(text);
    else toast[kind](text);
  };

  const pick = async (id: string) => {
    const { playlistTrack: track, playlistAdd, playlistName } = get();
    // One add at a time, until the panel closes on its check.
    if (!track || playlistAdd || playlistName) return;
    if (id === PLAYLIST_NEW_ID) {
      change({
        playlistName: { error: null, busy: false },
        playlistError: null,
      });
      return;
    }
    const sending = { id, state: "sending" } as const;
    change({ playlistAdd: sending, playlistError: null });
    const name =
      playlists.find((playlist) => playlist.Id === id)?.Name || undefined;
    try {
      await addToPlaylist.mutateAsync({
        playlistId: id,
        trackIds: [track.id],
        playlistName: name,
      });
    } catch (error) {
      writeErrorLog("A track was not added to a playlist", error);
      const failure = t("music.playlists.failed_to_add");
      if (get().playlistAdd === sending)
        change({ playlistAdd: null, playlistError: failure });
      else sayElsewhere("error", failure);
      return;
    }
    if (get().playlistAdd !== sending) {
      sayElsewhere("success", addedToPlaylistText(t, name));
      return;
    }
    const added = { id, state: "added" } as const;
    change({ playlistAdd: added });
    setTimeout(() => {
      if (get().playlistAdd === added) change(LIST_CLOSED);
    }, AUDIO_PLAYER_PLAYLIST_ADDED_SHOWN_MS);
  };

  const create = async (text: string) => {
    const { playlistTrack: track, playlistName } = get();
    const name = text.trim();
    if (!track || !playlistName || playlistName.busy || !name) return;
    // The last failure goes with the new try, or said again it would not be read out.
    const creating = { error: null, busy: true };
    change({ playlistName: creating });
    try {
      await createPlaylist.mutateAsync({ name, trackIds: [track.id] });
    } catch (error) {
      writeErrorLog("A playlist was not created", error);
      const failure = t("music.playlists.failed_to_create");
      if (get().playlistName === creating)
        change({ playlistName: { error: failure, busy: false } });
      else sayElsewhere("error", failure);
      return;
    }
    if (get().playlistName === creating) change(LIST_CLOSED);
    else sayElsewhere("success", t("music.playlists.created"));
  };

  return {
    playlists,
    playlistsStatus,
    /** Opens the panel for a track, which stays the one added while others play. */
    openFor: ({ Id, Name }: BaseItemDto) => {
      if (!Id) return;
      change({
        ...LIST_CLOSED,
        list: { id: PLAYLISTS_LIST_ID, around: null },
        playlistTrack: { id: Id, title: Name ?? "" },
      });
    },
    pick,
    create,
  };
};
