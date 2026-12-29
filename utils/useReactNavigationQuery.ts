import {
  type QueryKey,
  type UseQueryOptions,
  type UseQueryResult,
  useQuery,
} from "@tanstack/react-query";
import { useFocusEffect } from "expo-router";
import { useCallback } from "react";

export function useReactNavigationQuery<
  TQueryFnData = unknown,
  TError = unknown,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: UseQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
): UseQueryResult<TData, TError> {
  const useQueryReturn = useQuery(options);

  useFocusEffect(
    // biome-ignore lint/correctness/useExhaustiveDependencies(useQueryReturn.isStale): runs on focus, listing isStale would refetch as soon as the data ages
    // biome-ignore lint/correctness/useExhaustiveDependencies(useQueryReturn.refetch): runs on focus, listing isStale would refetch as soon as the data ages
    useCallback(() => {
      if (
        ((options.refetchOnWindowFocus && useQueryReturn.isStale) ||
          options.refetchOnWindowFocus === "always") &&
        options.enabled !== false
      )
        useQueryReturn.refetch();
    }, [options.enabled, options.refetchOnWindowFocus]),
  );

  return useQueryReturn;
}
