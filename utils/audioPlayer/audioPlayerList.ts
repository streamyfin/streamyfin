import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import type { TFunction } from "i18next";
import { AUDIO_PLAYER_LIST_WINDOW } from "@/constants/AudioPlayer";
import type { AudioPlayerList } from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import type { SessionEntry } from "@/services/audio/output";

export const PLAYLISTS_LIST_ID = "playlists";
/** The row above the playlists that makes one. */
export const PLAYLIST_NEW_ID = "playlist.new";

/** The rows to send of a list of `total`: `size` at most, with `around` in their middle where the ends allow it. */
export const listWindow = (
  total: number,
  around: number,
  size: number,
): { offset: number; count: number } => {
  const count = Math.min(size, total);
  const start = around - Math.floor(size / 2);
  return { offset: Math.max(0, Math.min(start, total - count)), count };
};

/**
 * The queue as the audio screen lists it: the entry playing, then what comes after it. What played before is not
 * listed, though every index stays one of the whole queue.
 */
export const queueList = ({
  entries,
  index,
  editable,
  around,
  imageUri,
  t,
}: {
  entries: SessionEntry[];
  index: number;
  editable: boolean;
  /** An index in the whole queue; null for the entry playing. */
  around: number | null;
  imageUri: (item: BaseItemDto) => string | null;
  t: TFunction;
}): AudioPlayerList => {
  const listed = entries.length - index;
  const window = listWindow(
    listed,
    (around ?? index) - index,
    AUDIO_PLAYER_LIST_WINDOW,
  );
  const offset = index + window.offset;
  return {
    id: "queue",
    title: t("music.queue"),
    caption:
      listed > 0 ? t("music.queue_track_count", { count: listed }) : null,
    note: editable ? null : t("music.queue_read_only_on_tv"),
    emptyText: t("music.queue_empty"),
    editable,
    currentId: entries[index]?.key ?? null,
    currentLabel: t("music.now_playing"),
    nextLabel: t("music.up_next"),
    offset,
    first: index,
    total: entries.length,
    rows: entries.slice(offset, offset + window.count).map(({ key, item }) => ({
      id: key,
      title: item.Name ?? "",
      subtitle: item.Artists?.join(", ") || item.AlbumArtist || undefined,
      imageUri: imageUri(item),
    })),
  };
};

/** The playlists a track can be added to, or the field that names a new one. */
export const playlistList = ({
  playlists,
  naming,
  added,
  error,
  imageUri,
  t,
}: {
  playlists: BaseItemDto[];
  /** The name field, null while the rows show. */
  naming: { value: string; error: string | null; busy: boolean } | null;
  /** The playlist the track was just added to: its row has the check. */
  added: string | null;
  /** Why the last add failed. */
  error: string | null;
  imageUri: (item: BaseItemDto) => string | null;
  t: TFunction;
}): AudioPlayerList => ({
  id: PLAYLISTS_LIST_ID,
  title: t("music.track_options.add_to_playlist"),
  caption: null,
  note: null,
  emptyText: t("music.no_playlists"),
  editable: false,
  currentId: null,
  currentLabel: null,
  nextLabel: null,
  offset: 0,
  total: playlists.length,
  error,
  action: { id: PLAYLIST_NEW_ID, title: t("music.playlists.create_new") },
  ...(naming
    ? {
        prompt: {
          title: t("music.playlists.create_playlist"),
          placeholder: t("music.playlists.enter_name"),
          confirm: t("music.playlists.create"),
          cancel: t("common.back"),
          ...naming,
        },
      }
    : {}),
  rows: playlists.map((playlist) => ({
    id: playlist.Id ?? "",
    title: playlist.Name ?? "",
    subtitle: `${playlist.ChildCount ?? 0} ${t("music.tabs.tracks")}`,
    imageUri: imageUri(playlist),
    ...(added !== null && playlist.Id === added
      ? { check: t("music.playlists.added_to", { name: playlist.Name }) }
      : {}),
  })),
});
