import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { MINI_PLAYER_TINT_TONES } from "@/constants/MiniPlayer";
import { extractImageColor } from "@/utils/imageColors";
import {
  type RemotePlayerTint,
  remoteTint,
} from "@/utils/remotePlayer/remoteTint";

/**
 * The mini player's surface from its artwork, the neutral until the color is
 * read and when it cannot be. A query, so the bars of all the tabs read an
 * image once between them.
 */
export const useMiniPlayerTint = (
  imageUrl: string | null,
  headers?: Record<string, string>,
): RemotePlayerTint => {
  const { data: color } = useQuery({
    queryKey: ["miniPlayerTint", imageUrl],
    // An image that does not load is not an error to report: the row shows it.
    queryFn: () =>
      extractImageColor(imageUrl as string, headers).catch(() => null),
    enabled: imageUrl !== null,
    // A color read once is the image's for good; one that failed is read again.
    staleTime: (query) => (query.state.data ? Number.POSITIVE_INFINITY : 0),
  });
  return useMemo(() => remoteTint(color, MINI_PLAYER_TINT_TONES), [color]);
};
