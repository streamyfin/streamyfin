import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useFocusEffect, useNavigation } from "expo-router";
import { useAtomValue } from "jotai";
import {
  memo,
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
  View,
  type ViewInstance,
} from "react-native";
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
import { TVGridRetry } from "@/components/tv/TVGridRetry";
import { TVGridRow } from "@/components/tv/TVGridRow";
import { TVLoadError } from "@/components/tv/TVLoadError";
import { TVPosterCard, tvPosterCardHeight } from "@/components/tv/TVPosterCard";
import { useScaledTVPosterSizes } from "@/constants/TVPosterSizes";
import { TVSheetTiming } from "@/constants/TVSheet";
import { getTVContentTop } from "@/constants/TVSizes";
import {
  TV_LINE_HEIGHT,
  useScaledTVTypography,
} from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import { useFilterReset } from "@/hooks/useFilterReset";
import type { useItemsGrid } from "@/hooks/useItemsGrid";
import type { useLibraryPlayQueue } from "@/hooks/useLibraryPlayQueue";
import type { useLibraryTabs } from "@/hooks/useLibraryTabs";
import { useOfficialRatingOptions } from "@/hooks/useOfficialRatingOptions";
import type { useQueryFilterOptions } from "@/hooks/useQueryFilterOptions";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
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
import {
  keepsPlaylistOrder,
  type MatchList,
} from "@/utils/library/libraryItemsQuery";
import { filterSummary, toggled } from "@/utils/library/librarySheet";
import { sortOptionsFor } from "@/utils/library/librarySortOptions";
import { libraryTabUsesFilterBar } from "@/utils/library/libraryTabs";
import { defaultSortFor } from "@/utils/library/sortOption";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { withSelected } from "@/utils/selectedFirst";
import { store } from "@/utils/store";

const TV_ITEM_GAP = 20;
const TV_HORIZONTAL_PADDING = 60;
const TV_PLAYLIST_SQUARE_SIZE = 180;
const TV_PLAYLIST_TITLE_GAP = 12;
const TV_BOTTOM_PADDING = 60;
/** No card is to take the focus. */
const NO_LETTER = { serial: 0, place: -1 };
/** What an empty place shows: the card of an item nothing is known of yet. */
const NO_ITEM: BaseItemDto = {};
type TVSheetKind = "filters" | "sort" | "letters";

interface LanguageFilterEntry {
  key: string;
  title: string;
  options: LanguageFilterOption[];
  selected: string[];
  set: (languages: string[]) => void;
}

type FilterControl<T = string> = [T[], (selection: T[]) => void];

type RefSetter = (ref: ViewInstance | null) => void;

/**
 * The card of one place. An empty place takes the focus too, and keeps it as
 * its item arrives: it is the same card, named by its column. It only draws
 * again for another item, not for every page that is read elsewhere.
 */
const TVGridPlace = memo(function TVGridPlace({
  item,
  place,
  isSquare,
  onPress,
  onLongPress,
  onFocus,
  onBlur,
  refSetter,
}: {
  item: BaseItemDto;
  place: number;
  isSquare: boolean;
  onPress: (item: BaseItemDto) => void;
  onLongPress: (item: BaseItemDto) => void;
  onFocus: (place: number) => void;
  onBlur: (place: number) => void;
  refSetter?: RefSetter;
}) {
  const posterSizes = useScaledTVPosterSizes();
  const handlers = {
    onPress: () => onPress(item),
    onLongPress: item.Id ? () => onLongPress(item) : undefined,
    onFocus: () => onFocus(place),
    onBlur: () => onBlur(place),
    refSetter,
  };
  if (isSquare || item.Type === "Playlist")
    return <TVPlaylistCard item={item} {...handlers} />;
  return (
    <TVPosterCard
      item={item}
      orientation='vertical'
      width={posterSizes.poster}
      {...handlers}
    />
  );
});

/** A playlist, which has a square thumbnail. */
const TVPlaylistCard = ({
  item,
  ...handlers
}: {
  item: BaseItemDto;
  onPress: () => void;
  onLongPress?: () => void;
  onFocus: () => void;
  onBlur: () => void;
  refSetter?: RefSetter;
}) => {
  const api = useAtomValue(apiAtom);
  const typography = useScaledTVTypography();
  const imageUrl = getItemImageUrl(api, item, "primary", {
    width: TV_PLAYLIST_SQUARE_SIZE,
  });
  return (
    <View style={{ width: TV_PLAYLIST_SQUARE_SIZE, alignItems: "center" }}>
      <TVFocusablePoster {...handlers}>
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
            source={imageUrl ? { uri: imageUrl } : null}
            style={{ width: "100%", height: "100%" }}
            contentFit='cover'
            cachePolicy='memory-disk'
          />
        </View>
      </TVFocusablePoster>
      <View style={{ marginTop: TV_PLAYLIST_TITLE_GAP, alignItems: "center" }}>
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
};

interface Props {
  filterOptions: Omit<ReturnType<typeof useQueryFilterOptions>, "isLoaded">;
  libraryId: string;
  savedId: string;
  library: BaseItemDto | null | undefined;
  fromSeeAll?: string;
  ready: boolean;
  tabState: ReturnType<typeof useLibraryTabs>;
  itemsGrid: ReturnType<typeof useItemsGrid>;
  /** Names the list for Retry: the server's version alone does not change it. */
  retryKey: string;
  /** Set when the list could not be loaded. */
  retryLoad?: () => void;
  filters: {
    genres: FilterControl;
    years: FilterControl;
    tags: FilterControl;
    /** Which of genres and tags must all match, and how to set one of them. */
    matchAll: [MatchList[], (list: MatchList, all: boolean) => void];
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
  itemsGrid,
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
  const { shown, isLoading, failedAt, retry, onViewableItemsChanged } =
    itemsGrid;
  const {
    genres: [selectedGenres, setGenres],
    years: [selectedYears, setYears],
    tags: [selectedTags, setTags],
    matchAll: [matchAll, setMatchAll],
    officialRatings: [selectedOfficialRatings, setOfficialRatings],
    languages: languageFilterEntries,
    sortBy: [sortBy, setSortBy],
    sortOrder: [sortOrder, setSortOrder],
    filterBy: [filterBy, setFilter],
    options: generalFilters,
  } = filters;
  const sortOptions = sortOptionsFor(library?.CollectionType);
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const navigation = useNavigation();
  const typography = useScaledTVTypography();
  const posterSizes = useScaledTVPosterSizes();
  const { t } = useTranslation();
  const router = useRouter();
  const { openSheet } = useTVLibrarySheet();

  const listRef = useRef<FlatList<number>>(null);
  // The place of the card that has the focus, while one does.
  const focusedPlace = useRef<number>(undefined);
  // Since a letter was gone to, and until Back has led to the top again.
  const isPastLetter = useRef(false);

  // After a letter the toolbar can be hundreds of rows up. Back goes there
  // first, to the button that opens the letters.
  //
  // When this library detail was opened from the home "See All" button, its
  // libraries stack is just [detail], so the default TV Back would exit to home.
  // Intercept Back (scoped to while this screen is focused via useFocusEffect) and
  // route to the library list instead, so the user can switch libraries. Normal
  // entries from the list keep their native pop-to-list behavior.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        if (isPastLetter.current && focusedPlace.current !== undefined) {
          isPastLetter.current = false;
          listRef.current?.scrollToOffset({ offset: 0, animated: false });
          setTVFocusRequest({ key: "letters" });
          return true;
        }
        if (fromSeeAll !== "true") return false;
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

  // Playlists are listed by themselves, so all the cards of a list are of one
  // width, and a place is always in the same column.
  const listsPlaylists =
    activeTab === "playlists" || library?.CollectionType === "playlists";
  const openPlace = useCallback(
    (item: BaseItemDto) => {
      if (!item.Id) {
        retry();
        return;
      }
      if (item.Type === "Playlist") {
        router.push({
          pathname: "/(auth)/(tabs)/(libraries)/[libraryId]",
          params: { libraryId: item.Id! },
        });
        return;
      }
      const navTarget = getItemNavigation(item, "(libraries)");
      router.push(navTarget as any);
    },
    [router, retry],
  );
  const focusPlace = useCallback((place: number) => {
    focusedPlace.current = place;
  }, []);
  // The next card can have the focus before this one tells that it lost it.
  const blurPlace = useCallback((place: number) => {
    if (focusedPlace.current === place) focusedPlace.current = undefined;
  }, []);

  // Filter bar reset and its visibility, shared with the mobile
  // ResetFiltersButton so sort and order can't be forgotten on one path (they
  // used to be reset on neither).
  const { hasActiveFilters, resetAllFilters } = useFilterReset(
    savedId,
    sortOptions,
    defaultSortFor(library?.Type === "Playlist"),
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

  const tvOfficialRatingFilterOptions = useMemo(
    (): TVOptionItem<string>[] =>
      officialRatings.map((rating) => ({
        label: rating,
        value: rating,
        selected: selectedOfficialRatings.includes(rating),
      })),
    [officialRatings, selectedOfficialRatings],
  );

  const tvSortByOptions = useMemo(
    (): TVOptionItem<SortByOption>[] =>
      sortOptions.map((option) => ({
        label: t(option.labelKey),
        value: option.key,
        selected: sortBy[0] === option.key,
      })),
    [sortBy, sortOptions, t],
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

  const tvFilterByOptions = useMemo(
    (): TVOptionItem<string>[] =>
      generalFilters.map((option) => ({
        label: t(option.labelKey),
        value: option.key,
        selected: filterBy.includes(option.key),
      })),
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
  // The last letter with a card for the focus, and what it was as the sheet
  // opened.
  const landedLetter = useRef(0);
  const letterAtOpening = useRef(0);

  const tvFilterGroups = useMemo((): TVLibrarySheetGroup[] => {
    const all = t("library.filters.all");
    const labels = {
      all,
      count: (count: number) => t("library.filters.selected_count", { count }),
    };
    const group = <T extends string>(
      key: string,
      label: string,
      options: TVLibrarySheetGroup["options"],
      [picks, setPicks]: FilterControl<T>,
      /** Given where the viewer can set how the picks combine. */
      list?: MatchList,
    ): TVLibrarySheetGroup => ({
      key,
      label,
      settings: [
        {
          key: "all",
          label: all,
          selected: picks.length === 0,
          onSelect: () => setPicks([]),
        },
        ...(list
          ? [
              {
                key: "matchAll",
                label: t("library.filters.match_all"),
                selected: matchAll.includes(list),
                onSelect: () => setMatchAll(list, !matchAll.includes(list)),
              },
            ]
          : []),
      ],
      options,
      onSelect: (value) => setPicks(toggled(picks, value as T)),
      multi: true,
      summary: filterSummary(options, labels),
    });
    return [
      group(
        "genres",
        t("library.filters.genres"),
        tvGenreFilterOptions,
        [selectedGenres, setGenres],
        "genres",
      ),
      group("years", t("library.filters.years"), tvYearFilterOptions, [
        selectedYears,
        setYears,
      ]),
      group(
        "tags",
        t("library.filters.tags"),
        tvTagFilterOptions,
        [selectedTags, setTags],
        "tags",
      ),
      group(
        "officialRatings",
        t("library.filters.official_ratings"),
        tvOfficialRatingFilterOptions,
        [selectedOfficialRatings, setOfficialRatings],
      ),
      ...languageFilterEntries.map((filter) =>
        group(
          filter.key,
          filter.title,
          filter.options.map((option) => ({
            ...option,
            selected: filter.selected.includes(option.value),
          })),
          [filter.selected, filter.set],
        ),
      ),
      {
        // Through setFilter for "All" as well: it also clears what is saved
        // for this library, which the page puts back each time it regains
        // the focus, the moment this sheet closes included.
        ...group(
          "filterBy",
          t("library.filters.filter_by"),
          tvFilterByOptions,
          [filterBy, setFilter],
        ),
        onSelect: (v) => setFilter([v as FilterByOption]),
        multi: false,
      },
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
    matchAll,
    selectedOfficialRatings,
    filterBy,
    setGenres,
    setYears,
    setTags,
    setMatchAll,
    setOfficialRatings,
    setFilter,
  ]);

  const buildTVSheet = useCallback(
    (kind: TVSheetKind): NonNullable<TVLibrarySheetState> => {
      const onClose = () => {
        setOpenTVSheet(null);
        // The sheet's route can leave after the letter picked in it has led to
        // its card, which has the focus then.
        if (landedLetter.current === letterAtOpening.current)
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
      letterAtOpening.current = landedLetter.current;
      setOpenTVSheet(kind);
      openSheet(buildTVSheet(kind));
    },
    [openSheet, buildTVSheet],
  );

  const isEmpty = !shown?.places.length;
  const tvActiveFilters = tvFilterGroups.filter((group) =>
    group.options.some(({ selected }) => selected),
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
  const contentTop = getTVContentTop(insets.top);
  const cardWidth = listsPlaylists
    ? TV_PLAYLIST_SQUARE_SIZE
    : posterSizes.poster;
  const columns = Math.max(
    1,
    Math.floor(
      (windowWidth - 2 * tvHorizontalPadding + TV_ITEM_GAP) /
        (cardWidth + TV_ITEM_GAP),
    ),
  );
  // Every row is as high as the highest can be, so that the place of a row far
  // down is known before the rows above it are drawn.
  const rowHeight = listsPlaylists
    ? TV_PLAYLIST_SQUARE_SIZE +
      TV_PLAYLIST_TITLE_GAP +
      Math.ceil(typography.callout * TV_LINE_HEIGHT)
    : tvPosterCardHeight(cardWidth, typography.callout);
  const rowStep = rowHeight + TV_ITEM_GAP;
  const [toolbarHeight, setToolbarHeight] = useState(0);
  const length = shown?.places.length ?? 0;
  const rows = useMemo(
    () => Array.from({ length: Math.ceil(length / columns) }, (_, row) => row),
    [length, columns],
  );

  // The list stays mounted, and its toolbar with it, so it is sent to where
  // the next one opens: to the row of a letter, right below the tab bar, or to
  // its top.
  const [letter, setLetter] = useState(NO_LETTER);
  const opened = useRef<{ list: string; serial: number }>(undefined);
  /** Where to go once the content that takes is there. */
  const offsetToCome = useRef<number>(undefined);
  const visibleRows = useRef<{ from: number; to: number }>(undefined);
  const showRows = ({ from, to }: { from: number; to: number }) =>
    onViewableItemsChanged({
      viewableItems: [
        { index: from * columns },
        { index: Math.min((to + 1) * columns, length) - 1 },
      ],
    });
  useLayoutEffect(() => {
    if (!shown) return;
    const previous = opened.current;
    opened.current = { list: shown.list, serial: shown.serial };
    // The first grid is at its top already. A letter can be picked before it.
    if (!previous && shown.serial === 0) return;
    const row = Math.floor(shown.openAt / columns);
    const isPastTop = shown.serial > 0 && row > 0;
    isPastLetter.current = isPastTop;
    const offset = isPastTop ? toolbarHeight + row * rowStep : 0;
    // A list that had nothing yet: Android runs a scroll before it mounts what
    // was committed with it, and stops at the end of the content it finds.
    const waits = isPastTop && previous?.list !== shown.list;
    offsetToCome.current = waits ? offset : undefined;
    if (!waits) listRef.current?.scrollToOffset({ offset, animated: false });
    if (shown.serial === 0) setLetter(NO_LETTER);
    if (length === 0) return;
    // The list only reports rows it did not report before, by their numbers:
    // where it stays in its place, nothing tells what the new grid shows.
    const visible = visibleRows.current;
    if (visible && visible.from <= row && row <= visible.to) showRows(visible);
    if (shown.serial === 0) return;
    // The focus goes to the letter's card now, not back to its button.
    setTVFocusRequest(null);
    landedLetter.current = shown.serial;
    setLetter({ serial: shown.serial, place: shown.openAt });
  }, [shown?.list, shown?.serial]);

  // Once for every letter gone to, when its first card is on the page and the
  // sheet is gone.
  const [letterCard, setLetterCard] = useState<ViewInstance | null>(null);
  const focusedLetter = useRef(0);
  useEffect(() => {
    if (openTVSheet || !letterCard) return;
    if (letter === NO_LETTER || focusedLetter.current === letter.serial) return;
    const timer = setTimeout(() => {
      focusedLetter.current = letter.serial;
      requestTVFocus(letterCard);
    }, TVSheetTiming.focusReturnDelayMs);
    return () => clearTimeout(timer);
  }, [letterCard, letter, openTVSheet]);

  const retrying = useTVRetrying(
    library ? retryKey : libraryId,
    !ready || isLoading,
    !!retryLoad,
  );
  // Retry has a spinner of its own.
  const showsFooterLoader = isLoading && !retrying;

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
      onLayout={({ nativeEvent }) =>
        setToolbarHeight(nativeEvent.layout.height)
      }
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
        keyExtractor={String}
        getItemLayout={(_, index) => ({
          index,
          length: rowStep,
          offset: contentTop + toolbarHeight + index * rowStep,
        })}
        renderItem={({ item: row }) => {
          const first = row * columns;
          const count = Math.min(columns, length - first);
          return (
            <TVGridRow
              autoFocus={
                Platform.OS === "ios" &&
                row === rows.length - 1 &&
                (row === 0 || count < columns)
              }
              style={{
                width: "100%",
                height: rowHeight,
                flexDirection: "row",
                justifyContent: "center",
                gap: TV_ITEM_GAP,
                overflow: "visible",
                opacity: posterOpacity,
              }}
            >
              {Array.from({ length: count }, (_, column) => {
                const place = first + column;
                return (
                  <TVGridPlace
                    key={column}
                    item={shown?.places[place] ?? NO_ITEM}
                    place={place}
                    isSquare={listsPlaylists}
                    onPress={openPlace}
                    onLongPress={showItemActions}
                    onFocus={focusPlace}
                    onBlur={blurPlace}
                    refSetter={
                      place === letter.place ? setLetterCard : undefined
                    }
                  />
                );
              })}
            </TVGridRow>
          );
        }}
        onViewableItemsChanged={({ viewableItems }) => {
          const from = viewableItems[0]?.index;
          const to = viewableItems.at(-1)?.index;
          if (from == null || to == null) return;
          visibleRows.current = { from, to };
          showRows({ from, to });
        }}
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
          failedAt > 0 ? (
            <TVGridRetry onRetry={retry} />
          ) : showsFooterLoader ? (
            <Loader style={{ height: TV_BOTTOM_PADDING }} />
          ) : undefined
        }
        removeClippedSubviews={false}
        initialNumToRender={3}
        maxToRenderPerBatch={2}
        windowSize={5}
        onContentSizeChange={() => {
          const { current: offset } = offsetToCome;
          if (offset === undefined) return;
          // The size is told as it is worked out, and mounted by the next frame.
          requestAnimationFrame(() => {
            // Another list can be there by then.
            if (offsetToCome.current !== offset) return;
            offsetToCome.current = undefined;
            listRef.current?.scrollToOffset({ offset, animated: false });
          });
        }}
        // Nothing is loaded at the end. React Native also goes by this to draw
        // the next rows at once while the list is scrolled fast, and then looks
        // a second time for more. With its default it does so twice as early.
        onEndReachedThreshold={1}
        // The TV list's unstyled focus wrapper gives a flexed list zero height.
        style={{ height: windowHeight }}
        contentInsetAdjustmentBehavior='never'
        contentContainerStyle={{
          paddingTop: contentTop,
          paddingBottom:
            insets.bottom + (showsFooterLoader ? 0 : TV_BOTTOM_PADDING),
          paddingHorizontal: tvHorizontalPadding,
        }}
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
