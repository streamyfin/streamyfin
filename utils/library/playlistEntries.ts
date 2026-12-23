import type { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  BaseItemDtoQueryResult,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getPlaylistApi } from "@jellyfin/sdk/lib/utils/api";

/** A page of a playlist's grid, with the entries read alongside it. */
export type PlaylistPage = BaseItemDtoQueryResult & {
  PlaylistEntries?: BaseItemDto[];
};

/**
 * The playlist entry id of the nth listing of a media item.
 *
 * An entry id is not the media id: the server generates one per place in the
 * playlist, so a video listed twice has two. `entries` is the playlist's own
 * list, in its order, as `/Playlists/{id}/Items` returns it.
 */
export const pickPlaylistEntryId = (
  entries: readonly BaseItemDto[],
  mediaId: string,
  ordinal: number,
): string | undefined =>
  entries.filter((entry) => entry.Id === mediaId)[ordinal]?.PlaylistItemId ??
  undefined;

/**
 * Jellyfin 10.10 leaves the entry id out of `/Items` and matches removal only
 * against it, answering success for a media id while removing nothing. Such a
 * page is kept with the playlist's entries as they were when it was fetched.
 * Reading them later, at removal, could pick another copy once someone else had
 * edited the playlist.
 */
export const withPlaylistEntries = async (
  api: Api,
  userId: string | undefined,
  playlistId: string,
  page: BaseItemDtoQueryResult,
): Promise<PlaylistPage> => {
  if (!page.Items?.some((item) => !item.PlaylistItemId)) return page;
  try {
    const response = await getPlaylistApi(api).getPlaylistItems({
      playlistId,
      userId,
    });
    return {
      ...page,
      PlaylistEntries: (response.data.Items ?? []).map(
        ({ Id, PlaylistItemId }) => ({ Id, PlaylistItemId }),
      ),
    };
  } catch {
    // The grid matters more than the Remove row, which reports its own failure.
    return page;
  }
};

/** The rows of the pages, each with the entry id of the copy it shows. */
export const pageItemsWithEntryIds = (
  pages: readonly (PlaylistPage | null)[],
): BaseItemDto[] => {
  const seen = new Map<string, number>();
  return pages.flatMap((page) =>
    (page?.Items ?? []).map((item) => {
      if (!item.Id) return item;
      const ordinal = seen.get(item.Id) ?? 0;
      seen.set(item.Id, ordinal + 1);
      if (item.PlaylistItemId || !page?.PlaylistEntries) return item;
      return {
        ...item,
        PlaylistItemId: pickPlaylistEntryId(
          page.PlaylistEntries,
          item.Id,
          ordinal,
        ),
      };
    }),
  );
};
