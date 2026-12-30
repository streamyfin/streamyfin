import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import { useFocusEffect, useNavigation } from "expo-router";
import { useAtomValue } from "jotai";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  BackHandler,
  FlatList,
  Platform,
  TVFocusGuideView,
  useWindowDimensions,
} from "react-native";
import { View } from "react-native-css/components";
import { Image } from "@/components/common/ServerImage";
import { Text } from "@/components/common/Text";
import { getItemNavigation } from "@/components/common/TouchableItemRouter";
import { Loader } from "@/components/Loader";
import { TVLibraryTabs } from "@/components/library/TVLibraryTabs";
import {
  TVLibraryToolbar,
  type TVLibraryToolbarAction,
} from "@/components/library/TVLibraryToolbar";
import { TVFocusablePoster } from "@/components/tv";
import { packTVRows } from "@/components/tv/packTVRows";
import { TVGridRetry } from "@/components/tv/TVGridRetry";
import { TVGridRow } from "@/components/tv/TVGridRow";
import { TVLoadError } from "@/components/tv/TVLoadError";
import { TVPosterCard } from "@/components/tv/TVPosterCard";
import { useScaledTVPosterSizes } from "@/constants/TVPosterSizes";
import { getTVContentTop } from "@/constants/TVSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import { useFilterReset } from "@/hooks/useFilterReset";
import type { useLibraryPlayQueue } from "@/hooks/useLibraryPlayQueue";
import type { useLibraryTabs } from "@/hooks/useLibraryTabs";
import { useOfficialRatingOptions } from "@/hooks/useOfficialRatingOptions";
import type { useQueryFilterOptions } from "@/hooks/useQueryFilterOptions";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import {
  type TVGridPagination,
  useTVGridPaging,
} from "@/hooks/useTVGridPaging";
import { useTVItemActionModal } from "@/hooks/useTVItemActionModal";
import { useTVLibrarySheet } from "@/hooks/useTVLibrarySheet";
import { useTVRetrying } from "@/hooks/useTVRetrying";
import { apiAtom } from "@/providers/JellyfinProvider";
import {
  type FilterByOption,
  type SortByOption,
  type SortOrderOption,
  sortOrderOptions,
  type useFilterOptions,
} from "@/utils/atoms/filters";
import {
  type TVLibrarySheetGroup,
  type TVLibrarySheetState,
  tvLibrarySheetAtom,
} from "@/utils/atoms/tvLibrarySheet";
import type { TVOptionItem } from "@/utils/atoms/tvOptionModal";
import { ALPHABET } from "@/utils/jellyfin/alphabetJump";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import type { LanguageFilterOption } from "@/utils/jellyfin/languageFilters";
import { keepsPlaylistOrder } from "@/utils/library/libraryItemsQuery";
import { ALL_OPTION, filterSummary } from "@/utils/library/librarySheet";
import { sortOptionsFor } from "@/utils/library/librarySortOptions";
import { libraryTabUsesFilterBar } from "@/utils/library/libraryTabs";
import { defaultSortFor } from "@/utils/library/sortOption";
import { withSelected } from "@/utils/selectedFirst";
import { store } from "@/utils/store";

const TV_ITEM_GAP = 20;
const TV_HORIZONTAL_PADDING = 60;
const TV_PLAYLIST_SQUARE_SIZE = 180;
const TV_BOTTOM_PADDING = 60;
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

type FilterControl<T = string> = [T[], (selection: T[]) => void];

interface Props {
  filterOptions: Omit<ReturnType<typeof useQueryFilterOptions>, "isLoaded">;
  libraryId: string;
  savedId: string;
  library: BaseItemDto | null | undefined;
  fromSeeAll?: string;
  ready: boolean;
  tabState: ReturnType<typeof useLibraryTabs>;
  flatData: BaseItemDto[];
  pagination: TVGridPagination &
    Pick<UseInfiniteQueryResult, "isLoading" | "isPlaceholderData">;
  resultKey: string;
  /** Names the list for Retry: the server's version alone does not change it. */
  retryKey: string;
  /** Set when the first page could not be loaded. */
  retryLoad?: () => void;
  filters: {
    genres: FilterControl;
    years: FilterControl;
    tags: FilterControl;
    officialRatings: FilterControl;
    languages: LanguageFilterEntry[];
    sortBy: FilterControl<SortByOption>;
    sortOrder: FilterControl<SortOrderOption>;
    filterBy: FilterControl<FilterByOption>;
    options: ReturnType<typeof useFilterOptions>;
  };
  queue?: Pick<ReturnType<typeof useLibraryPlayQueue>, "playAll" | "shuffle">;
  openUpcoming?: () => void;
  jumpLetter: string | null;
  jumpTo?: (letter: string) => void;
  posterOpacity: number;
}

export function TVLibraryContent({
  filterOptions: { genres, years, tags },
  libraryId,
  savedId,
  library,
  fromSeeAll,
  ready,
  tabState,
  flatData,
  pagination,
  resultKey,
  retryKey,
  retryLoad,
  filters,
  queue,
  openUpcoming,
  jumpLetter,
  jumpTo,
  posterOpacity,
}: Props) {
  const { tabs, activeTab, setActiveTab } = tabState;
  const hasTabs = tabs.length > 1;
  const hasFilterBar = libraryTabUsesFilterBar(activeTab);
  const {
    isLoading,
    isFetching,
    hasNextPage,
    isFetchNextPageError,
    isPlaceholderData,
  } = pagination;
  const {
    genres: [selectedGenres, setGenres],
    years: [selectedYears, setYears],
    tags: [selectedTags, setTags],
    officialRatings: [selectedOfficialRatings, setOfficialRatings],
    languages: languageFilterEntries,
    sortBy: [sortBy, setSortBy],
    sortOrder: [sortOrder, setSortOrder],
    filterBy: [filterBy, setFilter],
    options: generalFilters,
  } = filters;
  const sortOptions = sortOptionsFor(library?.CollectionType);
  const api = useAtomValue(apiAtom);
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const navigation = useNavigation();
  const typography = useScaledTVTypography();
  const posterSizes = useScaledTVPosterSizes();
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
      if (fromSeeAll !== "true") return;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        router.replace("/(auth)/(tabs)/(libraries)");
        return true;
      });
      return () => sub.remove();
    }, [fromSeeAll, router]),
  );
  const { showItemActions } = useTVItemActionModal();

  // If this See-All detail was deep-linked on top of the libraries index, collapse
  // the libraries stack to just this screen. Otherwise the stack is [index, detail],
  // which the native bottom tab reliably auto-pops back to the index (the detail
  // "bounces" to the library list ~0.5s after opening). With [detail] alone it stays
  // put, and Back is handled explicitly by the fromSeeAll interceptor above.
  const didCollapseRef = useRef(false);
  useEffect(() => {
    if (fromSeeAll !== "true" || didCollapseRef.current) return;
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

  // The TV sheet's ratings; the phone chip reads the same query itself (see
  // OfficialRatingsFilterButton). A saved pick the server no longer lists
  // still filters the grid, so it stays among the choices, where it can be
  // taken back.
  const officialRatingOptions = useOfficialRatingOptions(
    libraryId,
    library?.CollectionType,
    !!library,
  );
  const officialRatings = useMemo(
    () => withSelected(officialRatingOptions ?? [], selectedOfficialRatings),
    [officialRatingOptions, selectedOfficialRatings],
  );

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
    [router, showItemActions, api, typography, posterSizes.poster],
  );

  // Filter bar reset and its visibility, shared with the mobile
  // ResetFiltersButton so sort and order can't be forgotten on one path (they
  // used to be reset on neither).
  const { hasActiveFilters, resetAllFilters } = useFilterReset(
    savedId,
    sortOptions,
    defaultSortFor(library?.Type === "Playlist"),
  );

  // TV Filter options - with "All" option for clearable filters
  const tvGenreFilterOptions = useMemo(
    (): TVOptionItem<string>[] => [
      {
        label: t("library.filters.all"),
        value: "__all__",
        selected: selectedGenres.length === 0,
      },
      ...genres.map((genre) => ({
        label: genre,
        value: genre,
        selected: selectedGenres.includes(genre),
      })),
    ],
    [genres, selectedGenres, t],
  );

  const tvYearFilterOptions = useMemo(
    (): TVOptionItem<string>[] => [
      {
        label: t("library.filters.all"),
        value: "__all__",
        selected: selectedYears.length === 0,
      },
      ...years.map((year) => ({
        label: year,
        value: year,
        selected: selectedYears.includes(year),
      })),
    ],
    [years, selectedYears, t],
  );

  const tvTagFilterOptions = useMemo(
    (): TVOptionItem<string>[] => [
      {
        label: t("library.filters.all"),
        value: "__all__",
        selected: selectedTags.length === 0,
      },
      ...tags.map((tag) => ({
        label: tag,
        value: tag,
        selected: selectedTags.includes(tag),
      })),
    ],
    [tags, selectedTags, t],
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
            // A playlist on Default keeps its own order: no direction to pick.
            ...(keepsPlaylistOrder(library?.Type === "Playlist", sortBy[0])
              ? []
              : [
                  {
                    key: "sortOrder",
                    label: t("library.filters.sort_order"),
                    summary: picked(tvSortOrderOptions),
                    options: tvSortOrderOptions,
                    onSelect: (v: string) =>
                      setSortOrder([v as SortOrderOption]),
                  },
                ]),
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
            onSelect: (letter) => jumpTo?.(letter),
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

  const isEmpty = flatData.length === 0;
  const tvActiveFilters = tvFilterGroups.filter((group) =>
    group.options.some(
      (option) => option.selected && option.value !== ALL_OPTION,
    ),
  );
  // A show library gets Upcoming and is never queueable, so the row stays
  // five buttons wide at most.
  const tvActions: TVLibraryToolbarAction[] = [
    ...(queue
      ? [
          {
            key: "play",
            icon: "play" as const,
            label: t("library.play_all"),
            onPress: queue.playAll,
            disabled: isEmpty,
          },
          {
            key: "shuffle",
            icon: "shuffle" as const,
            label: t("player.shuffle"),
            onPress: queue.shuffle,
            disabled: isEmpty,
          },
        ]
      : []),
    ...(openUpcoming
      ? [
          {
            key: "upcoming",
            icon: "calendar-outline" as const,
            label: t("upcoming.title"),
            onPress: openUpcoming,
          },
        ]
      : []),
    ...(jumpTo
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

  const tvHorizontalPadding = insets.left + TV_HORIZONTAL_PADDING;
  const rows = useMemo(
    () =>
      packTVRows(
        flatData,
        windowWidth - 2 * tvHorizontalPadding,
        (item) =>
          item.Type === "Playlist"
            ? TV_PLAYLIST_SQUARE_SIZE
            : posterSizes.poster,
        TV_ITEM_GAP,
      ),
    [flatData, windowWidth, tvHorizontalPadding, posterSizes.poster],
  );

  const readyResults = ready && !isLoading && !isPlaceholderData;
  const listRef = useRef<FlatList<(typeof rows)[number]>>(null);
  const previousResultKey = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!readyResults || !listRef.current) return;
    if (
      previousResultKey.current !== undefined &&
      previousResultKey.current !== resultKey
    ) {
      listRef.current.scrollToOffset({ offset: 0, animated: false });
    }
    previousResultKey.current = resultKey;
  }, [readyResults, resultKey]);

  const { retry, ...pagingEvents } = useTVGridPaging(
    pagination,
    resultKey,
    flatData.length,
    readyResults,
  );

  const retrying = useTVRetrying(
    library ? retryKey : libraryId,
    !ready || isLoading,
    !!retryLoad,
  );
  // Retry has a spinner of its own.
  const showsFooterLoader = isFetching && !retrying;

  if (!ready && !retrying)
    return (
      <View className='w-full h-full flex items-center justify-center'>
        <Loader />
      </View>
    );

  const toolbar = (
    <TVLibraryToolbar
      // The focus was on Retry when the library was missing. Mounted again, the
      // toolbar asks for it, or it could leave the page along with Retry.
      key={library ? "loaded" : "missing"}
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
  );

  return (
    <TVFocusGuideView
      trapFocusLeft
      trapFocusRight
      style={{ flex: 1, width: "100%" }}
    >
      <FlatList
        ref={listRef}
        data={rows}
        keyExtractor={(row) => row.items[0].Id!}
        renderItem={({ item: row }) => (
          <TVGridRow
            autoFocus={
              Platform.OS === "ios" &&
              !hasNextPage &&
              (rows.length === 1 || row.isShortFinalRow)
            }
            style={{
              width: "100%",
              flexDirection: "row",
              justifyContent: "center",
              gap: TV_ITEM_GAP,
              overflow: "visible",
              opacity: posterOpacity,
            }}
          >
            {row.items.map(renderTVItem)}
          </TVGridRow>
        )}
        ItemSeparatorComponent={RowSeparator}
        ListHeaderComponent={toolbar}
        ListEmptyComponent={
          retryLoad || retrying ? (
            <TVLoadError onRetry={retryLoad} retrying={retrying} />
          ) : isLoading ? undefined : (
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
          )
        }
        // The loading indicator uses the same space as the bottom padding.
        ListFooterComponent={
          isFetchNextPageError ? (
            <TVGridRetry onRetry={retry} />
          ) : showsFooterLoader ? (
            <Loader style={{ height: TV_BOTTOM_PADDING }} />
          ) : undefined
        }
        removeClippedSubviews={false}
        initialNumToRender={3}
        maxToRenderPerBatch={2}
        windowSize={5}
        // The TV list's unstyled focus wrapper gives a flexed list zero height.
        style={{ height: windowHeight }}
        contentInsetAdjustmentBehavior='never'
        contentContainerStyle={{
          paddingTop: getTVContentTop(insets.top),
          paddingBottom:
            insets.bottom + (showsFooterLoader ? 0 : TV_BOTTOM_PADDING),
          paddingHorizontal: tvHorizontalPadding,
        }}
        {...pagingEvents}
      />
    </TVFocusGuideView>
  );
}

const RowSeparator = () => <View style={{ height: TV_ITEM_GAP }} />;

export function TVLibraryNotFound() {
  const { t } = useTranslation();
  const typography = useScaledTVTypography();
  return (
    <Text style={{ fontSize: typography.body, color: "#737373" }}>
      {t("not_found.title")}
    </Text>
  );
}
