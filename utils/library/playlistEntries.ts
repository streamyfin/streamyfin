import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getPlaylistApi } from "@jellyfin/sdk/lib/utils/api";

/**
 * The playlist entry id to remove for the nth listing of a media item.
 *
 * An entry id is not the media id: the server generates one per place in the
 * playlist, so a video listed twice has two. Jellyfin 10.10 leaves it out of
 * `/Items` and matches removal only against it, answering success for a media
 * id while removing nothing. `entries` is the playlist's own list, in its
 * order, as `/Playlists/{id}/Items` returns it.
 */
export const pickPlaylistEntryId = (
  entries: readonly BaseItemDto[],
  mediaId: string,
  ordinal: number,
): string | undefined => {
  const listings = entries.filter((entry) => entry.Id === mediaId);
  // A grid sorted differently from the playlist can hold fewer or more
  // listings than the server does; the last one stands in for a missing one.
  const entry = listings[Math.min(ordinal, listings.length - 1)];
  return entry?.PlaylistItemId ?? undefined;
};

/**
 * The entry id of a long-pressed playlist row: the one the list already
 * carries, else looked up in the playlist itself.
 */
export const resolvePlaylistEntryId = async (
  api: Api,
  userId: string | undefined,
  playlistId: string,
  item: BaseItemDto,
  ordinal: number,
): Promise<string | undefined> => {
  if (item.PlaylistItemId) return item.PlaylistItemId;
  if (!item.Id) return undefined;

  const response = await getPlaylistApi(api).getPlaylistItems({
    playlistId,
    userId,
  });
  return pickPlaylistEntryId(response.data.Items ?? [], item.Id, ordinal);
};
