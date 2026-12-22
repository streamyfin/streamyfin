import type {
  BaseItemDto,
  ItemFilter,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import {
  keepPreviousData,
  useIsFetching,
  useQuery,
} from "@tanstack/react-query";
import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
} from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useAtom, useSetAtom } from "jotai";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { FlatList, Platform, useWindowDimensions, View } from "react-native";
import { posterGridColumns } from "@/components/cards/posterGridColumns";
import { useCardGrid } from "@/components/cards/useCardGrid";
import { usePlacedCards } from "@/components/cards/usePlacedCards";
import { HeaderButton } from "@/components/common/HeaderButton";
import { Text } from "@/components/common/Text";
import { FilterButton } from "@/components/filters/FilterButton";
import { OfficialRatingsFilterButton } from "@/components/filters/OfficialRatingsFilterButton";
import { ResetFiltersButton } from "@/components/filters/ResetFiltersButton";
import { Loader } from "@/components/Loader";
import { AlphabetRail } from "@/components/library/AlphabetRail";
import { LibraryPlayButtons } from "@/components/library/LibraryPlayButtons";
import { LibraryTabs } from "@/components/library/LibraryTabs";
import {
  TVLibraryContent,
  TVLibraryNotFound,
} from "@/components/library/TVLibraryContent";
import { TAB_HEIGHT } from "@/constants/Values";
import useRouter from "@/hooks/useAppRouter";
import { isCountable, useItemsGrid } from "@/hooks/useItemsGrid";
import {
  type GridRequest,
  useItemsPages,
  usePrefetchPickCounts,
} from "@/hooks/useItemsPages";
import { useLanguageFilters } from "@/hooks/useLanguageFilters";
import { useLibraryFilters, useScreenFilter } from "@/hooks/useLibraryFilters";
import { useLibraryPlayQueue } from "@/hooks/useLibraryPlayQueue";
import { useLibraryTabs } from "@/hooks/useLibraryTabs";
import { useQueryFilterOptions } from "@/hooks/useQueryFilterOptions";
import { useRefreshLibraryOnFocus } from "@/hooks/useRefreshLibraryOnFocus";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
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
  sortOptionsFor,
  sortOrderAtom,
  sortOrderOptions,
  sortOrderPreferenceAtom,
  subtitleLanguageFilterAtom,
  subtitleLanguagePreferenceAtom,
  tagPreferenceAtom,
  tagsFilterAtom,
  useFilterOptions,
  yearFilterAtom,
  yearPreferenceAtom,
} from "@/utils/atoms/filters";
import {
  alphabetJumpParams,
  beforeLetterParams,
} from "@/utils/jellyfin/alphabetJump";
import { describeValueShape, isJellyfinId } from "@/utils/jellyfin/itemId";
import {
  getLanguageFilterLabel,
  withSelectedLanguages,
} from "@/utils/jellyfin/languageFilters";
import { supportsNameBounds } from "@/utils/jellyfin/serverVersion";
import {
  buildLibraryItemsQuery,
  isQueueableLibrary,
  type LibraryItemsFilter,
  libraryLanguageOptions,
  type MatchList,
  withMatchAll,
} from "@/utils/library/libraryItemsQuery";
import {
  getLibraryTabFilters,
  getLibraryTabQuery,
  isLibraryTabCountQueryKey,
  libraryTabUsesFilterBar,
} from "@/utils/library/libraryTabs";
import { writeToLog } from "@/utils/log";

/** Items per request of the grid; more load as the list is scrolled. */
const PAGE_SIZE = 36;
const OUTGOING_LIST_OPACITY = 0.4;
/**
 * The room between the phone list's header and its first row. The filter bar
 * brings it as its own padding; a tab without one has to leave it itself.
 */
const LIST_HEADER_GAP = 16;
/** Nothing is placed yet, or it is TV, whose grid is not made of places. */
const NO_PLACES = { items: [], first: 0, length: 0, openAt: 0, serial: 0 };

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
  const filterOptions = useQueryFilterOptions(libraryId);
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();

  const [selectedGenres, setSelectedGenres] = useScreenFilter(
    genreFilterAtom,
    libraryId,
  );
  const [selectedOfficialRatings, setSelectedOfficialRatings] = useScreenFilter(
    officialRatingFilterAtom,
    libraryId,
  );
  const [selectedYears, setSelectedYears] = useScreenFilter(
    yearFilterAtom,
    libraryId,
  );
  const [selectedTags, setSelectedTags] = useScreenFilter(
    tagsFilterAtom,
    libraryId,
  );
  const [matchAll, setMatchAll] = useScreenFilter(matchAllAtom, libraryId);
  const [selectedAudioLanguages, setSelectedAudioLanguages] = useScreenFilter(
    audioLanguageFilterAtom,
    libraryId,
  );
  const [selectedSubtitleLanguages, setSelectedSubtitleLanguages] =
    useScreenFilter(subtitleLanguageFilterAtom, libraryId);
  const [sortBy, _setSortBy] = useScreenFilter(sortByAtom, libraryId);
  const [filterBy, _setFilterBy] = useScreenFilter(filterByAtom, libraryId);
  const [sortOrder, _setSortOrder] = useScreenFilter(sortOrderAtom, libraryId);
  const setFilterOwner = useSetAtom(filterOwnerAtom);
  // What the item query runs on. The atoms above are shared with every other
  // library screen and only hold this library's selection once the focus
  // effect below has written it, so the query waits for that instead of
  // fetching with whatever they held before. Covered by
  // hooks/useLibraryFilters.test.tsx.
  const ownFilters = useLibraryFilters(libraryId);
  const [sortByPreference, setSortByPreference] = useAtom(sortByPreferenceAtom);
  const [filterByPreference, setFilterByPreference] = useAtom(
    FilterByPreferenceAtom,
  );
  const [sortOrderPreference, setOrderByPreference] = useAtom(
    sortOrderPreferenceAtom,
  );
  const [genrePreference, setGenrePreference] = useAtom(genrePreferenceAtom);
  const [officialRatingPreference, setOfficialRatingPreference] = useAtom(
    officialRatingPreferenceAtom,
  );
  const [yearPreference, setYearPreference] = useAtom(yearPreferenceAtom);
  const [tagPreference, setTagPreference] = useAtom(tagPreferenceAtom);
  const [matchAllPreference, setMatchAllPreference] = useAtom(
    matchAllPreferenceAtom,
  );
  const [audioLanguagePreference, setAudioLanguagePreference] = useAtom(
    audioLanguagePreferenceAtom,
  );
  const [subtitleLanguagePreference, setSubtitleLanguagePreference] = useAtom(
    subtitleLanguagePreferenceAtom,
  );

  // Fallback refresh for newly added content when returning to the library
  // (primary path is the LibraryChanged WebSocket event).
  useRefreshLibraryOnFocus();

  const { t } = useTranslation();
  const router = useRouter();

  // The "See All" params describe how to open the screen, not a state to hold:
  // once applied, a reset (or any later run of this effect) has to be free to
  // move away from them, so they only win on the run that first sees them.
  const appliedUrlParamsRef = useRef<string | null>(null);

  // Restoring on focus rather than on mount: every filter atom is global and
  // shared by all library screens, so a sibling library that mounts on top
  // overwrites them. The stack keeps this screen mounted, so a mount effect
  // never runs again and the wrong library's filters stay applied.
  useFocusEffect(
    useCallback(() => {
      // First, since the setters below only write what is this library's, and
      // in the same batch: no render sees its name on another one's filters.
      setFilterOwner(libraryId);

      const urlParamsKey = `${searchParams.sortBy ?? ""}|${
        searchParams.sortOrder ?? ""
      }|${searchParams.filterBy ?? ""}`;
      const urlParamsAreNew = appliedUrlParamsRef.current !== urlParamsKey;
      appliedUrlParamsRef.current = urlParamsKey;

      const urlSortBy = urlParamsAreNew
        ? (searchParams.sortBy as SortByOption | undefined)
        : undefined;
      const urlSortOrder = urlParamsAreNew
        ? (searchParams.sortOrder as SortOrderOption | undefined)
        : undefined;
      const urlFilterBy = urlParamsAreNew
        ? (searchParams.filterBy as FilterByOption | undefined)
        : undefined;

      // Apply sortOrder: URL param > saved preference > default
      if (
        urlSortOrder &&
        Object.values(SortOrderOption).includes(urlSortOrder)
      ) {
        _setSortOrder([urlSortOrder]);
      } else {
        const sop = getSortOrderPreference(libraryId, sortOrderPreference);
        _setSortOrder([sop || SortOrderOption.Ascending]);
      }

      // Apply sortBy: URL param > saved preference > default
      if (urlSortBy && Object.values(SortByOption).includes(urlSortBy)) {
        _setSortBy([urlSortBy]);
      } else {
        const obp = getSortByPreference(libraryId, sortByPreference);
        _setSortBy([obp || SortByOption.SortName]);
      }

      // Apply filterBy: URL param > saved preference > default
      if (urlFilterBy && Object.values(FilterByOption).includes(urlFilterBy)) {
        _setFilterBy([urlFilterBy]);
      } else {
        const fp = getFilterByPreference(libraryId, filterByPreference);
        _setFilterBy(fp ? [fp] : []);
      }

      // Genres / ratings / years / tags / languages have no URL params, only the
      // per-library memory.
      setSelectedGenres(getMultiFilterPreference(libraryId, genrePreference));
      setSelectedOfficialRatings(
        getMultiFilterPreference(libraryId, officialRatingPreference),
      );
      setSelectedYears(getMultiFilterPreference(libraryId, yearPreference));
      setSelectedTags(getMultiFilterPreference(libraryId, tagPreference));
      setMatchAll(getMultiFilterPreference(libraryId, matchAllPreference));
      setSelectedAudioLanguages(
        getMultiFilterPreference(libraryId, audioLanguagePreference),
      );
      setSelectedSubtitleLanguages(
        getMultiFilterPreference(libraryId, subtitleLanguagePreference),
      );
    }, [
      libraryId,
      sortOrderPreference,
      sortByPreference,
      _setSortOrder,
      _setSortBy,
      filterByPreference,
      _setFilterBy,
      genrePreference,
      officialRatingPreference,
      yearPreference,
      tagPreference,
      matchAllPreference,
      audioLanguagePreference,
      subtitleLanguagePreference,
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

  const setSortBy = useCallback(
    (sortBy: SortByOption[]) => {
      const sop = getSortByPreference(libraryId, sortByPreference);
      if (sortBy[0] !== sop) {
        setSortByPreference({ ...sortByPreference, [libraryId]: sortBy[0] });
      }
      _setSortBy(sortBy);
    },
    [libraryId, sortByPreference, setSortByPreference, _setSortBy],
  );

  const setSortOrder = useCallback(
    (sortOrder: SortOrderOption[]) => {
      const sop = getSortOrderPreference(libraryId, sortOrderPreference);
      if (sortOrder[0] !== sop) {
        setOrderByPreference({
          ...sortOrderPreference,
          [libraryId]: sortOrder[0],
        });
      }
      _setSortOrder(sortOrder);
    },
    [libraryId, sortOrderPreference, setOrderByPreference, _setSortOrder],
  );

  const setFilter = useCallback(
    (filterBy: FilterByOption[]) => {
      const fp = getFilterByPreference(libraryId, filterByPreference);
      if (filterBy[0] !== fp) {
        setFilterByPreference({
          ...filterByPreference,
          [libraryId]: filterBy[0],
        });
      }
      _setFilterBy(filterBy);
    },
    [libraryId, filterByPreference, setFilterByPreference, _setFilterBy],
  );

  // Genres / years / tags, and how the picks of a list combine: save the
  // per-library memory then update the active atom (mirrors setSortBy, and
  // avoids a save-effect that would write the outgoing library's selection
  // onto the incoming one). A functional update, unlike setSortBy: a multiple
  // choice applies as its list closes, with the setter of the render that
  // opened it, so nothing here or in the setters below may be read from that
  // render.
  const setListMatchAll = useCallback(
    (list: MatchList, all: boolean) => {
      setMatchAllPreference((saved) => ({
        ...saved,
        [libraryId]: withMatchAll(
          getMultiFilterPreference(libraryId, saved),
          list,
          all,
        ),
      }));
      setMatchAll((current) => withMatchAll(current, list, all));
    },
    [libraryId, setMatchAllPreference, setMatchAll],
  );

  // The phone's list hands back how its picks combine together with them, so
  // that closing it asks the server once.
  const setGenres = useCallback(
    (genres: string[], all?: boolean) => {
      setGenrePreference((saved) => ({ ...saved, [libraryId]: genres }));
      setSelectedGenres(genres);
      if (all !== undefined) setListMatchAll("genres", all);
    },
    [libraryId, setGenrePreference, setSelectedGenres, setListMatchAll],
  );

  const setYears = useCallback(
    (years: string[]) => {
      setYearPreference((saved) => ({ ...saved, [libraryId]: years }));
      setSelectedYears(years);
    },
    [libraryId, setYearPreference, setSelectedYears],
  );

  const setTags = useCallback(
    (tags: string[], all?: boolean) => {
      setTagPreference((saved) => ({ ...saved, [libraryId]: tags }));
      setSelectedTags(tags);
      if (all !== undefined) setListMatchAll("tags", all);
    },
    [libraryId, setTagPreference, setSelectedTags, setListMatchAll],
  );

  const setAudioLanguages = useCallback(
    (languages: string[]) => {
      setAudioLanguagePreference((saved) => ({
        ...saved,
        [libraryId]: languages,
      }));
      setSelectedAudioLanguages(languages);
    },
    [libraryId, setAudioLanguagePreference, setSelectedAudioLanguages],
  );

  const setSubtitleLanguages = useCallback(
    (languages: string[]) => {
      setSubtitleLanguagePreference((saved) => ({
        ...saved,
        [libraryId]: languages,
      }));
      setSelectedSubtitleLanguages(languages);
    },
    [libraryId, setSubtitleLanguagePreference, setSelectedSubtitleLanguages],
  );

  const setOfficialRatings = useCallback(
    (ratings: string[]) => {
      setOfficialRatingPreference((saved) => ({
        ...saved,
        [libraryId]: ratings,
      }));
      setSelectedOfficialRatings(ratings);
    },
    [libraryId, setOfficialRatingPreference, setSelectedOfficialRatings],
  );

  const nrOfCols = posterGridColumns(windowWidth);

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
      pathname: "/(auth)/(tabs)/(libraries)/upcoming",
      params: { parentId: libraryId },
    } as any);
  }, [router, libraryId]);

  const sortOptions = sortOptionsFor(library?.CollectionType);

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
  // deep in the previous set, so the list is keyed by it and starts over.
  //
  // Scrolling the existing list to the top does not work on iOS: the header is
  // transparent and the system insets the list under it, React Native clamps
  // a scroll to offset 0, which is behind the header, and a list that has just
  // mounted has no inset yet to aim at.
  const filterSignature = [
    activeTab,
    ...filterKey.map((values) => values.join(",")),
  ].join("|");

  // The alphabet picker. A letter is a place in the list the tab and the
  // filters describe, so it is remembered with their signature and only
  // applies while they match it: another tab, or a list under other filters,
  // opens at its top. It belongs to the items tab, next to the sort it
  // depends on. The logic is covered by utils/jellyfin/alphabetJump.test.ts.
  const canJumpToLetter =
    hasFilterBar &&
    sortBy[0] === SortByOption.SortName &&
    supportsNameBounds(serverVersion);
  // `serial` tells one jump from the next, the same letter again included:
  // that is the way back to the first of its titles, so every jump starts the
  // list over the way a filter change does, through its key.
  const [jump, setJump] = useState<{
    letter: string;
    scope: string;
    serial: number;
  } | null>(null);
  const jumpLetter = jump?.scope === filterSignature ? jump.letter : null;
  const jumpTo = useCallback(
    (letter: string) =>
      setJump((previous) => ({
        letter,
        scope: filterSignature,
        serial: (previous?.serial ?? 0) + 1,
      })),
    [filterSignature],
  );
  const isDescending = ownFilters?.sortOrder[0] === SortOrderOption.Descending;
  const jumpParams = useMemo(
    () => alphabetJumpParams(jumpLetter, isDescending),
    [jumpLetter, isDescending],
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
    [user?.Id, libraryId, library?.CollectionType, ownFilters, serverVersion],
  );

  // The filter bar's part comes from the filter Play All queues from, so the
  // two cannot drift apart. A collections or playlists tab swaps it, and the
  // item type, for its own.
  const itemsQuery = libraryFilter && buildLibraryItemsQuery(libraryFilter);
  const listRequest: GridRequest | null =
    user?.Id && library && itemsQuery
      ? {
          userId: itemsQuery.userId,
          parentId: itemsQuery.parentId,
          recursive: itemsQuery.recursive,
          ...getLibraryTabFilters(activeTab, itemsQuery),
          ...getLibraryTabQuery(activeTab, library, Platform.isTV),
          limit: PAGE_SIZE,
          enableImageTypes: ["Primary", "Backdrop", "Banner", "Thumb"],
          imageTypeLimit: 1,
          fields: ["PrimaryImageAspectRatio", "SortName"],
        }
      : null;
  // The language filters are part of the filter bar: off the items tab they
  // apply as little as its genres do.
  const listOptions =
    hasFilterBar && libraryFilter
      ? libraryLanguageOptions(libraryFilter)
      : undefined;
  const prefetchPickCounts = usePrefetchPickCounts({
    request: listRequest,
    options: listOptions,
  });

  const itemsQueryKey = [
    "library-items",
    libraryId,
    activeTab,
    ...filterKey,
    // Which sort key goes to the server can depend on its version.
    serverVersion,
  ];
  // On a phone the grid is as long as the list, and a letter is a place in it.
  const itemsGrid = useItemsGrid({
    queryKey: itemsQueryKey,
    listKey: filterSignature,
    request: Platform.isTV ? null : listRequest,
    options: listOptions,
    jump:
      jump && jumpLetter
        ? {
            before: beforeLetterParams(jumpLetter, isDescending),
            serial: jump.serial,
          }
        : null,
  });
  const places = itemsGrid.shown ?? NO_PLACES;

  // On TV a letter cuts off what comes before it.
  const pagination = useItemsPages({
    queryKey: [...itemsQueryKey, jumpParams],
    request:
      Platform.isTV && listRequest ? { ...listRequest, ...jumpParams } : null,
    options: listOptions,
    // A jump moves within the list already on screen, so that list stays up
    // until the new page lands. Falling back to the loader would unmount the
    // page, and on TV take the focus off the letter that was just pressed.
    placeholderData: jumpLetter ? keepPreviousData : undefined,
  });
  const { data } = pagination;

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
  const isJumpLanding = Platform.isTV
    ? jumpLetter !== null && isFirstFetch
    : itemsGrid.isJumping;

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
        pathname: "/(auth)/(tabs)/(libraries)/[libraryId]",
        params: { libraryId: item.Id! },
      });
    },
    [router],
  );

  const grid = useCardGrid({
    items: places.items,
    columns: nrOfCols,
    enableActionSheet: true,
    onPressItem: activeTab === "playlists" ? openPlaylistAsGrid : undefined,
  });
  // From the window, as the columns are: the orientation the device reports
  // comes later, and the old list would be laid out in the new columns until
  // then.
  const isLandscape = windowWidth > windowHeight;
  // Another number for every list that is started, also for one that was there
  // before: what is known of that one, its row height, has to be found again.
  const listOnScreen = useRef({ shows: "", number: 0 });
  const shows = `${isLandscape}|${filterSignature}`;
  if (listOnScreen.current.shows !== shows)
    listOnScreen.current = { shows, number: listOnScreen.current.number + 1 };
  const listKey = String(listOnScreen.current.number);
  const placedCards = usePlacedCards(grid, places, listKey);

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
  const FilterBar = useCallback(
    () => (
      <FlatList
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{
          display: "flex",
          paddingHorizontal: 15,
          paddingVertical: LIST_HEADER_GAP,
          flexDirection: "row",
        }}
        data={[
          {
            key: "reset",
            component: <ResetFiltersButton libraryId={libraryId} />,
          },
          {
            key: "genre",
            component: (
              <FilterButton
                className='mr-1'
                id={libraryId}
                options={filterOptions.genres}
                set={setGenres}
                values={selectedGenres}
                title={t("library.filters.genres")}
                renderItemLabel={(item) => item.toString()}
                multiple
                matchAll={matchAll.includes("genres")}
                onMatchAllDraft={(picks) => prefetchPickCounts("genres", picks)}
              />
            ),
          },
          {
            key: "year",
            component: (
              <FilterButton
                className='mr-1'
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
            component: (
              <FilterButton
                className='mr-1'
                id={libraryId}
                options={filterOptions.tags}
                set={setTags}
                values={selectedTags}
                title={t("library.filters.tags")}
                renderItemLabel={(item) => item.toString()}
                multiple
                matchAll={matchAll.includes("tags")}
                onMatchAllDraft={(picks) => prefetchPickCounts("tags", picks)}
              />
            ),
          },
          {
            key: "officialRatings",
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
            component: (
              <FilterButton
                className='mr-1'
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
            key: "sortBy",
            component: (
              <FilterButton
                className='mr-1'
                id={libraryId}
                // The options depend on the library's type, which can arrive
                // after the button has cached the list for this id.
                queryKey={`sortBy:${library?.CollectionType ?? ""}`}
                queryFn={async () => sortOptions.map((s) => s.key)}
                set={setSortBy}
                values={sortBy}
                title={t("library.filters.sort_by")}
                renderItemLabel={(item) =>
                  sortOptions.find((i) => i.key === item)?.value || ""
                }
              />
            ),
          },
          {
            key: "sortOrder",
            component: (
              <FilterButton
                className='mr-1'
                id={libraryId}
                queryKey='sortOrder'
                queryFn={async () => sortOrderOptions.map((s) => s.key)}
                set={setSortOrder}
                values={sortOrder}
                title={t("library.filters.sort_order")}
                renderItemLabel={(item) =>
                  sortOrderOptions.find((i) => i.key === item)?.value || ""
                }
              />
            ),
          },
          {
            key: "filterOptions",
            component: (
              <FilterButton
                className='mr-1'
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
        renderItem={({ item }) => item.component}
        keyExtractor={(item) => item.key}
      />
    ),
    [
      libraryId,
      filterOptions,
      selectedGenres,
      setGenres,
      selectedYears,
      setYears,
      selectedTags,
      setTags,
      matchAll,
      prefetchPickCounts,
      library,
      selectedOfficialRatings,
      setOfficialRatings,
      languageFilterEntries,
      sortBy,
      setSortBy,
      sortOrder,
      setSortOrder,
      filterBy,
      setFilter,
      generalFilters,
      sortOptions,
      library?.CollectionType,
    ],
  );

  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  // Only iOS draws the header over the list.
  const coveredByHeader = Platform.OS === "ios" ? headerHeight : 0;
  const listRef = useRef<FlashListRef<(typeof placedCards.data)[number]>>(null);
  // The list that stands where it should. One that a rotation started over
  // shows its top first, which is not where the user went.
  const openedList = useRef<string>(undefined);
  // Goes to the letter once its place is known, and back to it when a rotation
  // has started the list over.
  useLayoutEffect(() => {
    const { serial, openAt } = places;
    if (!placedCards.isMeasured) return;
    if (openAt >= nrOfCols) {
      void listRef.current?.scrollToIndex({
        index: openAt,
        viewOffset: -coveredByHeader - grid.rowGap,
        animated: false,
      });
    } else if (serial > 0) {
      listRef.current?.scrollToOffset({
        offset: -coveredByHeader,
        animated: false,
      });
    }
    openedList.current = listKey;
    // What it reported before this was not listened to.
    listRef.current?.recomputeViewableItems();
  }, [listKey, placedCards.isMeasured, places.serial]);
  // The tabs and the filter bar, which the letter rail has to start below.
  const [listHeaderHeight, setListHeaderHeight] = useState(0);

  // Play All and Shuffle. Covered by hooks/useLibraryPlayQueue.test.tsx.
  const { playAll, shuffle, isStarting } = useLibraryPlayQueue(libraryFilter);
  // The queue is the items tab's list: a collections or playlists tab lists
  // containers, which no player opens one after another.
  const canQueue =
    hasFilterBar && !!library && isQueueableLibrary(library.CollectionType);
  const isEmpty = places.length === 0;
  // The header has one right-hand slot, so everything that goes there is set
  // in one place. A show library gets Upcoming and is never queueable, so the
  // two do not compete. TV has no header: its buttons sit by the filter bar.
  useEffect(() => {
    if (Platform.isTV) return;
    navigation.setOptions({
      headerRight: showUpcoming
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
    showUpcoming,
    openUpcoming,
    t,
    canQueue,
    playAll,
    shuffle,
    isEmpty,
    isStarting,
  ]);

  const posterOpacity = isJumpLanding ? OUTGOING_LIST_OPACITY : 1;
  if (Platform.isTV) {
    return (
      <TVLibraryContent
        filterOptions={filterOptions}
        libraryId={libraryId}
        library={library}
        fromSeeAll={fromSeeAll}
        ready={!isLibraryLoading && !!ownFilters}
        tabState={tabState}
        flatData={flatData}
        pagination={pagination}
        resultKey={JSON.stringify([
          ...itemsQueryKey,
          jumpParams,
          jump?.serial ?? 0,
        ])}
        filters={{
          genres: [selectedGenres, setGenres],
          years: [selectedYears, setYears],
          tags: [selectedTags, setTags],
          matchAll: [matchAll, setListMatchAll],
          officialRatings: [selectedOfficialRatings, setOfficialRatings],
          languages: languageFilterEntries,
          sortBy: [sortBy, setSortBy],
          sortOrder: [sortOrder, setSortOrder],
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

  // Keep tabs mounted while their new list loads. Without its own filters
  // the query has not started, which is not an empty library.
  if (isLibraryLoading || !ownFilters || (itemsGrid.isLoading && !hasTabs))
    return (
      <View className='w-full h-full flex items-center justify-center'>
        <Loader />
      </View>
    );

  return (
    <>
      <FlashList
        ref={listRef}
        key={listKey}
        onLoad={placedCards.onLoad}
        // The top is above offset 0 where the header covers the list, and iOS
        // refuses to be sent there otherwise.
        scrollToOverflowEnabled
        style={{ opacity: posterOpacity }}
        ListEmptyComponent={
          <View className='flex flex-col items-center justify-center h-full'>
            {itemsGrid.isLoading ? (
              <Loader />
            ) : (
              <Text className='font-bold text-xl text-neutral-500'>
                {t("library.no_results")}
              </Text>
            )}
          </View>
        }
        contentInsetAdjustmentBehavior='automatic'
        data={placedCards.data}
        renderItem={placedCards.renderItem}
        extraData={[isLandscape, nrOfCols]}
        keyExtractor={placedCards.keyExtractor}
        numColumns={nrOfCols}
        onViewableItemsChanged={(info) => {
          if (openedList.current === listKey)
            itemsGrid.onViewableItemsChanged(info);
        }}
        ListHeaderComponent={
          <View
            onLayout={(event) =>
              setListHeaderHeight(event.nativeEvent.layout.height)
            }
          >
            {hasTabs && (
              <LibraryTabs
                tabs={tabs}
                activeTab={activeTab}
                onSelect={setActiveTab}
              />
            )}
            {hasFilterBar ? (
              <FilterBar />
            ) : (
              <View style={{ height: LIST_HEADER_GAP }} />
            )}
          </View>
        }
        contentContainerStyle={{
          paddingBottom: 24 - grid.rowGap,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        }}
      />
      {canJumpToLetter && listRequest && isCountable(listRequest) && (
        <AlphabetRail
          active={jumpLetter}
          onSelect={jumpTo}
          // Only iOS draws its bars over the list, a transparent header and
          // a floating tab bar. On Android the screen ends where they begin,
          // and clearing them again there left the rail centred too high.
          style={{
            top: coveredByHeader,
            bottom: Platform.OS === "ios" ? TAB_HEIGHT + insets.bottom : 0,
            right: insets.right,
          }}
          clearTop={listHeaderHeight}
        />
      )}
      {grid.actionSheet}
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
