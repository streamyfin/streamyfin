import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { Colors } from "@/constants/Colors";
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
  /** The picture itself as a data URI, where the page draws a saved one. */
  savedPicture?: string | null,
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
    savedPicture ?? url,
    !savedPicture && url
      ? getJellyfinHeadersForUrl(url, api?.basePath)
      : undefined,
    savedPicture ? `saved-${item?.Id}` : url,
  );
  return useMemo(
    () => ({
      tint:
        color === undefined ? null : remoteTint(color, MUSIC_COVER_TINT_TONES),
      buttonColors: { primary: tintedButtonColor(color), text: Colors.black },
    }),
    [color],
  );
};
