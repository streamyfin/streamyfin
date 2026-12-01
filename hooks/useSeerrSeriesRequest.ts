import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { useSegments } from "expo-router";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { Platform, useWindowDimensions } from "react-native";
import { SEERR_DETAIL_POSTER_WIDTH } from "@/constants/Seerr";
import { TV_DETAIL_POSTER_WIDTH_RATIO } from "@/constants/TVDetailLayout";
import useRouter from "@/hooks/useAppRouter";
import { useNetworkStatus } from "@/hooks/useNetworkStatus";
import { useSeerr } from "@/hooks/useSeerr";
import { apiAtom } from "@/providers/JellyfinProvider";
import { useOfflineMode } from "@/providers/OfflineModeProvider";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { seerrTabGroupOrHome } from "@/utils/seerr/navigation";
import { hasPermission, Permission } from "@/utils/seerr/permissions";
import { seerrSeriesPageParams } from "@/utils/seerr/seriesRequest";

/**
 * Opens a library series on its Seerr page, where the missing seasons can be
 * requested. Undefined when there is nothing to open: Seerr is not signed in,
 * the page is offline, the user may not request series, or Seerr cannot
 * identify the series.
 */
export const useSeerrSeriesRequest = (
  item: BaseItemDto,
): (() => void) | undefined => {
  const { seerrApi, seerrUser } = useSeerr();
  const api = useAtomValue(apiAtom);
  const isOffline = useOfflineMode();
  // Offline mode is a route flag, not connectivity: without a connection the
  // Seerr page this opens can never answer its details query.
  const { isConnected } = useNetworkStatus();
  const router = useRouter();
  const segments = useSegments();
  const { width: windowWidth } = useWindowDimensions();
  const from = seerrTabGroupOrHome(segments as string[]);
  // The poster this passes the Seerr page is drawn in its header, w-28 on a
  // phone and the detail layout's share of the window on a TV.
  const posterWidth = Platform.isTV
    ? Math.round(windowWidth * TV_DETAIL_POSTER_WIDTH_RATIO)
    : SEERR_DETAIL_POSTER_WIDTH;

  return useMemo(() => {
    if (!seerrApi || isOffline || !isConnected) return undefined;
    if (
      !hasPermission(
        [Permission.REQUEST, Permission.REQUEST_TV],
        seerrUser?.permissions ?? 0,
        { type: "or" },
      )
    )
      return undefined;

    const params = seerrSeriesPageParams({
      item,
      posterSrc:
        getItemImageUrl(api, item, "poster", { width: posterWidth }) ?? "",
    });
    if (!params) return undefined;

    return () =>
      router.push({
        pathname: `/(auth)/(tabs)/${from}/seerr/page`,
        params: { ...params },
      });
  }, [
    seerrApi,
    seerrUser,
    isOffline,
    isConnected,
    item,
    api,
    router,
    from,
    posterWidth,
  ]);
};
