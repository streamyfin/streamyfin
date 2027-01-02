import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useCallback, useMemo, useState } from "react";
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
import { resolveItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { type LuminanceMap, pngLuminanceMap } from "@/utils/pngLuminances";

interface Box {
  width: number;
  height: number;
}

interface PictureOptions {
  /** The server can be asked, and the picture is the one it has. */
  enabled: boolean;
  /**
   * The page draws the picture's blurhash until the picture is in, or for good
   * when it fails. It is about as light, and `onDisplay` never tells of it.
   */
  showsBlurhash?: boolean;
}

/**
 * Whether most of a picture is light behind the clock and the status icons,
 * drawn from the top of the screen to cover `box`, or from `shift` above it.
 */
export const isLightBehindClock = (
  { width: columns, luminances }: LuminanceMap,
  box: Box,
  statusBarHeight: number,
  shift = 0,
): boolean => {
  const rows = luminances.length / columns;
  const scale = Math.max(box.width / columns, box.height / rows);
  const left = (columns * scale - box.width) / 2;
  const top = (rows * scale - box.height) / 2;
  let light = 0;
  let all = 0;
  luminances.forEach((luminance, at) => {
    const x = ((at % columns) + 0.5) * scale - left;
    const y = (Math.floor(at / columns) + 0.5) * scale - top - shift;
    if (y < 0 || y > statusBarHeight || x < 0 || x > box.width) return;
    if (x > CLOCK_WIDTH && x < box.width - CLOCK_WIDTH) return;
    all++;
    if (luminance !== null && luminance > CLOCK_LIGHT_LUMINANCE) light++;
  });
  return light > all / 2;
};

/** What a page needs to keep Android's clock readable over its picture. */
interface ClockOnPicture {
  /**
   * Whether the clock has to be dark with the picture moved up by `shift`.
   * False until that is known, and for a picture that can't be read.
   */
  isClockOnLight: (shift: number) => boolean;
  /** For the picture: until something of it shows, the clock is over the black page. */
  onDisplay: () => void;
}

/** Tells where an item's picture is light behind Android's clock. */
export const useIsClockOnLight = (
  item: BaseItemDto | null | undefined,
  kind: "backdrop" | "primary",
  { width, height }: Box,
  { enabled, showsBlurhash = false }: PictureOptions,
): ClockOnPicture => {
  const api = useAtomValue(apiAtom);
  const { top } = useSafeAreaInsets();
  const picture = useMemo(() => {
    if (!enabled || Platform.OS !== "android" || Platform.isTV) return null;
    return resolveItemImageUrl(api, item, kind, {
      width: CLOCK_SAMPLE_WIDTH,
      pixels: true,
    });
  }, [api, item, kind, enabled]);
  const url = picture && `${picture.url}&format=Png`;
  const hasBlurhash = showsBlurhash && !!picture?.ref.blurhash;
  const luminancesOf = (of: string | null) => ({
    queryKey: ["pictureLuminances", of],
    queryFn: () =>
      downloadBytes(
        of as string,
        getJellyfinHeadersForUrl(of as string, api?.basePath),
      )
        .then(pngLuminanceMap)
        .catch(() => null),
    enabled: of !== null,
    staleTime: (query: { state: { data?: LuminanceMap | null } }) =>
      query.state.data ? Number.POSITIVE_INFINITY : 0,
  });
  const [shownUrl, setShownUrl] = useState<string | null>(null);
  // Without a picture to draw, the old one goes too.
  if (url === null && shownUrl !== null) setShownUrl(null);
  const onDisplay = useCallback(() => setShownUrl(url), [url]);
  // With another item in the same page, Android keeps the old picture until the
  // new one is in, and draws no blurhash over it.
  const onScreenUrl = shownUrl ?? (hasBlurhash ? url : null);
  // Asked for along with the picture, to be there when it shows.
  useQuery(luminancesOf(url));
  const { data: map } = useQuery(luminancesOf(onScreenUrl));
  const isClockOnLight = useCallback(
    (shift: number) =>
      !!map && isLightBehindClock(map, { width, height }, top, shift),
    [map, width, height, top],
  );
  return { isClockOnLight, onDisplay };
};
