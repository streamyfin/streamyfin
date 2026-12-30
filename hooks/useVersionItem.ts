import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { useServerVersionState } from "@/hooks/useServerVersion";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useOfflineMode } from "@/providers/OfflineModeProvider";
import { isAlternateVersion } from "@/utils/jellyfin/mediaSourceVersion";
import { getUserItemData } from "@/utils/jellyfin/user-library/getUserItemData";
import { getVersionItemId } from "@/utils/jellyfin/versionItem";

/**
 * The item whose UserData (resume point, progress, played state) belongs to
 * the selected version, like jellyfin-web's GET /Items/{selectedSourceId}.
 * Falls back to `item` until the version item loads or when it does not apply.
 * `mediaSources` are the item's versions; the item page's `item` lacks them.
 */
export const useVersionItem = (
  item: BaseItemDto | null | undefined,
  mediaSources: MediaSourceInfo[] | null | undefined,
  mediaSourceId: string | null | undefined,
): BaseItemDto | null | undefined =>
  useVersionItemState(item, mediaSources, mediaSourceId).versionItem;

/**
 * `useVersionItem`, plus whether the version item is still on its way.
 *
 * While it is, `versionItem` is the primary item standing in, so its resume
 * point and played state are another version's: a control that acts on them
 * (Play, the played toggle) waits. So it does until the server has said its
 * version, which decides whether there is a version item at all. A request
 * that failed is not pending: the primary item then stays, less its resume
 * point, which is another cut's. The version starts from the top.
 */
export const useVersionItemState = (
  item: BaseItemDto | null | undefined,
  mediaSources: MediaSourceInfo[] | null | undefined,
  mediaSourceId: string | null | undefined,
): { versionItem: BaseItemDto | null | undefined; isPending: boolean } => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const offline = useOfflineMode();

  const { version: serverVersion, isLoading: isServerVersionLoading } =
    useServerVersionState({ enabled: !offline });

  const versionItemId = getVersionItemId(
    item,
    mediaSources,
    mediaSourceId,
    serverVersion,
    offline,
  );

  // Under ["item", id] so the played toggle's optimistic update and the
  // post-playback ["item"] invalidation both reach it.
  const { data: versionItem, isLoading } = useQuery({
    queryKey: ["item", versionItemId, "version"],
    queryFn: () =>
      getUserItemData({ api, itemId: versionItemId, userId: user?.Id }),
    enabled: !!api && !!user?.Id && !!versionItemId,
  });

  const isUnread = !!versionItemId && !versionItem && !isLoading;
  const itemFromTop = useMemo(
    () =>
      isUnread && item
        ? {
            ...item,
            UserData: item.UserData && {
              ...item.UserData,
              PlaybackPositionTicks: 0,
              PlayedPercentage: 0,
            },
          }
        : item,
    [isUnread, item],
  );

  return {
    versionItem: versionItemId && versionItem ? versionItem : itemFromTop,
    isPending: versionItemId
      ? isLoading
      : !offline &&
        isServerVersionLoading &&
        isAlternateVersion(item?.Id, mediaSources, mediaSourceId),
  };
};
