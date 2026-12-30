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
} from "react-native";
import { View } from "react-native-css/components";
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
  SortByOption,
  SortOrderOption,
  sortByAtom,
  sortOrderAtom,
  sortOrderOptions,
  tagsFilterAtom,
  yearFilterAtom,
} from "@/utils/atoms/filters";
import type { TVOptionItem } from "@/utils/atoms/tvOptionModal";
import { leadsFilterList } from "@/utils/library/librarySheet";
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
    <T extends string>(params: {
      title: string;
      options: TVOptionItem<T>[];
      onSelect: (value: T) => void;
    }) =>
      openOptions({
        ...params,
        options: selectedFirst(params.options, leadsFilterList),
      }),
    [openOptions],
  );
  const { showItemActions } = useTVItemActionModal();
  const [selectedGenres, setSelectedGenres] = useAtom(genreFilterAtom);
  const [selectedYears, setSelectedYears] = useAtom(yearFilterAtom);
  const [selectedTags, setSelectedTags] = useAtom(tagsFilterAtom);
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

  const tvSortByOptions = useMemo(
    (): TVOptionItem<SortByOption>[] =>
      sortOptions.map((option) => ({
        label: option.value,
        value: option.key,
        selected: activeSortBy === option.key,
      })),
    [sortOptions, activeSortBy],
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

  // TV Filter handlers using navigation-based modal
  const handleShowGenreFilter = useCallback(() => {
    showOptions({
      title: t("library.filters.genres"),
      options: tvGenreFilterOptions,
      onSelect: (value: string) => {
        if (value === "__all__") {
          setSelectedGenres([]);
        } else if (selectedGenres.includes(value)) {
          setSelectedGenres(selectedGenres.filter((g) => g !== value));
        } else {
          setSelectedGenres([...selectedGenres, value]);
        }
      },
    });
  }, [showOptions, t, tvGenreFilterOptions, selectedGenres, setSelectedGenres]);

  const handleShowYearFilter = useCallback(() => {
    showOptions({
      title: t("library.filters.years"),
      options: tvYearFilterOptions,
      onSelect: (value: string) => {
        if (value === "__all__") {
          setSelectedYears([]);
        } else if (selectedYears.includes(value)) {
          setSelectedYears(selectedYears.filter((y) => y !== value));
        } else {
          setSelectedYears([...selectedYears, value]);
        }
      },
    });
  }, [showOptions, t, tvYearFilterOptions, selectedYears, setSelectedYears]);

  const handleShowTagFilter = useCallback(() => {
    showOptions({
      title: t("library.filters.tags"),
      options: tvTagFilterOptions,
      onSelect: (value: string) => {
        if (value === "__all__") {
          setSelectedTags([]);
        } else if (selectedTags.includes(value)) {
          setSelectedTags(selectedTags.filter((tag) => tag !== value));
        } else {
          setSelectedTags([...selectedTags, value]);
        }
      },
    });
  }, [showOptions, t, tvTagFilterOptions, selectedTags, setSelectedTags]);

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
  }, [setSelectedGenres, setSelectedYears, setSelectedTags]);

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
            ? `${selectedGenres.length} selected`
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
            ? `${selectedYears.length} selected`
            : t("library.filters.all")
        }
        onPress={handleShowYearFilter}
        hasActiveFilter={selectedYears.length > 0}
      />
      <TVFilterButton
        label={t("library.filters.tags")}
        value={
          selectedTags.length > 0
            ? `${selectedTags.length} selected`
            : t("library.filters.all")
        }
        onPress={handleShowTagFilter}
        hasActiveFilter={selectedTags.length > 0}
      />
      <TVFilterButton
        label={t("library.filters.sort_by")}
        value={sortOptions.find((o) => o.key === activeSortBy)?.value || ""}
        onPress={handleShowSortByFilter}
      />
      <TVFilterButton
        label={t("library.filters.sort_order")}
        value={
          sortOrderOptions.find((o) => o.key === sortOrder[0])?.value || ""
        }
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
