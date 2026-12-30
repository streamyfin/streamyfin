import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { useItemQueryOptions } from "@/hooks/useItemQuery";
import { isNativeChromeActive, useSettings } from "@/utils/atoms/settings";
import { getPlayingRunTimeTicks } from "@/utils/jellyfin/mediaSourceVersion";

/**
 * What an item page hands the player on Play. The page's full query carries what the player reads (MediaSources,
 * MediaStreams, Chapters, Trickplay), so the player takes that item instead of fetching it a second time. The
 * resume point stays the page's own: after a playback the full query is the last to load again. A version's is
 * against its own runtime.
 *
 * `handoffItem` is the full item once the query answered, else the page's partial one. `loadCompleteItem` is for
 * a Play before that: it waits for the same query, whose key and function are the page's own, so a request in
 * flight is shared, not repeated. Only the native player takes the item: the JS player route always fetches its
 * own, so there Play has nothing to wait for and `loadCompleteItem` is undefined.
 */
export const useCompleteItemHandoff = (
  item: BaseItemDto | null | undefined,
  itemWithSources: BaseItemDto | null | undefined,
  versionItem: BaseItemDto | null | undefined,
  isOffline: boolean,
) => {
  const withVersion = useCallback(
    (base: BaseItemDto): BaseItemDto =>
      versionItem && versionItem !== item
        ? {
            ...base,
            RunTimeTicks: getPlayingRunTimeTicks(base, versionItem),
            UserData: versionItem.UserData,
          }
        : { ...base, UserData: item?.UserData ?? base.UserData },
    [item, versionItem],
  );
  const playBaseItem = itemWithSources ?? item;
  const handoffItem = useMemo(
    () => (playBaseItem ? withVersion(playBaseItem) : playBaseItem),
    [playBaseItem, withVersion],
  );

  const { settings } = useSettings();
  const playerTakesItem = isNativeChromeActive(settings);
  const queryClient = useQueryClient();
  const fullItemQuery = useItemQueryOptions(
    item?.Id,
    isOffline,
    undefined,
    [],
    {
      gcTime: 0,
    },
  );
  const loadCompleteItem = useCallback(async () => {
    // One try: the player fetches the item itself when this one fails.
    const full = await queryClient.fetchQuery({
      ...fullItemQuery,
      retry: false,
    });
    return full ? withVersion(full) : null;
  }, [queryClient, fullItemQuery, withVersion]);

  return {
    handoffItem,
    loadCompleteItem: playerTakesItem ? loadCompleteItem : undefined,
  };
};
