import type {
  BaseItemDto,
  BaseItemDtoQueryResult,
  ItemFilter,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import {
  keepPreviousData,
  type QueryClient,
  useInfiniteQuery,
  useIsFetching,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
} from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useAtom, useStore } from "jotai";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Platform, View } from "react-native";
import { posterGridColumns } from "@/components/cards/posterGridColumns";
import { useCardGrid } from "@/components/cards/useCardGrid";
import { CHIP_ROW_HEIGHT } from "@/components/common/ChipRow";
import { FloatingChips } from "@/components/common/FloatingChips";
import {
  HeaderButton,
  HeaderButtonGroup,
  headerKeepsTwo,
} from "@/components/common/HeaderButton";
import { HeaderIcon } from "@/components/common/HeaderIcon";
import { LoadError } from "@/components/common/LoadError";
import { ResultsFlashList } from "@/components/common/ResultsFlashList";
import { Text } from "@/components/common/Text";
import { FilterBar } from "@/components/filters/FilterBar";
import { FilterButton } from "@/components/filters/FilterButton";
import { OfficialRatingsFilterButton } from "@/components/filters/OfficialRatingsFilterButton";
import { ResetFiltersButton } from "@/components/filters/ResetFiltersButton";
import { SortButton } from "@/components/filters/SortButton";
import { Loader } from "@/components/Loader";
import { AlphabetRail } from "@/components/library/AlphabetRail";
import { GridRetry } from "@/components/library/GridRetry";
import { LibraryPlayButtons } from "@/components/library/LibraryPlayButtons";
import { LibraryTabs } from "@/components/library/LibraryTabs";
import {
  TVLibraryContent,
  TVLibraryNotFound,
} from "@/components/library/TVLibraryContent";
import { PlaylistOptionsSheet } from "@/components/music/PlaylistOptionsSheet";
import { OUTGOING_LIST_OPACITY, TAB_HEIGHT } from "@/constants/Values";
import useRouter from "@/hooks/useAppRouter";
import { useClearHeader } from "@/hooks/useClearHeader";
import { useLanguageFilters } from "@/hooks/useLanguageFilters";
import { useLetterJump } from "@/hooks/useLetterJump";
import {
  useFilterScreenId,
  useKeptFilters,
  useLibraryFilters,
  useScreenFilter,
} from "@/hooks/useLibraryFilters";
import { useLibraryPlayQueue } from "@/hooks/useLibraryPlayQueue";
import { useLibraryTabs } from "@/hooks/useLibraryTabs";
import { useOrientation } from "@/hooks/useOrientation";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import { useQueryFilterOptions } from "@/hooks/useQueryFilterOptions";
import { useRefreshLibraryOnFocus } from "@/hooks/useRefreshLibraryOnFocus";
import { useRemovePlaylistVideo } from "@/hooks/useRemovePlaylistVideo";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useSavedFiltersId } from "@/hooks/useSavedFiltersId";
import { useServerVersion } from "@/hooks/useServerVersion";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import {
  audioLanguageFilterAtom,
  audioLanguagePreferenceAtom,
  FilterByOption,
  FilterByPreferenceAtom,
  filterByAtom,
  filterOwnerAtom,
  genreFilterAtom,
  genrePreferenceAtom,
  getFilterByPreference,
  getMultiFilterPreference,
  getSortByPreference,
  getSortOrderPreference,
  matchAllAtom,
  matchAllPreferenceAtom,
  officialRatingFilterAtom,
  officialRatingPreferenceAtom,
  SortByOption,
  SortOrderOption,
  sortByAtom,
  sortByPreferenceAtom,
  sortOrderAtom,
  sortOrderPreferenceAtom,
  subtitleLanguageFilterAtom,
  subtitleLanguagePreferenceAtom,
  tagPreferenceAtom,
  tagsFilterAtom,
  useFilterOptions,
  yearFilterAtom,
  yearPreferenceAtom,
} from "@/utils/atoms/filters";
import { alphabetJumpParams } from "@/utils/jellyfin/alphabetJump";
import { describeValueShape, isJellyfinId } from "@/utils/jellyfin/itemId";
import {
  getLanguageFilterLabel,
  withSelectedLanguages,
} from "@/utils/jellyfin/languageFilters";
import { nextStartIndex } from "@/utils/jellyfin/search";
import { supportsNameBounds } from "@/utils/jellyfin/serverVersion";
import { fetchLibraryItems } from "@/utils/library/fetchLibraryItems";
import {
  buildLibraryItemsQuery,
  isQueueableLibrary,
  type LibraryItemsFilter,
  libraryLanguageOptions,
  type MatchList,
  withMatchAll,
} from "@/utils/library/libraryItemsQuery";
import { sortOptionsFor } from "@/utils/library/librarySortOptions";
import {
  getLibraryTabFilters,
  getLibraryTabQuery,
  isLibraryTabCountQueryKey,
  libraryTabUsesFilterBar,
} from "@/utils/library/libraryTabs";
import {
  defaultSortFor,
  resolveSort,
  type Sort,
} from "@/utils/library/sortOption";
import { writeToLog } from "@/utils/log";
import { retryFailed } from "@/utils/query/retryFailed";
import { withSelected } from "@/utils/selectedFirst";

/** Items per request of the grid; more load as the list is scrolled. */
const PAGE_SIZE = 36;

/**
 * The room between the phone list's header and its first row. The filter bar
 * brings it as its own padding; a tab without one has to leave it itself.
 */
const LIST_HEADER_GAP = 16;

/**
 * The sort of a page with none saved, until it knows whether it lists a
 * playlist. Told from a Name that was picked by being this very array.
 */
const UNSETTLED_SORT = [SortByOption.SortName];

const LibraryPage = () => {
  const searchParams = useLocalSearchParams() as {
    libraryId: string;
    sortBy?: string;
    sortOrder?: string;
    filterBy?: string;
    fromSeeAll?: string;
  };
  const { libraryId, fromSeeAll } = searchParams;

  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const serverOptions = useQueryFilterOptions(libraryId);
  const { width: windowWidth } = usePageDimensions();

  const screenId = useFilterScreenId(libraryId);
  const [selectedGenres, setSelectedGenres] = useScreenFilter(
    genreFilterAtom,
    screenId,
  );
  const [selectedOfficialRatings, setSelectedOfficialRatings] = useScreenFilter(
    officialRatingFilterAtom,
    screenId,
  );
  const [selectedYears, setSelectedYears] = useScreenFilter(
    yearFilterAtom,
    screenId,
  );
  const [selectedTags, setSelectedTags] = useScreenFilter(
    tagsFilterAtom,
    screenId,
  );
  const [matchAll, setMatchAll] = useScreenFilter(matchAllAtom, screenId);
  const [selectedAudioLanguages, setSelectedAudioLanguages] = useScreenFilter(
    audioLanguageFilterAtom,
    screenId,
  );
  const [selectedSubtitleLanguages, setSelectedSubtitleLanguages] =
    useScreenFilter(subtitleLanguageFilterAtom, screenId);
  const filterOptions = useMemo(() => {
    // None while they load: a phone list keeps the entries it opened with.
    const offer = (options: string[], selected: string[]) =>
      serverOptions.isLoaded ? withSelected(options, selected) : options;
    return {
      genres: offer(serverOptions.genres, selectedGenres),
      years: offer(serverOptions.years, selectedYears),
      tags: offer(serverOptions.tags, selectedTags),
    };
  }, [serverOptions, selectedGenres, selectedYears, selectedTags]);
  const [sortBy, _setSortBy] = useScreenFilter(sortByAtom, screenId);
  const [filterBy, _setFilterBy] = useScreenFilter(filterByAtom, screenId);
  const [sortOrder, _setSortOrder] = useScreenFilter(sortOrderAtom, screenId);
  const [filterOwner, setFilterOwner] = useAtom(filterOwnerAtom);
  // What the item query runs on. The atoms above are shared with every other
  // library screen and only hold this library's selection once the focus
  // effect below has written it, so the query waits for that instead of
  // fetching with whatever they held before. Covered by
  // hooks/useLibraryFilters.test.tsx.
  const heldFilters = useLibraryFilters(screenId);
  const { data: library, isLoading: isLibraryLoading } = useQuery({
    queryKey: ["library", libraryId],
    queryFn: async () => {
      if (!api) return null;
      const response = await getLibraryApi(api).getItem({
        itemId: libraryId,
        userId: user?.Id,
      });
      return response.data;
    },
    enabled: !!api && !!user?.Id && !!libraryId,
    staleTime: 60 * 1000,
  });

  const isPlaylistPage = library?.Type === "Playlist";
  const tabSavedId = useSavedFiltersId(libraryId);
  // A TV opens a playlist on this route too, which does not tell it from a
  // library. Nothing can be picked before the item has loaded.
  const savedId = isPlaylistPage ? libraryId : tabSavedId;
  // What was saved for each tab and library. The focus effect reads it from the
  // store. useAtom all the same, for the setter: such an atom takes what is
  // stored once it is mounted, and an update before that would drop everything
  // else that was saved.
  const store = useStore();
  const [, setSortByPreference] = useAtom(sortByPreferenceAtom);
  const [, setFilterByPreference] = useAtom(FilterByPreferenceAtom);
  const [, setOrderByPreference] = useAtom(sortOrderPreferenceAtom);
  const [, setGenrePreference] = useAtom(genrePreferenceAtom);
  const [, setOfficialRatingPreference] = useAtom(officialRatingPreferenceAtom);
  const [, setYearPreference] = useAtom(yearPreferenceAtom);
  const [, setTagPreference] = useAtom(tagPreferenceAtom);
  const [, setMatchAllPreference] = useAtom(matchAllPreferenceAtom);
  const [, setAudioLanguagePreference] = useAtom(audioLanguagePreferenceAtom);
  const [, setSubtitleLanguagePreference] = useAtom(
    subtitleLanguagePreferenceAtom,
  );

  const { orientation } = useOrientation();

  // Fallback refresh for newly added content when returning to the library
  // (primary path is the LibraryChanged WebSocket event).
  useRefreshLibraryOnFocus();

  const { t } = useTranslation();
  const router = useRouter();

  // The "See All" params describe how to open the screen. They are applied on
  // the run that first sees them; a later run keeps what the screen shows,
  // which follows a pick or a reset made since.
  const appliedUrlParamsRef = useRef<string | null>(null);
  const { keptFiltersRef, keepPick } = useKeptFilters(heldFilters);
  // What a library with no saved sort opens on. A playlist keeps the order its
  // owner arranged, see buildLibraryItemsQuery; it is only known once the
  // library has loaded, so the focus effect reads it from a ref.
  const defaultSortRef = useRef(UNSETTLED_SORT);

  // Restoring on focus rather than on mount: every filter atom is global and
  // shared by all library screens, so a sibling library that mounts on top
  // overwrites them. The stack keeps this screen mounted, so a mount effect
  // never runs again and the wrong library's filters stay applied.
  useFocusEffect(
    useCallback(() => {
      // First, since the setters below only write what is this library's, and
      // in the same batch: no render sees its name on another one's filters.
      setFilterOwner(screenId);

      const urlParamsKey = `${searchParams.sortBy ?? ""}|${
        searchParams.sortOrder ?? ""
      }|${searchParams.filterBy ?? ""}`;
      const urlParamsAreNew = appliedUrlParamsRef.current !== urlParamsKey;
      appliedUrlParamsRef.current = urlParamsKey;

      const fromUrl = <T extends string>(
        param: string | undefined,
        options: Record<string, T>,
      ) =>
        urlParamsAreNew
          ? Object.values(options).filter((option) => option === param)
          : [];
      const urlSortBy = fromUrl(searchParams.sortBy, SortByOption);
      const urlSortOrder = fromUrl(searchParams.sortOrder, SortOrderOption);
      const urlFilterBy = fromUrl(searchParams.filterBy, FilterByOption);

      // For each field: a new URL param, else what this screen showed last,
      // cleared fields included, else what was saved for the library in this
      // tab. Only the sort and filterBy have params.
      const kept = keptFiltersRef.current;
      const keptSort = kept?.sortBy === UNSETTLED_SORT ? null : kept;
      const savedSortOrder = getSortOrderPreference(
        savedId,
        store.get(sortOrderPreferenceAtom),
      );
      _setSortOrder(
        urlSortOrder.length > 0
          ? urlSortOrder
          : (keptSort?.sortOrder ?? [
              savedSortOrder || SortOrderOption.Ascending,
            ]),
      );
      const savedSortBy = getSortByPreference(
        savedId,
        store.get(sortByPreferenceAtom),
      );
      _setSortBy(
        urlSortBy.length > 0
          ? urlSortBy
          : (keptSort?.sortBy ??
              (savedSortBy ? [savedSortBy] : defaultSortRef.current)),
      );
      const savedFilterBy = getFilterByPreference(
        savedId,
        store.get(FilterByPreferenceAtom),
      );
      _setFilterBy(
        urlFilterBy.length > 0
          ? urlFilterBy
          : (kept?.filterBy ?? (savedFilterBy ? [savedFilterBy] : [])),
      );

      const saved = (preferenceAtom: typeof genrePreferenceAtom) =>
        getMultiFilterPreference(savedId, store.get(preferenceAtom));
      setSelectedGenres(kept?.genres ?? saved(genrePreferenceAtom));
      setSelectedOfficialRatings(
        kept?.officialRatings ?? saved(officialRatingPreferenceAtom),
      );
      setSelectedYears(kept?.years ?? saved(yearPreferenceAtom));
      setSelectedTags(kept?.tags ?? saved(tagPreferenceAtom));
      setMatchAll(
        kept?.matchAllChosen ??
          getMultiFilterPreference(savedId, store.get(matchAllPreferenceAtom)),
      );
      setSelectedAudioLanguages(
        kept?.audioLanguages ?? saved(audioLanguagePreferenceAtom),
      );
      setSelectedSubtitleLanguages(
        kept?.subtitleLanguages ?? saved(subtitleLanguagePreferenceAtom),
      );
    }, [
      savedId,
      screenId,
      store,
      keptFiltersRef,
      _setSortOrder,
      _setSortBy,
      _setFilterBy,
      setSelectedGenres,
      setSelectedOfficialRatings,
      setSelectedYears,
      setSelectedTags,
      setMatchAll,
      setSelectedAudioLanguages,
      setSelectedSubtitleLanguages,
      setFilterOwner,
      searchParams.sortBy,
      searchParams.sortOrder,
      searchParams.filterBy,
    ]),
  );

  // A functional update, here and in saveSortOrder: the list of sorts keeps the
  // setter of the render that opened it, and can be pressed again before it
  // closes. Saved last, here and in the setters below: a full disk makes the
  // save throw.
  const saveSortBy = useCallback(
    (sortBy: SortByOption[]) => {
      _setSortBy(sortBy);
      keepPick({ sortBy });
      setSortByPreference((saved) => ({ ...saved, [savedId]: sortBy[0] }));
    },
    [savedId, setSortByPreference, _setSortBy, keepPick],
  );

  const setFilter = useCallback(
    (filterBy: FilterByOption[]) => {
      _setFilterBy(filterBy);
      keepPick({ filterBy });
      setFilterByPreference((saved) => ({
        ...saved,
        [savedId]: filterBy[0] ?? null,
      }));
    },
    [savedId, setFilterByPreference, _setFilterBy, keepPick],
  );

  // Genres / years / tags, and how the picks of a list combine: update the
  // active atom then save the choice (mirrors saveSortBy, and avoids a
  // save-effect that would write the outgoing library's selection onto the
  // incoming one). A functional update too: a multiple choice applies as its
  // list closes, with the setter of the render that opened it, so nothing here
  // or in the setters below may be read from that render.
  const setListMatchAll = useCallback(
    (list: MatchList, all: boolean) => {
      setMatchAll((current) => withMatchAll(current, list, all));
      keepPick({
        matchAllChosen: withMatchAll(
          keptFiltersRef.current?.matchAllChosen ?? [],
          list,
          all,
        ),
      });
      setMatchAllPreference((saved) => ({
        ...saved,
        [savedId]: withMatchAll(
          getMultiFilterPreference(savedId, saved),
          list,
          all,
        ),
      }));
    },
    [savedId, setMatchAllPreference, setMatchAll, keepPick, keptFiltersRef],
  );

  // The phone's list hands back how its picks combine together with them, so
  // that closing it asks the server once.
  const setGenres = useCallback(
    (genres: string[], all?: boolean) => {
      setSelectedGenres(genres);
      keepPick({ genres });
      if (all !== undefined) setListMatchAll("genres", all);
      setGenrePreference((saved) => ({ ...saved, [savedId]: genres }));
    },
    [savedId, setGenrePreference, setSelectedGenres, setListMatchAll, keepPick],
  );

  const setYears = useCallback(
    (years: string[]) => {
      setSelectedYears(years);
      keepPick({ years });
      setYearPreference((saved) => ({ ...saved, [savedId]: years }));
    },
    [savedId, setYearPreference, setSelectedYears, keepPick],
  );

  const setTags = useCallback(
    (tags: string[], all?: boolean) => {
      setSelectedTags(tags);
      keepPick({ tags });
      if (all !== undefined) setListMatchAll("tags", all);
      setTagPreference((saved) => ({ ...saved, [savedId]: tags }));
    },
    [savedId, setTagPreference, setSelectedTags, setListMatchAll, keepPick],
  );

  const setAudioLanguages = useCallback(
    (languages: string[]) => {
      setSelectedAudioLanguages(languages);
      keepPick({ audioLanguages: languages });
      setAudioLanguagePreference((saved) => ({
        ...saved,
        [savedId]: languages,
      }));
    },
    [savedId, setAudioLanguagePreference, setSelectedAudioLanguages, keepPick],
  );

  const setSubtitleLanguages = useCallback(
    (languages: string[]) => {
      setSelectedSubtitleLanguages(languages);
      keepPick({ subtitleLanguages: languages });
      setSubtitleLanguagePreference((saved) => ({
        ...saved,
        [savedId]: languages,
      }));
    },
    [
      savedId,
      setSubtitleLanguagePreference,
      setSelectedSubtitleLanguages,
      keepPick,
    ],
  );

  const setOfficialRatings = useCallback(
    (ratings: string[]) => {
      setSelectedOfficialRatings(ratings);
      keepPick({ officialRatings: ratings });
      setOfficialRatingPreference((saved) => ({
        ...saved,
        [savedId]: ratings,
      }));
    },
    [
      savedId,
      setOfficialRatingPreference,
      setSelectedOfficialRatings,
      keepPick,
    ],
  );

  const nrOfCols = posterGridColumns(windowWidth);
  const queryClient = useQueryClient();

  // A playlist opens in its own order unless the user chose a sort for it. The
  // focus effect may have run before the library loaded and applied the name
  // sort, so the choice is made again here, once, and only where nothing else
  // gave the page a sort. The sort atoms are shared, so they are only touched
  // while this screen owns them.
  const defaultSortBy = defaultSortFor(isPlaylistPage);
  const settlesSort =
    !!library && filterOwner === screenId && sortBy === UNSETTLED_SORT;
  const selectsPlaylistDefault = settlesSort && isPlaylistPage;
  useEffect(() => {
    if (library) defaultSortRef.current = [defaultSortBy];
    if (settlesSort) _setSortBy([defaultSortBy]);
  }, [library, defaultSortBy, settlesSort, _setSortBy]);

  // Collections and playlists that hold items of this library (Jellyfin 12).
  // The policy is covered by utils/library/libraryTabs.test.ts, the counts by
  // hooks/useLibraryTabs.test.tsx.
  const tabState = useLibraryTabs(library);
  const { tabs, activeTab, setActiveTab } = tabState;
  const hasTabs = tabs.length > 1;
  const hasFilterBar = libraryTabUsesFilterBar(activeTab);

  // Offered on Jellyfin 12+ and on movie, show or mixed libraries only. That
  // gates the buttons and the Filters2 call, not what is sent below: a
  // selection can only have been made through those buttons, an older server
  // ignores the parameters, and waiting for the version would send a first,
  // unfiltered request on a cold cache.
  const languageFilters = useLanguageFilters(library);
  // Shared with the language filters above: one request for both.
  const serverVersion = useServerVersion();

  // Only a TV library has episodes still to air. `/Shows/Upcoming` answers for
  // any parent, with nothing.
  const showUpcoming = library?.CollectionType === "tvshows";
  const openUpcoming = useCallback(() => {
    router.push({
      pathname: "/upcoming",
      params: { parentId: libraryId },
    } as any);
  }, [router, libraryId]);

  // A saved sort this type of library does not offer acts as Name, A to Z. The
  // saved preference is left alone.
  const sortOptions = sortOptionsFor(library?.CollectionType);
  // Read from the selection this page holds: following the atoms, a page left
  // under an opened collection dropped its Letters button for the new sort, and
  // the next button took the TV focus into the page on its way out.
  const shownSort = useMemo(
    () => heldFilters ?? { sortBy, sortOrder },
    [heldFilters, sortBy, sortOrder],
  );
  const activeSort = useMemo(
    () => resolveSort(shownSort, sortOptions),
    [shownSort, sortOptions],
  );
  // A playlist about to take its own order has no selection yet: read now, its
  // list would be asked for by name first, then again.
  const ownFilters = useMemo(
    () =>
      selectsPlaylistDefault
        ? null
        : heldFilters && resolveSort(heldFilters, sortOptions),
    [selectsPlaylistDefault, heldFilters, sortOptions],
  );

  const saveSortOrder = useCallback(
    (sortOrder: SortOrderOption[]) => {
      _setSortOrder(sortOrder);
      keepPick({ sortOrder });
      setOrderByPreference((saved) => ({
        ...saved,
        [savedId]: sortOrder[0],
      }));
    },
    [savedId, setOrderByPreference, _setSortOrder, keepPick],
  );

  // While Name stands in for the saved sort, a pick of either half saves the
  // other half as shown. Kept as saved, it would come back with the pick.
  const isFallbackSort = activeSort.sortBy !== shownSort.sortBy;
  const setSortBy = useCallback(
    (sortBy: SortByOption[]) => {
      if (isFallbackSort) saveSortOrder(activeSort.sortOrder);
      saveSortBy(sortBy);
    },
    [isFallbackSort, activeSort, saveSortBy, saveSortOrder],
  );
  const setSortOrder = useCallback(
    (sortOrder: SortOrderOption[]) => {
      if (isFallbackSort) saveSortBy(activeSort.sortBy);
      saveSortOrder(sortOrder);
    },
    [isFallbackSort, activeSort, saveSortBy, saveSortOrder],
  );

  const setSort = useCallback(
    (sort: Sort) => {
      saveSortBy([sort.sortBy]);
      saveSortOrder([sort.sortOrder]);
    },
    [saveSortBy, saveSortOrder],
  );

  const navigation = useNavigation();
  useEffect(() => {
    navigation.setOptions({
      title: library?.Name || "",
    });
  }, [library]);

  // The filter atoms are global, and the collection or playlist opened from a
  // tab rewrites them while this screen stays mounted underneath. So the query
  // runs on the selection this library holds for itself, and a tab that
  // ignores the filter bar leaves even that out: it would refetch what it
  // already has and lose its scroll position.
  const filterKey =
    hasFilterBar && ownFilters
      ? [
          ownFilters.genres,
          ownFilters.officialRatings,
          ownFilters.years,
          ownFilters.tags,
          ownFilters.matchAll,
          ownFilters.audioLanguages,
          ownFilters.subtitleLanguages,
          ownFilters.sortBy,
          ownFilters.sortOrder,
          ownFilters.filterBy,
        ]
      : [];

  // Identifies the result set on screen. A change of tab, filters or sort,
  // reset included, has to show its results from the top instead of staying
  // deep in the previous set: ResultsFlashList scrolls there when it changes.
  const filterSignature = [
    activeTab,
    ...filterKey.map((values) => values.join(",")),
  ].join("|");

  // The alphabet picker. A letter is a place in the list the tab and the
  // filters describe, so another tab, or a list under other filters, opens at
  // its top. It belongs to the items tab, next to the sort it
  // depends on. The logic is covered by utils/jellyfin/alphabetJump.test.ts.
  const canJumpToLetter =
    hasFilterBar &&
    activeSort.sortBy[0] === SortByOption.SortName &&
    supportsNameBounds(serverVersion);
  const {
    letter: jumpLetter,
    serial: jumpSerial,
    jumpTo,
  } = useLetterJump(filterSignature);
  const jumpParams = useMemo(
    () =>
      alphabetJumpParams(
        jumpLetter,
        ownFilters?.sortOrder[0] === SortOrderOption.Descending,
      ),
    [jumpLetter, ownFilters?.sortOrder],
  );

  // What the filter bar selects. The grid and the Play All / Shuffle queue
  // are both built from it, so they cannot drift apart. Null until the
  // library has a selection of its own: nothing is asked for before that.
  const libraryFilter = useMemo(
    (): LibraryItemsFilter | null =>
      ownFilters && {
        userId: user?.Id,
        libraryId,
        collectionType: library?.CollectionType,
        isPlaylist: library?.Type === "Playlist",
        sortBy: ownFilters.sortBy[0],
        sortOrder: ownFilters.sortOrder[0],
        filterBy: ownFilters.filterBy as ItemFilter[],
        genres: ownFilters.genres,
        officialRatings: ownFilters.officialRatings,
        years: ownFilters.years,
        tags: ownFilters.tags,
        matchAll: ownFilters.matchAll,
        audioLanguages: ownFilters.audioLanguages,
        subtitleLanguages: ownFilters.subtitleLanguages,
        serverVersion,
      },
    [
      user?.Id,
      libraryId,
      library?.CollectionType,
      library?.Type,
      ownFilters,
      serverVersion,
    ],
  );

  const fetchItems = useCallback(
    async ({
      client,
      pageParam,
      signal,
    }: {
      client: QueryClient;
      pageParam: number;
      signal: AbortSignal;
    }): Promise<BaseItemDtoQueryResult | null> => {
      if (!api || !library || !libraryFilter) return null;

      // The filter bar's part comes from the filter Play All queues from, so
      // the two cannot drift apart. A collections or playlists tab swaps it,
      // and the item type, for its own.
      const itemsQuery = buildLibraryItemsQuery(libraryFilter);
      return fetchLibraryItems({
        api,
        client,
        signal,
        request: {
          userId: itemsQuery.userId,
          parentId: itemsQuery.parentId,
          recursive: itemsQuery.recursive,
          collapseBoxSetItems: itemsQuery.collapseBoxSetItems,
          ...getLibraryTabFilters(activeTab, itemsQuery),
          ...getLibraryTabQuery(activeTab, library, Platform.isTV),
          ...jumpParams,
          limit: PAGE_SIZE,
          startIndex: pageParam,
          enableImageTypes: ["Primary", "Backdrop", "Banner", "Thumb"],
          imageTypeLimit: 1,
          fields: ["PrimaryImageAspectRatio", "SortName"],
        },
        // The language filters are part of the filter bar: off the items tab
        // they apply as little as its genres do.
        options: hasFilterBar
          ? libraryLanguageOptions(libraryFilter)
          : undefined,
      });
    },
    [api, library, libraryFilter, activeTab, hasFilterBar, jumpParams],
  );

  const itemsQueryKey = [
    "library-items",
    libraryId,
    activeTab,
    ...filterKey,
    jumpParams,
    // Which sort key goes to the server can depend on its version.
    serverVersion,
  ];
  const pagination = useInfiniteQuery({
    queryKey: itemsQueryKey,
    queryFn: fetchItems,
    // A jump moves within the list already on screen, so that list stays up
    // until the new page lands. Falling back to the loader would unmount the
    // page, and on TV take the focus off the letter that was just pressed.
    placeholderData: jumpLetter ? keepPreviousData : undefined,
    getNextPageParam: (_lastPage, pages) => nextStartIndex(pages),
    initialPageParam: 0,
    enabled: !!api && !!user?.Id && !!library && !!libraryFilter,
  });
  const {
    data,
    fetchNextPage,
    hasNextPage,
    isFetchNextPageError,
    isLoading,
    isPlaceholderData,
  } = pagination;
  // Set when nothing was ever loaded and nothing is loading. The tab counts sit
  // under the key of the list, and wait for the server's version.
  const retryLoad =
    !data && !isLoading
      ? () =>
          retryFailed(queryClient, [
            ["library", libraryId],
            ["library-items", libraryId],
            ["filters"],
            ["jellyfin", "serverInfo"],
          ])
      : undefined;

  // A list of this library on its way for the first time. With a letter
  // chosen and a list still on screen that is a jump landing, and the list
  // being left is dimmed until then. A tab loading for the first time is not:
  // it has no list to dim, only its loader. The tab counts share the key
  // prefix and are no list at all.
  const isFirstFetch =
    useIsFetching({
      queryKey: ["library-items", libraryId],
      predicate: (query) =>
        query.state.data === undefined &&
        !isLibraryTabCountQueryKey(query.queryKey),
    }) > 0;
  const isJumpLanding = jumpLetter !== null && isFirstFetch;

  const flatData = useMemo(() => {
    return (
      (data?.pages.flatMap((p) => p?.Items).filter(Boolean) as BaseItemDto[]) ||
      []
    );
  }, [data]);

  // A playlist normally opens the music playlist screen, which plays its
  // entries through the music player. The ones listed under a library hold that
  // library's videos, so they open as a grid, the way TV opens every playlist.
  const openPlaylistAsGrid = useCallback(
    (item: BaseItemDto) => {
      router.push({
        pathname: "/playlist/[libraryId]",
        params: { libraryId: item.Id! },
      });
    },
    [router],
  );

  // A playlist page can edit its playlist, as the music screen does.
  const removePlaylistVideo = useRemovePlaylistVideo(libraryId);

  const grid = useCardGrid({
    items: Platform.isTV ? [] : flatData,
    columns: nrOfCols,
    enableActionSheet: true,
    onRemoveFromPlaylist:
      isPlaylistPage && !Platform.isTV ? removePlaylistVideo : undefined,
    onPressItem: activeTab === "playlists" ? openPlaylistAsGrid : undefined,
  });

  const generalFilters = useFilterOptions();
  // The two language filters, described once for the mobile chips and the TV
  // buttons. Empty when the filters are not offered.
  const languageFilterEntries = useMemo(
    () =>
      languageFilters.enabled
        ? [
            {
              key: "audioLanguageFilter",
              title: t("library.filters.audio_languages"),
              options: withSelectedLanguages(
                languageFilters.audio,
                selectedAudioLanguages,
              ),
              selected: selectedAudioLanguages,
              set: setAudioLanguages,
            },
            {
              key: "subtitleLanguageFilter",
              title: t("library.filters.subtitle_languages"),
              options: withSelectedLanguages(
                languageFilters.subtitle,
                selectedSubtitleLanguages,
              ),
              selected: selectedSubtitleLanguages,
              set: setSubtitleLanguages,
            },
          ]
        : [],
    [
      languageFilters.enabled,
      languageFilters.audio,
      languageFilters.subtitle,
      selectedAudioLanguages,
      setAudioLanguages,
      selectedSubtitleLanguages,
      setSubtitleLanguages,
      t,
    ],
  );
  // An element, never a component, which would remount the row on every
  // render. Kept, so that the chips are not drawn again each time the page is.
  const filterBar = useMemo(
    () => (
      <FilterBar
        belowTabs={hasTabs}
        reset={
          <ResetFiltersButton
            savedId={savedId}
            sortOptions={sortOptions}
            defaultSortBy={defaultSortBy}
          />
        }
        sort={
          <SortButton
            sort={{
              sortBy: activeSort.sortBy[0],
              sortOrder: activeSort.sortOrder[0],
            }}
            options={sortOptions}
            defaultSortBy={defaultSortBy}
            isPlaylist={isPlaylistPage}
            onChange={setSort}
          />
        }
        chips={[
          {
            key: "genre",
            active: selectedGenres.length > 0,
            component: (
              <FilterButton
                id={libraryId}
                options={filterOptions.genres}
                set={setGenres}
                values={selectedGenres}
                title={t("library.filters.genres")}
                renderItemLabel={(item) => item.toString()}
                multiple
                matchAll={matchAll.includes("genres")}
              />
            ),
          },
          {
            key: "year",
            active: selectedYears.length > 0,
            component: (
              <FilterButton
                id={libraryId}
                options={filterOptions.years}
                set={setYears}
                values={selectedYears}
                title={t("library.filters.years")}
                renderItemLabel={(item) => item.toString()}
                multiple
              />
            ),
          },
          {
            key: "tags",
            active: selectedTags.length > 0,
            component: (
              <FilterButton
                id={libraryId}
                options={filterOptions.tags}
                set={setTags}
                values={selectedTags}
                title={t("library.filters.tags")}
                renderItemLabel={(item) => item.toString()}
                multiple
                matchAll={matchAll.includes("tags")}
              />
            ),
          },
          {
            key: "officialRatings",
            active: selectedOfficialRatings.length > 0,
            component: (
              <OfficialRatingsFilterButton
                libraryId={libraryId}
                collectionType={library?.CollectionType}
                enabled={!!library}
                set={setOfficialRatings}
                values={selectedOfficialRatings}
                title={t("library.filters.official_ratings")}
              />
            ),
          },
          ...languageFilterEntries.map((filter) => ({
            key: filter.key,
            active: filter.selected.length > 0,
            component: (
              <FilterButton
                id={libraryId}
                options={filter.options.map((option) => option.value)}
                set={filter.set}
                values={filter.selected}
                title={filter.title}
                renderItemLabel={(item) =>
                  getLanguageFilterLabel(filter.options, item)
                }
                multiple
              />
            ),
          })),
          {
            key: "filterOptions",
            active: filterBy.length > 0,
            component: (
              <FilterButton
                id={libraryId}
                queryKey='filters'
                queryFn={async () => generalFilters.map((s) => s.key)}
                set={setFilter}
                values={filterBy}
                title={t("library.filters.filter_by")}
                renderItemLabel={(item) =>
                  generalFilters.find((i) => i.key === item)?.value || ""
                }
              />
            ),
          },
        ]}
      />
    ),
    [
      libraryId,
      savedId,
      filterOptions,
      selectedGenres,
      setGenres,
      selectedYears,
      setYears,
      selectedTags,
      setTags,
      matchAll,
      library,
      selectedOfficialRatings,
      setOfficialRatings,
      languageFilterEntries,
      activeSort,
      defaultSortBy,
      setSort,
      filterBy,
      setFilter,
      generalFilters,
      sortOptions,
      isPlaylistPage,
      hasTabs,
      t,
    ],
  );

  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const header = useClearHeader();
  // The tabs and the filter bar, which the letter rail has to start below.
  const [listHeaderHeight, setListHeaderHeight] = useState(0);

  // Play All and Shuffle. Covered by hooks/useLibraryPlayQueue.test.tsx.
  const { playAll, shuffle, isStarting } = useLibraryPlayQueue(libraryFilter);
  // The queue is the items tab's list: a collections or playlists tab lists
  // containers, which no player opens one after another.
  const canQueue =
    hasFilterBar && !!library && isQueueableLibrary(library.CollectionType);
  const isEmpty = flatData.length === 0;
  const [playlistOptionsOpen, setPlaylistOptionsOpen] = useState(false);
  // The header has one right-hand slot, so everything that goes there is set
  // in one place. A show library gets Upcoming and is never queueable, so the
  // two do not compete. TV has no header: its buttons sit by the filter bar.
  useEffect(() => {
    if (Platform.isTV) return;
    // A playlist keeps its play buttons and gains a menu for the playlist
    // itself, which the music screen offers the same way.
    const playlistMenu = (
      <HeaderButton
        onPress={() => setPlaylistOptionsOpen(true)}
        accessibilityRole='button'
        accessibilityLabel={t("music.playlists.playlist_options")}
      >
        <HeaderIcon name='more' />
      </HeaderButton>
    );
    navigation.setOptions({
      headerRight: isPlaylistPage
        ? () =>
            canQueue ? (
              <LibraryPlayButtons
                onPlayAll={playAll}
                onShuffle={headerKeepsTwo() ? undefined : shuffle}
                disabled={isEmpty || isStarting}
              >
                {playlistMenu}
              </LibraryPlayButtons>
            ) : (
              <HeaderButtonGroup>{playlistMenu}</HeaderButtonGroup>
            )
        : showUpcoming
          ? () => (
              <HeaderButton variant='text' onPress={openUpcoming}>
                <Text>{t("upcoming.title")}</Text>
              </HeaderButton>
            )
          : canQueue
            ? () => (
                <LibraryPlayButtons
                  onPlayAll={playAll}
                  onShuffle={shuffle}
                  disabled={isEmpty || isStarting}
                />
              )
            : undefined,
    });
  }, [
    navigation,
    isPlaylistPage,
    showUpcoming,
    openUpcoming,
    t,
    canQueue,
    playAll,
    shuffle,
    isEmpty,
    isStarting,
  ]);

  const isReady = !isLibraryLoading && !!ownFilters;

  const posterOpacity = isJumpLanding ? OUTGOING_LIST_OPACITY : 1;
  if (Platform.isTV) {
    return (
      <TVLibraryContent
        filterOptions={filterOptions}
        libraryId={libraryId}
        savedId={savedId}
        library={library}
        fromSeeAll={fromSeeAll}
        ready={isReady}
        tabState={tabState}
        flatData={flatData}
        pagination={pagination}
        retryLoad={retryLoad}
        resultKey={JSON.stringify([...itemsQueryKey, jumpSerial])}
        retryKey={`${libraryId}|${filterSignature}|${jumpSerial}`}
        filters={{
          genres: [selectedGenres, setGenres],
          years: [selectedYears, setYears],
          tags: [selectedTags, setTags],
          matchAll: [matchAll, setListMatchAll],
          officialRatings: [selectedOfficialRatings, setOfficialRatings],
          languages: languageFilterEntries,
          sortBy: [activeSort.sortBy, setSortBy],
          sortOrder: [activeSort.sortOrder, setSortOrder],
          filterBy: [filterBy, setFilter],
          options: generalFilters,
        }}
        queue={canQueue ? { playAll, shuffle } : undefined}
        openUpcoming={showUpcoming ? openUpcoming : undefined}
        jumpLetter={jumpLetter}
        jumpTo={canJumpToLetter ? jumpTo : undefined}
        posterOpacity={posterOpacity}
      />
    );
  }

  // The list is there from the start, holding the loader: react-native-screens
  // sets the soft blur under the header on the list it finds as the page opens,
  // and one that came later would end in a hard line under the title. Its bars
  // wait for the library and its filters, and stay mounted from then on, above
  // the loader of each new list.
  return (
    <>
      <FloatingChips
        row={(blurTarget) =>
          isReady && hasTabs ? (
            <LibraryTabs
              tabs={tabs}
              activeTab={activeTab}
              onSelect={setActiveTab}
              blurTarget={blurTarget}
            />
          ) : null
        }
      >
        <ResultsFlashList
          // A jump keeps the titles being left up until the new ones land.
          resultKey={
            isPlaceholderData || !isReady
              ? null
              : `${filterSignature}|${jumpSerial}`
          }
          style={{ opacity: posterOpacity }}
          ListEmptyComponent={
            <View className='flex flex-col items-center justify-center h-full'>
              {/* Without its own filters the query has not started, which is not
                  an empty library. */}
              {isLoading || !isReady ? (
                <Loader />
              ) : retryLoad ? (
                <LoadError onRetry={retryLoad} />
              ) : (
                <Text className='font-bold text-xl text-neutral-500'>
                  {t("library.no_results")}
                </Text>
              )}
            </View>
          }
          contentInsetAdjustmentBehavior='automatic'
          onScroll={header.onScroll}
          scrollIndicatorInsets={{ top: hasTabs ? CHIP_ROW_HEIGHT : 0 }}
          data={grid.data}
          renderItem={grid.renderItem}
          extraData={[orientation, nrOfCols]}
          keyExtractor={grid.keyExtractor}
          numColumns={nrOfCols}
          onEndReached={() => {
            if (hasNextPage) {
              fetchNextPage();
            }
          }}
          onEndReachedThreshold={1}
          ListFooterComponent={
            isFetchNextPageError ? (
              <GridRetry
                // Read here only: the page is drawn again for whatever it reads.
                isRetrying={pagination.isFetchingNextPage}
                onRetry={() => void fetchNextPage({ cancelRefetch: false })}
              />
            ) : undefined
          }
          ListHeaderComponent={
            isReady ? (
              <View
                onLayout={(event) =>
                  setListHeaderHeight(event.nativeEvent.layout.height)
                }
              >
                {/* Where the tabs float while the list is at its top. */}
                {hasTabs && <View style={{ height: CHIP_ROW_HEIGHT }} />}
                {hasFilterBar ? (
                  filterBar
                ) : (
                  <View style={{ height: LIST_HEADER_GAP }} />
                )}
              </View>
            ) : null
          }
          contentContainerStyle={{
            paddingTop: header.inset,
            paddingBottom: 24,
            paddingLeft: insets.left,
            paddingRight: insets.right,
          }}
          ItemSeparatorComponent={() => (
            <View style={{ height: grid.rowGap }} />
          )}
        />
      </FloatingChips>
      {isReady && canJumpToLetter && (
        <AlphabetRail
          active={jumpLetter}
          onSelect={jumpTo}
          // Both draw their header over the list, only iOS its tab bar too. On
          // Android the screen ends where that begins, and clearing it again
          // there left the rail centred too high.
          style={{
            top: Platform.OS === "ios" ? headerHeight : header.inset,
            bottom: Platform.OS === "ios" ? TAB_HEIGHT + insets.bottom : 0,
            right: insets.right,
          }}
          clearTop={listHeaderHeight}
        />
      )}
      {grid.actionSheet}
      {isPlaylistPage && (
        <PlaylistOptionsSheet
          open={playlistOptionsOpen}
          setOpen={setPlaylistOptionsOpen}
          playlist={library ?? null}
          onShuffle={
            canQueue && headerKeepsTwo() && !isEmpty && !isStarting
              ? shuffle
              : undefined
          }
        />
      )}
    </>
  );
};

/** What the route shows for a link that does not name a library. */
const LibraryNotFound = () => {
  const { t } = useTranslation();
  return (
    <View className='w-full h-full flex items-center justify-center px-8'>
      {Platform.isTV ? (
        <TVLibraryNotFound />
      ) : (
        <Text className='font-bold text-xl text-neutral-500 text-center'>
          {t("not_found.title")}
        </Text>
      )}
    </View>
  );
};

/**
 * The route answers any one-word link, so its id is checked before anything is
 * asked of the server: the music notification's link on Android reached it as
 * the library "notification.click" (Sentry REACT-NATIVE-EM and EN). Covered by
 * components/library/libraryPage.test.tsx.
 */
const Page = () => {
  const { libraryId } = useLocalSearchParams<{
    libraryId?: string | string[];
  }>();
  const isLibraryId = isJellyfinId(libraryId);
  // The link is the user's or another app's, so the log gets its shape only.
  const refusedShape = isLibraryId ? null : describeValueShape(libraryId);

  useEffect(() => {
    if (!refusedShape) return;
    writeToLog(
      "WARN",
      `Did not open a library: its libraryId (${refusedShape}) is not a Jellyfin id`,
    );
  }, [refusedShape]);

  if (!isLibraryId) return <LibraryNotFound />;
  return <LibraryPage />;
};

export default React.memo(Page);
