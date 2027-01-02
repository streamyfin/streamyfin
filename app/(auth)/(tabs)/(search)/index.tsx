import {
  type BaseItemDto,
  type BaseItemKind,
  ItemFields,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import axios from "axios";
import { useLocalSearchParams, useNavigation, useSegments } from "expo-router";
import { useAtom } from "jotai";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Platform,
  RefreshControl,
  ScrollView,
  TouchableOpacity,
  View,
} from "react-native";
import type { SearchBarCommands } from "react-native-screens";
import { CardRow } from "@/components/cards/CardRow";
import { Image } from "@/components/common/ServerImage";
import { Text } from "@/components/common/Text";
import {
  getItemNavigation,
  TouchableItemRouter,
} from "@/components/common/TouchableItemRouter";
import {
  HeaderSearchField,
  type HeaderSearchFieldRef,
} from "@/components/search/HeaderSearchField";
import { LoadingSkeleton } from "@/components/search/LoadingSkeleton";
import { SearchItemWrapper } from "@/components/search/SearchItemWrapper";
import { SearchSortMenu } from "@/components/search/SearchSortMenu";
import { SearchTabButtons } from "@/components/search/SearchTabButtons";
import {
  type SearchType,
  showSearchSort,
} from "@/components/search/searchFilters";
import {
  LIBRARY_SORTS,
  type LibrarySort,
  type SortOrder,
  seerrSortHasOrder,
  sortLibraryResults,
  sortSeerrResults,
} from "@/components/search/searchSort";
import { TVSearchPage } from "@/components/search/TVSearchPage";
import {
  SeerrIndexPage,
  SeerrSearchSort,
} from "@/components/seerr/SeerrIndexPage";
import { Colors } from "@/constants/Colors";
import {
  SEARCH_ENGINE_TIMEOUT_MS,
  SEARCH_RESULT_LIMIT,
} from "@/constants/Search";
import useRouter from "@/hooks/useAppRouter";
import { useClearHeader } from "@/hooks/useClearHeader";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useSeerr } from "@/hooks/useSeerr";
import { useServerVersion } from "@/hooks/useServerVersion";
import { useTVItemActionModal } from "@/hooks/useTVItemActionModal";
import { useTVOptionModal } from "@/hooks/useTVOptionModal";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useSettings } from "@/utils/atoms/settings";
import { getIntegrationHeaders } from "@/utils/customHeaders";
import { isAbortLikeError } from "@/utils/errors";
import { eventBus } from "@/utils/eventBus";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { searchPeople, searchStudios } from "@/utils/jellyfin/search";
import { logAndCaptureError } from "@/utils/log";
import { searchEngineInUse } from "@/utils/searchEngine";
import { isSeerrQuery } from "@/utils/seerr/queries";
import { searchSeerr } from "@/utils/seerr/search";
import { loadDiscoverSliders } from "@/utils/seerr/sliders";
import type { MovieResult, PersonResult, TvResult } from "@/utils/seerr/types";
import { MediaType } from "@/utils/seerr/types";
import { createStreamystatsApi } from "@/utils/streamystats";
import type { StreamystatsSearchType } from "@/utils/streamystats/types";

const exampleSearches = [
  "Lord of the rings",
  "Avengers",
  "Game of Thrones",
  "Breaking Bad",
  "Stranger Things",
  "The Mandalorian",
];

// The people and studio requests are covered by utils/jellyfin/search.test.ts,
// the TV's studio section by components/search/TVSearchPage.test.tsx.
/** Side of an artist's round photo in the search results, in points. */
const SEARCH_ARTIST_ARTWORK_SIZE = 80;

/** Side of an album, song or playlist cover in the search results, in points. */
const SEARCH_ARTWORK_SIZE = 112;

const STREAMYSTATS_SEARCH_TYPES: Partial<
  Record<BaseItemKind, StreamystatsSearchType>
> = {
  Movie: "movies",
  Series: "series",
  Episode: "episodes",
  Person: "people",
  Audio: "audio",
};

export default function SearchPage() {
  const params = useLocalSearchParams();
  const insets = useSafeAreaInsets();
  const header = useClearHeader();
  const router = useRouter();
  const { showItemActions } = useTVItemActionModal();
  const { showOptions } = useTVOptionModal();
  const segments = useSegments();
  const from = (segments as string[])[2] || "(search)";

  const [user] = useAtom(userAtom);

  const { t, i18n } = useTranslation();

  const { q } = params as { q: string };

  const [pickedType, setSearchType] = useState<SearchType>("Library");

  // Pulling down asks again for what the screen shows: Discover's rows and
  // the results of either search.
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await queryClient.invalidateQueries({
        predicate: (query) =>
          query.queryKey[0] === "search" || isSeerrQuery(query.queryKey),
      });
    } finally {
      setRefreshing(false);
    }
  }, [queryClient]);
  const [search, setSearch] = useState<string>("");

  const [debouncedSearch, setDebouncedSearch] = useState("");

  useEffect(() => {
    const timeout = setTimeout(() => setDebouncedSearch(search), 200);
    return () => clearTimeout(timeout);
  }, [search]);

  const [api] = useAtom(apiAtom);
  const serverVersion = useServerVersion();

  const { settings } = useSettings();
  const { seerrApi, seerrUser } = useSeerr();
  // Seerr can sign out while Discover is open, and its tabs go with it.
  // Covered by components/search/SearchPage.test.tsx.
  const searchType = seerrApi ? pickedType : "Library";
  const [seerrOrderBy, setSeerrOrderBy] = useState<SeerrSearchSort>(
    SeerrSearchSort[SeerrSearchSort.DEFAULT] as unknown as SeerrSearchSort,
  );
  const [seerrSortOrder, setSeerrSortOrder] = useState<SortOrder>("desc");
  // Relevance is the order the search engine answered with. Ascending, as
  // the library pages start.
  const [librarySort, setLibrarySort] = useState<LibrarySort>("Relevance");
  const [librarySortOrder, setLibrarySortOrder] = useState<SortOrder>("asc");

  const searchEngine = searchEngineInUse(settings);

  useEffect(() => {
    if (q && q.length > 0) {
      setSearch(q);
    }
  }, [q]);

  // Jellyfin's own search: for the sections the other engines do not cover, and
  // for all of them while the one picked does not answer.
  const jellyfinSearchFn = useCallback(
    async ({
      types,
      query,
      signal,
    }: {
      types: BaseItemKind[];
      query: string;
      signal?: AbortSignal;
    }): Promise<BaseItemDto[]> => {
      if (!api || !query) {
        return [];
      }

      try {
        const searchApi = await getLibraryApi(api).getItems(
          {
            searchTerm: query,
            limit: SEARCH_RESULT_LIMIT,
            includeItemTypes: types,
            recursive: true,
            userId: user?.Id,
            fields: [ItemFields.DateCreated],
          },
          { signal },
        );

        return (searchApi.data.Items as BaseItemDto[]) || [];
      } catch (error) {
        if (!isAbortLikeError(error)) {
          logAndCaptureError("Jellyfin search request failed", error);
        }
        return [];
      }
    },
    [api, user?.Id],
  );

  const searchPeopleFn = useCallback(
    (query: string, signal?: AbortSignal) =>
      searchPeople({ api, userId: user?.Id, query, serverVersion, signal }),
    [api, user?.Id, serverVersion],
  );

  // The ids Streamystats or Marlin answers with, best match first.
  const searchEngineIds = useCallback(
    async ({
      types,
      query,
      signal,
    }: {
      types: BaseItemKind[];
      query: string;
      signal?: AbortSignal;
    }): Promise<string[]> => {
      if (searchEngine === "Streamystats") {
        if (!settings?.streamyStatsServerUrl || !api?.accessToken) {
          return [];
        }

        const response = await createStreamystatsApi({
          serverUrl: settings.streamyStatsServerUrl,
          jellyfinToken: api.accessToken,
        }).searchIds(
          query,
          (types.length === 1 && STREAMYSTATS_SEARCH_TYPES[types[0]]) ||
            "media",
          SEARCH_RESULT_LIMIT,
          signal,
        );

        if (response.error) {
          throw new Error(response.error);
        }

        // searchIds answers with every list, empty when the server's body has
        // none: covered by utils/streamystats/api.test.ts.
        const { movies, series, episodes, audio, people } = response.data;
        return [...movies, ...series, ...episodes, ...people, ...audio];
      }

      if (!settings?.marlinServerUrl) {
        return [];
      }

      const url = `${settings.marlinServerUrl}/search?q=${encodeURIComponent(query)}&includeItemTypes=${types
        .map((type) => encodeURIComponent(type))
        .join("&includeItemTypes=")}`;

      const response = await axios.get(url, {
        signal,
        timeout: SEARCH_ENGINE_TIMEOUT_MS,
        headers: getIntegrationHeaders("marlin", settings.marlinServerUrl),
      });

      // A proxy's sign in page or an error object is no empty result.
      const ids: unknown = response.data?.ids;
      if (!Array.isArray(ids)) {
        throw new Error("The answer holds no search results");
      }
      return ids;
    },
    [api, searchEngine, settings],
  );

  // Covered by components/search/SearchPage.test.tsx.
  const searchFn = useCallback(
    async ({
      types,
      query,
      signal,
    }: {
      types: BaseItemKind[];
      query: string;
      signal?: AbortSignal;
    }): Promise<BaseItemDto[]> => {
      if (!api || !query) {
        return [];
      }

      const askJellyfin = () =>
        types.includes("Person")
          ? searchPeopleFn(query, signal)
          : jellyfinSearchFn({ types, query, signal });

      // Streamystats has no collections.
      if (
        searchEngine === "Jellyfin" ||
        (searchEngine === "Streamystats" && types.includes("BoxSet"))
      ) {
        return askJellyfin();
      }

      let ids: string[];
      try {
        ids = await searchEngineIds({ types, query, signal });
      } catch (error) {
        if (signal?.aborted) {
          return [];
        }
        // "No results" would say the library lacks what it has.
        logAndCaptureError(`${searchEngine} search request failed`, error);
        return askJellyfin();
      }

      if (!ids.length) {
        return [];
      }

      try {
        const response = await getLibraryApi(api).getItems(
          {
            ids,
            enableImageTypes: ["Primary", "Backdrop", "Thumb"],
            fields: [ItemFields.DateCreated],
          },
          { signal },
        );

        return response.data.Items ?? [];
      } catch (error) {
        // Aborted requests are routine; anything else used to render as
        // "no results" with no trace of the failure.
        if (!isAbortLikeError(error)) {
          logAndCaptureError("Search request failed", error);
        }
        return [];
      }
    },
    [api, searchEngine, searchEngineIds, jellyfinSearchFn, searchPeopleFn],
  );

  // What the page asks of it, which iOS's bar can do too.
  const searchBarRef = useRef<HeaderSearchFieldRef>(null);
  const navigation = useNavigation();
  // Covered by components/search/SearchPage.test.tsx.
  useLayoutEffect(() => {
    const onChangeText = (text: string) => {
      router.setParams({ q: "" });
      setSearch(text);
    };
    if (Platform.OS === "android") {
      navigation.setOptions({
        headerTitle: () => (
          <HeaderSearchField ref={searchBarRef} onChangeText={onChangeText} />
        ),
      });
      return;
    }
    navigation.setOptions({
      headerSearchBarOptions: {
        ref: searchBarRef as RefObject<SearchBarCommands | null>,
        placeholder: t("search.search"),
        onChangeText: (e: any) => onChangeText(e.nativeEvent.text),
        hideWhenScrolling: false,
        autoFocus: false,
        textColor: Colors.white,
      },
    });
  }, [navigation, t]);

  useEffect(() => {
    const unsubscribe = eventBus.on("searchTabPressed", () => {
      // Screen not active
      if (!searchBarRef.current) {
        return;
      }
      // Screen is active, focus search bar
      searchBarRef.current?.focus();
    });

    return () => {
      unsubscribe();
    };
  }, []);

  const { data: moviesFound, isFetching: l1 } = useQuery({
    queryKey: ["search", "movies", debouncedSearch],
    queryFn: ({ signal }) =>
      searchFn({
        query: debouncedSearch,
        types: ["Movie"],
        signal,
      }),
    enabled: searchType === "Library" && debouncedSearch.length > 0,
  });

  const { data: seriesFound, isFetching: l2 } = useQuery({
    queryKey: ["search", "series", debouncedSearch],
    queryFn: ({ signal }) =>
      searchFn({
        query: debouncedSearch,
        types: ["Series"],
        signal,
      }),
    enabled: searchType === "Library" && debouncedSearch.length > 0,
  });

  const { data: episodesFound, isFetching: l3 } = useQuery({
    queryKey: ["search", "episodes", debouncedSearch],
    queryFn: ({ signal }) =>
      searchFn({
        query: debouncedSearch,
        types: ["Episode"],
        signal,
      }),
    enabled: searchType === "Library" && debouncedSearch.length > 0,
  });

  const { data: collectionsFound, isFetching: l7 } = useQuery({
    queryKey: ["search", "collections", debouncedSearch],
    queryFn: ({ signal }) =>
      searchFn({
        query: debouncedSearch,
        types: ["BoxSet"],
        signal,
      }),
    enabled: searchType === "Library" && debouncedSearch.length > 0,
  });

  // Jellyfin's own search asks the Persons API, which can leave the musicians
  // out. Marlin and Streamystats rank people themselves, so they keep theirs.
  const { data: actorsFound, isFetching: l8 } = useQuery({
    // The version picks between the two ways of leaving the musicians out,
    // which do not answer alike, so an answer is only good for the version
    // it was asked under.
    queryKey: [
      "search",
      "actors",
      searchEngine,
      debouncedSearch,
      serverVersion,
    ],
    queryFn: ({ signal }) =>
      searchFn({
        query: debouncedSearch,
        types: ["Person"],
        signal,
      }),
    enabled: searchType === "Library" && debouncedSearch.length > 0,
  });

  // Always Jellyfin: neither Marlin nor Streamystats indexes studios.
  const { data: studiosFound, isFetching: l13 } = useQuery({
    queryKey: ["search", "studios", debouncedSearch],
    queryFn: ({ signal }) =>
      searchStudios({
        api,
        userId: user?.Id,
        query: debouncedSearch,
        signal,
      }),
    enabled: searchType === "Library" && debouncedSearch.length > 0,
  });

  // Music search queries - always use Jellyfin since Streamystats doesn't support music
  const { data: artistsFound, isFetching: l9 } = useQuery({
    queryKey: ["search", "artists", debouncedSearch],
    queryFn: ({ signal }) =>
      jellyfinSearchFn({
        query: debouncedSearch,
        types: ["MusicArtist"],
        signal,
      }),
    enabled: searchType === "Library" && debouncedSearch.length > 0,
  });

  const { data: albumsFound, isFetching: l10 } = useQuery({
    queryKey: ["search", "albums", debouncedSearch],
    queryFn: ({ signal }) =>
      jellyfinSearchFn({
        query: debouncedSearch,
        types: ["MusicAlbum"],
        signal,
      }),
    enabled: searchType === "Library" && debouncedSearch.length > 0,
  });

  const { data: songsFound, isFetching: l11 } = useQuery({
    queryKey: ["search", "songs", debouncedSearch],
    queryFn: ({ signal }) =>
      jellyfinSearchFn({
        query: debouncedSearch,
        types: ["Audio"],
        signal,
      }),
    enabled: searchType === "Library" && debouncedSearch.length > 0,
  });

  const { data: playlistsFound, isFetching: l12 } = useQuery({
    queryKey: ["search", "playlists", debouncedSearch],
    queryFn: ({ signal }) =>
      jellyfinSearchFn({
        query: debouncedSearch,
        types: ["Playlist"],
        signal,
      }),
    enabled: searchType === "Library" && debouncedSearch.length > 0,
  });

  // The Library results in the order picked, for the phone and the TV alike.
  const {
    movies,
    series,
    episodes,
    collections,
    actors,
    studios,
    artists,
    albums,
    songs,
    playlists,
  } = useMemo(() => {
    const sorted = (items?: BaseItemDto[]) =>
      sortLibraryResults(items, librarySort, librarySortOrder, i18n.language);
    return {
      movies: sorted(moviesFound),
      series: sorted(seriesFound),
      episodes: sorted(episodesFound),
      collections: sorted(collectionsFound),
      actors: sorted(actorsFound),
      studios: sorted(studiosFound),
      artists: sorted(artistsFound),
      albums: sorted(albumsFound),
      songs: sorted(songsFound),
      playlists: sorted(playlistsFound),
    };
  }, [
    moviesFound,
    seriesFound,
    episodesFound,
    collectionsFound,
    actorsFound,
    studiosFound,
    artistsFound,
    albumsFound,
    songsFound,
    playlistsFound,
    librarySort,
    librarySortOrder,
    i18n.language,
  ]);

  const noResults = useMemo(() => {
    return !(
      movies?.length ||
      episodes?.length ||
      series?.length ||
      collections?.length ||
      actors?.length ||
      studios?.length ||
      artists?.length ||
      albums?.length ||
      songs?.length ||
      playlists?.length
    );
  }, [
    episodes,
    movies,
    series,
    collections,
    actors,
    studios,
    artists,
    albums,
    songs,
    playlists,
  ]);

  const fetching = l1 || l2 || l3 || l7 || l8 || l9 || l10 || l11 || l12 || l13;
  // The phone shows either the skeleton or the results, never both: the results
  // once the movies and series on top are in and there is something to show, the
  // slower rows joining as they answer.
  // Covered by components/search/SearchPage.test.tsx.
  const loading = l1 || l2 || (fetching && noResults);

  // TV item press handler
  const handleItemPress = useCallback(
    (item: BaseItemDto) => {
      const navigation = getItemNavigation(item, from);
      router.push(navigation as any);
    },
    [from, router],
  );

  // Seerr search for TV
  const seerrTVSearching =
    Platform.isTV &&
    !!seerrApi &&
    searchType === "Discover" &&
    debouncedSearch.length > 0;
  const {
    data: seerrTVResults,
    isFetching: seerrTVFetching,
    refetch: searchSeerrAgain,
  } = useQuery({
    queryKey: ["search", "seerr", "tv", debouncedSearch],
    queryFn: async () => {
      return await searchSeerr(seerrApi, debouncedSearch);
    },
    enabled: seerrTVSearching,
  });
  // The results Retry was pressed for, until the page shows others: only those
  // may take the focus, if it is still on the button.
  const seerrTVShown = [
    searchType,
    debouncedSearch,
    seerrOrderBy,
    seerrSortOrder,
  ].join("|");
  const [seerrTVRetried, setSeerrTVRetried] = useState<string | null>(null);
  if (seerrTVRetried !== null && seerrTVRetried !== seerrTVShown) {
    setSeerrTVRetried(null);
  }
  const retrySeerrTVSearch = useCallback(() => {
    setSeerrTVRetried(seerrTVShown);
    void searchSeerrAgain();
  }, [searchSeerrAgain, seerrTVShown]);
  // No answer, and none on its way, as on the phone (SeerrIndexPage). It stays
  // up while a retry runs: the focus is on its button, and losing it would send
  // the remote back to the tab bar.
  // Covered by components/search/TVSeerrSearch.test.tsx.
  const seerrTVFailed =
    seerrTVSearching &&
    !seerrTVResults &&
    (!seerrTVFetching || seerrTVRetried !== null);

  // Seerr's results for TV, sorted as the phone sorts them.
  const seerrMovieResults = useMemo(
    () =>
      sortSeerrResults(
        seerrTVResults?.filter(
          (r) => r.mediaType === MediaType.MOVIE,
        ) as MovieResult[],
        seerrOrderBy,
        seerrSortOrder,
        (m) => m?.title,
        debouncedSearch,
      ),
    [seerrTVResults, seerrOrderBy, seerrSortOrder, debouncedSearch],
  );

  const seerrTvResults = useMemo(
    () =>
      sortSeerrResults(
        seerrTVResults?.filter(
          (r) => r.mediaType === MediaType.TV,
        ) as TvResult[],
        seerrOrderBy,
        seerrSortOrder,
        (t) => t?.name,
        debouncedSearch,
      ),
    [seerrTVResults, seerrOrderBy, seerrSortOrder, debouncedSearch],
  );

  const seerrPersonResults = useMemo(
    () =>
      sortSeerrResults(
        seerrTVResults?.filter(
          (r) => r.mediaType === "person",
        ) as PersonResult[],
        seerrOrderBy,
        seerrSortOrder,
        (p) => p?.name,
        debouncedSearch,
      ),
    [seerrTVResults, seerrOrderBy, seerrSortOrder, debouncedSearch],
  );

  const seerrTVNoResults = useMemo(() => {
    return (
      !seerrMovieResults?.length &&
      !seerrTvResults?.length &&
      !seerrPersonResults?.length
    );
  }, [seerrMovieResults, seerrTvResults, seerrPersonResults]);

  // Fetch discover settings for TV (when no search query in Discover mode)
  const { data: discoverSliders } = useQuery({
    queryKey: ["search", "seerr", "discoverSettings", "tv"],
    queryFn: () => loadDiscoverSliders(seerrApi),
    enabled:
      Platform.isTV &&
      !!seerrApi &&
      searchType === "Discover" &&
      debouncedSearch.length === 0,
  });

  // TV Seerr press handlers
  const handleSeerrMoviePress = useCallback(
    (item: MovieResult) => {
      router.push({
        pathname: "/(auth)/(tabs)/(search)/seerr/page",
        params: {
          mediaTitle: item.title,
          releaseYear: String(new Date(item.releaseDate || "").getFullYear()),
          canRequest: "true",
          posterSrc:
            seerrApi?.imageProxy(item.posterPath, "w600_and_h900_bestv2") || "",
          mediaType: MediaType.MOVIE,
          id: String(item.id),
          backdropPath: item.backdropPath || "",
          overview: item.overview || "",
        },
      });
    },
    [router, seerrApi],
  );

  const handleSeerrTvPress = useCallback(
    (item: TvResult) => {
      router.push({
        pathname: "/(auth)/(tabs)/(search)/seerr/page",
        params: {
          mediaTitle: item.name,
          releaseYear: String(new Date(item.firstAirDate || "").getFullYear()),
          canRequest: "true",
          posterSrc:
            seerrApi?.imageProxy(item.posterPath, "w600_and_h900_bestv2") || "",
          mediaType: MediaType.TV,
          id: String(item.id),
          backdropPath: item.backdropPath || "",
          overview: item.overview || "",
        },
      });
    },
    [router, seerrApi],
  );

  const handleSeerrPersonPress = useCallback(
    (item: PersonResult) => {
      router.push(`/(auth)/seerr/person/${item.id}` as any);
    },
    [router],
  );

  // The sort of the tab on screen: Seerr's for Discover, the Library's
  // otherwise. Seerr's default and Relevance have no order to pick.
  const seerrSorts = useMemo(
    () =>
      Object.keys(SeerrSearchSort)
        .filter((v) => Number.isNaN(Number(v)))
        .map((value) => ({
          value,
          label: t(`home.settings.plugins.seerr.order_by.${value}`),
        })),
    [t],
  );
  const librarySorts = useMemo(
    () =>
      LIBRARY_SORTS.map((value) => ({
        value: value as string,
        label: t(`search.library_sort.${value}`),
      })),
    [t],
  );
  const sortMenu =
    searchType === "Discover"
      ? {
          sorts: seerrSorts,
          sort: seerrOrderBy as unknown as string,
          onSort: (value: string) =>
            setSeerrOrderBy(value as unknown as SeerrSearchSort),
          order: seerrSortHasOrder(seerrOrderBy) ? seerrSortOrder : undefined,
          onOrder: setSeerrSortOrder,
        }
      : {
          sorts: librarySorts,
          sort: librarySort as string,
          onSort: (value: string) => setLibrarySort(value as LibrarySort),
          order: librarySort === "Relevance" ? undefined : librarySortOrder,
          onOrder: setLibrarySortOrder,
        };

  // On TV, as on the TV library page: a sheet for the sort, one for the order.
  const tvSortButtons = showSearchSort(debouncedSearch)
    ? {
        sortValue:
          sortMenu.sorts.find((s) => s.value === sortMenu.sort)?.label ?? "",
        onSortPress: () =>
          showOptions({
            title: t("library.filters.sort_by"),
            options: sortMenu.sorts.map((s) => ({
              label: s.label,
              value: s.value,
              selected: s.value === sortMenu.sort,
            })),
            onSelect: sortMenu.onSort,
          }),
        orderValue: sortMenu.order
          ? t(`library.filters.${sortMenu.order}`)
          : undefined,
        onOrderPress: () =>
          showOptions({
            title: t("library.filters.sort_order"),
            options: (["asc", "desc"] as const).map((order) => ({
              label: t(`library.filters.${order}`),
              value: order,
              selected: order === sortMenu.order,
            })),
            onSelect: sortMenu.onOrder,
          }),
      }
    : undefined;

  // Render TV search page
  if (Platform.isTV) {
    return (
      <TVSearchPage
        search={search}
        setSearch={setSearch}
        debouncedSearch={debouncedSearch}
        movies={movies}
        series={series}
        episodes={episodes}
        collections={collections}
        actors={actors}
        studios={studios}
        artists={artists}
        albums={albums}
        songs={songs}
        playlists={playlists}
        loading={fetching}
        noResults={noResults}
        onItemPress={handleItemPress}
        onItemLongPress={showItemActions}
        searchType={searchType}
        setSearchType={setSearchType}
        showDiscover={!!seerrApi}
        seerrApi={seerrApi}
        seerrPermissions={seerrUser?.permissions}
        sortButtons={tvSortButtons}
        seerrMovies={seerrMovieResults}
        seerrTv={seerrTvResults}
        seerrPersons={seerrPersonResults}
        seerrLoading={seerrTVFetching && !seerrTVFailed}
        seerrNoResults={seerrTVNoResults && !seerrTVFailed}
        seerrFailed={seerrTVFailed}
        seerrRetrying={seerrTVFailed && seerrTVFetching}
        seerrRetried={seerrTVRetried !== null}
        onSeerrRetry={retrySeerrTVSearch}
        onSeerrMoviePress={handleSeerrMoviePress}
        onSeerrTvPress={handleSeerrTvPress}
        onSeerrPersonPress={handleSeerrPersonPress}
        discoverSliders={discoverSliders}
      />
    );
  }

  return (
    <ScrollView
      keyboardDismissMode='on-drag'
      contentInsetAdjustmentBehavior='automatic'
      onScroll={header.onScroll}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={refresh}
          progressViewOffset={header.refreshOffset}
        />
      }
      contentContainerStyle={{
        paddingLeft: insets.left,
        paddingRight: insets.right,
        paddingBottom: 60,
      }}
    >
      <View
        className='flex flex-col'
        style={{
          paddingTop: Platform.OS === "android" ? header.inset + 10 : 0,
        }}
      >
        {/* The tabs come with Seerr; the sort with any search, so the Library
            results sort without Seerr too. */}
        {(seerrApi || showSearchSort(debouncedSearch)) && (
          <View className='pl-4 pr-4 flex flex-row'>
            {seerrApi && (
              <SearchTabButtons
                searchType={searchType}
                setSearchType={setSearchType}
                t={t}
              />
            )}
            {/* Covered by components/search/searchFilters.test.ts. */}
            {showSearchSort(debouncedSearch) && (
              <SearchSortMenu
                sorts={sortMenu.sorts}
                sort={sortMenu.sort}
                onSort={sortMenu.onSort}
                order={sortMenu.order}
                onOrder={sortMenu.onOrder}
                t={t}
              />
            )}
          </View>
        )}

        <View className='mt-2'>
          <LoadingSkeleton isLoading={searchType === "Library" && loading} />
        </View>

        {searchType === "Library" ? (
          <View className={loading ? "opacity-0" : "opacity-100"}>
            <CardRow
              enableActionSheet
              title={t("search.movies")}
              items={movies ?? []}
              kind='portrait'
              hideIfEmpty
            />
            <CardRow
              enableActionSheet
              title={t("search.series")}
              items={series ?? []}
              kind='portrait'
              hideIfEmpty
            />
            <CardRow
              enableActionSheet
              title={t("search.episodes")}
              items={episodes ?? []}
              kind='wide'
              hideIfEmpty
            />
            <CardRow
              enableActionSheet
              title={t("search.collections")}
              items={collections ?? []}
              kind='portrait'
              hideIfEmpty
            />
            <CardRow
              enableActionSheet
              title={t("search.actors")}
              items={actors ?? []}
              kind='portrait'
              hideIfEmpty
            />
            <CardRow
              title={t("search.studios")}
              items={studios ?? []}
              kind='wide'
              hideIfEmpty
            />
            {/* Music search results */}
            <SearchItemWrapper
              items={artists}
              header={t("search.artists")}
              renderItem={(item: BaseItemDto) => {
                const imageUrl = getItemImageUrl(api, item, "primary", {
                  width: SEARCH_ARTIST_ARTWORK_SIZE,
                });
                return (
                  <TouchableItemRouter
                    item={item}
                    key={item.Id}
                    className='flex flex-col w-24 mr-2 items-center'
                  >
                    <View
                      style={{
                        width: SEARCH_ARTIST_ARTWORK_SIZE,
                        height: SEARCH_ARTIST_ARTWORK_SIZE,
                        borderRadius: SEARCH_ARTIST_ARTWORK_SIZE / 2,
                        overflow: "hidden",
                        backgroundColor: "#1a1a1a",
                      }}
                    >
                      {imageUrl ? (
                        <Image
                          source={{ uri: imageUrl }}
                          style={{ width: "100%", height: "100%" }}
                          contentFit='cover'
                        />
                      ) : (
                        <View className='flex-1 items-center justify-center bg-neutral-800'>
                          <Text className='text-xl'>👤</Text>
                        </View>
                      )}
                    </View>
                    <Text numberOfLines={2} className='mt-2 text-center'>
                      {item.Name}
                    </Text>
                  </TouchableItemRouter>
                );
              }}
            />
            <SearchItemWrapper
              items={albums}
              header={t("search.albums")}
              renderItem={(item: BaseItemDto) => {
                const imageUrl = getItemImageUrl(api, item, "primary", {
                  width: SEARCH_ARTWORK_SIZE,
                });
                return (
                  <TouchableItemRouter
                    item={item}
                    key={item.Id}
                    className='flex flex-col w-28 mr-2'
                  >
                    <View
                      style={{
                        width: SEARCH_ARTWORK_SIZE,
                        height: SEARCH_ARTWORK_SIZE,
                        borderRadius: 8,
                        overflow: "hidden",
                        backgroundColor: "#1a1a1a",
                      }}
                    >
                      {imageUrl ? (
                        <Image
                          source={{ uri: imageUrl }}
                          style={{ width: "100%", height: "100%" }}
                          contentFit='cover'
                        />
                      ) : (
                        <View className='flex-1 items-center justify-center bg-neutral-800'>
                          <Text className='text-4xl'>🎵</Text>
                        </View>
                      )}
                    </View>
                    <Text numberOfLines={2} className='mt-2'>
                      {item.Name}
                    </Text>
                    <Text className='opacity-50 text-xs' numberOfLines={1}>
                      {item.AlbumArtist || item.Artists?.join(", ")}
                    </Text>
                  </TouchableItemRouter>
                );
              }}
            />
            <SearchItemWrapper
              items={songs}
              header={t("search.songs")}
              renderItem={(item: BaseItemDto) => {
                const imageUrl = getItemImageUrl(api, item, "primary", {
                  width: SEARCH_ARTWORK_SIZE,
                });
                return (
                  <TouchableItemRouter
                    item={item}
                    key={item.Id}
                    className='flex flex-col w-28 mr-2'
                  >
                    <View
                      style={{
                        width: SEARCH_ARTWORK_SIZE,
                        height: SEARCH_ARTWORK_SIZE,
                        borderRadius: 8,
                        overflow: "hidden",
                        backgroundColor: "#1a1a1a",
                      }}
                    >
                      {imageUrl ? (
                        <Image
                          source={{ uri: imageUrl }}
                          style={{ width: "100%", height: "100%" }}
                          contentFit='cover'
                        />
                      ) : (
                        <View className='flex-1 items-center justify-center bg-neutral-800'>
                          <Text className='text-4xl'>🎵</Text>
                        </View>
                      )}
                    </View>
                    <Text numberOfLines={2} className='mt-2'>
                      {item.Name}
                    </Text>
                    <Text className='opacity-50 text-xs' numberOfLines={1}>
                      {item.Artists?.join(", ") || item.AlbumArtist}
                    </Text>
                  </TouchableItemRouter>
                );
              }}
            />
            <SearchItemWrapper
              items={playlists}
              header={t("search.playlists")}
              renderItem={(item: BaseItemDto) => {
                const imageUrl = getItemImageUrl(api, item, "primary", {
                  width: SEARCH_ARTWORK_SIZE,
                });
                return (
                  <TouchableItemRouter
                    item={item}
                    key={item.Id}
                    className='flex flex-col w-28 mr-2'
                  >
                    <View
                      style={{
                        width: SEARCH_ARTWORK_SIZE,
                        height: SEARCH_ARTWORK_SIZE,
                        borderRadius: 8,
                        overflow: "hidden",
                        backgroundColor: "#1a1a1a",
                      }}
                    >
                      {imageUrl ? (
                        <Image
                          source={{ uri: imageUrl }}
                          style={{ width: "100%", height: "100%" }}
                          contentFit='cover'
                        />
                      ) : (
                        <View className='flex-1 items-center justify-center bg-neutral-800'>
                          <Text className='text-4xl'>🎶</Text>
                        </View>
                      )}
                    </View>
                    <Text numberOfLines={2} className='mt-2'>
                      {item.Name}
                    </Text>
                    <Text className='opacity-50 text-xs'>
                      {typeof item.ChildCount === "number" &&
                        t("music.track_count", { count: item.ChildCount })}
                    </Text>
                  </TouchableItemRouter>
                );
              }}
            />
          </View>
        ) : (
          <SeerrIndexPage
            searchQuery={debouncedSearch}
            sortType={seerrOrderBy}
            order={seerrSortOrder}
          />
        )}

        {searchType === "Library" &&
          (!loading && noResults && debouncedSearch.length > 0 ? (
            <View>
              <Text className='text-center text-lg font-bold mt-4'>
                {t("search.no_results_found_for")}
              </Text>
              <Text className='text-xs text-neutral-400 text-center'>
                "{debouncedSearch}"
              </Text>
            </View>
          ) : debouncedSearch.length === 0 ? (
            <View className='mt-2 flex flex-col items-center space-y-2'>
              {exampleSearches.map((e) => (
                <TouchableOpacity
                  onPress={() => {
                    setSearch(e);
                    searchBarRef.current?.setText(e);
                  }}
                  key={e}
                  className='mb-2'
                >
                  <Text className='text-purple-400'>{e}</Text>
                </TouchableOpacity>
              ))}
            </View>
          ) : null)}
      </View>
    </ScrollView>
  );
}
