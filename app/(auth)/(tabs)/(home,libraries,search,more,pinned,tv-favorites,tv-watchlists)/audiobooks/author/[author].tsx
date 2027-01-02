import { FlashList } from "@shopify/flash-list";
import { useLocalSearchParams, useNavigation } from "expo-router";
import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { AudiobookCard } from "@/components/audiobooks/AudiobookCard";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import {
  useAudiobook,
  useAudiobookLibrary,
  useAudiobookProgressMap,
} from "@/hooks/useAudiobookLibrary";
import { useClearHeader } from "@/hooks/useClearHeader";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import { useAdjustedListBottomInset } from "@/hooks/useSafeAreaInsets";
import { booksByAuthor } from "@/utils/audiobooks/listing";
import { getDownloadedBook } from "@/utils/audiobooks/storage";
import { textCollator } from "@/utils/collation";

const MIN_CARD_WIDTH = 120;
const GRID_PADDING = 16;
const GRID_GAP = 14;

/** One author's books in a library. */
export default function AudiobookAuthorScreen() {
  const {
    author,
    libraryId: routeLibraryId,
    bookId,
  } = useLocalSearchParams<{
    author: string;
    libraryId?: string;
    bookId?: string;
  }>();
  // Opened from a book with no library (a downloaded one): the library it
  // was downloaded from, else the book's own, read from the server.
  const storedLibraryId =
    !routeLibraryId && bookId
      ? getDownloadedBook(bookId)?.libraryId
      : undefined;
  const fromBook = useAudiobook(
    routeLibraryId || storedLibraryId ? undefined : bookId,
  );
  const libraryId =
    routeLibraryId ?? storedLibraryId ?? fromBook.libraryId ?? undefined;
  // A book read without a library found in it fails to show its author's.
  const libraryFailed =
    !libraryId && (fromBook.isError || (!!bookId && fromBook.isSuccess));
  const { t, i18n } = useTranslation();
  const bottomInset = useAdjustedListBottomInset();
  const header = useClearHeader();
  const navigation = useNavigation();
  const { width: windowWidth } = usePageDimensions();
  const library = useAudiobookLibrary(libraryId);
  const { books } = library;
  const isLoading = library.isLoading || (!libraryId && fromBook.isLoading);
  const isError = library.isError || libraryFailed;
  const shown = useMemo(() => {
    if (!author) return [];
    const collator = textCollator(i18n.language);
    return booksByAuthor(books, author).sort(
      (a, b) =>
        (a.year ?? 0) - (b.year ?? 0) || collator.compare(a.title, b.title),
    );
  }, [books, author, i18n.language]);
  const progress = useAudiobookProgressMap(shown);

  useEffect(() => {
    navigation.setOptions({ title: author ?? "" });
  }, [navigation, author]);

  const columns = Math.max(
    2,
    Math.floor(
      (windowWidth - GRID_PADDING * 2 + GRID_GAP) / (MIN_CARD_WIDTH + GRID_GAP),
    ),
  );
  const cardWidth =
    (windowWidth - GRID_PADDING * 2 - GRID_GAP * (columns - 1)) / columns;

  if (isLoading && shown.length === 0) {
    return (
      <View className='flex-1 justify-center items-center bg-black'>
        <Loader />
      </View>
    );
  }

  return (
    <FlashList
      data={shown}
      numColumns={columns}
      keyExtractor={(book) => book.id}
      contentInsetAdjustmentBehavior='automatic'
      onScroll={header.onScroll}
      contentContainerStyle={{
        paddingHorizontal: GRID_PADDING - GRID_GAP / 2,
        paddingTop: header.inset + 12,
        paddingBottom: bottomInset + 100,
      }}
      ListEmptyComponent={
        <Text className='text-neutral-500 text-center mt-10 px-6'>
          {isError
            ? t("audiobooks.failed_to_load_library")
            : t("audiobooks.no_books")}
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
              secondsLeft={entry ? entry.duration - entry.listened : undefined}
            />
          </View>
        );
      }}
    />
  );
}
