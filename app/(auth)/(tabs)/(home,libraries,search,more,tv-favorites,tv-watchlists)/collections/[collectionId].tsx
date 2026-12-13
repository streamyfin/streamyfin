import type {
  BaseItemDto,
  BaseItemDtoQueryResult,
  ItemSortBy,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getFilterApi, getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { FlashList } from "@shopify/flash-list";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
} from "expo-router";
import { useAtom, useSetAtom } from "jotai";
import type React from "react";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { FlatList, Platform, useWindowDimensions, View } from "react-native";
import { posterGridColumns } from "@/components/cards/posterGridColumns";
import { useCardGrid } from "@/components/cards/useCardGrid";
import { TVCollectionContent } from "@/components/collections/TVCollectionContent";
import { Text } from "@/components/common/Text";
import { FilterButton } from "@/components/filters/FilterButton";
import { ResetFiltersButton } from "@/components/filters/ResetFiltersButton";
import { Loader } from "@/components/Loader";
import { useServerVersion } from "@/hooks/useServerVersion";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import {
  audioLanguageFilterAtom,
  filterOwnerAtom,
  genreFilterAtom,
  officialRatingFilterAtom,
  SortByOption,
  SortOrderOption,
  sortByAtom,
  sortOptionsFor,
  sortOrderAtom,
  sortOrderOptions,
  subtitleLanguageFilterAtom,
  tagsFilterAtom,
  yearFilterAtom,
} from "@/utils/atoms/filters";
import { serverSortBy } from "@/utils/library/libraryItemsQuery";
import { resolveSortKey } from "@/utils/library/sortOption";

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
  const serverVersion = useServerVersion();
  const navigation = useNavigation();
  const { width: windowWidth } = useWindowDimensions();

  const { t } = useTranslation();

  const [selectedGenres, setSelectedGenres] = useAtom(genreFilterAtom);
  const [selectedYears, setSelectedYears] = useAtom(yearFilterAtom);
  const [selectedTags, setSelectedTags] = useAtom(tagsFilterAtom);
  // Setter only: reading the atom would re-render this screen on every rating
  // picked in a library.
  const setSelectedOfficialRatings = useSetAtom(officialRatingFilterAtom);
  const [, setSelectedAudioLanguages] = useAtom(audioLanguageFilterAtom);
  const [, setSelectedSubtitleLanguages] = useAtom(subtitleLanguageFilterAtom);
  const [sortBy, setSortBy] = useAtom(sortByAtom);
  const [sortOrder, setSortOrder] = useAtom(sortOrderAtom);
  const setFilterOwner = useSetAtom(filterOwnerAtom);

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

  // On focus rather than on mount: the filter atoms are global, so a library
  // opened on top of this screen overwrites them while it stays mounted.
  useFocusEffect(
    useCallback(() => {
      navigation.setOptions({ title: collection?.Name || "" });
      setSortOrder([SortOrderOption.Ascending]);
      // A collection opens on a clean slate: without this the last library's
      // selection bleeds in (libraries keep their own per-library memory).
      setSelectedGenres([]);
      setSelectedYears([]);
      setSelectedTags([]);
      // Not offered here, but the shared reset button counts them as active.
      setSelectedOfficialRatings([]);
      setSelectedAudioLanguages([]);
      setSelectedSubtitleLanguages([]);
      // The atoms are this collection's now: a library mounted underneath
      // keeps its own selection instead of following this one.
      setFilterOwner(collectionId);

      if (!collection) return;

      // Convert the DisplayOrder to SortByOption
      const displayOrder = collection.DisplayOrder as ItemSortBy;
      const sortByOption = displayOrder
        ? SortByOption[displayOrder as keyof typeof SortByOption] ||
          SortByOption.PremiereDate
        : SortByOption.PremiereDate;

      setSortBy([sortByOption]);
    }, [
      navigation,
      collection,
      setSortOrder,
      setSortBy,
      setSelectedGenres,
      setSelectedYears,
      setSelectedTags,
      setSelectedOfficialRatings,
      setSelectedAudioLanguages,
      setSelectedSubtitleLanguages,
      setFilterOwner,
      collectionId,
    ]),
  );

  const fetchItems = useCallback(
    async ({
      pageParam,
    }: {
      pageParam: number;
    }): Promise<BaseItemDtoQueryResult | null> => {
      if (!api || !collection) return null;

      const response = await getLibraryApi(api).getItems({
        userId: user?.Id,
        parentId: collectionId,
        limit: Platform.isTV ? 36 : 18,
        startIndex: pageParam,
        // Set one ordering at a time. As collections do not work with correctly with multiple.
        sortBy: [
          serverSortBy(activeSortBy, collection.CollectionType, serverVersion),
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
        years: selectedYears.map((year) => Number.parseInt(year, 10)),
        includeItemTypes: ["Movie", "Series", "Season"],
      });

      return response.data || null;
    },
    [
      api,
      user?.Id,
      collection,
      collectionId,
      selectedGenres,
      selectedYears,
      selectedTags,
      activeSortBy,
      sortOrder,
      serverVersion,
    ],
  );

  const pagination = useInfiniteQuery({
    queryKey: [
      "collection-items",
      collectionId,
      selectedGenres,
      selectedYears,
      selectedTags,
      activeSortBy,
      sortOrder,
      // Which sort key goes to the server can depend on its version.
      serverVersion,
    ],
    queryFn: fetchItems,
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
    enabled: !!api && !!user?.Id && !!collection,
  });

  const { data, fetchNextPage, hasNextPage, isLoading } = pagination;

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

  const ListHeaderComponent = useCallback(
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
            component: <ResetFiltersButton libraryId={collectionId} />,
          },
          {
            key: "genre",
            component: (
              <FilterButton
                className='mr-1'
                id={collectionId}
                queryKey='genreFilter'
                queryFn={async () => {
                  if (!api) return null;
                  const response = await getFilterApi(
                    api,
                  ).getQueryFiltersLegacy({
                    userId: user?.Id,
                    parentId: collectionId,
                  });
                  return response.data.Genres || [];
                }}
                set={setSelectedGenres}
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
                id={collectionId}
                queryKey='yearFilter'
                queryFn={async () => {
                  if (!api) return null;
                  const response = await getFilterApi(
                    api,
                  ).getQueryFiltersLegacy({
                    userId: user?.Id,
                    parentId: collectionId,
                  });
                  return response.data.Years || [];
                }}
                set={setSelectedYears}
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
                id={collectionId}
                queryKey='tagsFilter'
                queryFn={async () => {
                  if (!api) return null;
                  const response = await getFilterApi(
                    api,
                  ).getQueryFiltersLegacy({
                    userId: user?.Id,
                    parentId: collectionId,
                  });
                  return response.data.Tags || [];
                }}
                set={setSelectedTags}
                values={selectedTags}
                title={t("library.filters.tags")}
                renderItemLabel={(item) => item.toString()}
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
      api,
      user?.Id,
      selectedGenres,
      setSelectedGenres,
      selectedYears,
      setSelectedYears,
      selectedTags,
      setSelectedTags,
      sortBy,
      setSortBy,
      sortOptions,
      activeSortByValues,
      sortOrder,
      setSortOrder,
    ],
  );

  if (Platform.isTV) {
    return (
      <TVCollectionContent
        collectionId={collectionId}
        collection={collection}
        flatData={flatData}
        pagination={pagination}
        isLoading={isLoading || isCollectionLoading}
        loader={<CollectionLoader />}
      />
    );
  }

  if (isLoading || isCollectionLoading) return <CollectionLoader />;
  if (!collection) return null;

  return (
    <>
      <FlashList
        ListEmptyComponent={
          <View className='flex flex-col items-center justify-center h-full'>
            <Text className='font-bold text-xl text-neutral-500'>
              {t("search.no_results")}
            </Text>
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
        ListHeaderComponent={ListHeaderComponent}
        contentContainerStyle={{ paddingBottom: 24 }}
        ItemSeparatorComponent={() => <View style={{ height: grid.rowGap }} />}
      />
      {grid.actionSheet}
    </>
  );
};

export default page;
