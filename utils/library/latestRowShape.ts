import type { CollectionType } from "@jellyfin/sdk/lib/generated-client/models";
import { SQUARE_ARTWORK_RATIO } from "@/constants/Values";

type RowShape = {
  orientation?: "horizontal" | "vertical";
  skeletonAspectRatio?: number;
};

/**
 * How a library's "Recently added" row draws its cards. Home videos and music
 * videos have a 16:9 still, which a poster or a square cuts the sides off.
 * Albums and audiobooks have square covers, which the row draws by itself once
 * they are there, so only its placeholders have to be told.
 */
export const latestRowShape = (
  collectionType: CollectionType | null | undefined,
): RowShape => {
  switch (collectionType) {
    case "homevideos":
    case "musicvideos":
      return { orientation: "horizontal" };
    case "music":
    case "books":
    case "playlists":
      return { skeletonAspectRatio: SQUARE_ARTWORK_RATIO };
    default:
      return {};
  }
};
