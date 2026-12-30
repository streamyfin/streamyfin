import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useAtom } from "jotai";
import type React from "react";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  FlatList,
  Platform,
  TVFocusGuideView,
  useWindowDimensions,
  View,
} from "react-native";
import { Text } from "@/components/common/Text";
import { getItemNavigation } from "@/components/common/TouchableItemRouter";
import { TVFilterButton } from "@/components/tv";
import { packTVRows } from "@/components/tv/packTVRows";
import { TVGridRetry } from "@/components/tv/TVGridRetry";
import { TVGridRow } from "@/components/tv/TVGridRow";
import { TVLoadError } from "@/components/tv/TVLoadError";
import { TVPosterCard } from "@/components/tv/TVPosterCard";
import { useScaledTVPosterSizes } from "@/constants/TVPosterSizes";
import { getTVContentTop, TVPadding } from "@/constants/TVSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import type { useQueryFilterOptions } from "@/hooks/useQueryFilterOptions";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import {
  type TVGridPagination,
  useTVGridPaging,
} from "@/hooks/useTVGridPaging";
import { useTVItemActionModal } from "@/hooks/useTVItemActionModal";
import { useTVOptionModal } from "@/hooks/useTVOptionModal";
import { useTVRetrying } from "@/hooks/useTVRetrying";
import {
  genreFilterAtom,
  matchAllAtom,
  optionLabel,
  SortByOption,
  SortOrderOption,
  sortByAtom,
  sortOrderAtom,
  sortOrderOptions,
  tagsFilterAtom,
  yearFilterAtom,
} from "@/utils/atoms/filters";
import type { TVOptionItem } from "@/utils/atoms/tvOptionModal";
import {
  type MatchList,
  withMatchAll,
} from "@/utils/library/libraryItemsQuery";
import { toggled } from "@/utils/library/librarySheet";
import { sortOptionsFor } from "@/utils/library/librarySortOptions";
import { resolveSortKey } from "@/utils/library/sortOption";
import { selectedFirst } from "@/utils/selectedFirst";

const TV_ITEM_GAP = 16;

const RowSeparator = () => <View style={{ height: 10 }} />;

type TVCollectionContentProps = {
  filterOptions: Omit<ReturnType<typeof useQueryFilterOptions>, "isLoaded">;
  collection: BaseItemDto | null | undefined;
  flatData: BaseItemDto[];
  resultKey: string;
  /** Names the list for Retry: the server's version alone does not change it. */
  retryKey: string;
  pagination: TVGridPagination;
  isLoading: boolean;
  /** Set when the collection or its first page is missing. */
  retryLoad?: () => void;
  loader?: React.ReactElement | null;
};

export function TVCollectionContent({
  filterOptions: { genres, years, tags },
  collection,
  flatData,
  resultKey,
  retryKey,
  pagination,
  isLoading,
  retryLoad,
  loader = null,
}: TVCollectionContentProps) {
  const { t } = useTranslation();
  const typography = useScaledTVTypography();
  const insets = useSafeAreaInsets();
  const { poster: posterWidth } = useScaledTVPosterSizes();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const router = useRouter();
  const { showOptions: openOptions } = useTVOptionModal();
  // The modal keeps the options it is handed, so the order is the opening one.
  const showOptions = useCallback(
    <T,>({
      title,
      settings = [],
      options,
      onSelect,
    }: {
      title: string;
      /** Always in front of the options. */
      settings?: TVOptionItem<T>[];
      options: TVOptionItem<T>[];
      onSelect: (value: T) => void;
    }) =>
      openOptions({
        title,
        options: [
          ...settings,
          ...selectedFirst(options, ({ selected }) => selected),
        ],
        onSelect,
      }),
    [openOptions],
  );
  const { showItemActions } = useTVItemActionModal();
  const [selectedGenres, setSelectedGenres] = useAtom(genreFilterAtom);
  const [selectedYears, setSelectedYears] = useAtom(yearFilterAtom);
  const [selectedTags, setSelectedTags] = useAtom(tagsFilterAtom);
  const [matchAll, setMatchAll] = useAtom(matchAllAtom);
  const toggleMatchAll = useCallback(
    (list: MatchList) =>
      setMatchAll((current) =>
        withMatchAll(current, list, !current.includes(list)),
      ),
    [setMatchAll],
  );
  const [sortBy, setSortBy] = useAtom(sortByAtom);
  const [sortOrder, setSortOrder] = useAtom(sortOrderAtom);
  const sortOptions = sortOptionsFor(collection?.CollectionType);
  const activeSortBy = resolveSortKey(sortBy[0], sortOptions);
  const { hasNextPage, isFetchNextPageError } = pagination;
  const retrying = useTVRetrying(
    collection ? retryKey : "collection",
    isLoading,
    !!retryLoad,
  );

  const rows = useMemo(
    () =>
      packTVRows(
        flatData,
        windowWidth - 2 * TVPadding.scale,
        () => posterWidth + TV_ITEM_GAP,
      ),
    [flatData, windowWidth, posterWidth],
  );

  const { retry, ...pagingEvents } = useTVGridPaging(
    pagination,
    resultKey,
    flatData.length,
    !isLoading && !!collection,
  );

  const renderTVItem = useCallback(
    (item: BaseItemDto) => {
      const handlePress = () => {
        const navTarget = getItemNavigation(item, "(home)");
        router.push(navTarget as any);
      };

      return (
        <View
          key={item.Id}
          style={{
            marginRight: TV_ITEM_GAP,
            marginBottom: TV_ITEM_GAP,
          }}
        >
          <TVPosterCard
            item={item}
            orientation='vertical'
            onPress={handlePress}
            onLongPress={() => showItemActions(item)}
            width={posterWidth}
          />
        </View>
      );
    },
    [router, showItemActions, posterWidth],
  );

  // TV Filter options
  const tvGenreFilterOptions = useMemo(
    (): TVOptionItem<string>[] =>
      genres.map((genre) => ({
        label: genre,
        value: genre,
        selected: selectedGenres.includes(genre),
      })),
    [genres, selectedGenres],
  );

  const tvYearFilterOptions = useMemo(
    (): TVOptionItem<string>[] =>
      years.map((year) => ({
        label: year,
        value: year,
        selected: selectedYears.includes(year),
      })),
    [years, selectedYears],
  );

  const tvTagFilterOptions = useMemo(
    (): TVOptionItem<string>[] =>
      tags.map((tag) => ({
        label: tag,
        value: tag,
        selected: selectedTags.includes(tag),
      })),
    [tags, selectedTags],
  );

  const tvSortByOptions = useMemo(
    (): TVOptionItem<SortByOption>[] =>
      sortOptions.map((option) => ({
        label: t(option.labelKey),
        value: option.key,
        selected: activeSortBy === option.key,
      })),
    [sortOptions, activeSortBy, t],
  );

  const tvSortOrderOptions = useMemo(
    (): TVOptionItem<SortOrderOption>[] =>
      sortOrderOptions.map((option) => ({
        label: t(option.labelKey),
        value: option.key,
        selected: sortOrder[0] === option.key,
      })),
    [sortOrder, t],
  );

  // TV Filter handlers using navigation-based modal

  // The value of a filter's card is what it does. "All" and "Match all" stand
  // among names from the server, which can be any text.
  const showFilter = useCallback(
    (
      title: string,
      options: TVOptionItem<string>[],
      [picks, setPicks]: [string[], (picks: string[]) => void],
      /** Given where the viewer can set how the picks combine. */
      list?: MatchList,
    ) =>
      showOptions<() => void>({
        title,
        settings: [
          {
            label: t("library.filters.all"),
            value: () => setPicks([]),
            selected: picks.length === 0,
          },
          ...(list
            ? [
                {
                  label: t("library.filters.match_all"),
                  value: () => toggleMatchAll(list),
                  selected: matchAll.includes(list),
                },
              ]
            : []),
        ],
        options: options.map((option) => ({
          ...option,
          value: () => setPicks(toggled(picks, option.value)),
        })),
        onSelect: (apply) => apply(),
      }),
    [showOptions, t, matchAll, toggleMatchAll],
  );

  const handleShowGenreFilter = useCallback(() => {
    showFilter(
      t("library.filters.genres"),
      tvGenreFilterOptions,
      [selectedGenres, setSelectedGenres],
      "genres",
    );
  }, [showFilter, t, tvGenreFilterOptions, selectedGenres, setSelectedGenres]);

  const handleShowYearFilter = useCallback(() => {
    showFilter(t("library.filters.years"), tvYearFilterOptions, [
      selectedYears,
      setSelectedYears,
    ]);
  }, [showFilter, t, tvYearFilterOptions, selectedYears, setSelectedYears]);

  const handleShowTagFilter = useCallback(() => {
    showFilter(
      t("library.filters.tags"),
      tvTagFilterOptions,
      [selectedTags, setSelectedTags],
      "tags",
    );
  }, [showFilter, t, tvTagFilterOptions, selectedTags, setSelectedTags]);

  const handleShowSortByFilter = useCallback(() => {
    showOptions({
      title: t("library.filters.sort_by"),
      options: tvSortByOptions,
      onSelect: (value: SortByOption) => {
        setSortBy([value]);
      },
    });
  }, [showOptions, t, tvSortByOptions, setSortBy]);

  const handleShowSortOrderFilter = useCallback(() => {
    showOptions({
      title: t("library.filters.sort_order"),
      options: tvSortOrderOptions,
      onSelect: (value: SortOrderOption) => {
        setSortOrder([value]);
      },
    });
  }, [showOptions, t, tvSortOrderOptions, setSortOrder]);

  // TV filter bar state
  const hasActiveFilters =
    selectedGenres.length > 0 ||
    selectedYears.length > 0 ||
    selectedTags.length > 0;

  const resetAllFilters = useCallback(() => {
    setSelectedGenres([]);
    setSelectedYears([]);
    setSelectedTags([]);
    setMatchAll([]);
  }, [setSelectedGenres, setSelectedYears, setSelectedTags, setMatchAll]);

  if (!collection) {
    if (isLoading && !retrying) return loader;
    return retryLoad ? (
      <TVLoadError
        onRetry={retryLoad}
        retrying={retrying}
        hasTVPreferredFocus
      />
    ) : null;
  }

  const filters = (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "nowrap",
        paddingBottom: 28,
        gap: 12,
      }}
    >
      {hasActiveFilters && (
        <TVFilterButton
          label=''
          value={t("library.filters.reset")}
          onPress={resetAllFilters}
          hasActiveFilter
        />
      )}
      <TVFilterButton
        label={t("library.filters.genres")}
        value={
          selectedGenres.length > 0
            ? t("library.filters.selected_count", {
                count: selectedGenres.length,
              })
            : t("library.filters.all")
        }
        onPress={handleShowGenreFilter}
        hasTVPreferredFocus={!hasActiveFilters}
        hasActiveFilter={selectedGenres.length > 0}
      />
      <TVFilterButton
        label={t("library.filters.years")}
        value={
          selectedYears.length > 0
            ? t("library.filters.selected_count", {
                count: selectedYears.length,
              })
            : t("library.filters.all")
        }
        onPress={handleShowYearFilter}
        hasActiveFilter={selectedYears.length > 0}
      />
      <TVFilterButton
        label={t("library.filters.tags")}
        value={
          selectedTags.length > 0
            ? t("library.filters.selected_count", {
                count: selectedTags.length,
              })
            : t("library.filters.all")
        }
        onPress={handleShowTagFilter}
        hasActiveFilter={selectedTags.length > 0}
      />
      <TVFilterButton
        label={t("library.filters.sort_by")}
        value={optionLabel(sortOptions, activeSortBy, t)}
        onPress={handleShowSortByFilter}
      />
      <TVFilterButton
        label={t("library.filters.sort_order")}
        value={optionLabel(sortOrderOptions, sortOrder[0], t)}
        onPress={handleShowSortOrderFilter}
      />
    </View>
  );

  return (
    <TVFocusGuideView
      trapFocusLeft
      trapFocusRight
      style={{ flex: 1, width: "100%" }}
    >
      <FlatList
        data={rows}
        keyExtractor={(row) => row.items[0].Id!}
        renderItem={({ item: row }) => (
          <TVGridRow
            autoFocus={
              Platform.OS === "ios" && !hasNextPage && row.isShortFinalRow
            }
            style={{ width: "100%", flexDirection: "row", overflow: "visible" }}
          >
            {row.items.map(renderTVItem)}
          </TVGridRow>
        )}
        ItemSeparatorComponent={RowSeparator}
        ListHeaderComponent={filters}
        // The loader takes the grid's place only: the option sheet closes while
        // a new filter loads, and the focus needs a filter button to land on.
        ListEmptyComponent={
          <View className='flex-1 items-center justify-center'>
            {isLoading && !retrying ? (
              loader
            ) : retryLoad ? (
              <TVLoadError onRetry={retryLoad} retrying={retrying} />
            ) : (
              <Text
                className='font-bold text-neutral-500'
                style={{ fontSize: typography.body }}
              >
                {t("search.no_results")}
              </Text>
            )}
          </View>
        }
        ListFooterComponent={
          isFetchNextPageError ? <TVGridRetry onRetry={retry} /> : undefined
        }
        removeClippedSubviews={false}
        initialNumToRender={3}
        maxToRenderPerBatch={2}
        windowSize={5}
        // The TV list's unstyled focus wrapper gives a flexed list zero height.
        style={{ height: windowHeight }}
        contentInsetAdjustmentBehavior='never'
        contentContainerStyle={{
          flexGrow: 1,
          paddingTop: getTVContentTop(insets.top),
          paddingBottom: insets.bottom + 60,
          paddingHorizontal: TVPadding.scale,
        }}
        {...pagingEvents}
      />
    </TVFocusGuideView>
  );
}
