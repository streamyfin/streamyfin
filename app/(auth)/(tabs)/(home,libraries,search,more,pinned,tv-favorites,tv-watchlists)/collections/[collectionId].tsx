import type {
  BaseItemDto,
  BaseItemDtoQueryResult,
  ItemSortBy,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import {
  type QueryClient,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
} from "expo-router";
import { useAtom, useSetAtom } from "jotai";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FlatList, Platform, View } from "react-native";
import { posterGridColumns } from "@/components/cards/posterGridColumns";
import { useCardGrid } from "@/components/cards/useCardGrid";
import { TVCollectionContent } from "@/components/collections/TVCollectionContent";
import { ResultsFlashList } from "@/components/common/ResultsFlashList";
import { Text } from "@/components/common/Text";
import { FilterButton } from "@/components/filters/FilterButton";
import { ResetFiltersButton } from "@/components/filters/ResetFiltersButton";
import { Loader } from "@/components/Loader";
import { GridRetry } from "@/components/library/GridRetry";
import { useLibraryFilters, useScreenFilter } from "@/hooks/useLibraryFilters";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import { useQueryFilterOptions } from "@/hooks/useQueryFilterOptions";
import { useServerVersion } from "@/hooks/useServerVersion";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import {
  audioLanguageFilterAtom,
  filterOwnerAtom,
  genreFilterAtom,
  matchAllAtom,
  officialRatingFilterAtom,
  SortByOption,
  SortOrderOption,
  sortByAtom,
  sortOrderAtom,
  sortOrderOptions,
  subtitleLanguageFilterAtom,
  tagsFilterAtom,
  yearFilterAtom,
} from "@/utils/atoms/filters";
import { nextStartIndex } from "@/utils/jellyfin/search";
import { fetchLibraryItems } from "@/utils/library/fetchLibraryItems";
import { serverSortBy, withMatchAll } from "@/utils/library/libraryItemsQuery";
import { sortOptionsFor } from "@/utils/library/librarySortOptions";
import { resolveSortKey } from "@/utils/library/sortOption";

// What a page shows before it holds the filter atoms for the first time.
const NO_PICKS: never[] = [];

const CollectionLoader = () => (
  <View className='w-full h-full flex items-center justify-center'>
    <Loader />
  </View>
);

const page: React.FC = () => {
  const searchParams = useLocalSearchParams();
  const { collectionId } = searchParams as { collectionId: string };

  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const filterOptions = useQueryFilterOptions(collectionId);
  const serverVersion = useServerVersion();
  const navigation = useNavigation();
  const { width: windowWidth } = usePageDimensions();

  const { t } = useTranslation();

  // This page's own picks, kept while another screen holds the shared atoms.
  // The atoms themselves are only written through the setters below.
  const filters = useLibraryFilters(collectionId);
  const selectedGenres = filters?.genres ?? NO_PICKS;
  const selectedYears = filters?.years ?? NO_PICKS;
  const selectedTags = filters?.tags ?? NO_PICKS;
  const matchAll = filters?.matchAll ?? NO_PICKS;
  const matchAllChosen = filters?.matchAllChosen ?? NO_PICKS;
  const sortBy = filters?.sortBy ?? NO_PICKS;
  const sortOrder = filters?.sortOrder ?? NO_PICKS;
  const [, setSelectedGenres] = useScreenFilter(genreFilterAtom, collectionId);
  const [, setSelectedYears] = useScreenFilter(yearFilterAtom, collectionId);
  const [, setSelectedTags] = useScreenFilter(tagsFilterAtom, collectionId);
  const [, setMatchAll] = useScreenFilter(matchAllAtom, collectionId);
  // Setter only: reading the atom would re-render this screen on every rating
  // picked in a library.
  const setSelectedOfficialRatings = useSetAtom(officialRatingFilterAtom);
  const [, setSelectedAudioLanguages] = useAtom(audioLanguageFilterAtom);
  const [, setSelectedSubtitleLanguages] = useAtom(subtitleLanguageFilterAtom);
  const [, setSortBy] = useScreenFilter(sortByAtom, collectionId);
  const [, setSortOrder] = useScreenFilter(sortOrderAtom, collectionId);
  const setFilterOwner = useSetAtom(filterOwnerAtom);
  // Whether the collection has opened on its own sort yet. Until then the
  // filters hold the last screen's, and after it they are the viewer's.
  const [hasOwnFilters, setHasOwnFilters] = useState(false);

  const { data: collection, isLoading: isCollectionLoading } = useQuery({
    queryKey: ["collection", collectionId],
    queryFn: async () => {
      if (!api) return null;
      const response = await getLibraryApi(api).getItem({
        itemId: collectionId,
        userId: user?.Id,
      });
      const data = response.data;
      return data;
    },
    enabled: !!api && !!user?.Id && !!collectionId,
    staleTime: 60 * 1000,
  });

  // A box set has no collection type, a view of a Shows library does. The sort
  // atoms are shared between screens, so a key picked elsewhere can be missing
  // from this list; it then shows and sorts as Name, not as an empty label.
  // Covered by utils/library/sortOption.test.ts; the server key the request
  // sends (serverSortBy) by utils/library/libraryItemsQuery.test.ts.
  const sortOptions = sortOptionsFor(collection?.CollectionType);
  const activeSortBy = resolveSortKey(sortBy[0], sortOptions);
  const activeSortByValues = useMemo(() => [activeSortBy], [activeSortBy]);

  // Read by the focus effect, which must not run again for each change: it
  // writes the atoms, so on a first open it would never settle.
  const keptFilters = useRef(filters);
  useEffect(() => {
    keptFilters.current = filters;
  }, [filters]);

  // On focus rather than on mount: the filter atoms are global, so a library
  // opened on top of this screen overwrites them while it stays mounted.
  useFocusEffect(
    useCallback(() => {
      navigation.setOptions({ title: collection?.Name || "" });
      // The atoms are this collection's now: a library mounted underneath
      // keeps its own selection instead of following this one. First, since
      // the setters below only write what is this collection's.
      setFilterOwner(collectionId);
      // Not offered here, but the shared reset button counts them as active.
      setSelectedOfficialRatings([]);
      setSelectedAudioLanguages([]);
      setSelectedSubtitleLanguages([]);

      // Back from a title, or fetched again: a screen opened on top may have
      // written its own selection into the atoms since.
      const kept = keptFilters.current;
      if (hasOwnFilters && kept) {
        setSelectedGenres(kept.genres);
        setSelectedYears(kept.years);
        setSelectedTags(kept.tags);
        setMatchAll(kept.matchAllChosen);
        setSortBy(kept.sortBy);
        setSortOrder(kept.sortOrder);
        return;
      }

      setSortOrder([SortOrderOption.Ascending]);
      // A collection opens on a clean slate: without this the last library's
      // selection bleeds in (libraries keep their own per-library memory).
      setSelectedGenres([]);
      setSelectedYears([]);
      setSelectedTags([]);
      setMatchAll([]);

      if (!collection) return;

      // Convert the DisplayOrder to SortByOption
      const displayOrder = collection.DisplayOrder as ItemSortBy;
      const sortByOption = displayOrder
        ? SortByOption[displayOrder as keyof typeof SortByOption] ||
          SortByOption.PremiereDate
        : SortByOption.PremiereDate;

      setSortBy([sortByOption]);
      setHasOwnFilters(true);
    }, [
      navigation,
      collection,
      setSortOrder,
      setSortBy,
      setSelectedGenres,
      setSelectedYears,
      setSelectedTags,
      setMatchAll,
      setSelectedOfficialRatings,
      setSelectedAudioLanguages,
      setSelectedSubtitleLanguages,
      setFilterOwner,
      collectionId,
      hasOwnFilters,
    ]),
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
      if (!api || !collection) return null;

      return fetchLibraryItems({
        api,
        client,
        signal,
        request: {
          userId: user?.Id,
          parentId: collectionId,
          limit: Platform.isTV ? 36 : 18,
          startIndex: pageParam,
          // Set one ordering at a time. As collections do not work with correctly with multiple.
          sortBy: [
            serverSortBy(
              activeSortBy,
              collection.CollectionType,
              serverVersion,
            ),
          ],
          sortOrder: [sortOrder[0]],
          fields: [
            "ItemCounts",
            "PrimaryImageAspectRatio",
            "CanDelete",
            "MediaSourceCount",
          ],
          // true is needed for merged versions
          recursive: collection.Type !== "BoxSet",
          genres: selectedGenres,
          tags: selectedTags,
          matchAll,
          years: selectedYears.map((year) => Number.parseInt(year, 10)),
          includeItemTypes: ["Movie", "Series", "Season"],
        },
      });
    },
    [
      api,
      user?.Id,
      collection,
      collectionId,
      selectedGenres,
      selectedYears,
      selectedTags,
      matchAll,
      activeSortBy,
      sortOrder,
      serverVersion,
    ],
  );

  // The phone's lists hand back how their picks combine together with them,
  // so that closing one asks the server once.
  const setGenres = useCallback(
    (genres: string[], all?: boolean) => {
      setSelectedGenres(genres);
      if (all === undefined) return;
      setMatchAll((current) => withMatchAll(current, "genres", all));
    },
    [setSelectedGenres, setMatchAll],
  );
  const setTags = useCallback(
    (tags: string[], all?: boolean) => {
      setSelectedTags(tags);
      if (all === undefined) return;
      setMatchAll((current) => withMatchAll(current, "tags", all));
    },
    [setSelectedTags, setMatchAll],
  );

  const resultKey = [
    collectionId,
    selectedGenres,
    selectedYears,
    selectedTags,
    matchAll,
    activeSortBy,
    sortOrder,
  ];
  const itemsQueryKey = [
    "collection-items",
    ...resultKey,
    // Which sort key goes to the server can depend on its version.
    serverVersion,
  ];
  const pagination = useInfiniteQuery({
    queryKey: itemsQueryKey,
    queryFn: fetchItems,
    getNextPageParam: (_lastPage, pages) => nextStartIndex(pages),
    initialPageParam: 0,
    enabled: !!api && !!user?.Id && !!collection && hasOwnFilters,
  });

  const { data, fetchNextPage, hasNextPage, isFetchNextPageError, isLoading } =
    pagination;

  const flatData = useMemo(() => {
    return (
      (data?.pages.flatMap((p) => p?.Items).filter(Boolean) as BaseItemDto[]) ||
      []
    );
  }, [data]);

  const nrOfCols = posterGridColumns(windowWidth);
  const grid = useCardGrid({
    items: flatData,
    columns: nrOfCols,
    enableActionSheet: true,
  });

  // An element, never a component: the list would build a new one, chips and
  // all, each time a value it shows changes. Kept, so that the chips are not
  // drawn again each time the page is.
  const filterBar = useMemo(
    () => (
      <FlatList
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{
          display: "flex",
          paddingHorizontal: 15,
          paddingVertical: 16,
          flexDirection: "row",
        }}
        extraData={[
          selectedGenres,
          selectedYears,
          selectedTags,
          sortBy,
          sortOrder,
        ]}
        data={[
          {
            key: "reset",
            component: (
              <ResetFiltersButton
                libraryId={collectionId}
                sortOptions={sortOptions}
              />
            ),
          },
          {
            key: "genre",
            component: (
              <FilterButton
                className='mr-1'
                id={collectionId}
                options={filterOptions.genres}
                set={setGenres}
                values={selectedGenres}
                title={t("library.filters.genres")}
                renderItemLabel={(item) => item.toString()}
                multiple
                matchAll={matchAllChosen.includes("genres")}
              />
            ),
          },
          {
            key: "year",
            component: (
              <FilterButton
                className='mr-1'
                id={collectionId}
                options={filterOptions.years}
                set={setSelectedYears}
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
                id={collectionId}
                options={filterOptions.tags}
                set={setTags}
                values={selectedTags}
                title={t("library.filters.tags")}
                renderItemLabel={(item) => item.toString()}
                multiple
                matchAll={matchAllChosen.includes("tags")}
              />
            ),
          },
          {
            key: "sortBy",
            component: (
              <FilterButton
                className='mr-1'
                id={collectionId}
                queryKey={`sortBy:${collection?.CollectionType ?? ""}`}
                queryFn={async () => sortOptions.map((s) => s.key)}
                set={setSortBy}
                values={activeSortByValues}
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
                id={collectionId}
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
        ]}
        renderItem={({ item }) => item.component}
        keyExtractor={(item) => item.key}
      />
    ),
    [
      collectionId,
      collection?.CollectionType,
      filterOptions,
      selectedGenres,
      setGenres,
      selectedYears,
      setSelectedYears,
      selectedTags,
      setTags,
      matchAllChosen,
      sortBy,
      setSortBy,
      sortOptions,
      activeSortByValues,
      sortOrder,
      setSortOrder,
      t,
    ],
  );

  if (Platform.isTV) {
    return (
      <TVCollectionContent
        filterOptions={filterOptions}
        collection={collection}
        flatData={flatData}
        pagination={pagination}
        resultKey={JSON.stringify(itemsQueryKey)}
        isLoading={
          isLoading || isCollectionLoading || (!!collection && !hasOwnFilters)
        }
        loader={<CollectionLoader />}
      />
    );
  }

  if (isCollectionLoading) return <CollectionLoader />;
  if (!collection) return null;
  // Only as the page opens. While a pick loads, the filter bar stays mounted
  // above the list's own loader.
  if (!hasOwnFilters) return <CollectionLoader />;

  return (
    <>
      <ResultsFlashList
        resultKey={JSON.stringify(resultKey)}
        ListEmptyComponent={
          <View className='flex flex-col items-center justify-center h-full'>
            {isLoading ? (
              <Loader />
            ) : (
              <Text className='font-bold text-xl text-neutral-500'>
                {t("search.no_results")}
              </Text>
            )}
          </View>
        }
        extraData={[
          selectedGenres,
          selectedYears,
          selectedTags,
          sortBy,
          sortOrder,
        ]}
        contentInsetAdjustmentBehavior='automatic'
        data={grid.data}
        renderItem={grid.renderItem}
        keyExtractor={grid.keyExtractor}
        numColumns={nrOfCols}
        onEndReached={() => {
          if (hasNextPage) {
            fetchNextPage();
          }
        }}
        onEndReachedThreshold={0.5}
        ListFooterComponent={
          isFetchNextPageError ? (
            <GridRetry
              // Read here only: the page is drawn again for whatever it reads.
              isRetrying={pagination.isFetchingNextPage}
              onRetry={() => void fetchNextPage({ cancelRefetch: false })}
            />
          ) : undefined
        }
        ListHeaderComponent={filterBar}
        contentContainerStyle={{ paddingBottom: 24 }}
        ItemSeparatorComponent={() => <View style={{ height: grid.rowGap }} />}
      />
      {grid.actionSheet}
    </>
  );
};

export default page;
