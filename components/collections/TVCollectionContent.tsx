import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getFilterApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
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
import { TVPosterCard } from "@/components/tv/TVPosterCard";
import { useScaledTVPosterSizes } from "@/constants/TVPosterSizes";
import { getTVContentTop, TVPadding } from "@/constants/TVSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useTextSort } from "@/hooks/useTextSort";
import {
  type TVGridPagination,
  useTVGridPaging,
} from "@/hooks/useTVGridPaging";
import { useTVItemActionModal } from "@/hooks/useTVItemActionModal";
import { useTVOptionModal } from "@/hooks/useTVOptionModal";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import {
  genreFilterAtom,
  SortByOption,
  SortOrderOption,
  sortByAtom,
  sortOptionsFor,
  sortOrderAtom,
  sortOrderOptions,
  tagsFilterAtom,
  yearFilterAtom,
} from "@/utils/atoms/filters";
import type { TVOptionItem } from "@/utils/atoms/tvOptionModal";
import { resolveSortKey } from "@/utils/library/sortOption";

const TV_ITEM_GAP = 16;

const RowSeparator = () => <View style={{ height: 10 }} />;

type TVCollectionContentProps = {
  collectionId: string;
  collection: BaseItemDto | null | undefined;
  flatData: BaseItemDto[];
  resultKey: string;
  pagination: TVGridPagination;
  isLoading: boolean;
  loader?: React.ReactElement | null;
};

export function TVCollectionContent({
  collectionId,
  collection,
  flatData,
  resultKey,
  pagination,
  isLoading,
  loader = null,
}: TVCollectionContentProps) {
  const { t } = useTranslation();
  const typography = useScaledTVTypography();
  const insets = useSafeAreaInsets();
  const { poster: posterWidth } = useScaledTVPosterSizes();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const router = useRouter();
  const { showOptions } = useTVOptionModal();
  const { showItemActions } = useTVItemActionModal();
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const [selectedGenres, setSelectedGenres] = useAtom(genreFilterAtom);
  const [selectedYears, setSelectedYears] = useAtom(yearFilterAtom);
  const [selectedTags, setSelectedTags] = useAtom(tagsFilterAtom);
  const [sortBy, setSortBy] = useAtom(sortByAtom);
  const [sortOrder, setSortOrder] = useAtom(sortOrderAtom);
  const sortOptions = sortOptionsFor(collection?.CollectionType);
  const activeSortBy = resolveSortKey(sortBy[0], sortOptions);
  const { hasNextPage, isFetchNextPageError } = pagination;

  // TV Filter queries
  const sortNames = useTextSort();
  const { data: tvGenreOptions } = useQuery({
    queryKey: ["filters", "Genres", "tvGenreFilter", collectionId],
    queryFn: async () => {
      if (!api) return [];
      const response = await getFilterApi(api).getQueryFiltersLegacy({
        userId: user?.Id,
        parentId: collectionId,
      });
      return response.data.Genres || [];
    },
    select: sortNames,
    enabled: !!api && !!user?.Id && !!collectionId,
  });

  const { data: tvYearOptions } = useQuery({
    queryKey: ["filters", "Years", "tvYearFilter", collectionId],
    queryFn: async () => {
      if (!api) return [];
      const response = await getFilterApi(api).getQueryFiltersLegacy({
        userId: user?.Id,
        parentId: collectionId,
      });
      return response.data.Years || [];
    },
    enabled: !!api && !!user?.Id && !!collectionId,
  });

  const { data: tvTagOptions } = useQuery({
    queryKey: ["filters", "Tags", "tvTagFilter", collectionId],
    queryFn: async () => {
      if (!api) return [];
      const response = await getFilterApi(api).getQueryFiltersLegacy({
        userId: user?.Id,
        parentId: collectionId,
      });
      return response.data.Tags || [];
    },
    select: sortNames,
    enabled: !!api && !!user?.Id && !!collectionId,
  });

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

  if (isLoading) return loader;
  if (!collection) return null;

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
          <TVFocusGuideView
            autoFocus={
              Platform.OS === "ios" && !hasNextPage && row.isShortFinalRow
            }
            style={{ width: "100%", flexDirection: "row", overflow: "visible" }}
          >
            {row.items.map(renderTVItem)}
          </TVFocusGuideView>
        )}
        ItemSeparatorComponent={RowSeparator}
        ListHeaderComponent={filters}
        ListEmptyComponent={
          <View className='flex-1 items-center justify-center'>
            <Text
              className='font-bold text-neutral-500'
              style={{ fontSize: typography.body }}
            >
              {t("search.no_results")}
            </Text>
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
