import { FlashList } from "@shopify/flash-list";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { createContext, useContext } from "react";
import CollectionsPage from "@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/collections/[collectionId]";
import type { CardData } from "@/components/cards/CardData";
import { posterGridColumns } from "@/components/cards/posterGridColumns";
import { TVCollectionContent } from "@/components/collections/TVCollectionContent";
import { TVOS_TAB_BAR_TOP_INSET } from "@/constants/Values";
import { useQueryFilterOptions } from "@/hooks/useQueryFilterOptions";
import { useTVItemActionModal } from "@/hooks/useTVItemActionModal";
import { useTVOptionModal } from "@/hooks/useTVOptionModal";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import {
  flashListOffset,
  flashListTopRow,
  scrollFlashList,
} from "@/test-utils/flashList";
import { SPEC_LANGUAGE } from "@/test-utils/i18next";
import { makeApi } from "@/test-utils/jellyfinApi";
import { UnderNativeTabs } from "@/test-utils/nativeTabs";
import { PageFrame } from "@/test-utils/pageFrame";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import {
  filterOwnerAtom,
  genreFilterAtom,
  SortByOption,
  SortOrderOption,
  sortByAtom,
  sortOrderAtom,
  tagsFilterAtom,
  yearFilterAtom,
} from "@/utils/atoms/filters";
import { ALL_OPTION } from "@/utils/library/librarySheet";
import { scaleSize } from "@/utils/scaleSize";

// The app's language, which a spec can switch.
let mockLanguage = SPEC_LANGUAGE;
jest.mock("react-i18next", () => {
  const actual = jest.requireActual("react-i18next");
  return {
    ...actual,
    useTranslation: () => ({
      ...actual.useTranslation(),
      i18n: { language: mockLanguage },
    }),
  };
});
// Whether the page is the one in front, which a spec can take from it and give
// back: a screen under another one stays mounted.
let mockFocused = true;
/** Inside, the page is another tab's: in front while the first one is not. */
const mockOtherTab = createContext(false);
const mockUseOtherTab = () => useContext(mockOtherTab);
const mockFocusListeners = new Set<() => void>();
jest.mock("expo-router", () => {
  const { useEffect, useSyncExternalStore } = jest.requireActual("react");
  return {
    ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
    useLocalSearchParams: () => ({ collectionId: "collection-1" }),
    useFocusEffect: (callback: () => undefined | (() => void)) => {
      const otherTab = mockUseOtherTab();
      const focused = useSyncExternalStore(
        (listener: () => void) => {
          mockFocusListeners.add(listener);
          return () => mockFocusListeners.delete(listener);
        },
        () => mockFocused !== otherTab,
      );
      useEffect(() => (focused ? callback() : undefined), [callback, focused]);
    },
  };
});
jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);
jest.mock("expo-router/react-navigation", () => ({
  ...jest.requireActual("expo-router/react-navigation"),
  useHeaderHeight: () => 90,
}));
jest.mock("@shopify/flash-list", () => ({
  FlashList: jest.fn(
    jest.requireActual("@/test-utils/flashList").flashListModule.FlashList,
  ),
}));
jest.mock("@/components/cards/CardArtwork", () => ({
  CardArtwork: () => null,
}));
jest.mock("@/components/common/ItemActionSheetHost", () => ({
  ItemActionSheetHost: () => null,
}));
let mockWindowWidth = 1552;
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: () => ({
    width: mockWindowWidth,
    height: 900,
    scale: 1,
    fontScale: 1,
  }),
}));
jest.mock("@/components/common/TouchableItemRouter", () => ({
  getItemNavigation: () => ({}),
}));
jest.mock("@/components/filters/FilterSheetContent", () => ({
  FilterSheetContent: () => null,
}));
// Sits in the filter bar, so its renders are the bar's.
const mockFilterBarRender = jest.fn();
jest.mock("@/components/filters/ResetFiltersButton", () => ({
  ResetFiltersButton: () => {
    mockFilterBarRender();
    return null;
  },
}));
const mockShowModal = jest.fn();
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({ showModal: mockShowModal, hideModal: () => {} }),
}));
jest.mock("@/components/tv", () =>
  jest.requireActual("@/components/tv/TVFilterButton"),
);
jest.mock("@/components/tv/TVPosterCard", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    TVPosterCard: ({ item }: { item: { Name: string } }) => (
      <Text>{item.Name}</Text>
    ),
  };
});
jest.mock("@/constants/TVPosterSizes", () => ({
  useScaledTVPosterSizes: () => ({ poster: 200 }),
}));
jest.mock("@/hooks/useTVItemActionModal", () => ({
  useTVItemActionModal: jest.fn(() => ({ showItemActions: jest.fn() })),
}));
const mockShowOptions = jest.fn();
jest.mock("@/hooks/useTVOptionModal", () => ({
  useTVOptionModal: jest.fn(() => ({ showOptions: mockShowOptions })),
}));
/** Set, the page asks the server for its version. */
let mockAsksVersion = false;
jest.mock("@/hooks/useServerVersion", () => {
  const { useServerVersion } = jest.requireActual("@/hooks/useServerVersion");
  return {
    useServerVersion: () => {
      const answered = useServerVersion({ enabled: mockAsksVersion });
      return mockAsksVersion ? answered : undefined;
    },
  };
});
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 60, bottom: 60, left: 0, right: 0 }),
}));

// The requests the server answers with a 500.
const down = new Set<"collection" | "items" | "filters" | "version">();

afterEach(() => {
  down.clear();
  mockAsksVersion = false;
  mockWindowWidth = 1552;
  mockLanguage = SPEC_LANGUAGE;
  mockFocused = true;
});

const setFocused = (focused: boolean) =>
  act(async () => {
    mockFocused = focused;
    for (const listener of mockFocusListeners) listener();
  });

/** The page over a server that answers its lists of items already. */
const renderPage = async (
  api: ReturnType<typeof makeApi>,
  pageWidth?: number,
  alsoInOtherTab = false,
) => {
  const { Wrapper, getStore } = createPerfWrapper((store) => {
    store.set(apiAtom, api);
    store.set(userAtom, { Id: "viewer" });
  });
  let queryClient!: QueryClient;
  const QueryClientProbe = () => {
    queryClient = useQueryClient();
    return null;
  };
  // Opened and left by the spec, in the same session.
  const page = (open: boolean) => (
    <UnderNativeTabs>
      <QueryClientProbe />
      {!open ? null : pageWidth ? (
        <PageFrame width={pageWidth} height={900}>
          <CollectionsPage />
        </PageFrame>
      ) : (
        <CollectionsPage />
      )}
      {alsoInOtherTab && (
        <mockOtherTab.Provider value>
          <CollectionsPage />
        </mockOtherTab.Provider>
      )}
    </UnderNativeTabs>
  );
  const view = await render(page(true), { wrapper: Wrapper });
  return {
    store: getStore(),
    queryClient,
    leave: () => view.rerender(page(false)),
    openAgain: () => view.rerender(page(true)),
  };
};

const collectionServer = (total: number, pageSize?: number) => {
  const api = makeApi();
  api.mock
    .onGet(/\/Items\/collection-1/)
    .reply(() =>
      down.has("collection")
        ? [500]
        : [200, { Id: "collection-1", Name: "The Collection", Type: "BoxSet" }],
    );
  api.mock
    .onGet(/\/Items\/Filters/)
    .reply(() =>
      down.has("filters")
        ? [500]
        : [200, { Genres: ["Drama"], Years: [2021], Tags: ["Family"] }],
    );
  api.mock
    .onGet(/\/System\/Info\/Public/)
    .reply(() => (down.has("version") ? [500] : [200, { Version: "12.0.0" }]));
  api.mock.onGet(/\/Items\?/).reply(({ url }) => {
    if (down.has("items")) return [500];
    const params = new URL(url!).searchParams;
    const offset = Number(params.get("startIndex"));
    const limit = pageSize ?? Number(params.get("limit"));
    const items = Array.from(
      { length: Math.min(limit, total - offset) },
      (_, index) => ({
        Id: `item-${offset + index + 1}`,
        Name: `Movie ${offset + index + 1}`,
        Type: "Movie",
      }),
    );
    return [200, { Items: items, TotalRecordCount: total }];
  });
  return api;
};

const renderCollection = async (
  total: number,
  pageSize?: number,
  pageWidth?: number,
) => {
  const api = collectionServer(total, pageSize);
  await renderPage(api, pageWidth);
  return api;
};

const collectionList = () => {
  const lists = screen.container.queryAll(
    (node) => node.type === "RCTScrollView" && !node.props.horizontal,
  );
  expect(lists).toHaveLength(1);
  return lists[0];
};

const renderTVCollection = async (
  total: number,
  OS: "ios" | "android" = "ios",
) => {
  stubReactNative({ OS, isTV: true });
  await renderCollection(total);
  await screen.findByText("Movie 1");
  return collectionList();
};

const measureList = async (contentHeight: number) => {
  const list = collectionList();
  await fireEvent(list, "layout", {
    nativeEvent: {
      layout: { x: 0, y: 0, width: mockWindowWidth, height: 800 },
    },
  });
  await fireEvent(list, "contentSizeChange", mockWindowWidth, contentHeight);
};

test("virtualizes collection rows below a scrolling filter header", async () => {
  const list = await renderTVCollection(36);
  expect(list.props.data).toHaveLength(6);
  expect(list.props.data[0].items).toHaveLength(7);
  expect(list.props.keyExtractor(list.props.data[0], 0)).toBe("item-1");
  expect(list.props.ListHeaderComponent).toBeTruthy();
  expect(within(list).getByText("library.filters.genres")).toBeTruthy();
  expect(list.props.removeClippedSubviews).toBe(false);
  expect(list).toHaveStyle({ height: 900 });
  expect(list.props.contentContainerStyle).toMatchObject({
    paddingTop: scaleSize(TVOS_TAB_BAR_TOP_INSET) + scaleSize(24),
    paddingBottom: 120,
    paddingHorizontal: 20,
  });
  expect(list.props.contentInsetAdjustmentBehavior).toBe("never");
  expect(screen.queryByText("Movie 36")).toBeNull();
  expect(screen.root?.props).toMatchObject({
    trapFocusLeft: true,
    trapFocusRight: true,
  });
  expect(screen.root?.props.trapFocusUp).toBeFalsy();
  expect(screen.root?.props.trapFocusDown).toBeFalsy();
});

// Jest's stand-in for the native view has no commands. Apple TV needs this one
// to apply an autoFocus that changes on a mounted row.
const mockSetDestinations = jest.fn();
jest.requireMock(
  "react-native/Libraries/Components/View/ViewNativeComponent",
).Commands = { setDestinations: mockSetDestinations };

// Seven 200pt posters with 16pt right margins exactly fill 1552pt minus 40pt padding.
test.each([37, 42, 43])(
  "keeps the TV collection poster mounted when appending to %i items",
  async (total) => {
    const scrollView = await renderTVCollection(total);
    const genreFilter = screen.getByText("library.filters.genres");
    await measureList(2400);
    const movie = await screen.findByText("Movie 36");
    const row = movie.parent?.parent;
    expect(movie.parent).toHaveStyle({ marginRight: 16, marginBottom: 16 });
    expect(row?.props.autoFocus).toBe(false);
    expect(screen.queryByText("Movie 37")).toBeNull();

    await fireEvent.scroll(scrollView, {
      nativeEvent: {
        layoutMeasurement: { width: 1552, height: 800 },
        contentOffset: { x: 0, y: 1200 },
        contentSize: { width: 1552, height: 2400 },
      },
    });

    const lastRow = (await screen.findByText(`Movie ${total}`)).parent?.parent;
    expect(screen.getByText("library.filters.genres")).toBe(genreFilter);
    expect(screen.getByText("Movie 36")).toBe(movie);
    expect(screen.getByText("Movie 36").parent?.parent).toBe(row);
    expect(screen.getByText("Movie 37").parent?.parent).toBe(row);
    expect(row?.props.autoFocus).toBe(total === 37);
    expect(lastRow?.props.autoFocus).toBe(total !== 42);
    expect(mockSetDestinations).toHaveBeenCalledTimes(total === 37 ? 1 : 0);
    expect(lastRow).toHaveStyle({ width: "100%" });
  },
);

test("leaves the row a new page fills to Android TV's own focus search", async () => {
  const list = await renderTVCollection(37, "android");
  await measureList(2400);
  await screen.findByText("Movie 36");
  await fireEvent.scroll(list, {
    nativeEvent: {
      layoutMeasurement: { width: 1552, height: 800 },
      contentOffset: { x: 0, y: 1200 },
      contentSize: { width: 1552, height: 2400 },
    },
  });

  const row = (await screen.findByText("Movie 37")).parent?.parent;
  expect(row?.props.autoFocus).toBe(false);
  expect(mockSetDestinations).not.toHaveBeenCalled();
});

test("counts the trailing margin when wrapping the last Apple TV poster", async () => {
  mockWindowWidth = 1551;
  await renderTVCollection(7);
  const sixth = screen.getByText("Movie 6").parent?.parent;
  const seventh = screen.getByText("Movie 7").parent?.parent;
  expect(seventh).not.toBe(sixth);
  expect(seventh?.props.autoFocus).toBe(true);
});

test("keeps Android TV row navigation native and traps horizontal exits", async () => {
  stubReactNative({ OS: "android", isTV: true });
  await renderCollection(8);
  const first = (await screen.findByText("Movie 1")).parent?.parent;
  const last = screen.getByText("Movie 8").parent?.parent;
  expect(last).not.toBe(first);
  expect(last?.props.autoFocus).toBeFalsy();
  expect(collectionList().props.removeClippedSubviews).toBe(false);
  expect(screen.root?.props).toMatchObject({
    trapFocusLeft: true,
    trapFocusRight: true,
  });
});

// The option sheet applies the pick while it closes: a filter bar replaced by
// a loader at that moment left Android TV with no button to focus.
test("keeps the TV filter bar mounted while a new filter loads", async () => {
  stubReactNative({ OS: "android", isTV: true });
  const api = await renderCollection(4);
  await screen.findByText("Movie 1");
  const genreFilter = screen.getByText("library.filters.genres");
  let answer = () => {};
  api.mock.onGet(/\/Items\?/).reply(
    () =>
      new Promise((resolve) => {
        answer = () =>
          resolve([
            200,
            {
              Items: [{ Id: "drama-1", Name: "Drama 1", Type: "Movie" }],
              TotalRecordCount: 1,
            },
          ]);
      }),
  );

  await fireEvent.press(genreFilter);
  await act(async () => mockShowOptions.mock.lastCall?.[0].onSelect("Drama"));

  expect(screen.queryByText("Movie 1")).toBeNull();
  expect(screen.queryByText("library.filters.genres")).toBe(genreFilter);
  expect(screen.queryByText("search.no_results")).toBeNull();

  await act(async () => answer());
  expect(await screen.findByText("Drama 1")).toBeTruthy();
  expect(screen.getByText("library.filters.genres")).toBe(genreFilter);
});

// A box set lists the movies and shows in it, so it takes their sorts and not
// those of a list of box sets.
test("sorts an opened box set by what its movies have", async () => {
  await renderTVCollection(1);
  await fireEvent.press(screen.getByText("library.filters.sort_by"));

  const labels = mockShowOptions.mock.lastCall?.[0].options.map(
    (option: { label: string }) => option.label,
  );
  expect(labels).toEqual(
    expect.arrayContaining([
      "Critics Rating",
      "Date Played",
      "Premiere Date",
      "Runtime",
    ]),
  );
});

test("keeps paging when three pages fit the same unscrollable row", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  const api = await renderCollection(7, 3);
  await screen.findByText("Movie 3");
  api.mock.resetHistory();
  await measureList(800);
  await screen.findByText("Movie 6");
  expect(api.mock.history.get).toHaveLength(1);
  // Jest has no native layout or measure response for the page that just arrived.
  await fireEvent(collectionList(), "contentSizeChange", mockWindowWidth, 800);
  expect(await screen.findByText("Movie 7")).toBeTruthy();
  expect(
    api.mock.history.get.map(({ url }) =>
      new URL(url!).searchParams.get("startIndex"),
    ),
  ).toEqual(["3", "6"]);
});

test.each([
  { hasNextPage: false, isFetching: false, isFetchNextPageError: false },
  { hasNextPage: true, isFetching: true, isFetchNextPageError: false },
  { hasNextPage: true, isFetching: false, isFetchNextPageError: true },
])("guards both list end and underfill paging for %j", async (pagination) => {
  stubReactNative({ OS: "ios", isTV: true });
  const fetchNextPage = jest.fn();
  const { Wrapper } = createPerfWrapper();
  await render(
    <TVCollectionContent
      filterOptions={{ genres: [], years: [], tags: [] }}
      collection={{ Id: "collection-1", Type: "BoxSet" }}
      flatData={[{ Id: "item-1", Name: "Movie 1" }]}
      resultKey='collection-1'
      retryKey='collection-1'
      pagination={{ ...pagination, fetchNextPage, isFetchingNextPage: false }}
      isLoading={false}
    />,
    { wrapper: Wrapper },
  );
  await measureList(800);
  expect(fetchNextPage).not.toHaveBeenCalled();
  const retry = screen.queryByRole("button", { name: "home.retry" });
  if (pagination.isFetchNextPageError) {
    expect(retry).toBeTruthy();
    await fireEvent.press(retry!);
    expect(fetchNextPage).toHaveBeenCalledTimes(1);
    expect(fetchNextPage).toHaveBeenCalledWith({ cancelRefetch: false });
  } else {
    expect(retry).toBeNull();
  }
});

test.each([
  ["phone", false],
  ["TV", true],
])("loads genres, years and tags in one request on %s", async (_, isTV) => {
  stubReactNative({ OS: "ios", isTV });
  const api = await renderCollection(4);
  await screen.findByText("Movie 1");
  expect(
    api.mock.history.get.filter(
      ({ url }) => new URL(url!).pathname === "/Items/Filters",
    ),
  ).toHaveLength(1);
});

test("opens each TV filter on its picks, after all", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  const { Wrapper } = createPerfWrapper((store) => {
    store.set(genreFilterAtom, ["Drama"]);
    store.set(sortOrderAtom, [SortOrderOption.Descending]);
  });
  await render(
    <TVCollectionContent
      filterOptions={{
        genres: ["Action", "Comedy", "Drama"],
        years: ["2021"],
        tags: [],
      }}
      collection={{ Id: "collection-1", Type: "BoxSet" }}
      flatData={[{ Id: "item-1", Name: "Movie 1" }]}
      resultKey='collection-1'
      retryKey='collection-1'
      pagination={{
        hasNextPage: false,
        isFetching: false,
        isFetchNextPageError: false,
        isFetchingNextPage: false,
        fetchNextPage: jest.fn(),
      }}
      isLoading={false}
    />,
    { wrapper: Wrapper },
  );
  const offered = async (filter: string) => {
    await fireEvent.press(screen.getByText(filter));
    return mockShowOptions.mock.lastCall?.[0].options.map(
      (option: { value: string }) => option.value,
    );
  };

  expect(await offered("library.filters.genres")).toEqual([
    ALL_OPTION,
    "Drama",
    "Action",
    "Comedy",
  ]);
  expect(await offered("library.filters.years")).toEqual([ALL_OPTION, "2021"]);
  expect(await offered("library.filters.sort_order")).toEqual([
    SortOrderOption.Descending,
    SortOrderOption.Ascending,
  ]);
});

test.each([
  ["genres", ["Drama", "Comedy"]],
  ["years", ["2021", "2022"]],
  ["tags", ["Family", "Space"]],
])("asks for several %s on a phone", async (filter, picks) => {
  stubReactNative({ OS: "ios", isTV: false });
  const api = await renderCollection(4);
  await fireEvent.press(await screen.findByText(`library.filters.${filter}`));
  const list = mockShowModal.mock.lastCall?.[0].props;
  expect(list.multiple).toBe(true);

  api.mock.resetHistory();
  await act(async () => list.set(picks));

  const asked = api.mock.history.get
    .map(({ url }) => new URL(url!))
    .filter(({ pathname }) => pathname === "/Items")
    .map(({ searchParams }) => searchParams.getAll(filter));
  expect(asked).toEqual([picks]);
});

// The list is drawn over the app, so it is still open when a link or a
// notification brings another collection or a library to the front.
test.each([
  ["genres", genreFilterAtom, ["Drama"]],
  ["years", yearFilterAtom, ["2021"]],
  ["tags", tagsFilterAtom, ["Family"]],
] as const)(
  "leaves the %s of another screen alone when a list closes over it",
  async (filter, filterAtom, picks) => {
    stubReactNative({ OS: "ios", isTV: false });
    const { store } = await renderPage(collectionServer(4));
    await fireEvent.press(await screen.findByText(`library.filters.${filter}`));
    const list = mockShowModal.mock.lastCall?.[0].props;

    await act(async () => {
      store.set(filterOwnerAtom, "other");
      store.set(filterAtom, ["Theirs"]);
    });
    await act(async () => list.set([...picks]));

    expect(store.get(filterAtom)).toEqual(["Theirs"]);
  },
);

test("keeps the phone list and skips TV modal hooks on a phone", async () => {
  mockWindowWidth = 430;
  stubReactNative({ OS: "ios", isTV: false });
  await renderCollection(4);

  expect(await screen.findByText("Movie 1")).toBeTruthy();
  const list = jest.mocked(FlashList<CardData>).mock.lastCall?.[0];
  const ids = ["item-1", "item-2", "item-3", "item-4"];
  expect(list?.data?.map((card) => card.id)).toEqual(ids);
  expect(
    list?.data?.map((card, index) => list.keyExtractor?.(card, index)),
  ).toEqual(ids);
  expect(list).toMatchObject({
    numColumns: 3,
    contentInsetAdjustmentBehavior: "automatic",
    onEndReachedThreshold: 0.5,
    contentContainerStyle: { paddingBottom: 24 },
  });
  expect(useTVItemActionModal).not.toHaveBeenCalled();
  expect(useTVOptionModal).not.toHaveBeenCalled();
});

test("counts its columns on the page when the window is wider", async () => {
  mockWindowWidth = 1210;
  stubReactNative({ OS: "ios", isTV: false });
  await renderCollection(4, undefined, 800);

  expect(await screen.findByText("Movie 1")).toBeTruthy();
  expect(jest.mocked(FlashList<CardData>).mock.lastCall?.[0].numColumns).toBe(
    posterGridColumns(800),
  );
});

const chipStrip = () => {
  const strips = screen.container.queryAll(
    (node) => node.type === "RCTScrollView" && node.props.horizontal === true,
  );
  expect(strips).toHaveLength(1);
  return strips[0];
};

test("leaves the phone filter bar alone while the next page loads", async () => {
  mockWindowWidth = 430;
  stubReactNative({ OS: "ios", isTV: false });
  await renderCollection(40);
  await screen.findByText("Movie 1");
  await screen.findByText("library.filters.genres");
  await act(async () => {});
  mockFilterBarRender.mockClear();
  const list = () => jest.mocked(FlashList<CardData>).mock.lastCall![0];

  await act(async () => {
    list().onEndReached?.();
  });
  await waitFor(() => expect(list().data?.length).toBeGreaterThan(18));

  expect(mockFilterBarRender).not.toHaveBeenCalled();
});

const pick = async (filter: string, picks: string[]) => {
  await fireEvent.press(await screen.findByText(`library.filters.${filter}`));
  const list = mockShowModal.mock.lastCall?.[0].props;
  await act(async () => list.set(picks));
};

/** Picks in the list of sorts, which is the one chip that names what is on. */
const pickSort = async (
  sortBy: SortByOption,
  sortOrder: SortOrderOption = SortOrderOption.Ascending,
) => {
  await fireEvent.press(
    await screen.findByRole("button", { name: /^library\.filters\.sort_by/ }),
  );
  const list = mockShowModal.mock.lastCall?.[0].props;
  await act(async () => list.onChange({ sortBy, sortOrder }));
};

/** Holds back the answer to every list asked for from now on. */
const holdItems = (
  api: ReturnType<typeof makeApi>,
  items: { Id: string; Name: string }[],
) => {
  let land!: () => void;
  const landing = new Promise<void>((resolve) => {
    land = resolve;
  });
  api.mock.onGet(/\/Items\?/).reply(async () => {
    await landing;
    return [200, { Items: items, TotalRecordCount: items.length }];
  });
  return () => act(async () => land());
};

// The row lost its place twice for each pick: in the loader that replaced the
// whole page, and in the header built again for the new values.
test.each([
  ["a filter", () => pick("genres", ["Drama"])],
  ["a sort", () => pickSort(SortByOption.Runtime)],
])(
  "keeps the phone filter bar mounted while %s loads and lands",
  async (_, pickOne) => {
    stubReactNative({ OS: "ios", isTV: false });
    const api = await renderCollection(4);
    await screen.findByText("Movie 1");
    const strip = chipStrip();
    const land = holdItems(api, [{ Id: "drama", Name: "A Drama" }]);

    await pickOne();
    expect(screen.queryByText("Movie 1")).toBeNull();
    expect(screen.queryByText("search.no_results")).toBeNull();
    expect(chipStrip()).toBe(strip);
    await land();
    await screen.findByText("A Drama");

    expect(chipStrip()).toBe(strip);
  },
);

test.each([
  ["ios", -90],
  ["android", 0],
] as const)(
  "shows what a pick finds from the top on %s, clear of the header",
  async (OS, topOffset) => {
    stubReactNative({ OS, isTV: false });
    const api = await renderCollection(9);
    await screen.findByText("Movie 1");
    await scrollFlashList(500);
    // Sent the other way round, the title on screen is in the results too.
    const land = holdItems(
      api,
      Array.from({ length: 8 }, (_, index) => ({
        Id: `item-${8 - index}`,
        Name: `Movie ${8 - index}`,
      })),
    );

    await pick("genres", ["Drama"]);
    await land();
    await waitFor(() => expect(flashListTopRow()).toHaveTextContent("Movie 8"));

    expect(flashListOffset()).toBe(topOffset);
  },
);

// Its sort goes back to the collection's own as it opens. A list already up by
// then would be scrolled before iOS has placed it under the header.
test("opens again at the top after a sort was picked", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  const { leave, openAgain } = await renderPage(collectionServer(9));
  await screen.findByText("Movie 1");
  await pickSort(SortByOption.Runtime);
  await screen.findByText("Movie 1");

  await leave();
  await openAgain();
  await screen.findByText("Movie 1");

  expect(flashListOffset()).toBe(0);
});

test("counts a sort as in use once it is not the collection's own", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  await renderCollection(4);
  await screen.findByText("Movie 1");
  const used = () =>
    screen
      .queryAllByRole("button", { selected: true })
      .map((chip) => within(chip).getByText(/./).props.children);
  expect(used()).toEqual([]);

  await pickSort(SortByOption.Runtime);
  expect(used()).toEqual(["Runtime"]);

  await pickSort(SortByOption.PremiereDate);
  expect(used()).toEqual([]);
});

const picksIn = (store: Awaited<ReturnType<typeof renderPage>>["store"]) => ({
  genres: store.get(genreFilterAtom),
  sortBy: store.get(sortByAtom),
  sortOrder: store.get(sortOrderAtom),
});

const OWN_PICKS = {
  genres: ["Drama"],
  sortBy: [SortByOption.Runtime],
  sortOrder: [SortOrderOption.Descending],
};

const pickOwn = async () => {
  await screen.findByText("Movie 1");
  await pick("genres", OWN_PICKS.genres);
  await pickSort(OWN_PICKS.sortBy[0], OWN_PICKS.sortOrder[0]);
  await screen.findByText("Movie 1");
};

test("keeps its picks while another screen is on top and after", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  const api = collectionServer(9);
  const { store } = await renderPage(api);
  await pickOwn();
  const owner = store.get(filterOwnerAtom);
  const asked = api.mock.history.get.length;

  // A library opened on top writes its own selection into the shared atoms.
  await setFocused(false);
  await act(async () => {
    store.set(filterOwnerAtom, "library-1");
    store.set(genreFilterAtom, ["Horror"]);
    store.set(sortByAtom, [SortByOption.SortName]);
    store.set(sortOrderAtom, [SortOrderOption.Ascending]);
  });
  expect(api.mock.history.get).toHaveLength(asked);

  await setFocused(true);
  expect(picksIn(store)).toEqual(OWN_PICKS);
  expect(store.get(filterOwnerAtom)).toBe(owner);
  expect(api.mock.history.get).toHaveLength(asked);
});

test("keeps its picks after the same collection was opened in another tab", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  const api = collectionServer(9);
  const { store } = await renderPage(api, undefined, true);
  // The chips of the tab in front come first.
  const press = async (chip: RegExp) => {
    const [first] = await screen.findAllByRole("button", { name: chip });
    await fireEvent.press(first);
    return mockShowModal.mock.lastCall?.[0].props;
  };
  await screen.findByText("Movie 1");
  const genres = await press(/^library\.filters\.genres/);
  await act(async () => genres.set(OWN_PICKS.genres));
  const sorts = await press(/^library\.filters\.sort_by/);
  await act(async () =>
    sorts.onChange({
      sortBy: OWN_PICKS.sortBy[0],
      sortOrder: OWN_PICKS.sortOrder[0],
    }),
  );
  expect(picksIn(store)).toEqual(OWN_PICKS);

  await setFocused(false);
  expect(picksIn(store).genres).toEqual([]);

  await setFocused(true);
  expect(picksIn(store)).toEqual(OWN_PICKS);
});

test("keeps its picks when the collection is fetched again", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  const api = collectionServer(9);
  const { store, queryClient } = await renderPage(api);
  await pickOwn();

  api.mock.onGet(/\/Items\/collection-1/).reply(200, {
    Id: "collection-1",
    Name: "The Renamed Collection",
    Type: "BoxSet",
  });
  await act(() =>
    queryClient.invalidateQueries({
      queryKey: ["collection", "collection-1"],
    }),
  );

  // React Query tells its observers a tick later.
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

  expect(
    queryClient.getQueryData(["collection", "collection-1"]),
  ).toMatchObject({ Name: "The Renamed Collection" });
  expect(picksIn(store)).toEqual(OWN_PICKS);
});

test("starts clean when it is opened again", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  const { store, leave, openAgain } = await renderPage(collectionServer(9));
  await pickOwn();

  await leave();
  await openAgain();
  await screen.findByText("Movie 1");

  expect(picksIn(store)).toEqual({
    genres: [],
    sortBy: [SortByOption.PremiereDate],
    sortOrder: [SortOrderOption.Ascending],
  });
});

test("sorts the cached TV genres again in a new app language", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  const api = makeApi();
  api.mock
    .onGet(/\/Items\/Filters/)
    .reply(200, { Genres: ["Zorro", "Äventyr", "Drama"] });
  const { Wrapper } = createPerfWrapper((store) => {
    store.set(apiAtom, api);
    store.set(userAtom, { Id: "viewer" });
  });
  // The page's own wiring: the hook's options, handed to the TV content.
  const Content = () => (
    <TVCollectionContent
      filterOptions={useQueryFilterOptions("collection-1")}
      collection={{ Id: "collection-1", Type: "BoxSet" }}
      flatData={[{ Id: "item-1", Name: "Movie 1" }]}
      resultKey='collection-1'
      retryKey='collection-1'
      pagination={{
        hasNextPage: false,
        isFetching: false,
        isFetchNextPageError: false,
        isFetchingNextPage: false,
        fetchNextPage: jest.fn(),
      }}
      isLoading={false}
    />
  );
  // A new element each time: React skips one it has already rendered.
  const content = () => <Content />;
  const view = await render(content(), { wrapper: Wrapper });
  // What the genre sheet lists once its button is pressed, after "All".
  const offeredGenres = () => {
    fireEvent.press(screen.getByText("library.filters.genres"));
    const { showOptions } = jest.mocked(useTVOptionModal).mock.results.at(-1)!
      .value as ReturnType<typeof useTVOptionModal>;
    return jest
      .mocked(showOptions)
      .mock.lastCall?.[0].options.slice(1)
      .map(({ label }) => label);
  };
  const filterRequests = () =>
    api.mock.history.get.filter(({ url }) => url?.includes("/Items/Filters"))
      .length;

  await waitFor(() =>
    expect(offeredGenres()).toEqual(["Äventyr", "Drama", "Zorro"]),
  );
  const requests = filterRequests();
  // Offline, a language change refetches nothing: the cached names are sorted
  // again where they are shown.
  mockLanguage = "sv-SE";
  await view.rerender(content());

  expect(offeredGenres()).toEqual(["Drama", "Zorro", "Äventyr"]);
  expect(filterRequests()).toBe(requests);
});

test.each([
  ["phone", "items", false],
  ["phone", "collection", false],
  ["TV", "items", true],
  ["TV", "collection", true],
] as const)(
  "says on %s that the %s request failed, and Retry loads the list",
  async (_, request, isTV) => {
    stubReactNative({ OS: "ios", isTV });
    down.add(request);
    await renderCollection(1);

    expect(await screen.findByText("common.something_went_wrong")).toBeTruthy();
    expect(screen.queryByText("search.no_results")).toBeNull();

    // Without the collection there is nothing else on the TV to focus; with it
    // the filter buttons hold the preferred focus.
    const retry = screen.getByRole("button", { name: "home.retry" });
    expect(!!retry.props.hasTVPreferredFocus).toBe(
      isTV && request === "collection",
    );

    down.clear();
    await fireEvent.press(screen.getByText("home.retry"));

    expect(await screen.findByText("Movie 1")).toBeTruthy();
    expect(screen.queryByText("common.something_went_wrong")).toBeNull();
  },
);

// The focus leaves the page with Retry: on Android TV a second press opened the
// tab it had landed on.
test.each(["collection", "items"] as const)(
  "keeps Retry in place on the TV while the %s request is sent again",
  async (request) => {
    stubReactNative({ OS: "android", isTV: true });
    down.add(request);
    const api = await renderCollection(1);
    const retry = await screen.findByText("home.retry");
    const sent = api.mock.history.get.length;
    let answer = () => {};
    api.axiosInstance.interceptors.request.use(async (config) => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return config;
    });

    // Still down, then back.
    for (const works of [false, true]) {
      if (works) down.clear();
      await fireEvent.press(retry);
      await waitFor(() => expect(retry).toHaveStyle({ opacity: 0 }));
      expect(screen.getByText("home.retry")).toBe(retry);
      await fireEvent.press(retry);

      await act(async () => answer());
      if (!works) {
        await waitFor(() => expect(retry).toHaveStyle({ opacity: 1 }));
        expect(screen.getByText("home.retry")).toBe(retry);
        expect(api.mock.history.get).toHaveLength(sent + 1);
      }
    }

    api.axiosInstance.interceptors.request.clear();
    await act(async () => answer());
    expect(await screen.findByText("Movie 1")).toBeTruthy();
    expect(screen.queryByText("home.retry")).toBeNull();
  },
);

// Its answer changes the key of the list, which is still the one Retry is for.
test("keeps Retry in place on the TV when the server's version comes back before the list", async () => {
  stubReactNative({ OS: "android", isTV: true });
  mockAsksVersion = true;
  down.add("items").add("version");
  const api = await renderCollection(1);
  const retry = await screen.findByText("home.retry");
  const held: (() => void)[] = [];
  api.axiosInstance.interceptors.request.use(async (config) => {
    if (config.url?.includes("/Items?"))
      await new Promise<void>((resolve) => held.push(resolve));
    return config;
  });

  down.clear();
  await fireEvent.press(retry);
  // The list asked for on Retry, then the one for the version.
  await waitFor(() => expect(held.length).toBeGreaterThan(1));
  expect(screen.queryByText("home.retry")).toBe(retry);
  expect(retry).toHaveStyle({ opacity: 0 });

  api.axiosInstance.interceptors.request.clear();
  await act(async () => {
    for (const answer of held) answer();
  });
  expect(await screen.findByText("Movie 1")).toBeTruthy();
  expect(screen.queryByText("home.retry")).toBeNull();
});

// A server that is down fails them along with the list.
test.each([
  ["asks again for filter options that failed too", true, 2],
  ["leaves filter options alone that were loaded", false, 1],
])("on Retry %s", async (_, filtersFail, requests) => {
  stubReactNative({ OS: "ios", isTV: false });
  down.add("collection");
  if (filtersFail) down.add("filters");
  const api = await renderCollection(1);
  await screen.findByText("common.something_went_wrong");

  down.clear();
  await fireEvent.press(screen.getByText("home.retry"));

  expect(await screen.findByText("Movie 1")).toBeTruthy();
  expect(
    api.mock.history.get.filter(
      ({ url }) => new URL(url!).pathname === "/Items/Filters",
    ),
  ).toHaveLength(requests);
});

// Which sort key goes to the server can depend on its version.
test.each([
  ["phone", false],
  ["TV", true],
])("asks again on %s for the server's version on Retry", async (_, isTV) => {
  stubReactNative({ OS: "ios", isTV });
  mockAsksVersion = true;
  down.add("items").add("version");
  const { queryClient } = await renderPage(collectionServer(1));
  await screen.findByText("common.something_went_wrong");

  down.clear();
  await fireEvent.press(screen.getByText("home.retry"));

  expect(await screen.findByText("Movie 1")).toBeTruthy();
  await waitFor(() =>
    expect(queryClient.getQueryData(["jellyfin", "serverInfo"])).toMatchObject({
      Version: "12.0.0",
    }),
  );
});

// The items are not asked for until the collection has set its own filters, so
// having none yet is no failure.
test.each([
  ["phone", false],
  ["TV", true],
])(
  "keeps loading on %s until the collection has its own filters",
  async (_, isTV) => {
    stubReactNative({ OS: "ios", isTV });
    mockFocused = false;
    const api = collectionServer(1);
    const { queryClient } = await renderPage(api);
    await waitFor(() =>
      expect(
        queryClient.getQueryData(["collection", "collection-1"]),
      ).toBeTruthy(),
    );
    // React Query tells the page in a later task.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

    expect(screen.queryByText("common.something_went_wrong")).toBeNull();
    expect(screen.queryByText("search.no_results")).toBeNull();

    await setFocused(true);
    expect(await screen.findByText("Movie 1")).toBeTruthy();
  },
);
