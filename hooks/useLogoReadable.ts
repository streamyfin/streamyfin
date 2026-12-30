import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useQuery } from "@tanstack/react-query";
import { File, Paths } from "expo-file-system";
import { useAtomValue } from "jotai";
import { useEffect, useMemo, useState } from "react";
import {
  LOGO_MIN_CONTRAST,
  LOGO_MIN_READABLE_SHARE,
  LOGO_SAMPLE_WIDTH,
  LOGO_WAIT_MS,
} from "@/constants/TintedPage";
import { apiAtom } from "@/utils/atoms/api";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { downloadFile } from "@/utils/customHeaders/downloadFile";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { pngLuminances } from "@/utils/pngLuminances";
import {
  luminanceContrast,
  luminanceOf,
} from "@/utils/remotePlayer/remoteTint";

/** How many of a logo's luminances are kept: enough for its share to a few percent. */
const KEPT_LUMINANCES = 50;

const readLuminances = async (
  url: string,
  headers: Record<string, string> | undefined,
): Promise<number[] | null> => {
  const copy = new File(
    Paths.cache,
    `logo-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  try {
    await downloadFile(url, copy, {}, headers);
    const all = pngLuminances(await copy.bytes());
    if (!all?.length) return null;
    all.sort((a, b) => a - b);
    return Array.from(
      { length: KEPT_LUMINANCES },
      (_, at) => all[Math.floor((at * all.length) / KEPT_LUMINANCES)],
    );
  } finally {
    if (copy.exists) copy.delete();
  }
};

/** Whether enough of a logo stands out from the page's color to be read. */
export const isLogoReadable = (
  luminances: number[],
  pageColor: string,
): boolean => {
  const page = luminanceOf(pageColor);
  const readable = luminances.filter(
    (luminance) => luminanceContrast(luminance, page) >= LOGO_MIN_CONTRAST,
  );
  return readable.length / luminances.length >= LOGO_MIN_READABLE_SHARE;
};

/**
 * Whether an item's logo reads on the page's color, such as a red one on a red
 * page. Undefined while that is being found out, for `LOGO_WAIT_MS` at most:
 * after that, and for a logo that can't be read, it is taken to. A logo once
 * shown stays: an answer that comes late counts from the next visit on.
 */
export const useLogoReadable = (
  item: BaseItemDto,
  hasLogo: boolean,
  /** Null until the page has its color. */
  pageColor: string | null,
): boolean | undefined => {
  const api = useAtomValue(apiAtom);
  const url = useMemo(
    () =>
      hasLogo
        ? getItemImageUrl(api, item, "logo", {
            width: LOGO_SAMPLE_WIDTH,
            pixels: true,
          })
        : null,
    [api, item, hasLogo],
  );
  const { data: luminances } = useQuery({
    queryKey: ["logoLuminances", url],
    queryFn: () =>
      readLuminances(
        url as string,
        getJellyfinHeadersForUrl(url as string, api?.basePath),
      ).catch(() => null),
    enabled: url !== null,
    staleTime: (query) => (query.state.data ? Number.POSITIVE_INFINITY : 0),
  });

  const [waitedFor, setWaitedFor] = useState<string | null>(null);
  useEffect(() => {
    if (!url) return;
    const timer = setTimeout(() => setWaitedFor(url), LOGO_WAIT_MS);
    return () => clearTimeout(timer);
  }, [url]);

  const isKnown = !!luminances && !!pageColor;
  const isReadable = isKnown
    ? isLogoReadable(luminances, pageColor)
    : luminances === null || waitedFor === url || undefined;
  const [shownFor, setShownFor] = useState<string | null>(null);
  if (url && isReadable && shownFor !== url) setShownFor(url);

  return !url || shownFor === url || isReadable;
};
