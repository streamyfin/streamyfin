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
  // Sorting reorders the listings but never changes how many there are, so an
  // ordinal past the end means the playlist changed since the grid was drawn
  // (another editor removed that copy). Answer nothing rather than a copy the
  // user did not pick; the caller reports the failure.
  return listings[ordinal]?.PlaylistItemId ?? undefined;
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
