import type { Api } from "@jellyfin/sdk";
import type { Audiobook } from "@/utils/audiobooks/books";
import { getItemImageUrlById } from "@/utils/jellyfin/image/getItemImageUrl";

/**
 * The cover of a book at a square size in physical pixels, null when nothing
 * has a cover. By id, since a book is assembled from several items and keeps
 * only the id of the one with the cover.
 */
export const audiobookCoverUrl = (
  api: Api | null | undefined,
  book: Pick<Audiobook, "imageItemId"> | null | undefined,
  size = 512,
): string | null =>
  getItemImageUrlById(api, book?.imageItemId, "Primary", {
    width: size,
    height: size,
    pixels: true,
  });
