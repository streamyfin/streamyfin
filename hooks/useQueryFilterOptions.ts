import { getFilterApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { useTextSort } from "@/hooks/useTextSort";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";

export const useQueryFilterOptions = (parentId: string) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const sortNames = useTextSort();
  const { data } = useQuery({
    queryKey: ["filters", "QueryFilters", parentId, user?.Id],
    queryFn: async () => {
      if (!api) return null;
      const response = await getFilterApi(api).getQueryFiltersLegacy({
        userId: user?.Id,
        parentId,
      });
      return response.data;
    },
    enabled: !!api && !!user?.Id && !!parentId,
    staleTime: 0,
  });

  return useMemo(
    () => ({
      // An empty list means "none" once the server has answered, and nothing
      // before that.
      isLoaded: !!data,
      // Sorted here, not in the queryFn: the cache keeps what the server sent
      // and the lists follow a change of the app's language without a refetch.
      genres: sortNames(data?.Genres),
      years: data?.Years?.map(String) ?? [],
      tags: sortNames(data?.Tags),
    }),
    [data, sortNames],
  );
};
