import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { getUserDataApi } from "@jellyfin/sdk/lib/utils/api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { atom, useAtom } from "jotai";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";

// Shared atom to store favorite status across all components
// Maps itemId -> isFavorite
const favoritesAtom = atom<Record<string, boolean>>({});

// The pages that keep an item under a key of their own. One left with the old
// value put the heart back as it was the next time it opened.
const DETAIL_QUERIES = [
  "item",
  "music-album",
  "music-artist",
  "music-playlist",
];

/**
 * `shares: false` for an item kept from a while ago, a queue's: its own value
 * only stands in until the shared one is known, and never replaces it.
 */
export const useFavorite = (
  item: BaseItemDto,
  { shares = true }: { shares?: boolean } = {},
) => {
  const queryClient = useQueryClient();
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const [favorites, setFavorites] = useAtom(favoritesAtom);

  const itemId = item.Id ?? "";

  // Get current favorite status from shared state, falling back to item data
  const isFavorite = itemId
    ? (favorites[itemId] ?? item.UserData?.IsFavorite)
    : item.UserData?.IsFavorite;

  // Update shared state when item data changes
  useEffect(() => {
    if (shares && itemId && item.UserData?.IsFavorite !== undefined) {
      setFavorites((prev) => ({
        ...prev,
        [itemId]: item.UserData!.IsFavorite!,
      }));
    }
  }, [shares, itemId, item.UserData?.IsFavorite, setFavorites]);

  // Helper to update favorite status in shared state
  const setIsFavorite = useCallback(
    (value: boolean | undefined) => {
      if (!itemId) return;
      setFavorites((prev) => {
        if (value !== undefined) return { ...prev, [itemId]: value };
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
    },
    [itemId, setFavorites],
  );

  // Use refs to avoid stale closure issues in mutationFn
  const itemRef = useRef(item);
  const apiRef = useRef(api);
  const userRef = useRef(user);

  // Keep refs updated
  useEffect(() => {
    itemRef.current = item;
  }, [item]);

  useEffect(() => {
    apiRef.current = api;
  }, [api]);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const itemQueryKeys = useMemo(
    () => DETAIL_QUERIES.map((name) => [name, item.Id]),
    [item.Id],
  );

  const updateItemInQueries = useCallback(
    (nextIsFavorite: boolean) => {
      for (const queryKey of itemQueryKeys) {
        queryClient.setQueriesData<BaseItemDto | null | undefined>(
          { queryKey },
          (old) => {
            if (!old) return old;
            return {
              ...old,
              UserData: {
                Key: "",
                ...old.UserData,
                IsFavorite: nextIsFavorite,
              },
            };
          },
        );
      }
    },
    [itemQueryKeys, queryClient],
  );

  const favoriteMutation = useMutation({
    mutationFn: async (nextIsFavorite: boolean) => {
      const currentApi = apiRef.current;
      const currentUser = userRef.current;
      const currentItem = itemRef.current;

      if (!currentApi || !currentUser?.Id || !currentItem?.Id) {
        return;
      }

      const userDataApi = getUserDataApi(currentApi);
      const request = { itemId: currentItem.Id, userId: currentUser.Id };
      const response = nextIsFavorite
        ? await userDataApi.markFavoriteItem(request)
        : await userDataApi.unmarkFavoriteItem(request);
      return response.data;
    },
    onMutate: async (nextIsFavorite: boolean) => {
      await Promise.all(
        itemQueryKeys.map((queryKey) =>
          queryClient.cancelQueries({ queryKey }),
        ),
      );

      const previousIsFavorite = isFavorite;
      const previousQueries = itemQueryKeys.flatMap((queryKey) =>
        queryClient.getQueriesData<BaseItemDto | null>({ queryKey }),
      );

      setIsFavorite(nextIsFavorite);
      updateItemInQueries(nextIsFavorite);

      return { previousIsFavorite, previousQueries };
    },
    onError: (_err, _nextIsFavorite, context) => {
      if (context?.previousQueries) {
        for (const [queryKey, data] of context.previousQueries) {
          queryClient.setQueryData(queryKey, data);
        }
      }
      setIsFavorite(context?.previousIsFavorite);
    },
    onSettled: () => {
      for (const queryKey of itemQueryKeys)
        queryClient.invalidateQueries({ queryKey });
      queryClient.invalidateQueries({ queryKey: ["home", "favorites"] });
    },
  });

  const toggleFavorite = useCallback(() => {
    favoriteMutation.mutate(!isFavorite);
  }, [favoriteMutation, isFavorite]);

  return {
    isFavorite,
    toggleFavorite,
    favoriteMutation,
  };
};
