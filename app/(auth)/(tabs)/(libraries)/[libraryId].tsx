import type {
  BaseItemDto,
  BaseItemDtoQueryResult,
  ItemFilter,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getFilterApi, getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { FlashList } from "@shopify/flash-list";
import {
  keepPreviousData,
  useInfiniteQuery,
  useIsFetching,
  useQuery,
} from "@tanstack/react-query";
import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
} from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useAtom } from "jotai";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  BackHandler,
  FlatList,
  Platform,
  ScrollView,
  TVFocusGuideView,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { posterGridColumns } from "@/components/cards/posterGridColumns";
import { useCardGrid } from "@/components/cards/useCardGrid";
import {
  HeaderButton,
  HeaderButtonGroup,
} from "@/components/common/HeaderButton";
import { HeaderIcon } from "@/components/common/HeaderIcon";
import { Image } from "@/components/common/ServerImage";
import { Text } from "@/components/common/Text";
import { getItemNavigation } from "@/components/common/TouchableItemRouter";
import { FilterButton } from "@/components/filters/FilterButton";
import { OfficialRatingsFilterButton } from "@/components/filters/OfficialRatingsFilterButton";
import { ResetFiltersButton } from "@/components/filters/ResetFiltersButton";
import { Loader } from "@/components/Loader";
import { AlphabetRail } from "@/components/library/AlphabetRail";
import { LibraryPlayButtons } from "@/components/library/LibraryPlayButtons";
import { LibraryTabs } from "@/components/library/LibraryTabs";
import { TVLibraryTabs } from "@/components/library/TVLibraryTabs";
import {
  TVLibraryToolbar,
  type TVLibraryToolbarAction,
} from "@/components/library/TVLibraryToolbar";
import { PlaylistOptionsSheet } from "@/components/music/PlaylistOptionsSheet";
import { TVFocusablePoster } from "@/components/tv";
import { TVPosterCard } from "@/components/tv/TVPosterCard";
import { useScaledTVPosterSizes } from "@/constants/TVPosterSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { TAB_HEIGHT } from "@/constants/Values";
import useRouter from "@/hooks/useAppRouter";
import { useFilterReset } from "@/hooks/useFilterReset";
import { useLanguageFilters } from "@/hooks/useLanguageFilters";
import { useLibraryFilters } from "@/hooks/useLibraryFilters";
import { useLibraryPlayQueue } from "@/hooks/useLibraryPlayQueue";
import { useLibraryTabs } from "@/hooks/useLibraryTabs";
import { useOfficialRatingOptions } from "@/hooks/useOfficialRatingOptions";
import { useOrientation } from "@/hooks/useOrientation";
import { useRemoveFromPlaylist } from "@/hooks/usePlaylistMutations";
import { useRefreshLibraryOnFocus } from "@/hooks/useRefreshLibraryOnFocus";
import { useServerVersion } from "@/hooks/useServerVersion";
import { useTVItemActionModal } from "@/hooks/useTVItemActionModal";
import { useTVLibrarySheet } from "@/hooks/useTVLibrarySheet";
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
  type TVLibrarySheetGroup,
  type TVLibrarySheetState,
  tvLibrarySheetAtom,
} from "@/utils/atoms/tvLibrarySheet";
import type { TVOptionItem } from "@/utils/atoms/tvOptionModal";
import { ALPHABET, alphabetJumpParams } from "@/utils/jellyfin/alphabetJump";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { describeValueShape, isJellyfinId } from "@/utils/jellyfin/itemId";
import {
  getLanguageFilterLabel,
  type LanguageFilterOption,
  withSelectedLanguages,
} from "@/utils/jellyfin/languageFilters";
import { supportsNameBounds } from "@/utils/jellyfin/serverVersion";
import {
  buildLibraryItemsQuery,
  isQueueableLibrary,
  type LibraryItemsFilter,
  libraryLanguageOptions,
} from "@/utils/library/libraryItemsQuery";
import { ALL_OPTION, filterSummary } from "@/utils/library/librarySheet";
import {
  getLibraryTabFilters,
  getLibraryTabQuery,
  isLibraryTabCountQueryKey,
  libraryTabUsesFilterBar,
} from "@/utils/library/libraryTabs";
import { withSelectedRatings } from "@/utils/library/officialRatings";
import {
  defaultSortFor,
  shouldSelectPlaylistDefault,
} from "@/utils/library/sortOption";
import { writeToLog } from "@/utils/log";
import { store } from "@/utils/store";

/** Items per request of the grid; more load as the list is scrolled. */
const PAGE_SIZE = 36;
const TV_ITEM_GAP = 20;
const TV_HORIZONTAL_PADDING = 60;
const TV_PLAYLIST_SQUARE_SIZE = 180;
const OUTGOING_LIST_OPACITY = 0.4;
/**
 * The room between the phone list's header and its first row. The filter bar
 * brings it as its own padding; a tab without one has to leave it itself.
 */
const LIST_HEADER_GAP = 16;

type TVSheetKind = "filters" | "sort" | "letters";

/** A filter's picks after one more press: "all" clears, a pick toggles. */
const toggled = (selected: string[], value: string): string[] =>
  value === ALL_OPTION
    ? []
    : selected.includes(value)
      ? selected.filter((picked) => picked !== value)
      : [...selected, value];

interface LanguageFilterEntry {
  key: string;
  title: string;
  options: LanguageFilterOption[];
  selected: string[];
  set: (languages: string[]) => void;
}

const LibraryPage = () => {
  const searchParams = useLocalSearchParams() as {
    libraryId: string;
    sortBy?: string;
    sortOrder?: string;
    filterBy?: string;
    fromSeeAll?: string;
  };
  const { libraryId, fromSeeAll } = searchParams;

  const typography = useScaledTVTypography();
  const posterSizes = useScaledTVPosterSizes();
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const { width: windowWidth } = useWindowDimensions();

  const [selectedGenres, setSelectedGenres] = useAtom(genreFilterAtom);
  const [selectedOfficialRatings, setSelectedOfficialRatings] = useAtom(
    officialRatingFilterAtom,
  );
  const [selectedYears, setSelectedYears] = useAtom(yearFilterAtom);
  const [selectedTags, setSelectedTags] = useAtom(tagsFilterAtom);
  const [selectedAudioLanguages, setSelectedAudioLanguages] = useAtom(
    audioLanguageFilterAtom,
  );
  const [selectedSubtitleLanguages, setSelectedSubtitleLanguages] = useAtom(
    subtitleLanguageFilterAtom,
  );
  const [sortBy, _setSortBy] = useAtom(sortByAtom);
  const [filterBy, _setFilterBy] = useAtom(filterByAtom);
  const [sortOrder, _setSortOrder] = useAtom(sortOrderAtom);
  const [filterOwner, setFilterOwner] = useAtom(filterOwnerAtom);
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
  const [audioLanguagePreference, setAudioLanguagePreference] = useAtom(
    audioLanguagePreferenceAtom,
  );
  const [subtitleLanguagePreference, setSubtitleLanguagePreference] = useAtom(
    subtitleLanguagePreferenceAtom,
  );

  const { orientation } = useOrientation();

  // Fallback refresh for newly added content when returning to the library
  // (primary path is the LibraryChanged WebSocket event).
  useRefreshLibraryOnFocus();

  const { t } = useTranslation();
  const router = useRouter();
  const { openSheet } = useTVLibrarySheet();

  // When this library detail was opened from the home "See All" button, its
  // libraries stack is just [detail], so the default TV Back would exit to home.
  // Intercept Back (scoped to while this screen is focused via useFocusEffect) and
  // route to the library list instead, so the user can switch libraries. Normal
  // entries from the list keep their native pop-to-list behavior.
  useFocusEffect(
    useCallback(() => {
      if (!Platform.isTV || fromSeeAll !== "true") return;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        router.replace("/(auth)/(tabs)/(libraries)");
        return true;
      });
      return () => sub.remove();
    }, [fromSeeAll, router]),
  );
  const { showItemActions } = useTVItemActionModal();

  // TV Filter queries
  const { data: tvGenreOptions } = useQuery({
    queryKey: ["filters", "Genres", "tvGenreFilter", libraryId],
    queryFn: async () => {
      if (!api) return [];
      const response = await getFilterApi(api).getQueryFiltersLegacy({
        userId: user?.Id,
        parentId: libraryId,
      });
      return response.data.Genres || [];
    },
    enabled: Platform.isTV && !!api && !!user?.Id && !!libraryId,
  });

  const { data: tvYearOptions } = useQuery({
    queryKey: ["filters", "Years", "tvYearFilter", libraryId],
    queryFn: async () => {
      if (!api) return [];
      const response = await getFilterApi(api).getQueryFiltersLegacy({
        userId: user?.Id,
        parentId: libraryId,
      });
      return response.data.Years || [];
    },
    enabled: Platform.isTV && !!api && !!user?.Id && !!libraryId,
  });

  const { data: tvTagOptions } = useQuery({
    queryKey: ["filters", "Tags", "tvTagFilter", libraryId],
    queryFn: async () => {
      if (!api) return [];
      const response = await getFilterApi(api).getQueryFiltersLegacy({
        userId: user?.Id,
        parentId: libraryId,
      });
      return response.data.Tags || [];
    },
    enabled: Platform.isTV && !!api && !!user?.Id && !!libraryId,
  });

  // The "See All" params describe how to open the screen, not a state to hold:
  // once applied, a reset (or any later run of this effect) has to be free to
  // move away from them, so they only win on the run that first sees them.
  const appliedUrlParamsRef = useRef<string | null>(null);
  // What a library with no saved sort opens on. A playlist keeps the order its
  // owner arranged, see buildLibraryItemsQuery; it is only known once the
  // library has loaded, so the focus effect reads it from a ref.
  const defaultSortRef = useRef<SortByOption>(SortByOption.SortName);

  // Restoring on focus rather than on mount: every filter atom is global and
  // shared by all library screens, so a sibling library that mounts on top
  // overwrites them. The stack keeps this screen mounted, so a mount effect
  // never runs again and the wrong library's filters stay applied.
  useFocusEffect(
    useCallback(() => {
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
        _setSortBy([obp || defaultSortRef.current]);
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
      setSelectedAudioLanguages(
        getMultiFilterPreference(libraryId, audioLanguagePreference),
      );
      setSelectedSubtitleLanguages(
        getMultiFilterPreference(libraryId, subtitleLanguagePreference),
      );

      // Last, and in the same batch: from here on the atoms are this library's.
      setFilterOwner(libraryId);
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
      audioLanguagePreference,
      subtitleLanguagePreference,
      setSelectedGenres,
      setSelectedOfficialRatings,
      setSelectedYears,
      setSelectedTags,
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

  // Genres / years / tags: save the per-library memory then update the active
  // atom (mirrors setSortBy, and avoids a save-effect that would write the
  // outgoing library's selection onto the incoming one).
  const setGenres = useCallback(
    (genres: string[]) => {
      setGenrePreference({ ...genrePreference, [libraryId]: genres });
      setSelectedGenres(genres);
    },
    [libraryId, genrePreference, setGenrePreference, setSelectedGenres],
  );

  const setYears = useCallback(
    (years: string[]) => {
      setYearPreference({ ...yearPreference, [libraryId]: years });
      setSelectedYears(years);
    },
    [libraryId, yearPreference, setYearPreference, setSelectedYears],
  );

  const setTags = useCallback(
    (tags: string[]) => {
      setTagPreference({ ...tagPreference, [libraryId]: tags });
      setSelectedTags(tags);
    },
    [libraryId, tagPreference, setTagPreference, setSelectedTags],
  );

  // A functional update, unlike the setters above: the language sheet stays
  // open across picks and keeps calling the setter of the render that opened
  // it, so nothing here may be read from that render.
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

  // Functional, like the language setters: the phone chip's sheet stays open
  // across picks and keeps calling the setter of the render that opened it.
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

  const nrOfCols = useMemo(() => {
    if (Platform.isTV) {
      // TV uses flexWrap, so nrOfCols is just for mobile
      return 1;
    }
    return posterGridColumns(windowWidth);
  }, [windowWidth]);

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

  // A playlist opens in its own order unless the user chose a sort for it. The
  // focus effect may have run before the library loaded and applied the name
  // sort, so the choice is made again here, and only for a playlist with no
  // saved sort: a sort the user picked is saved and stays. The sort atoms are
  // shared, so it is only touched while this screen owns them.
  const isPlaylistPage = library?.Type === "Playlist";
  const defaultSortBy = defaultSortFor(isPlaylistPage);
  useEffect(() => {
    defaultSortRef.current = defaultSortBy;
    if (
      !shouldSelectPlaylistDefault({
        isPlaylist: isPlaylistPage,
        urlSortBy: searchParams.sortBy,
        savedSort: getSortByPreference(libraryId, sortByPreference),
        owner: filterOwner,
        libraryId,
        current: sortBy[0],
      })
    )
      return;
    _setSortBy([SortByOption.Default]);
  }, [
    defaultSortBy,
    isPlaylistPage,
    libraryId,
    sortByPreference,
    searchParams.sortBy,
    filterOwner,
    sortBy,
    _setSortBy,
  ]);

  // Collections and playlists that hold items of this library (Jellyfin 12).
  // The policy is covered by utils/library/libraryTabs.test.ts, the counts by
  // hooks/useLibraryTabs.test.tsx.
  const { tabs, activeTab, setActiveTab } = useLibraryTabs(library);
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

  // The TV sheet's ratings; the phone chip reads the same query itself (see
  // OfficialRatingsFilterButton). A saved pick the server no longer lists
  // still filters the grid, so it stays among the choices, where it can be
  // taken back.
  const officialRatingOptions = useOfficialRatingOptions(
    libraryId,
    library?.CollectionType,
    Platform.isTV && !!library,
  );
  const officialRatings = useMemo(
    () =>
      withSelectedRatings(officialRatingOptions ?? [], selectedOfficialRatings),
    [officialRatingOptions, selectedOfficialRatings],
  );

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

  // If this See-All detail was deep-linked on top of the libraries index, collapse
  // the libraries stack to just this screen. Otherwise the stack is [index, detail],
  // which the native bottom tab reliably auto-pops back to the index (the detail
  // "bounces" to the library list ~0.5s after opening). With [detail] alone it stays
  // put, and Back is handled explicitly by the fromSeeAll interceptor above.
  const didCollapseRef = useRef(false);
  useEffect(() => {
    if (!Platform.isTV || fromSeeAll !== "true" || didCollapseRef.current)
      return;
    const state = navigation.getState();
    if (state?.routes && state.routes.length > 1) {
      didCollapseRef.current = true;
      const top = state.routes[state.routes.length - 1];
      // Expo Router 58 resets to a complete state only: keep the stack's own.
      navigation.reset({
        ...state,
        index: 0,
        routes: [top],
      } as Parameters<typeof navigation.reset>[0]);
    }
  }, [navigation, fromSeeAll]);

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
      pageParam,
    }: {
      pageParam: number;
    }): Promise<BaseItemDtoQueryResult | null> => {
      if (!api || !library || !libraryFilter) return null;

      // The filter bar's part comes from the filter Play All queues from, so
      // the two cannot drift apart. A collections or playlists tab swaps it,
      // and the item type, for its own.
      const itemsQuery = buildLibraryItemsQuery(libraryFilter);
      const response = await getLibraryApi(api).getItems(
        {
          userId: itemsQuery.userId,
          parentId: itemsQuery.parentId,
          recursive: itemsQuery.recursive,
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
        hasFilterBar ? libraryLanguageOptions(libraryFilter) : undefined,
      );

      return response.data || null;
    },
    [api, library, libraryFilter, activeTab, hasFilterBar, jumpParams],
  );

  const { data, isFetching, fetchNextPage, hasNextPage, isLoading } =
    useInfiniteQuery({
      queryKey: [
        "library-items",
        libraryId,
        activeTab,
        ...filterKey,
        jumpParams,
        // Which sort key goes to the server can depend on its version.
        serverVersion,
      ],
      queryFn: fetchItems,
      // A jump moves within the list already on screen, so that list stays up
      // until the new page lands. Falling back to the loader would unmount the
      // page, and on TV take the focus off the letter that was just pressed.
      placeholderData: jumpLetter ? keepPreviousData : undefined,
      getNextPageParam: (lastPage, pages) => {
        if (
          !lastPage?.Items ||
          !lastPage?.TotalRecordCount ||
          lastPage?.TotalRecordCount === 0
        )
          return undefined;

        const totalItems = lastPage.TotalRecordCount;
        const accumulatedItems = pages.reduce(
          (acc, curr) => acc + (curr?.Items?.length || 0),
          0,
        );

        if (accumulatedItems < totalItems) {
          return lastPage?.Items?.length * pages.length;
        }
        return undefined;
      },
      initialPageParam: 0,
      enabled: !!api && !!user?.Id && !!library && !!libraryFilter,
    });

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
        pathname: "/(auth)/(tabs)/(libraries)/[libraryId]",
        params: { libraryId: item.Id! },
      });
    },
    [router],
  );

  // A playlist page can edit its playlist, as the music screen does. The
  // entry id is the row's own, which differs from the item id when the same
  // video is listed twice.
  const removeFromPlaylist = useRemoveFromPlaylist();
  const removePlaylistEntry = useCallback(
    (item: BaseItemDto) => {
      if (!libraryId) return;
      removeFromPlaylist.mutate({
        playlistId: libraryId,
        entryIds: [item.PlaylistItemId ?? item.Id!],
      });
    },
    [libraryId, removeFromPlaylist],
  );

  const grid = useCardGrid({
    items: flatData,
    columns: nrOfCols,
    enableActionSheet: true,
    onRemoveFromPlaylist:
      isPlaylistPage && !Platform.isTV ? removePlaylistEntry : undefined,
    onPressItem: activeTab === "playlists" ? openPlaylistAsGrid : undefined,
  });

  const renderTVItem = useCallback(
    (item: BaseItemDto) => {
      const handlePress = () => {
        if (item.Type === "Playlist") {
          router.push({
            pathname: "/(auth)/(tabs)/(libraries)/[libraryId]",
            params: { libraryId: item.Id! },
          });
          return;
        }
        const navTarget = getItemNavigation(item, "(libraries)");
        router.push(navTarget as any);
      };

      // Special rendering for Playlist items (square thumbnails)
      if (item.Type === "Playlist") {
        const playlistImageUrl = getItemImageUrl(api, item, "primary", {
          width: TV_PLAYLIST_SQUARE_SIZE,
        });

        return (
          <View
            key={item.Id}
            style={{
              width: TV_PLAYLIST_SQUARE_SIZE,
              alignItems: "center",
            }}
          >
            <TVFocusablePoster
              onPress={handlePress}
              onLongPress={() => showItemActions(item)}
            >
              <View
                style={{
                  width: TV_PLAYLIST_SQUARE_SIZE,
                  aspectRatio: 1,
                  borderRadius: 16,
                  overflow: "hidden",
                  backgroundColor: "#1a1a1a",
                }}
              >
                <Image
                  source={playlistImageUrl ? { uri: playlistImageUrl } : null}
                  style={{ width: "100%", height: "100%" }}
                  contentFit='cover'
                  cachePolicy='memory-disk'
                />
              </View>
            </TVFocusablePoster>
            <View style={{ marginTop: 12, alignItems: "center" }}>
              <Text
                numberOfLines={1}
                style={{
                  fontSize: typography.callout,
                  color: "#FFFFFF",
                  textAlign: "center",
                }}
              >
                {item.Name}
              </Text>
            </View>
          </View>
        );
      }

      return (
        <TVPosterCard
          key={item.Id}
          item={item}
          orientation='vertical'
          onPress={handlePress}
          onLongPress={() => showItemActions(item)}
          width={posterSizes.poster}
        />
      );
    },
    [router, showItemActions, api, typography],
  );

  const generalFilters = useFilterOptions();
  // The two language filters, described once for the mobile chips and the TV
  // buttons. Empty when the filters are not offered.
  const languageFilterEntries = useMemo(
    (): LanguageFilterEntry[] =>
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
            component: (
              <ResetFiltersButton
                libraryId={libraryId}
                defaultSortBy={defaultSortBy}
              />
            ),
          },
          {
            key: "genre",
            component: (
              <FilterButton
                className='mr-1'
                id={libraryId}
                queryKey='genreFilter'
                queryFn={async () => {
                  if (!api) return null;
                  const response = await getFilterApi(
                    api,
                  ).getQueryFiltersLegacy({
                    userId: user?.Id,
                    parentId: libraryId,
                  });
                  return response.data.Genres || [];
                }}
                set={setGenres}
                values={selectedGenres}
                title={t("library.filters.genres")}
                renderItemLabel={(item) => item.toString()}
              />
            ),
          },
          {
            key: "year",
            component: (
              <FilterButton
                className='mr-1'
                id={libraryId}
                queryKey='yearFilter'
                queryFn={async () => {
                  if (!api) return null;
                  const response = await getFilterApi(
                    api,
                  ).getQueryFiltersLegacy({
                    userId: user?.Id,
                    parentId: libraryId,
                  });
                  return response.data.Years || [];
                }}
                set={setYears}
                values={selectedYears}
                title={t("library.filters.years")}
                renderItemLabel={(item) => item.toString()}
              />
            ),
          },
          {
            key: "tags",
            component: (
              <FilterButton
                className='mr-1'
                id={libraryId}
                queryKey='tagsFilter'
                queryFn={async () => {
                  if (!api) return null;
                  const response = await getFilterApi(
                    api,
                  ).getQueryFiltersLegacy({
                    userId: user?.Id,
                    parentId: libraryId,
                  });
                  return response.data.Tags || [];
                }}
                set={setTags}
                values={selectedTags}
                title={t("library.filters.tags")}
                renderItemLabel={(item) => item.toString()}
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
                queryKey={filter.key}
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
      api,
      user?.Id,
      selectedGenres,
      setGenres,
      selectedYears,
      setYears,
      selectedTags,
      setTags,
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

  // Filter bar reset and its visibility, shared with the mobile
  // ResetFiltersButton so sort and order can't be forgotten on one path (they
  // used to be reset on neither).
  const { hasActiveFilters, resetAllFilters } = useFilterReset(
    libraryId,
    defaultSortBy,
  );

  // TV Filter options - with "All" option for clearable filters
  const tvGenreFilterOptions = useMemo(
    (): TVOptionItem<string>[] => [
      {
        label: t("library.filters.all"),
        value: "__all__",
        selected: selectedGenres.length === 0,
      },
      ...(tvGenreOptions || []).map((genre) => ({
        label: genre,
        value: genre,
        selected: selectedGenres.includes(genre),
      })),
    ],
    [tvGenreOptions, selectedGenres, t],
  );

  const tvYearFilterOptions = useMemo(
    (): TVOptionItem<string>[] => [
      {
        label: t("library.filters.all"),
        value: "__all__",
        selected: selectedYears.length === 0,
      },
      ...(tvYearOptions || []).map((year) => ({
        label: String(year),
        value: String(year),
        selected: selectedYears.includes(String(year)),
      })),
    ],
    [tvYearOptions, selectedYears, t],
  );

  const tvTagFilterOptions = useMemo(
    (): TVOptionItem<string>[] => [
      {
        label: t("library.filters.all"),
        value: "__all__",
        selected: selectedTags.length === 0,
      },
      ...(tvTagOptions || []).map((tag) => ({
        label: tag,
        value: tag,
        selected: selectedTags.includes(tag),
      })),
    ],
    [tvTagOptions, selectedTags, t],
  );

  const tvOfficialRatingFilterOptions = useMemo(
    (): TVOptionItem<string>[] => [
      {
        label: t("library.filters.all"),
        value: ALL_OPTION,
        selected: selectedOfficialRatings.length === 0,
      },
      ...officialRatings.map((rating) => ({
        label: rating,
        value: rating,
        selected: selectedOfficialRatings.includes(rating),
      })),
    ],
    [officialRatings, selectedOfficialRatings, t],
  );

  const tvSortByOptions = useMemo(
    (): TVOptionItem<SortByOption>[] =>
      sortOptions.map((option) => ({
        label: option.value,
        value: option.key,
        selected: sortBy[0] === option.key,
      })),
    [sortBy, sortOptions],
  );

  const tvSortOrderOptions = useMemo(
    (): TVOptionItem<SortOrderOption>[] =>
      sortOrderOptions.map((option) => ({
        label: option.value,
        value: option.key,
        selected: sortOrder[0] === option.key,
      })),
    [sortOrder],
  );

  const tvFilterByOptions = useMemo(
    (): TVOptionItem<string>[] => [
      {
        label: t("library.filters.all"),
        value: "__all__",
        selected: filterBy.length === 0,
      },
      ...generalFilters.map((option) => ({
        label: option.value,
        value: option.key,
        selected: filterBy.includes(option.key),
      })),
    ],
    [filterBy, generalFilters, t],
  );

  // TV: the filters, the sort and the letter jump each live in a sheet, so
  // the posters start right under one toolbar row.
  const [openTVSheet, setOpenTVSheet] = useState<TVSheetKind | null>(null);
  // The toolbar button a closed sheet hands the focus back to: each sheet is
  // opened by the action of the same name.
  const [tvFocusRequest, setTVFocusRequest] = useState<{
    key: TVSheetKind;
  } | null>(null);

  const tvFilterGroups = useMemo((): TVLibrarySheetGroup[] => {
    const all = t("library.filters.all");
    const labels = {
      all,
      count: (count: number) => t("library.filters.selected_count", { count }),
    };
    const group = (
      key: string,
      label: string,
      options: TVLibrarySheetGroup["options"],
      onSelect: (value: string) => void,
      multi = true,
    ): TVLibrarySheetGroup => ({
      key,
      label,
      options,
      onSelect,
      multi,
      summary: filterSummary(options, labels),
    });
    return [
      group("genres", t("library.filters.genres"), tvGenreFilterOptions, (v) =>
        setGenres(toggled(selectedGenres, v)),
      ),
      group("years", t("library.filters.years"), tvYearFilterOptions, (v) =>
        setYears(toggled(selectedYears, v)),
      ),
      group("tags", t("library.filters.tags"), tvTagFilterOptions, (v) =>
        setTags(toggled(selectedTags, v)),
      ),
      group(
        "officialRatings",
        t("library.filters.official_ratings"),
        tvOfficialRatingFilterOptions,
        (v) => setOfficialRatings(toggled(selectedOfficialRatings, v)),
      ),
      ...languageFilterEntries.map((filter) =>
        group(
          filter.key,
          filter.title,
          [
            {
              label: all,
              value: ALL_OPTION,
              selected: filter.selected.length === 0,
            },
            ...filter.options.map((option) => ({
              ...option,
              selected: filter.selected.includes(option.value),
            })),
          ],
          (v) => filter.set(toggled(filter.selected, v)),
        ),
      ),
      group(
        "filterBy",
        t("library.filters.filter_by"),
        tvFilterByOptions,
        // Through setFilter for "All" as well: it also clears what is saved
        // for this library, which the page puts back each time it regains
        // the focus, the moment this sheet closes included.
        (v) => setFilter(v === ALL_OPTION ? [] : [v as FilterByOption]),
        false,
      ),
    ];
  }, [
    t,
    tvGenreFilterOptions,
    tvYearFilterOptions,
    tvTagFilterOptions,
    tvOfficialRatingFilterOptions,
    tvFilterByOptions,
    languageFilterEntries,
    selectedGenres,
    selectedYears,
    selectedTags,
    selectedOfficialRatings,
    setGenres,
    setYears,
    setTags,
    setOfficialRatings,
    setFilter,
  ]);

  const buildTVSheet = useCallback(
    (kind: TVSheetKind): NonNullable<TVLibrarySheetState> => {
      const onClose = () => {
        setOpenTVSheet(null);
        setTVFocusRequest({ key: kind });
      };
      const picked = (options: TVLibrarySheetGroup["options"]) =>
        options.find((option) => option.selected)?.label ?? "";
      if (kind === "filters") {
        return {
          title: t("library.filters.title"),
          groups: tvFilterGroups,
          onReset: hasActiveFilters ? resetAllFilters : undefined,
          onClose,
        };
      }
      if (kind === "sort") {
        return {
          title: t("library.sort"),
          groups: [
            {
              key: "sortBy",
              label: t("library.filters.sort_by"),
              summary: picked(tvSortByOptions),
              options: tvSortByOptions,
              onSelect: (v) => setSortBy([v as SortByOption]),
            },
            {
              key: "sortOrder",
              label: t("library.filters.sort_order"),
              summary: picked(tvSortOrderOptions),
              options: tvSortOrderOptions,
              onSelect: (v) => setSortOrder([v as SortOrderOption]),
            },
          ],
          onClose,
        };
      }
      return {
        title: t("library.jump_to_letter"),
        groups: [
          {
            key: "letters",
            label: t("library.jump_to_letter"),
            summary: jumpLetter ?? "",
            compact: true,
            options: ALPHABET.map((letter) => ({
              label: letter,
              value: letter,
              selected: letter === jumpLetter,
            })),
            onSelect: jumpTo,
          },
        ],
        onClose,
      };
    },
    [
      t,
      tvFilterGroups,
      hasActiveFilters,
      resetAllFilters,
      tvSortByOptions,
      tvSortOrderOptions,
      setSortBy,
      setSortOrder,
      jumpLetter,
      jumpTo,
    ],
  );

  // Kept current while it is open, so a pick shows in the sheet at once.
  useEffect(() => {
    if (openTVSheet) store.set(tvLibrarySheetAtom, buildTVSheet(openTVSheet));
  }, [openTVSheet, buildTVSheet]);

  const showTVSheet = useCallback(
    (kind: TVSheetKind) => {
      setOpenTVSheet(kind);
      openSheet(buildTVSheet(kind));
    },
    [openSheet, buildTVSheet],
  );

  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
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
                onShuffle={shuffle}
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

  // With tabs the header stays mounted while a tab loads: replacing the whole
  // screen would drop the TV focus held by the tab that was just pressed. On
  // TV it stays mounted in any case: a filter picked in a sheet reloads the
  // list, and a toolbar mounted again hands the focus to its first button
  // instead of back to the one that opened the sheet.
  // Without its filters the query has not started, which is not an empty
  // library.
  if (
    isLibraryLoading ||
    !ownFilters ||
    (isLoading && !hasTabs && !Platform.isTV)
  )
    return (
      <View className='w-full h-full flex items-center justify-center'>
        <Loader />
      </View>
    );

  // Mobile return
  if (!Platform.isTV) {
    return (
      <>
        <FlashList
          key={`${orientation}|${filterSignature}|${jump?.serial ?? 0}`}
          style={{ opacity: isJumpLanding ? OUTGOING_LIST_OPACITY : 1 }}
          ListEmptyComponent={
            <View className='flex flex-col items-center justify-center h-full'>
              {isLoading ? (
                <Loader />
              ) : (
                <Text className='font-bold text-xl text-neutral-500'>
                  {t("library.no_results")}
                </Text>
              )}
            </View>
          }
          contentInsetAdjustmentBehavior='automatic'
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
            paddingBottom: 24,
            paddingLeft: insets.left,
            paddingRight: insets.right,
          }}
          ItemSeparatorComponent={() => (
            <View style={{ height: grid.rowGap }} />
          )}
        />
        {canJumpToLetter && (
          <AlphabetRail
            active={jumpLetter}
            onSelect={jumpTo}
            // Only iOS draws its bars over the list, a transparent header and
            // a floating tab bar. On Android the screen ends where they begin,
            // and clearing them again there left the rail centred too high.
            style={{
              top: Platform.OS === "ios" ? headerHeight : 0,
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
          />
        )}
      </>
    );
  }

  const tvActiveFilters = tvFilterGroups.filter((group) =>
    group.options.some(
      (option) => option.selected && option.value !== ALL_OPTION,
    ),
  );
  // A show library gets Upcoming and is never queueable, so the row stays
  // five buttons wide at most.
  const tvActions: TVLibraryToolbarAction[] = [
    ...(canQueue
      ? [
          {
            key: "play",
            icon: "play" as const,
            label: t("library.play_all"),
            onPress: playAll,
            disabled: isEmpty,
          },
          {
            key: "shuffle",
            icon: "shuffle" as const,
            label: t("player.shuffle"),
            onPress: shuffle,
            disabled: isEmpty,
          },
        ]
      : []),
    ...(showUpcoming
      ? [
          {
            key: "upcoming",
            icon: "calendar-outline" as const,
            label: t("upcoming.title"),
            onPress: openUpcoming,
          },
        ]
      : []),
    ...(canJumpToLetter
      ? [
          {
            key: "letters",
            icon: "text" as const,
            label: t("library.letters"),
            onPress: () => showTVSheet("letters"),
          },
        ]
      : []),
    {
      key: "sort",
      icon: "swap-vertical" as const,
      label: t("library.sort"),
      onPress: () => showTVSheet("sort"),
    },
    {
      key: "filters",
      icon: "funnel-outline" as const,
      label:
        tvActiveFilters.length > 0
          ? t("library.filters.title_count", { count: tvActiveFilters.length })
          : t("library.filters.title"),
      onPress: () => showTVSheet("filters"),
    },
  ];

  // TV return: one toolbar row, then the posters
  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{
        paddingTop: insets.top + 100,
        paddingBottom: insets.bottom + 60,
        paddingHorizontal: insets.left + TV_HORIZONTAL_PADDING,
      }}
      onScroll={({ nativeEvent }) => {
        // Load more when near bottom
        const { layoutMeasurement, contentOffset, contentSize } = nativeEvent;
        const isNearBottom =
          layoutMeasurement.height + contentOffset.y >=
          contentSize.height - 500;
        if (isNearBottom && hasNextPage && !isFetching) {
          fetchNextPage();
        }
      }}
      scrollEventThrottle={400}
    >
      <TVLibraryToolbar
        title={library?.Name ?? ""}
        tabs={
          hasTabs ? (
            <TVLibraryTabs
              tabs={tabs}
              activeTab={activeTab}
              onSelect={setActiveTab}
            />
          ) : undefined
        }
        actions={tvActions}
        actionsHidden={!hasFilterBar}
        focusRequest={tvFocusRequest}
        summary={tvActiveFilters
          .map((group) => `${group.label}: ${group.summary}`)
          .join("  ·  ")}
      />

      {/* Grid with flexWrap */}
      {isLoading ? null : flatData.length === 0 ? (
        <View
          style={{
            flex: 1,
            justifyContent: "center",
            alignItems: "center",
            paddingTop: 100,
          }}
        >
          <Text style={{ fontSize: typography.body, color: "#737373" }}>
            {t("library.no_results")}
          </Text>
        </View>
      ) : (
        // A focus guide as wide as the page: tvOS only moves the focus to what
        // lies straight ahead, and a short grid is narrower than the toolbar.
        //
        // trapFocusLeft/trapFocusRight: the tab bar (TVNavBar) centres its
        // tabs and makes each one focusable, so from the end of a grid
        // narrower than the tab bar (a single short row) Android's focus
        // search finds the outermost tab, and a left or right press left the
        // grid for it. Trapped, horizontal presses stay inside the grid; up
        // and down stay free for the toolbar and the tab bar.
        <TVFocusGuideView
          autoFocus
          trapFocusLeft
          trapFocusRight
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            justifyContent: "center",
            gap: TV_ITEM_GAP,
            opacity: isJumpLanding ? OUTGOING_LIST_OPACITY : 1,
          }}
        >
          {flatData.map((item) => renderTVItem(item))}
        </TVFocusGuideView>
      )}

      {/* Loading indicator */}
      {isFetching && (
        <View style={{ paddingVertical: 20 }}>
          <Loader />
        </View>
      )}
    </ScrollView>
  );
};

/** What the route shows for a link that does not name a library. */
const LibraryNotFound = () => {
  const { t } = useTranslation();
  const typography = useScaledTVTypography();
  return (
    <View className='w-full h-full flex items-center justify-center px-8'>
      {Platform.isTV ? (
        <Text style={{ fontSize: typography.body, color: "#737373" }}>
          {t("not_found.title")}
        </Text>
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
