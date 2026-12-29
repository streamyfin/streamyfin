import { atom, useAtom } from "jotai";
import { useCallback, useMemo } from "react";
import { MUSIC_PLAYLISTS_VIEW_KEY } from "@/constants/Music";
import { storage } from "@/utils/mmkv";
import {
  DEFAULT_PLAYLIST_SORT,
  PLAYLIST_SORTS,
  type PlaylistSort,
} from "@/utils/music/playlistSort";

interface PlaylistsView {
  sort: PlaylistSort;
  /** Covers in a grid in place of the list. */
  covers: boolean;
}

/** A sort another version of the app stored may not be one this one has. */
const readStored = (): PlaylistsView => {
  let stored: Partial<PlaylistsView> | null = null;
  try {
    stored = JSON.parse(storage.getString(MUSIC_PLAYLISTS_VIEW_KEY) ?? "null");
  } catch {
    // Not ours to read: the defaults stand.
  }
  const sort = stored?.sort;
  const known =
    PLAYLIST_SORTS.some(({ key }) => key === sort?.by) &&
    (sort?.order === "Ascending" || sort?.order === "Descending");
  return {
    sort: sort && known ? sort : DEFAULT_PLAYLIST_SORT,
    covers: stored?.covers === true,
  };
};

// What was picked since launch, shared by the music libraries on screen.
const pickedAtom = atom<PlaylistsView | null>(null);

/**
 * How the Playlists tab is sorted and drawn, remembered across launches. One
 * for every music library: playlists belong to the user, not to a library.
 */
export const usePlaylistsView = () => {
  const [picked, setPicked] = useAtom(pickedAtom);
  const view = useMemo(() => picked ?? readStored(), [picked]);

  const update = useCallback(
    (change: Partial<PlaylistsView>) => {
      const next = { ...view, ...change };
      storage.set(MUSIC_PLAYLISTS_VIEW_KEY, JSON.stringify(next));
      setPicked(next);
    },
    [view, setPicked],
  );

  return { ...view, update };
};
