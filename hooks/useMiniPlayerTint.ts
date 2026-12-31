import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { MINI_PLAYER_TINT_TONES } from "@/constants/MiniPlayer";
import { extractImageColor } from "@/utils/imageColors";
import {
  type RemotePlayerTint,
  remoteTint,
} from "@/utils/remotePlayer/remoteTint";

/**
 * The color an artwork is best known by: undefined until it is read, null when
 * it cannot be. A query, so whatever draws an image reads it once between them.
 */
export const useArtworkColor = (
  imageUrl: string | null,
  headers?: Record<string, string>,
  /** What names the image in the cache, for one given as its data. */
  cacheName: string | null = imageUrl,
): string | null | undefined =>
  useQuery({
    queryKey: ["playerTint", cacheName],
    // An image that does not load is not an error to report: the row shows it.
    queryFn: () =>
      extractImageColor(imageUrl as string, headers, { vivid: true }).catch(
        () => null,
      ),
    enabled: imageUrl !== null,
    // A color read once is the image's for good; one that failed is read again.
    staleTime: (query) => (query.state.data ? Number.POSITIVE_INFINITY : 0),
  }).data;

/**
 * A player's surface from its artwork, the neutral until the color is read and
 * when it cannot be: at the mini player's tones, or the full screen's with null.
 */
export const useMiniPlayerTint = (
  imageUrl: string | null,
  headers?: Record<string, string>,
  tones: { top: number; bottom: number } | null = MINI_PLAYER_TINT_TONES,
): RemotePlayerTint => {
  const color = useArtworkColor(imageUrl, headers);
  return useMemo(() => remoteTint(color, tones ?? undefined), [color, tones]);
};
