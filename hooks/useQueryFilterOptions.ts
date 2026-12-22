import { getFilterApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";

export const useQueryFilterOptions = (parentId: string) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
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
      genres: data?.Genres ?? [],
      years: data?.Years?.map(String) ?? [],
      tags: data?.Tags ?? [],
    }),
    [data],
  );
};
