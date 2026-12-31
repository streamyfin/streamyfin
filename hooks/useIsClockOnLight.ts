import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { Platform } from "react-native";
import {
  CLOCK_LIGHT_LUMINANCE,
  CLOCK_SAMPLE_WIDTH,
  CLOCK_WIDTH,
} from "@/constants/TintedPage";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { apiAtom } from "@/utils/atoms/api";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { downloadBytes } from "@/utils/downloadBytes";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { type LuminanceMap, pngLuminanceMap } from "@/utils/pngLuminances";

interface Box {
  width: number;
  height: number;
}

/**
 * Whether most of a picture is light behind the clock and the status icons,
 * drawn from the top of the screen to cover `box`.
 */
export const isLightBehindClock = (
  { width: columns, luminances }: LuminanceMap,
  box: Box,
  statusBarHeight: number,
): boolean => {
  const rows = luminances.length / columns;
  const scale = Math.max(box.width / columns, box.height / rows);
  const left = (columns * scale - box.width) / 2;
  const top = (rows * scale - box.height) / 2;
  let light = 0;
  let all = 0;
  luminances.forEach((luminance, at) => {
    const x = ((at % columns) + 0.5) * scale - left;
    const y = (Math.floor(at / columns) + 0.5) * scale - top;
    if (y < 0 || y > statusBarHeight || x < 0 || x > box.width) return;
    if (x > CLOCK_WIDTH && x < box.width - CLOCK_WIDTH) return;
    all++;
    if (luminance !== null && luminance > CLOCK_LIGHT_LUMINANCE) light++;
  });
  return light > all / 2;
};

/**
 * Whether Android's clock has to be dark over an item's picture. False until
 * that is known, and for a picture that can't be read.
 */
export const useIsClockOnLight = (
  item: BaseItemDto | null | undefined,
  kind: "backdrop" | "primary",
  { width, height }: Box,
  /** The server can be asked, and the picture is the one it has. */
  enabled: boolean,
): boolean => {
  const api = useAtomValue(apiAtom);
  const { top } = useSafeAreaInsets();
  const url = useMemo(() => {
    if (!enabled || Platform.OS !== "android" || Platform.isTV) return null;
    const picture = getItemImageUrl(api, item, kind, {
      width: CLOCK_SAMPLE_WIDTH,
      pixels: true,
    });
    return picture && `${picture}&format=Png`;
  }, [api, item, kind, enabled]);
  const { data: map } = useQuery({
    queryKey: ["pictureLuminances", url],
    queryFn: () =>
      downloadBytes(
        url as string,
        getJellyfinHeadersForUrl(url as string, api?.basePath),
      )
        .then(pngLuminanceMap)
        .catch(() => null),
    enabled: url !== null,
    staleTime: (query) => (query.state.data ? Number.POSITIVE_INFINITY : 0),
  });
  return useMemo(
    () => !!map && isLightBehindClock(map, { width, height }, top),
    [map, width, height, top],
  );
};
