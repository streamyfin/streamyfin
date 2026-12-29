import {
  type BaseItemDto,
  ItemFields,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import {
  queryOptions as buildQueryOptions,
  useQuery,
} from "@tanstack/react-query";
import { useAtom } from "jotai";
import { TV_CONTENT_REFRESH_MS } from "@/constants/Query";
import { useTVContentPolling } from "@/hooks/useTVContentPolling";
import { useDownload } from "@/providers/DownloadProvider";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";

// Helper to exclude specific fields
export const excludeFields = (fieldsToExclude: ItemFields[]) => {
  return Object.values(ItemFields).filter(
    (field) => !fieldsToExclude.includes(field),
  );
};

/** The episodes in the row of the item page, which stand in for one picked there. */
export const seasonEpisodesKey = (
  seasonId: string | null | undefined,
  isOffline: boolean,
) => ["episodes", seasonId, isOffline];

type ExtraQueryOptions = {
  gcTime?: number;
  staleTime?: number;
  /** What to show for a new id until it is loaded, given the item before it. */
  placeholderData?: (
    previousItem: BaseItemDto | null | undefined,
  ) => BaseItemDto | undefined;
};

/**
 * The item query's key and request, so a caller that must wait for the page's
 * own query (Play before the full item arrived) shares its request instead of
 * starting another.
 */
export const useItemQueryOptions = (
  itemId: string | undefined,
  isOffline?: boolean,
  fields?: ItemFields[],
  excludeFields?: ItemFields[],
  queryOptions?: ExtraQueryOptions,
) => {
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const { getDownloadedItemById } = useDownload();

  // Calculate final fields: use excludeFields if provided, otherwise use fields
  const finalFields = excludeFields
    ? Object.values(ItemFields).filter(
        (field) => !excludeFields.includes(field),
      )
    : fields;

  return buildQueryOptions({
    // Keep the item prefix for played/favorite updates across field selections.
    queryKey: [
      "item",
      itemId,
      {
        source: isOffline ? "download" : "server",
        // Not the address: it changes when the app moves between the local and
        // the remote url of one server, and the open page would lose its item.
        server: user?.ServerId,
        userId: user?.Id,
      },
      finalFields,
    ],
    queryFn: async () => {
      if (!itemId) throw new Error("Item ID is required");

      // null, never undefined: React Query treats a queryFn that resolves
      // undefined as an error ("<key> data is undefined" thrown at the user).
      if (isOffline) {
        return getDownloadedItemById(itemId)?.item ?? null;
      }

      if (!api || !user) return null;

      const response = await getLibraryApi(api).getItems({
        ids: [itemId],
        userId: user.Id,
        ...(finalFields && { fields: finalFields }),
      });

      // Zero items (deleted on the server, access revoked) is a valid answer.
      return response.data.Items?.[0] ?? null;
    },
    enabled: !!itemId,
    staleTime: isOffline ? Infinity : TV_CONTENT_REFRESH_MS,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    networkMode: "always",
    ...queryOptions,
  });
};

export const useItemQuery = (
  ...args: Parameters<typeof useItemQueryOptions>
) => {
  const options = useItemQueryOptions(...args);
  const [, isOffline] = args;
  const polling = useTVContentPolling(options.queryKey, isOffline);
  return useQuery({
    ...options,
    refetchInterval: polling,
  });
};
