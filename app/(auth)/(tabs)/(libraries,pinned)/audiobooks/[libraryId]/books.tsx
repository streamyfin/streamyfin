import { Ionicons } from "@expo/vector-icons";
import { FlashList } from "@shopify/flash-list";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl, TextInput, View } from "react-native";
import { AudiobookCard } from "@/components/audiobooks/AudiobookCard";
import { useAudiobookLibraryId } from "@/components/audiobooks/AudiobookLibraryContext";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { PlatformDropdown } from "@/components/PlatformDropdown";
import { Colors } from "@/constants/Colors";
import {
  useAudiobookLibrary,
  useAudiobookProgressMap,
} from "@/hooks/useAudiobookLibrary";
import { useChipTabsList } from "@/hooks/useChipTabsList";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import {
  type AudiobookFilter,
  type AudiobookSort,
  filterAndSortBooks,
} from "@/utils/audiobooks/listing";

const MIN_CARD_WIDTH = 110;
const GRID_PADDING = 16;
const GRID_GAP = 14;

/** Every book in the library, in a grid, with a search, a sort and a filter. */
export default function AudiobookBooksScreen() {
  const libraryId = useAudiobookLibraryId();
  const { t, i18n } = useTranslation();
  const { listProps, paddingTop, paddingBottom } = useChipTabsList();
  const { width: windowWidth } = usePageDimensions();
  const { books, isLoading, isError, refetch, isRefetching, isOffline } =
    useAudiobookLibrary(libraryId);
  const progress = useAudiobookProgressMap(books);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<AudiobookSort>("title");
  const [filter, setFilter] = useState<AudiobookFilter>("all");

  const columns = Math.max(
    2,
    Math.floor(
      (windowWidth - GRID_PADDING * 2 + GRID_GAP) / (MIN_CARD_WIDTH + GRID_GAP),
    ),
  );
  const cardWidth =
    (windowWidth - GRID_PADDING * 2 - GRID_GAP * (columns - 1)) / columns;

  const shown = useMemo(
    () =>
      filterAndSortBooks(books, progress, {
        search,
        sort,
        filter,
        language: i18n.language,
      }),
    [books, progress, search, sort, filter, i18n.language],
  );

  const sortGroups = useMemo(
    () => [
      {
        title: t("audiobooks.sort.title"),
        options: (
          [
            ["title", t("audiobooks.sort.by_title")],
            ["author", t("audiobooks.sort.by_author")],
            ["added", t("audiobooks.sort.by_added")],
            ["listened", t("audiobooks.sort.by_listened")],
          ] as [AudiobookSort, string][]
        ).map(([value, label]) => ({
          type: "radio" as const,
          label,
          value,
          selected: sort === value,
          onPress: () => setSort(value),
        })),
      },
      {
        title: t("audiobooks.filter.title"),
        options: (
          [
            ["all", t("audiobooks.filter.all")],
            ["unstarted", t("audiobooks.filter.unstarted")],
            ["started", t("audiobooks.filter.started")],
            ["finished", t("audiobooks.filter.finished")],
          ] as [AudiobookFilter, string][]
        ).map(([value, label]) => ({
          type: "radio" as const,
          label,
          value,
          selected: filter === value,
          onPress: () => setFilter(value),
        })),
      },
    ],
    [sort, filter, t],
  );

  if (isLoading && books.length === 0) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Loader />
      </View>
    );
  }

  return (
    <View className='flex-1 bg-black'>
      <FlashList
        {...listProps}
        data={shown}
        numColumns={columns}
        keyExtractor={(book) => book.id}
        keyboardDismissMode='on-drag'
        // The sort button is in the list: its first press would only close the
        // keyboard.
        keyboardShouldPersistTaps='handled'
        // By default the list stays with the books it shows when others come in
        // above them, and would scroll the search away while it is typed in.
        maintainVisibleContentPosition={{ disabled: true }}
        contentContainerStyle={{
          paddingHorizontal: GRID_PADDING - GRID_GAP / 2,
          paddingTop,
          paddingBottom,
        }}
        refreshControl={
          isOffline ? undefined : (
            <RefreshControl
              refreshing={isRefetching}
              progressViewOffset={paddingTop}
              onRefresh={() => {
                refetch();
              }}
              tintColor={Colors.primary}
            />
          )
        }
        ListHeaderComponent={
          <View
            className='flex-row items-center'
            style={{
              paddingHorizontal: GRID_GAP / 2,
              paddingVertical: 10,
              gap: 10,
            }}
          >
            <View className='flex-1 flex-row items-center bg-surface rounded-xl px-3'>
              <Ionicons
                name='search'
                size={16}
                color={Colors.foregroundDisabled}
              />
              <TextInput
                value={search}
                onChangeText={setSearch}
                placeholder={t("audiobooks.search_placeholder")}
                placeholderTextColor={Colors.foregroundMuted}
                autoCorrect={false}
                clearButtonMode='while-editing'
                returnKeyType='search'
                style={{
                  flex: 1,
                  color: Colors.foreground,
                  paddingVertical: 9,
                  marginLeft: 8,
                }}
              />
            </View>
            <PlatformDropdown
              title={t("audiobooks.sort.title")}
              groups={sortGroups}
              trigger={
                <View className='bg-surface rounded-xl p-2.5'>
                  <Ionicons
                    name='filter'
                    size={18}
                    color={
                      filter === "all" ? Colors.foreground : Colors.primary
                    }
                  />
                </View>
              }
            />
          </View>
        }
        ListEmptyComponent={
          <Text className='text-foreground-muted text-center mt-10'>
            {books.length === 0
              ? isError
                ? t("audiobooks.failed_to_load_library")
                : isOffline
                  ? t("audiobooks.no_downloaded_books")
                  : t("audiobooks.no_books")
              : t("common.no_results")}
          </Text>
        }
        renderItem={({ item: book }) => {
          const entry = progress.get(book.id);
          return (
            <View style={{ paddingHorizontal: GRID_GAP / 2, marginBottom: 18 }}>
              <AudiobookCard
                book={book}
                width={cardWidth}
                libraryId={libraryId}
                progress={entry?.fraction}
                finished={entry?.point.finished}
                secondsLeft={
                  entry ? entry.duration - entry.listened : undefined
                }
              />
            </View>
          );
        }}
      />
    </View>
  );
}
