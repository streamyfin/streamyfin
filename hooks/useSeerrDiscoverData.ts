import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import uniqBy from "lodash/uniqBy";
import { useMemo } from "react";
import { Endpoints, type SeerrApi, useSeerr } from "@/hooks/useSeerr";
import type { SeerrTitlesSource } from "@/hooks/useSeerrDiscoverTitles";
import { isMovieOrTvResult } from "@/utils/seerr/media";
import { canSeeRecentlyAdded } from "@/utils/seerr/permissions";
import { nextResultsPage } from "@/utils/seerr/search";
import { genresOf } from "@/utils/seerr/sliders";
import {
  type DiscoverSlider,
  DiscoverSliderType,
  MediaType,
} from "@/utils/seerr/types";

/*
 * What Discover's rows read, for the phone's rows and the TV's alike: one
 * query each, so the two share their cache and their rules.
 */

/** Seerr's recent requests (RecentRequestsSlider): the ten added last. */
export const useSeerrRecentRequests = () => {
  const { seerrApi } = useSeerr();
  return useQuery({
    queryKey: ["seerr", "recent_requests"],
    queryFn: async () => seerrApi?.requests(),
    enabled: !!seerrApi,
    refetchOnMount: true,
    staleTime: 0,
  });
};

/**
 * What the library gained last (RecentlyAddedSlider), for those who manage
 * requests or may see what was added; `visible` false for anyone else.
 */
export const useSeerrRecentlyAdded = () => {
  const { seerrApi, seerrUser } = useSeerr();
  const visible = canSeeRecentlyAdded(seerrUser?.permissions ?? 0);
  const { data: media } = useQuery({
    queryKey: ["seerr", "recently_added"],
    queryFn: async () => seerrApi?.recentlyAdded(),
    enabled: !!seerrApi && visible,
    refetchOnMount: true,
    staleTime: 0,
  });
  return { visible, media, seerrApi, seerrUser };
};

/** Share the titles query's client with the TV grid's posters. */
export const useSeerrDiscoverTitles = ({
  kind,
  type,
  id,
}: SeerrTitlesSource) => {
  const { seerrApi, seerrUser } = useSeerr();
  const { data, fetchNextPage, hasNextPage, isFetchingNextPage, isLoading } =
    useInfiniteQuery({
      queryKey: ["seerr", kind, type, id],
      queryFn: ({ pageParam: page }) => {
        if (kind === "genre") {
          const endpoint =
            Number(type) === DiscoverSliderType.MOVIE_GENRES
              ? Endpoints.DISCOVER_MOVIES
              : Endpoints.DISCOVER_TV;
          return seerrApi?.discover(endpoint, { genre: id, page });
        }
        const endpoint =
          Number(type) === DiscoverSliderType.NETWORKS
            ? Endpoints.DISCOVER_TV_NETWORK
            : Endpoints.DISCOVER_MOVIES_STUDIO;
        return seerrApi?.discover(`${endpoint}/${id}`, { page });
      },
      enabled: !!seerrApi && !!id,
      initialPageParam: 1,
      getNextPageParam: (lastPage) => nextResultsPage(lastPage),
      staleTime: 0,
    });
  const titles = useMemo(
    () =>
      uniqBy(
        data?.pages.flatMap(
          (page) => page?.results.filter(isMovieOrTvResult) ?? [],
        ),
        "id",
      ),
    [data],
  );
  return {
    seerrApi,
    seerrUser,
    titles,
    loadMore: () => {
      if (hasNextPage && !isFetchingNextPage) fetchNextPage();
    },
    isLoading,
  };
};

/** A title's details, by its type and TMDB number. */
export const useSeerrTitleDetails = (
  seerrApi: SeerrApi | undefined,
  mediaType: string | undefined,
  tmdbId: number | undefined,
) => {
  return useQuery({
    queryKey: ["seerr", "detail", mediaType, tmdbId],
    queryFn: async () =>
      mediaType === MediaType.MOVIE
        ? seerrApi?.movieDetails(tmdbId!)
        : seerrApi?.tvDetails(tmdbId!),
    enabled: !!seerrApi && tmdbId !== undefined,
  });
};

/** The film or series genres of a genres row, each with its pictures. */
export const useSeerrGenreSliders = (slide: DiscoverSlider) => {
  const { seerrApi } = useSeerr();
  return useQuery({
    queryKey: ["seerr", "discover", slide.type, slide.id],
    queryFn: async () =>
      seerrApi?.getGenreSliders(
        slide.type === DiscoverSliderType.MOVIE_GENRES
          ? Endpoints.MOVIE
          : Endpoints.TV,
      ),
    // Read through genresOf once more: the answer is kept on the device for a
    // day, so one stored before the client checked it still gets here.
    select: genresOf,
    enabled: !!seerrApi,
  });
};
