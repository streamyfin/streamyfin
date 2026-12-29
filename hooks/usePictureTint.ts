import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { MUSIC_COVER_TINT_TONES } from "@/constants/Music";
import { useArtworkColor } from "@/hooks/useMiniPlayerTint";
import { apiAtom } from "@/utils/atoms/api";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { remoteTint, tintedButtonColor } from "@/utils/remotePlayer/remoteTint";

/** Physical pixels of the picture its color is read from. */
const COLOR_IMAGE_WIDTH = 300;

/**
 * The colors of a page that fades its picture into the picture's own color.
 * `tint` is null until the color is read, so the page never turns from one
 * color to another.
 */
export const usePictureTint = (
  item: BaseItemDto | null | undefined,
  kind: "backdrop" | "primary",
) => {
  const api = useAtomValue(apiAtom);
  const url = useMemo(
    () =>
      item
        ? getItemImageUrl(api, item, kind, {
            width: COLOR_IMAGE_WIDTH,
            pixels: true,
          })
        : null,
    [api, item, kind],
  );
  const color = useArtworkColor(
    url,
    url ? getJellyfinHeadersForUrl(url, api?.basePath) : undefined,
  );
  return useMemo(
    () => ({
      tint:
        color === undefined ? null : remoteTint(color, MUSIC_COVER_TINT_TONES),
      buttonColors: { primary: tintedButtonColor(color), text: "#000000" },
    }),
    [color],
  );
};
