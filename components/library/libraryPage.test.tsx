// Spec for app/(auth)/(tabs)/(libraries,pinned)/[libraryId].tsx. It lives here rather
// than next to the page because Expo Router turns every file under app/ into a
// route. The TV list and toolbar render through the native component doubles.
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  QueryCache,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import { createContext, useContext } from "react";
import { BackHandler, FlatList } from "react-native";
import { toast } from "sonner-native";
import { posterGridColumns } from "@/components/cards/posterGridColumns";
import { CHIP_ROW_HEIGHT } from "@/components/common/ChipRow";
import { TVPadding } from "@/constants/TVSizes";
import { TVOS_TAB_BAR_TOP_INSET } from "@/constants/Values";
import { useTVItemActionModal } from "@/hooks/useTVItemActionModal";
import { useTVLibrarySheet } from "@/hooks/useTVLibrarySheet";
import { apiAtom } from "@/providers/JellyfinProvider";
import {
  flashListOffset,
  flashListTopRow,
  holdFlashListLoad,
  moveFlashList,
  scrollFlashList,
} from "@/test-utils/flashList";
import { makeApi } from "@/test-utils/jellyfinApi";
import { callListHandler, listData, scrollListTo } from "@/test-utils/lists";
import { clearMmkv, fillDisk } from "@/test-utils/mmkv";
import { UnderNativeTabs } from "@/test-utils/nativeTabs";
import { PageFrame } from "@/test-utils/pageFrame";
import { stubReactNative } from "@/test-utils/reactNative";
import {
  audioLanguageFilterAtom,
  FilterByOption,
  filterByAtom,
  filterOwnerAtom,
  genreFilterAtom,
  genrePreferenceAtom,
  officialRatingFilterAtom,
  SortByOption,
  SortOrderOption,
  sortByAtom,
  sortByPreferenceAtom,
  sortOrderAtom,
  subtitleLanguageFilterAtom,
  tagPreferenceAtom,
  tagsFilterAtom,
  yearFilterAtom,
  yearPreferenceAtom,
} from "@/utils/atoms/filters";
import type { TVLibrarySheetState } from "@/utils/atoms/tvLibrarySheet";
import { recentlyAddedSeeAllParams } from "@/utils/library/seeAll";
import { writeToLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { scaleSize } from "@/utils/scaleSize";

let mockTopInset = 0;
let mockWindowWidth = 1920;
const mockWindowListeners = new Set<() => void>();
let mockListColumns: number | undefined;
let mockFocused = true;
let mockRouteName = "[libraryId]";
const mockPush = jest.fn();
const mockFocusListeners = new Set<() => void>();
/** Inside, the page is the pinned tab's: in front while the other one is not. */
const mockPinnedTab = createContext(false);
const mockUsePinnedTab = () => useContext(mockPinnedTab);
let mockVersion: string | undefined;
const mockOpenSheet = jest.fn<void, [NonNullable<TVLibrarySheetState>]>();
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => {
  const { useSyncExternalStore } = jest.requireActual("react");
  const subscribe = (listener: () => void) => {
    mockWindowListeners.add(listener);
    return () => mockWindowListeners.delete(listener);
  };
  return {
    __esModule: true,
    default: () => ({
      width: useSyncExternalStore(subscribe, () => mockWindowWidth),
      height: 1080,
      scale: 1,
      fontScale: 1,
    }),
  };
});
/** Turns the phone, or gives the page another share of the screen. */
const resizeTo = (width: number) =>
  act(async () => {
    mockWindowWidth = width;
    for (const listener of mockWindowListeners) listener();
  });
jest.mock("@/constants/TVPosterSizes", () => ({
  useScaledTVPosterSizes: () => ({ poster: 224 }),
}));
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({
    top: mockTopInset,
    right: 0,
    bottom: 0,
    left: 0,
  }),
}));

afterEach(() => {
  mockTopInset = 0;
  mockWindowWidth = 1920;
  mockListColumns = undefined;
  mockFocused = true;
  mockVersion = undefined;
  mockDrawnCards.length = 0;
  holdFlashListLoad(false);
  filterAnswer = ALL_FILTERS;
  libraryAnswered = undefined;
  libraryFails = false;
  mockRouteName = "[libraryId]";
  // What a library remembers of its filters.
  clearMmkv();
  jest.restoreAllMocks();
});

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);

const mockParams: { current: Record<string, unknown> } = { current: {} };
const mockWriteToLog = jest.mocked(writeToLog);

jest.mock("expo-router", () => {
  const { useEffect, useSyncExternalStore } = jest.requireActual("react");
  const useIsFocused = (): boolean => {
    const pinned = mockUsePinnedTab();
    return useSyncExternalStore(
      (listener: () => void) => {
        mockFocusListeners.add(listener);
        return () => mockFocusListeners.delete(listener);
      },
      () => mockFocused !== pinned,
    );
  };
  return {
    useIsFocused,
    useLocalSearchParams: () => {
      const { libraryId } = mockParams.current;
      return mockUsePinnedTab() ? { libraryId } : mockParams.current;
    },
    useNavigation: () => ({
      setOptions: () => {},
      getState: () => ({ routes: [] }),
      reset: () => {},
    }),
    // Focused on mount, and until a test puts another screen in front.
    useFocusEffect: (effect: () => undefined | (() => void)) => {
      const focused = useIsFocused();
      useEffect(() => (focused ? effect() : undefined), [effect, focused]);
    },
  };
});
jest.mock("expo-router/react-navigation", () => ({
  useHeaderHeight: () => 90,
  useStateForPath: () => ({
    routes: [
      {
        name: mockUsePinnedTab() ? "(pinned)" : "(libraries)",
        state: { routes: [{ name: mockRouteName }] },
      },
    ],
  }),
}));
// The same with every render, as the real one: cards are drawn again otherwise.
jest.mock("@/hooks/useAppRouter", () => {
  const router = {
    push: (...args: unknown[]) => mockPush(...args),
    replace: () => {},
    back: () => {},
  };
  return { __esModule: true, default: () => router };
});
// The settings read the session from utils/atoms/api and the page from the
// provider: one pair of atoms serves both, and the real api module would load
// react-native-device-info.
jest.mock("@/utils/atoms/api", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null), userAtom: atom({ Id: "user-1" }) };
});
const mockShowModal = jest.fn();
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({ showModal: mockShowModal, hideModal: () => {} }),
}));
// The filter chips stay real, for what they ask for. Their sheet is handed to
// the modal, never rendered here.
jest.mock("@/components/filters/FilterSheetContent", () => ({
  FilterSheetContent: () => null,
}));
// The settings only read its table of bitrates. The component pulls in the
// bottom sheet, which needs the native worklets.
// The shared list double, which also says how many columns it was asked for,
// and how often the page rendered it.
let mockListRenders = 0;
jest.mock("@shopify/flash-list", () => {
  const { FlashList } = jest.requireActual(
    "@/test-utils/flashList",
  ).flashListModule;
  return {
    FlashList: (props: { numColumns?: number }) => {
      mockListColumns = props.numColumns;
      mockListRenders += 1;
      return <FlashList {...props} />;
    },
  };
});
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => mockVersion,
}));
jest.mock("@/hooks/useRefreshLibraryOnFocus", () => ({
  useRefreshLibraryOnFocus: () => {},
}));
jest.mock("@/hooks/useLibraryPlayQueue", () => ({
  useLibraryPlayQueue: () => ({
    playAll: () => {},
    shuffle: () => {},
    isStarting: false,
  }),
}));
jest.mock("@/hooks/useTVItemActionModal", () => {
  const showItemActions = () => {};
  return { useTVItemActionModal: jest.fn(() => ({ showItemActions })) };
});
jest.mock("@/hooks/useTVLibrarySheet", () => ({
  useTVLibrarySheet: jest.fn(() => ({ openSheet: mockOpenSheet })),
}));
const mockGrid: { current: Record<string, unknown> } = { current: {} };
jest.mock("@/components/cards/useCardGrid", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    useCardGrid: (options: Record<string, unknown>) => {
      mockGrid.current = options;
      const cardWidth = mockWindowWidth / 10;
      return {
        data: options.items,
        cardWidth,
        // The list double has a row of 100 for every item of a row.
        tallestRatio: cardWidth / (100 * Number(options.columns)),
        renderEmpty: () => null,
        renderItem: ({ item }: { item: BaseItemDto }) => (
          <Text>{item.Name}</Text>
        ),
        keyExtractor: (item: BaseItemDto) => item.Id,
        rowGap: 0,
        actionSheet: null,
      };
    },
  };
});
jest.mock("sonner-native", () => ({
  toast: { success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));
jest.mock("@/components/common/TouchableItemRouter", () => ({
  getItemNavigation: () => ({}),
}));
jest.mock("@/components/common/HeaderButton", () => ({
  HeaderButton: () => null,
}));
// A marker is enough: the sheet's own behaviour has its own tests.
jest.mock("@/components/music/PlaylistOptionsSheet", () => ({
  PlaylistOptionsSheet: ({
    playlist,
  }: {
    playlist: { Id?: string } | null;
  }) => {
    const { Text } = require("react-native");
    return <Text>{`playlist-options:${playlist?.Id}`}</Text>;
  },
}));
// Sits in the filter bar, so its renders are the bar's. The real button is an
// icon with no name to find it by; what it does is the app's own.
const mockFilterBarRender = jest.fn();
jest.mock("@/components/filters/ResetFiltersButton", () => {
  const { Text } = jest.requireActual("react-native");
  const { useFilterReset } = jest.requireActual("@/hooks/useFilterReset");
  return {
    ResetFiltersButton: ({
      savedId,
      sortOptions,
      defaultSortBy,
    }: {
      savedId: string;
      sortOptions: unknown;
      defaultSortBy: unknown;
    }) => {
      mockFilterBarRender();
      const { resetAllFilters } = useFilterReset(
        savedId,
        sortOptions,
        defaultSortBy,
      );
      return <Text onPress={resetAllFilters}>reset</Text>;
    },
  };
});
jest.mock("@/components/library/AlphabetRail", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    AlphabetRail: ({ onSelect }: { onSelect: (letter: string) => void }) =>
      ["#", "C", "G", "N", "T"].map((letter) => (
        <Text key={letter} onPress={() => onSelect(letter)}>
          {letter}
        </Text>
      )),
  };
});
jest.mock("@/components/library/LibraryPlayButtons", () => ({
  LibraryPlayButtons: () => null,
}));
jest.mock("@/components/library/LibraryTabs", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    LibraryTabs: ({
      tabs,
      onSelect,
    }: {
      tabs: string[];
      onSelect: (tab: string) => void;
    }) =>
      tabs.map((tab) => (
        <Text key={tab} onPress={() => onSelect(tab)}>
          {`tab:${tab}`}
        </Text>
      )),
  };
});
jest.mock("@/components/tv/TVButton", () => ({
  TVButton: jest.requireActual("react-native").Pressable,
}));
jest.mock("@/components/tv", () => ({ TVFocusablePoster: () => null }));
// A card that can take the focus, and is known by its title to who asks for it.
const CARD_HEIGHT = 430;
const mockDrawnCards: (string | undefined)[] = [];
jest.mock("@/components/tv/TVPosterCard", () => {
  const { useEffect } = jest.requireActual("react");
  const { Text } = jest.requireActual("react-native");
  return {
    tvPosterCardHeight: () => 430,
    TVPosterCard: ({
      item,
      onPress,
      onFocus,
      refSetter,
    }: {
      item: { Name?: string };
      onPress: () => void;
      onFocus: () => void;
      refSetter?: (card: unknown) => void;
    }) => {
      mockDrawnCards.push(item.Name);
      useEffect(() => {
        refSetter?.(item.Name);
        return () => refSetter?.(null);
      }, [refSetter, item.Name]);
      return (
        <Text onPress={onPress} onFocus={onFocus}>
          {item.Name}
        </Text>
      );
    },
  };
});
jest.mock("@/utils/requestTVFocus", () => ({ requestTVFocus: jest.fn() }));

const LIBRARY_ID = "f137a2dd21bbc1b99aa5c0f6bf02a805";

// What Jellyfin answered in Sentry REACT-NATIVE-EM and EN.
const VALIDATION_PROBLEM = {
  title: "One or more validation errors occurred.",
  status: 400,
  errors: { itemId: ["The value is not valid."] },
};

type LibraryKind = { Type: string; CollectionType?: string };

const MOVIES: LibraryKind = {
  Type: "CollectionFolder",
  CollectionType: "movies",
};

// What `/Playlists/{id}/Items` answers. Only that route names the entries:
// `/Items` lists a video once, without its entry id, on every Jellyfin.
let playlistEntries: { Id: string; PlaylistItemId: string }[] = [];

const ALL_FILTERS = { Genres: ["Drama"], Years: [2021], Tags: ["Family"] };
// What `/Items/Filters` answers; a promise that never settles is still loading.
let filterAnswer: object | Promise<never> = ALL_FILTERS;
// Holds back what the server says of the library itself, until it resolves.
let libraryAnswered: Promise<void> | undefined;
let libraryFails = false;

type Titles = { Id: string; Name: string }[];

/** What the server answers to `GET /Items` for a library of these items. */
const listedItems = (items: Titles, url: string) => {
  const params = new URL(url).searchParams;
  const start = Number(params.get("startIndex"));
  const before = params.get("nameLessThan");
  const found = items.filter(({ Name }) => !before || Name < before);
  return {
    Items: found.slice(start, start + Number(params.get("limit"))),
    TotalRecordCount: found.length,
  };
};

const libraryServer = (items: Titles = [], library: LibraryKind = MOVIES) => {
  const api = makeApi();
  api.mock
    .onGet(/\/Items\/Filters2?\?/)
    .reply(async () => [200, await filterAnswer]);
  api.mock.onGet(new RegExp(`/Items/${LIBRARY_ID}\\?`)).reply(async () => {
    await libraryAnswered;
    if (libraryFails) return [500];
    return [200, { Id: LIBRARY_ID, Name: "Films", ...library }];
  });
  api.mock.onGet(/\/Items\/[^/?]+\?/).reply(400, VALIDATION_PROBLEM);
  api.mock
    .onGet(/\/Playlists\/[^/]+\/Items/)
    .reply(() => [200, { Items: playlistEntries }]);
  api.mock.onDelete(/\/Playlists\/[^/]+\/Items/).reply(204);
  api.mock
    .onGet(/\/Items\?/)
    .reply(({ url }) => [200, listedItems(items, url!)]);
  return api;
};

const setFocused = (focused: boolean) =>
  act(async () => {
    mockFocused = focused;
    for (const listener of mockFocusListeners) listener();
  });

/** Opens a title over the library, and comes back to it. */
const leaveAndReturn = async () => {
  for (const focused of [false, true]) await setFocused(focused);
};

const renderLibrary = async (
  libraryId: unknown,
  items: Titles = [],
  library?: LibraryKind,
  {
    pageWidth,
    params,
    prepare,
    alsoPinned,
  }: {
    pageWidth?: number;
    params?: Record<string, string>;
    /** Changes what the server answers before anything is asked of it. */
    prepare?: (api: ReturnType<typeof libraryServer>) => void;
    /** The library stays open in a tab it is pinned to, too. */
    alsoPinned?: boolean;
  } = {},
) => {
  mockParams.current = { libraryId, ...params };
  const api = libraryServer(items, library);
  prepare?.(api);
  const errors: Error[] = [];
  // No retry, and nothing collected: either keeps Jest from exiting.
  const client = new QueryClient({
    queryCache: new QueryCache({ onError: (error) => errors.push(error) }),
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });
  const store = createStore();
  store.set(apiAtom, api as never);
  // Required here so the platform each test sets is the one the page sees.
  const LibraryPage =
    require("@/app/(auth)/(tabs)/(libraries,pinned)/[libraryId]").default;
  await render(
    <QueryClientProvider client={client}>
      <JotaiProvider store={store}>
        {pageWidth ? (
          <PageFrame width={pageWidth} height={1080}>
            <LibraryPage />
          </PageFrame>
        ) : (
          <LibraryPage />
        )}
        {alsoPinned && (
          <mockPinnedTab.Provider value>
            <LibraryPage />
          </mockPinnedTab.Provider>
        )}
      </JotaiProvider>
    </QueryClientProvider>,
    { wrapper: UnderNativeTabs },
  );
  // Lets the queries started on mount, and the ones they unlock, settle.
  await act(async () => {});
  await act(async () => {});
  return {
    api,
    client,
    store,
    requested: api.mock.history.get.map((get) => get.url),
    errors,
  };
};

describe.each([
  ["phone", false],
  ["TV", true],
])("on a %s", (_platform, isTV) => {
  beforeEach(() => stubReactNative({ OS: "android", isTV }));

  test("loads genres, years and tags in one request", async () => {
    const { api } = await renderLibrary(LIBRARY_ID, shows(1));
    await screen.findByText(isTV ? "Show 1" : "library.filters.genres");
    // Official ratings use the same endpoint with an item type filter.
    const requests = api.mock.history.get.filter(({ url }) => {
      const { pathname, searchParams } = new URL(url!);
      return (
        pathname === "/Items/Filters" && !searchParams.has("includeItemTypes")
      );
    });
    expect(requests).toHaveLength(1);
  });

  test.each([
    // Offered by a Movies library, so a saved choice keeps working.
    ["PremiereDate", "PremiereDate"],
    // Not offered there: the grid falls back to the name.
    ["Studio", "SortName"],
  ])("sends a sort saved as %s as %s", async (saved, sent) => {
    const preference = JSON.stringify({ [LIBRARY_ID]: saved });
    storage.set("sortByPreference", preference);
    const { api } = await renderLibrary(LIBRARY_ID, shows(1));
    await screen.findByText(isTV ? "Show 1" : "library.filters.genres");

    const requests = api.mock.history.get
      .map(({ url }) => new URL(url!))
      .filter(({ pathname }) => pathname === "/Items");
    expect(requests.at(-1)?.searchParams.getAll("sortBy")[0]).toBe(sent);
    // The saved choice itself is left alone.
    expect(storage.getString("sortByPreference")).toBe(preference);
  });

  // Sentry REACT-NATIVE-EM and EN: the music notification's link reached this
  // route as the library "notification.click", which was asked for as an item,
  // then as the parent of the filters.
  test("asks the server for nothing when the library id is not one", async () => {
    const { requested, errors } = await renderLibrary("notification.click");

    expect(requested).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("says the screen does not exist instead", async () => {
    await renderLibrary("notification.click");

    expect(screen.getByText("not_found.title")).toBeTruthy();
  });

  test("still asks for a library named by its id", async () => {
    const { requested, errors } = await renderLibrary(LIBRARY_ID);

    // The TV asks for its filters alongside the library, not after it.
    expect(requested).toContainEqual(
      expect.stringContaining(`/Items/${LIBRARY_ID}?`),
    );
    expect(errors).toEqual([]);
  });
});

test("logs what the refused id looked like, never the id itself", async () => {
  stubReactNative({ OS: "android" });
  await renderLibrary("notification.click");

  expect(mockWriteToLog).toHaveBeenCalledTimes(1);
  const [level, message] = mockWriteToLog.mock.calls[0];
  expect(level).toBe("WARN");
  expect(message).toContain("libraryId (string of length 18)");
  expect(message).not.toContain("notification.click");
});

// A param repeated in a url reaches the screen as an array.
test("asks for nothing when the library id arrives as a list", async () => {
  stubReactNative({ OS: "android" });
  const { requested } = await renderLibrary([LIBRARY_ID, LIBRARY_ID]);

  expect(requested).toEqual([]);
});

const onlyScrollView = (horizontal: boolean) => {
  const views = screen.container.queryAll(
    (node) =>
      node.type === "RCTScrollView" && !!node.props.horizontal === horizontal,
  );
  expect(views).toHaveLength(1);
  return views[0];
};

const libraryList = () => onlyScrollView(false);

const shows = (total: number) =>
  Array.from({ length: total }, (_, index) => ({
    Id: `show-${index + 1}`,
    Name: `Show ${index + 1}`,
  }));

test("counts its columns on the page when the window is wider", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  mockWindowWidth = 1210;
  await renderLibrary(LIBRARY_ID, shows(1), undefined, { pageWidth: 800 });

  await waitFor(() => expect(mockListColumns).toBe(posterGridColumns(800)));
});

test("renders the phone filter header without mounting TV sheets", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  await renderLibrary(LIBRARY_ID);
  expect(await screen.findByText("library.filters.genres")).toBeTruthy();
  expect(useTVLibrarySheet).not.toHaveBeenCalled();
  expect(useTVItemActionModal).not.toHaveBeenCalled();
});

const chipStrip = () => onlyScrollView(true);

// The options land after the bar is up, and change nothing in the list.
test("keeps the phone filter bar mounted when its options arrive", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  let answer!: (filters: object) => void;
  filterAnswer = new Promise<object>((resolve) => {
    answer = resolve;
  });
  await renderLibrary(LIBRARY_ID, shows(1));
  await screen.findByText("library.filters.genres");
  const strip = chipStrip();

  mockShowModal.mockClear();
  await act(async () => answer(ALL_FILTERS));
  // A chip without options opens nothing, so this is when they are there.
  await waitFor(async () => {
    await fireEvent.press(screen.getByText("library.filters.genres"));
    expect(mockShowModal).toHaveBeenCalled();
  });

  expect(chipStrip()).toBe(strip);
});

test("leaves the phone filter bar alone when the page renders for something else", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  await renderLibrary(LIBRARY_ID, shows(1));
  await screen.findByText("library.filters.genres");
  mockFilterBarRender.mockClear();
  const listRenders = mockListRenders;

  // The page keeps the header's height, for the letter rail.
  let header = chipStrip().parent!;
  while (!header.props.onLayout) header = header.parent!;
  await fireEvent(header, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 123 } },
  });

  expect(mockListRenders).toBeGreaterThan(listRenders);
  expect(mockFilterBarRender).not.toHaveBeenCalled();
});

/** What an earlier session saved for the library. */
/** Saves a choice the way the app did before each tab had its own. */
const save = (preference: string, value: unknown) =>
  storage.set(preference, JSON.stringify({ [LIBRARY_ID]: value }));

/** What the Library tab's page is saved under. */
const LIBRARY_TAB_ID = `(libraries)/${LIBRARY_ID}`;
const savedInLibraryTab = (preference: string) =>
  JSON.parse(storage.getString(preference) ?? "{}")[LIBRARY_TAB_ID];

/** Holds back the answer to every list asked for from now on. */
const holdItems = (
  api: ReturnType<typeof libraryServer>,
  answer: (params: URLSearchParams) => { Id: string; Name: string }[],
) => {
  let land!: () => void;
  const landing = new Promise<void>((resolve) => {
    land = resolve;
  });
  api.mock.onGet(/\/Items\?/).reply(async ({ url }) => {
    await landing;
    const Items = answer(new URL(url!).searchParams);
    return [200, { Items, TotalRecordCount: Items.length }];
  });
  return () => act(async () => land());
};

const pickGenre = async (genre: string) => {
  await fireEvent.press(await screen.findByText("library.filters.genres"));
  const list = mockShowModal.mock.lastCall?.[0].props;
  await act(async () => list.set([genre]));
};

// The row lost its place when a pick mounted it again, with the list or with
// the loader that stood in for the whole page.
test.each([
  ["with tabs", "12.0.0", 3],
  ["without tabs", undefined, 0],
])(
  "keeps the phone filter bar mounted while a pick loads and lands, %s",
  async (_, version, tabCount) => {
    stubReactNative({ OS: "ios", isTV: false });
    mockVersion = version;
    const { api } = await renderLibrary(LIBRARY_ID, shows(2));
    await screen.findByText("Show 1");
    expect(screen.queryAllByText(/^tab:/)).toHaveLength(tabCount);
    const strip = chipStrip();
    const land = holdItems(api, () => [{ Id: "drama", Name: "A Drama" }]);

    await pickGenre("Drama");
    expect(screen.queryByText("Show 1")).toBeNull();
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
    const { api } = await renderLibrary(LIBRARY_ID, shows(9));
    await screen.findByText("Show 1");
    await scrollFlashList(500);
    // Sent the other way round, the title on screen is in the results too.
    const land = holdItems(api, () => shows(8).reverse());

    await pickGenre("Drama");
    await land();
    await waitFor(() => expect(flashListTopRow()).toHaveTextContent("Show 8"));

    expect(flashListOffset()).toBe(topOffset);
  },
);

test("shows another tab from the top, and the first one again", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  mockVersion = "12.0.0";
  await renderLibrary(LIBRARY_ID, shows(9));
  await screen.findByText("Show 1");

  for (const tab of ["playlists", "items"]) {
    await scrollFlashList(500);
    await fireEvent.press(screen.getByText(`tab:${tab}`));
    await screen.findByText("Show 1");
    expect(flashListOffset()).toBe(-90);
  }
});

test("keeps the phone list in place when it is read again", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  const { client } = await renderLibrary(LIBRARY_ID, shows(9));
  await screen.findByText("Show 1");
  await scrollFlashList(500);
  await act(() =>
    client.invalidateQueries({ queryKey: ["library-items", LIBRARY_ID] }),
  );

  expect(flashListOffset()).toBe(500);
});

/** Some titles for each letter: A1, A2, B1 and so on. */
const lettered = (each = 2): Titles =>
  [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].flatMap((letter) =>
    Array.from({ length: each }, (_, index) => {
      const Name = `${letter}${index + 1}`;
      return { Id: Name, Name };
    }),
  );

const openPhoneLetters = async (each?: number) => {
  // Its list has no header over it, so a row at the top is the first one seen.
  stubReactNative({ OS: "android", isTV: false });
  mockVersion = "10.11.3";
  const view = await renderLibrary(LIBRARY_ID, lettered(each));
  await waitFor(() => expect(listData()).toHaveLength(26 * (each ?? 2)));
  return view;
};
const expectOnTop = (title: string) =>
  waitFor(() => expect(flashListTopRow()).toHaveTextContent(title));

test("opens the phone list at the place a letter has in it", async () => {
  await openPhoneLetters();
  const strip = chipStrip();

  await fireEvent.press(screen.getByText("N"));
  await expectOnTop("N1");

  // The titles before it are still above, and share its row.
  expect(listData()).toHaveLength(52);
  expect(listData()[25]).toMatchObject({ Name: "M2" });
  expect(chipStrip()).toBe(strip);
});

// Name, A to Z stands in for a sort the library does not offer. The letters go
// by what is on the screen, not by the order the other sort was saved with.
test("counts to a letter in the order shown in place of the saved one", async () => {
  storage.set("sortByPreference", JSON.stringify({ [LIBRARY_ID]: "Studio" }));
  storage.set(
    "sortOrderPreference",
    JSON.stringify({ [LIBRARY_ID]: "Descending" }),
  );
  await openPhoneLetters();

  await fireEvent.press(screen.getByText("N"));
  await expectOnTop("N1");
});

test("opens the phone list at the letter after a jump back", async () => {
  const { api } = await openPhoneLetters();
  await fireEvent.press(screen.getByText("T"));
  await expectOnTop("T1");
  await scrollFlashList(4000);

  let land!: () => void;
  const landing = new Promise<void>((resolve) => {
    land = resolve;
  });
  api.mock.onGet(/\/Items\?/).reply(async ({ url }) => {
    await landing;
    return [200, listedItems(lettered(), url!)];
  });
  await fireEvent.press(screen.getByText("N"));
  // The titles being left stay up, and in place, until the new ones are there.
  expect(flashListTopRow()).toHaveTextContent("U1");
  await act(async () => land());
  await expectOnTop("N1");

  // The same letter again is the way back to the first of its titles.
  await scrollFlashList(4000);
  await fireEvent.press(screen.getByText("N"));
  await expectOnTop("N1");
});

test.each([
  ["the first list", false],
  ["what a pick finds", true],
])("opens at a letter tapped before %s is there", async (_, isPick) => {
  stubReactNative({ OS: "android", isTV: false });
  mockVersion = "10.11.3";
  let land!: () => void;
  const landing = new Promise<void>((resolve) => {
    land = resolve;
  });
  const hold = (api: ReturnType<typeof libraryServer>) =>
    answerPages(api, lettered(9), () => landing);
  const { api } = await renderLibrary(LIBRARY_ID, lettered(9), undefined, {
    prepare: isPick ? undefined : hold,
  });
  if (isPick) {
    await waitFor(() => expect(listData()).toHaveLength(234));
    hold(api);
    await pickGenre("Drama");
  }
  await fireEvent.press(await screen.findByText("N"));
  expect(listData()).toHaveLength(0);

  await act(async () => land());
  await expectOnTop("N1");
  expect(listData()).toHaveLength(234);
});

// Below the header, which iOS draws over the list.
test("shows the top of the phone list for a letter in its first row", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  mockVersion = "10.11.3";
  const movies = ["Alien", "Casino", "Fargo", "Gladiator", "Heat"].map(
    (Name) => ({ Id: Name, Name }),
  );
  await renderLibrary(LIBRARY_ID, movies);
  await screen.findByText("Alien");
  await scrollFlashList(300);

  await fireEvent.press(screen.getByText("C"));
  await waitFor(() => expect(flashListOffset()).toBe(-90));
});

test("shows what a pick finds from the top after a letter", async () => {
  await openPhoneLetters();
  const strip = chipStrip();
  await fireEvent.press(screen.getByText("N"));
  await expectOnTop("N1");

  await pickGenre("Drama");
  await expectOnTop("A1");
  expect(chipStrip()).toBe(strip);
  expect(listData()).toHaveLength(52);
});

// The letter belongs to the list it was tapped in.
test("opens a tab at its top again after a letter in it", async () => {
  stubReactNative({ OS: "android", isTV: false });
  mockVersion = "12.0.0";
  await renderLibrary(LIBRARY_ID, lettered());
  await waitFor(() => expect(listData()).toHaveLength(52));
  await fireEvent.press(screen.getByText("N"));
  // N1 is the 27th, and stands clear of the tabs that float over the list.
  await waitFor(() => expect(flashListOffset()).toBe(2600 - CHIP_ROW_HEIGHT));

  await fireEvent.press(screen.getByText("tab:playlists"));
  await expectOnTop("A1");
  await fireEvent.press(screen.getByText("tab:items"));
  await expectOnTop("A1");
});

test.each([
  ["is turned", 1080],
  // As in a split view, or beside the player.
  ["gets another share of the screen", 700],
])("goes back to the letter when the page %s", async (_, width) => {
  await openPhoneLetters(9);
  const columns = mockListColumns;
  await fireEvent.press(screen.getByText("N"));
  await expectOnTop("N1");

  // The list starts over, and shows its top until it has measured a row.
  holdFlashListLoad();
  await resizeTo(width);
  expect(mockListColumns).not.toBe(columns);
  expect(flashListTopRow()).toHaveTextContent("A1");
  expect(listData()).toHaveLength(36);
  await scrollListTo(0, 11);
  await callListHandler("onLoad");
  await expectOnTop("N1");
  expect(listData()).toHaveLength(234);

  // The insets come after the window, and make the cards narrower: what the
  // list has worked out with the rows it measured first is of no use.
  await resizeTo(width - 20);
  expect(listData()).toHaveLength(36);
  await callListHandler("onLoad");
  await expectOnTop("N1");

  await fireEvent.press(screen.getByText("#"));
  await expectOnTop("A1");
});

test("goes back to the row the user scrolled to when the page is turned", async () => {
  await openPhoneLetters(9);
  await fireEvent.press(screen.getByText("N"));
  await expectOnTop("N1");
  await scrollFlashList(15000);
  await expectOnTop("Q7");

  // iOS moves the list with the bars over it before it tells of the turn.
  await moveFlashList(15038);
  await resizeTo(1080);
  await expectOnTop("Q7");
});

test("offers to try again when the phone list cannot read on", async () => {
  const { api } = await openPhoneLetters(9);
  expect(toast.error).not.toHaveBeenCalled();

  // N is the 118th title, on the fourth page.
  let isDown = true;
  answerPages(api, lettered(9), (start) => {
    if (isDown && start === 108) throw new Error("unavailable");
  });
  await fireEvent.press(screen.getByText("N"));
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  expect(flashListTopRow()).toHaveTextContent("A1");

  const { action } = jest.mocked(toast.error).mock.lastCall![1] as {
    action: { label: string; onClick: () => void };
  };
  expect(action.label).toBe("home.retry");
  expect(toast.dismiss).not.toHaveBeenCalled();
  isDown = false;
  await act(async () => action.onClick());
  await expectOnTop("N1");
  expect(toast.error).toHaveBeenCalledTimes(1);
  expect(toast.dismiss).toHaveBeenCalledWith("library-grid");
});

test("tells of a phone list that cannot read on only while it is seen", async () => {
  const { api } = await openPhoneLetters(9);
  let fail!: () => void;
  const pending = new Promise<void>((_, reject) => {
    fail = () => reject(new Error("unavailable"));
  });
  const starts = answerPages(api, lettered(9), () => pending);
  await fireEvent.press(screen.getByText("N"));
  await waitFor(() => expect(starts.length).toBeGreaterThan(0));

  await setFocused(false);
  await act(async () => fail());
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(toast.error).not.toHaveBeenCalled();

  await setFocused(true);
  expect(toast.error).toHaveBeenCalledTimes(1);
  expect(toast.dismiss).not.toHaveBeenCalled();

  await setFocused(false);
  expect(toast.dismiss).toHaveBeenCalledWith("library-grid");
});

// Joined with commas, the two selections read the same.
test("drops a genre's titles for two genres that spell its name", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  createStore().set(genrePreferenceAtom, {
    [LIBRARY_ID]: ["Action,Adventure"],
  });
  const { api, store } = await renderLibrary(LIBRARY_ID, shows(9));
  await screen.findByText("Show 1");
  await scrollFlashList(500);

  const land = holdItems(api, () => shows(8));
  await act(async () => store.set(genreFilterAtom, ["Action", "Adventure"]));
  expect(screen.queryByText("Show 6")).toBeNull();
  await land();
  await screen.findByText("Show 1");
  expect(flashListOffset()).toBe(-90);
});
// The list applies as it closes, with the setter of the render that opened it.
test.each([
  ["genres", genrePreferenceAtom, ["Drama", "Comedy"]],
  ["years", yearPreferenceAtom, ["2021", "2022"]],
  ["tags", tagPreferenceAtom, ["Family", "Space"]],
] as const)(
  "asks for several %s, next to what other libraries saved meanwhile",
  async (filter, preferenceAtom, picks) => {
    stubReactNative({ OS: "ios", isTV: false });
    const { api, store } = await renderLibrary(LIBRARY_ID);
    await fireEvent.press(await screen.findByText(`library.filters.${filter}`));
    const list = mockShowModal.mock.lastCall?.[0].props;
    expect(list.multiple).toBe(true);

    await act(async () => store.set(preferenceAtom, { other: ["Saved"] }));
    api.mock.resetHistory();
    await act(async () => list.set([...picks]));

    expect(store.get(preferenceAtom)).toEqual({
      other: ["Saved"],
      [LIBRARY_TAB_ID]: picks,
    });
    const asked = api.mock.history.get
      .map(({ url }) => new URL(url!))
      .filter(({ pathname }) => pathname === "/Items")
      .map(({ searchParams }) => searchParams.getAll(filter));
    expect(asked).toEqual([picks]);
  },
);

// The server stops listing a genre once its last item is gone, but the library
// still filters on it: picks add up, so it has to be there to be taken back.
test.each([
  ["genres", "genrePreference", "Western", ["Western", "Drama"]],
  ["years", "yearPreference", "1950", ["1950", "2021"]],
  ["tags", "tagPreference", "Gone", ["Gone", "Family"]],
] as const)(
  "offers a saved pick the server no longer lists among the %s",
  async (filter, preference, gone, offered) => {
    stubReactNative({ OS: "ios", isTV: false });
    save(preference, [gone]);
    await renderLibrary(LIBRARY_ID);
    await fireEvent.press(await screen.findByText(`library.filters.${filter}`));

    const list = mockShowModal.mock.lastCall?.[0].props;
    expect(list.initialValues()).toEqual([gone]);
    expect([...list.data].sort()).toEqual([...offered].sort());
  },
);

describe.each([
  ["genres", "Genres", "genrePreference", "Western"],
  ["years", "Years", "yearPreference", "1950"],
  ["tags", "Tags", "tagPreference", "Gone"],
] as const)(
  "with no %s left on the server",
  (filter, field, preference, gone) => {
    beforeEach(() => save(preference, [gone]));

    const openPhoneList = async () => {
      stubReactNative({ OS: "ios", isTV: false });
      await renderLibrary(LIBRARY_ID);
      mockShowModal.mockClear();
      await fireEvent.press(
        await screen.findByText(`library.filters.${filter}`),
      );
    };

    test("still offers a saved pick on the phone", async () => {
      filterAnswer = { ...ALL_FILTERS, [field]: [] };
      await openPhoneList();

      expect(mockShowModal.mock.lastCall?.[0].props.data).toEqual([gone]);
    });

    // A list opened now would never show what the server is about to name.
    test("waits for the server before opening the phone list", async () => {
      filterAnswer = new Promise(() => {});
      await openPhoneList();

      expect(mockShowModal).not.toHaveBeenCalled();
    });

    test("still offers a saved pick on TV", async () => {
      stubReactNative({ OS: "android", isTV: true });
      filterAnswer = { ...ALL_FILTERS, [field]: [] };
      await renderLibrary(LIBRARY_ID, shows(1));
      await screen.findByText("Show 1");
      await fireEvent.press(screen.getByText("library.filters.title_count"));

      const group = mockOpenSheet.mock.lastCall?.[0].groups.find(
        ({ key }) => key === filter,
      );
      expect(group?.summary).toBe(gone);
      expect(group?.options).toContainEqual(
        expect.objectContaining({ value: gone, selected: true }),
      );
    });
  },
);

// The list is drawn over the app, so it is still open when a link or a
// notification brings another library or a collection to the front.
test.each([
  ["genres", genreFilterAtom, genrePreferenceAtom, ["Drama"]],
  ["years", yearFilterAtom, yearPreferenceAtom, ["2021"]],
  ["tags", tagsFilterAtom, tagPreferenceAtom, ["Family"]],
] as const)(
  "keeps the %s of a list that closes over another screen for the way back",
  async (filter, filterAtom, preferenceAtom, picks) => {
    stubReactNative({ OS: "ios", isTV: false });
    const { store } = await renderLibrary(LIBRARY_ID);
    await fireEvent.press(await screen.findByText(`library.filters.${filter}`));
    const list = mockShowModal.mock.lastCall?.[0].props;

    await setFocused(false);
    await act(async () => {
      store.set(filterOwnerAtom, "other");
      store.set(filterAtom, ["Theirs"]);
    });
    await act(async () => list.set([...picks]));

    expect(store.get(filterAtom)).toEqual(["Theirs"]);
    expect(store.get(preferenceAtom)[LIBRARY_TAB_ID]).toEqual(picks);

    await setFocused(true);
    expect(store.get(filterAtom)).toEqual(picks);
  },
);

test("opens a playlist of the library on the playlist's own page", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  mockVersion = "12.0.0";
  await renderLibrary(LIBRARY_ID, shows(1));
  await fireEvent.press(await screen.findByText("tab:playlists"));

  const { onPressItem } = mockGrid.current as {
    onPressItem: (item: BaseItemDto) => void;
  };
  onPressItem({ Id: "trailers", Type: "Playlist" });

  expect(mockPush).toHaveBeenCalledWith({
    pathname: "/playlist/[libraryId]",
    params: { libraryId: "trailers" },
  });
});

test("mounts the playlist options sheet behind a video playlist's More button", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  await renderLibrary(LIBRARY_ID, [], { Type: "Playlist" });
  expect(
    await screen.findByText(`playlist-options:${LIBRARY_ID}`),
  ).toBeTruthy();
});

/** The sort chip's words: what it is sorted by, and the direction if any. */
const sortChip = () =>
  screen.findByRole("button", { name: /^library\.filters\.sort_by/ });

test("offers no sort order on a playlist that keeps its own order", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  await renderLibrary(LIBRARY_ID, [], { Type: "Playlist" });
  const chip = await sortChip();
  expect(chip).toHaveAccessibleName("library.filters.sort_by, Default");
  expect(chip).not.toBeSelected();
});

test.each([
  [
    "a sort in its link",
    { sortBy: "DateCreated" },
    undefined,
    "Date Added, library.filters.asc",
  ],
  // Not one of ours, so the page does not take it.
  ["another word in its link", { sortBy: "not-a-sort" }, undefined, "Default"],
  [
    "a saved sort",
    undefined,
    SortByOption.SortName,
    "Name, library.filters.asc",
  ],
])("opens a playlist with %s", async (_, params, savedSort, name) => {
  stubReactNative({ OS: "ios", isTV: false });
  if (savedSort) save("sortByPreference", savedSort);
  await renderLibrary(LIBRARY_ID, [], { Type: "Playlist" }, { params });
  expect(await sortChip()).toHaveAccessibleName(
    `library.filters.sort_by, ${name}`,
  );
});

test("saves both halves of a sort that is picked on the phone", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  await renderLibrary(LIBRARY_ID, shows(2));
  await screen.findByText("Show 1");
  expect(await sortChip()).toHaveAccessibleName(
    "library.filters.sort_by, Name, library.filters.asc",
  );
  expect(await sortChip()).not.toBeSelected();

  await fireEvent.press(await sortChip());
  const list = mockShowModal.mock.lastCall?.[0].props;
  await act(async () =>
    list.onChange({
      sortBy: SortByOption.Runtime,
      sortOrder: SortOrderOption.Descending,
    }),
  );

  expect(await sortChip()).toHaveAccessibleName(
    "library.filters.sort_by, Runtime, library.filters.desc",
  );
  expect(await sortChip()).toBeSelected();
  expect(savedInLibraryTab("sortByPreference")).toBe(SortByOption.Runtime);
  expect(savedInLibraryTab("sortOrderPreference")).toBe(
    SortOrderOption.Descending,
  );
});

// The list keeps the onChange of the render that opened it, and stays open for
// a moment after a press.
test("saves the sort of the last press when the same one is pressed twice", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  storage.set("sortByPreference", JSON.stringify({ [LIBRARY_ID]: "SortName" }));
  storage.set(
    "sortOrderPreference",
    JSON.stringify({ [LIBRARY_ID]: "Ascending" }),
  );
  await renderLibrary(LIBRARY_ID, shows(2));
  await screen.findByText("Show 1");

  await fireEvent.press(await sortChip());
  const list = mockShowModal.mock.lastCall?.[0].props;
  for (const sortOrder of ["Descending", "Ascending"]) {
    await act(async () =>
      list.onChange({ sortBy: SortByOption.SortName, sortOrder }),
    );
  }

  expect(await sortChip()).toHaveAccessibleName(
    "library.filters.sort_by, Name, library.filters.asc",
  );
  expect(savedInLibraryTab("sortOrderPreference")).toBe("Ascending");
});

describe("an opened playlist", () => {
  const FILM = { Id: "film", Name: "Film" };
  const OTHER = { Id: "other", Name: "Other" };

  beforeEach(() => {
    jest.clearAllMocks();
    stubReactNative({ OS: "ios", isTV: false });
  });

  const openPlaylist = async (entries: typeof playlistEntries) => {
    playlistEntries = entries;
    const { api } = await renderLibrary(LIBRARY_ID, [FILM, OTHER], {
      Type: "Playlist",
    });
    await waitFor(() => expect(mockGrid.current.items).toHaveLength(2));
    const removeFilm = async () => {
      const { items, onRemoveFromPlaylist } = mockGrid.current as {
        items: BaseItemDto[];
        onRemoveFromPlaylist: (item: BaseItemDto) => unknown;
      };
      await act(async () => onRemoveFromPlaylist(items[0]));
    };
    const removedIds = () =>
      api.mock.history.delete.flatMap(({ url }) =>
        new URL(url!).searchParams.getAll("entryIds"),
      );
    return { api, removeFilm, removedIds };
  };

  test("asks once for its videos, in its own order and not by collection", async () => {
    const { api } = await openPlaylist([]);
    const lists = api.mock.history.get
      .map(({ url }) => new URL(url!))
      .filter(({ pathname }) => pathname !== `/Items/${LIBRARY_ID}`)
      .filter(({ pathname }) => !pathname.startsWith("/Items/Filters"));

    expect(lists.map(({ pathname }) => pathname)).toEqual(["/Items"]);
    expect(lists[0].searchParams.has("sortBy")).toBe(false);
    expect(lists[0].searchParams.get("recursive")).toBe("false");
    expect(lists[0].searchParams.get("collapseBoxSetItems")).toBe("false");
  });

  test("removes a video and says so", async () => {
    const { removeFilm, removedIds } = await openPlaylist([
      { Id: "film", PlaylistItemId: "film" },
      { Id: "other", PlaylistItemId: "other" },
    ]);
    await removeFilm();

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(removedIds()).toEqual(["film"]);
  });

  // The entry ids of Jellyfin 10.10.0 and 10.10.1. Later versions use the media
  // id, and take every copy of the video out at once.
  test("removes each entry of a video by its own id", async () => {
    const { removeFilm, removedIds } = await openPlaylist([
      { Id: "film", PlaylistItemId: "E1" },
      { Id: "other", PlaylistItemId: "E2" },
      { Id: "film", PlaylistItemId: "E3" },
    ]);
    await removeFilm();

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(removedIds()).toEqual(["E1", "E3"]);
  });

  test("says it failed when the playlist no longer holds the video", async () => {
    const { api, removeFilm, removedIds } = await openPlaylist([
      { Id: "film", PlaylistItemId: "film" },
      { Id: "other", PlaylistItemId: "other" },
    ]);
    // Someone else takes it out while the page is open.
    playlistEntries = [{ Id: "other", PlaylistItemId: "other" }];
    const before = api.mock.history.get.length;
    await removeFilm();

    expect(toast.error).toHaveBeenCalledWith(
      "music.playlists.failed_to_remove",
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(removedIds()).toEqual([]);
    // And the grid is read again, to show the playlist as it is.
    await waitFor(() =>
      expect(
        api.mock.history.get
          .slice(before)
          .some(({ url }) => new URL(url!).pathname === "/Items"),
      ).toBe(true),
    );
  });
});

test("mounts no playlist options sheet on an ordinary library", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  await renderLibrary(LIBRARY_ID);
  expect(await screen.findByText("library.filters.genres")).toBeTruthy();
  expect(screen.queryByText(/playlist-options:/)).toBeNull();
});

test.each(["ios", "android"] as const)(
  "virtualizes rows below a scrolling toolbar on %s TV",
  async (OS) => {
    stubReactNative({ OS, isTV: true });
    await renderLibrary(LIBRARY_ID, shows(36));
    await screen.findByText("Show 1");
    const list = libraryList();
    expect(list.props.data).toHaveLength(6);
    expect(list.props.keyExtractor(list.props.data[0], 0)).toBe("0");
    expect(list.props.ListHeaderComponent).toBeTruthy();
    expect(within(list).getByText("Films")).toBeTruthy();
    expect(within(list).getByText("library.sort")).toBeTruthy();
    expect(list.props.removeClippedSubviews).toBe(false);
    expect(list).toHaveStyle({ height: 1080 });
    expect(list.props.contentContainerStyle).toMatchObject({
      paddingHorizontal: 60,
      paddingBottom: 60,
    });
    expect(screen.queryByText("Show 36")).toBeNull();
  },
);

test.each([20, scaleSize(TVOS_TAB_BAR_TOP_INSET)])(
  "places the Apple TV library grid at the settled position with an inset of %i",
  async (topInset) => {
    stubReactNative({ OS: "ios", isTV: true });
    mockTopInset = topInset;
    await renderLibrary(LIBRARY_ID);

    await waitFor(() =>
      expect(libraryList().props.contentContainerStyle?.paddingTop).toBe(
        scaleSize(TVOS_TAB_BAR_TOP_INSET) + scaleSize(TVPadding.vertical),
      ),
    );
  },
);

test("fits as many posters across an Apple TV row as its width holds", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  // Seven 224pt posters and their 20pt gaps take 1688pt of 1800pt.
  await renderLibrary(LIBRARY_ID, shows(9));

  const first = await screen.findByText("Show 1");
  const last = await screen.findByText("Show 9");
  expect(screen.getByText("Show 7").parent).toBe(first.parent);
  expect(first.parent).toHaveStyle({
    justifyContent: "center",
    gap: 20,
    height: CARD_HEIGHT,
  });
  expect(screen.getByText("Show 8").parent).toBe(last.parent);
  expect(last.parent).not.toBe(first.parent);
  expect(last.parent?.props.autoFocus).toBe(true);
  expect(last.parent).toHaveStyle({ width: "100%" });
});

// Jest's stand-in for the native view has no commands. Apple TV needs this one
// to apply an autoFocus that changes on a mounted row.
const mockSetDestinations = jest.fn();
jest.requireMock(
  "react-native/Libraries/Components/View/ViewNativeComponent",
).Commands = { setDestinations: mockSetDestinations };

const measureGrid = async () => {
  const scrollView = libraryList();
  await fireEvent(scrollView, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 1920, height: 1080 } },
  });
  await fireEvent(scrollView, "contentSizeChange", 1920, 3000);
};

const scrollGrid = (y: number) =>
  fireEvent.scroll(libraryList(), {
    nativeEvent: {
      layoutMeasurement: { width: 1920, height: 1080 },
      contentOffset: { x: 0, y },
      contentSize: { width: 1920, height: Math.max(3000, y + 1080) },
    },
  });

/**
 * Answers for `items` from now on, each page once `beforePage` lets it: it is
 * told where the page starts and which request of these it is.
 */
const answerPages = (
  api: ReturnType<typeof makeApi>,
  items: { Id: string; Name: string }[],
  beforePage: (start: number, call: number) => Promise<void> | void,
) => {
  const starts: number[] = [];
  api.mock.onGet(/\/Items\?/).reply(async ({ url }) => {
    const params = new URL(url!).searchParams;
    if (params.get("limit") !== "1") {
      const start = Number(params.get("startIndex"));
      starts.push(start);
      try {
        await beforePage(start, starts.length);
      } catch {
        return [503, {}];
      }
    }
    return [200, listedItems(items, url!)];
  });
  return starts;
};
const failFirst = (_start: number, call: number) => {
  if (call === 1) throw new Error("unavailable");
};

test.each([37, 42, 43])(
  "keeps the Apple TV library poster mounted when the last of %i items arrive",
  async (total) => {
    stubReactNative({ OS: "ios", isTV: true });
    const scrollToOffset = jest.spyOn(FlatList.prototype, "scrollToOffset");
    const { api } = await renderLibrary(LIBRARY_ID, shows(total));
    await screen.findByText("Show 1");
    const toolbar = screen.getByText("Films");
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    answerPages(api, shows(total), () => pending);
    await measureGrid();
    const poster = await screen.findByText("Show 36");
    const row = poster.parent;
    // How long the list is was known all along, and with it its last row.
    expect(row?.props.autoFocus).toBe(total === 37);
    expect(row?.children).toHaveLength(total === 37 ? 2 : 7);
    expect(screen.queryByText("Show 37")).toBeNull();

    await act(async () => release());
    const last = await screen.findByText(`Show ${total}`);
    expect(screen.getByText("Films")).toBe(toolbar);
    expect(screen.getByText("Show 36")).toBe(poster);
    expect(screen.getByText("Show 36").parent).toBe(row);
    expect(screen.getByText("Show 37").parent).toBe(row);
    expect(row?.props.autoFocus).toBe(total === 37);
    expect(last.parent?.props.autoFocus).toBe(total !== 42);
    // The total is known from the first page, so no row changes its autoFocus.
    expect(mockSetDestinations).not.toHaveBeenCalled();
    expect(scrollToOffset).not.toHaveBeenCalled();
    // What arrives is drawn in its places, and nothing else again.
    expect(mockDrawnCards.filter((name) => name === "Show 1")).toHaveLength(1);
  },
);

test("asks again for a TV page that failed as the grid is scrolled", async () => {
  stubReactNative({ OS: "android", isTV: true });
  const { api, errors } = await renderLibrary(LIBRARY_ID, shows(37));
  await screen.findByText("Show 1");
  const starts = answerPages(api, shows(37), failFirst);
  await measureGrid();
  await waitFor(() => expect(errors).toHaveLength(1));
  const poster = await screen.findByText("Show 36");
  expect(starts).toEqual([36]);

  await scrollGrid(1500);
  expect(await screen.findByText("Show 37")).toBeTruthy();
  expect(screen.getByText("Show 36")).toBe(poster);
  expect(starts).toEqual([36, 36]);
  // Android TV finds the filled row itself.
  expect(mockSetDestinations).not.toHaveBeenCalled();
});

// Nothing can be scrolled there, which would ask for it again.
test("offers a retry when a TV grid that fits the screen fails to fill", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  const { api } = await renderLibrary(LIBRARY_ID, shows(37));
  await screen.findByText("Show 1");
  let isDown = true;
  answerPages(api, shows(37), () => {
    if (isDown) throw new Error("unavailable");
  });

  await fireEvent(libraryList(), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 1920, height: 3200 } },
  });
  await fireEvent(libraryList(), "contentSizeChange", 1920, 3200);
  const retry = await screen.findByText("home.retry");
  isDown = false;
  await fireEvent.press(retry);
  expect(await screen.findByText("Show 37")).toBeTruthy();
  expect(screen.queryByText("home.retry")).toBeNull();
});

test("reads on while a background refresh is running", async () => {
  stubReactNative({ OS: "android", isTV: true });
  const { api, client } = await renderLibrary(LIBRARY_ID, shows(37));
  await screen.findByText("Show 1");
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const starts = answerPages(api, shows(37), () => pending);
  await act(() => {
    void client.invalidateQueries({ queryKey: ["library-items", LIBRARY_ID] });
  });
  await waitFor(() => expect(starts).toEqual([0]));

  await measureGrid();
  await scrollGrid(1500);
  // The rows from Show 29 on: without a layout the list reports none itself.
  await scrollListTo(4, 5);
  await waitFor(() => expect(starts).toEqual([0, 36]));
  expect(screen.queryByText("Show 37")).toBeNull();
  await act(async () => release());
  expect(await screen.findByText("Show 37")).toBeTruthy();
  expect(starts).toEqual([0, 36]);
});

// The rows on the screen have the same numbers as before, so the list does not
// report them again.
test("reads on at the top of a TV list in another order", async () => {
  stubReactNative({ OS: "android", isTV: true });
  const { api } = await renderLibrary(LIBRARY_ID, shows(37));
  await screen.findByText("Show 1");
  await measureGrid();
  await screen.findByText("Show 37");

  const starts = answerPages(api, shows(37), () => {});
  await fireEvent.press(screen.getByText("library.sort"));
  const sheet = mockOpenSheet.mock.lastCall![0];
  await act(async () => sheet.groups[0].onSelect("DateCreated"));

  await waitFor(() => expect(starts).toEqual([0, 36]));
});

describe("the letters on TV", () => {
  type BackPressHandler = Parameters<typeof BackHandler.addEventListener>[1];
  const ROW = CARD_HEIGHT + 20;
  /** N1 is the 118th of 234 movies: the sixth in the 17th row of seven. */
  const N_ROW = 16 * ROW;

  const timesFocused = (title: string) =>
    jest
      .mocked(requestTVFocus)
      .mock.calls.filter(([card]) => (card as unknown) === title).length;

  /** The movies come once `beforePage` lets them, when it is given. */
  const renderLetters = async (beforePage?: () => Promise<void>) => {
    stubReactNative({ OS: "android", isTV: true });
    mockVersion = "10.11.3";
    const scrollToOffset = jest
      .spyOn(FlatList.prototype, "scrollToOffset")
      .mockImplementation(() => {});
    const handlers: BackPressHandler[] = [];
    jest
      .spyOn(BackHandler, "addEventListener")
      .mockImplementation((_event, handler) => {
        handlers.push(handler);
        return {
          remove: () => {
            handlers.splice(handlers.indexOf(handler), 1);
          },
        };
      });
    const movies = lettered(9);
    const { api } = await renderLibrary(LIBRARY_ID, movies, undefined, {
      prepare: (server) => {
        if (beforePage) answerPages(server, movies, beforePage);
      },
    });
    await screen.findByText(beforePage ? "library.letters" : "A1");
    await measureGrid();
    // The list reports what is on the screen a quarter of a second later.
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    /**
     * Picks a letter. The page hears of the sheet's end from its route, once
     * that has left the screen: later than of the letter.
     */
    const pickOnly = async (letter: string) => {
      await fireEvent.press(screen.getByText("library.letters"));
      const sheet = mockOpenSheet.mock.lastCall![0];
      await act(async () => sheet.groups[0].onSelect(letter));
      return { leave: () => act(async () => sheet.onClose?.()) };
    };
    const pick = async (letter: string) => {
      const { leave } = await pickOnly(letter);
      await leave();
    };
    /** Another list of the same movies, which opens at its top. */
    const sortByDate = async () => {
      await fireEvent.press(screen.getByText("library.sort"));
      const sheet = mockOpenSheet.mock.lastCall![0];
      await act(async () => sheet.groups[0].onSelect("DateCreated"));
      await act(async () => sheet.onClose?.());
    };
    return {
      api,
      pick,
      sortByDate,
      pickOnly,
      scrollToOffset,
      pressBack: () =>
        act(async () =>
          handlers.at(-1)?.({ type: "hardwareBackPress", timeStamp: 0 }),
        ),
      focusRequest: () =>
        libraryList().props.ListHeaderComponent.props.focusRequest,
    };
  };

  test("lead to the first title's place and focus its card", async () => {
    const { api, pick, scrollToOffset, focusRequest } = await renderLetters();
    const letters = screen.getByText("library.letters");
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    answerPages(api, lettered(9), () => pending);

    await pick("N");
    // Until it is known what to show, the list stays, and the focus goes back
    // to the button: with nothing focused, Back would leave the page.
    const left = screen.getByText("A1").parent;
    await waitFor(() => expect(left).toHaveStyle({ opacity: 0.4 }));
    expect(focusRequest()).toEqual({ key: "letters" });
    expect(scrollToOffset).not.toHaveBeenCalled();

    await act(async () => release());
    await waitFor(() =>
      expect(scrollToOffset).toHaveBeenCalledWith({
        offset: N_ROW,
        animated: false,
      }),
    );
    expect(focusRequest()).toBeNull();
    expect(libraryList().props.data).toHaveLength(34);

    await scrollGrid(N_ROW);
    const card = await screen.findByText("N1");
    expect(card.parent).toHaveStyle({ opacity: 1 });
    // It shares its row with the last of the letter before.
    expect((await screen.findByText("M9")).parent).toBe(card.parent);
    await waitFor(() => expect(timesFocused("N1")).toBe(1));
    expect(screen.getByText("library.letters")).toBe(letters);

    // The same letter again leads back to it.
    await pick("N");
    await waitFor(() => expect(scrollToOffset).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(timesFocused("N1")).toBe(2));
  });

  // The button is there with the library, before the first of its movies.
  test("lead to their place when nothing of the list was there yet", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { pick, scrollToOffset } = await renderLetters(() => pending);
    await pick("N");
    expect(screen.queryByText("A1")).toBeNull();
    expect(scrollToOffset).not.toHaveBeenCalled();

    await act(async () => release());
    await screen.findByText("A1");
    // Android would stop a scroll at the end of the content there is.
    expect(scrollToOffset).not.toHaveBeenCalled();
    await fireEvent(libraryList(), "contentSizeChange", 1920, 34 * ROW);
    await waitFor(() =>
      expect(scrollToOffset).toHaveBeenCalledWith({
        offset: N_ROW,
        animated: false,
      }),
    );
    await scrollGrid(N_ROW);
    await screen.findByText("N1");
    await waitFor(() => expect(timesFocused("N1")).toBe(1));
  });

  test("lead nowhere once another list is there", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { pick, sortByDate, scrollToOffset } = await renderLetters(
      () => pending,
    );
    await pick("N");
    await act(async () => release());
    await screen.findByText("A1");
    const frames: FrameRequestCallback[] = [];
    const requestFrame = jest
      .spyOn(global, "requestAnimationFrame")
      .mockImplementation((frame) => frames.push(frame));
    await fireEvent(libraryList(), "contentSizeChange", 1920, 34 * ROW);
    requestFrame.mockRestore();
    expect(frames).not.toHaveLength(0);

    await sortByDate();
    const top = { offset: 0, animated: false };
    await waitFor(() => expect(scrollToOffset).toHaveBeenCalledWith(top));
    await act(async () => {
      for (const frame of frames) frame(0);
    });
    expect(scrollToOffset).toHaveBeenLastCalledWith(top);
  });

  test("leave the focus alone once another list is there", async () => {
    const { pick, sortByDate, scrollToOffset } = await renderLetters();
    // In the second row, which is on the screen at the top of any list.
    await pick("B");
    await waitFor(() => expect(scrollToOffset).toHaveBeenCalledTimes(1));

    await sortByDate();
    await waitFor(() => expect(scrollToOffset).toHaveBeenCalledTimes(2));
    // Longer than the focus takes.
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(timesFocused("B1")).toBe(0);
  });

  test("keep the focus on the card when the sheet leaves after it", async () => {
    const { pickOnly, scrollToOffset, focusRequest } = await renderLetters();
    const { leave } = await pickOnly("N");
    await waitFor(() => expect(scrollToOffset).toHaveBeenCalledTimes(1));
    await scrollGrid(N_ROW);
    await screen.findByText("N1");
    // Longer than the focus takes: the sheet still holds it.
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(timesFocused("N1")).toBe(0);

    await leave();
    expect(focusRequest()).toBeNull();
    await waitFor(() => expect(timesFocused("N1")).toBe(1));
  });

  test("get the focus back when their sheet is left without one", async () => {
    const { focusRequest } = await renderLetters();
    await fireEvent.press(screen.getByText("library.letters"));
    await act(async () => mockOpenSheet.mock.lastCall![0].onClose?.());
    expect(focusRequest()).toEqual({ key: "letters" });
  });

  // Above a letter in the second row the end of the first one still shows.
  test("are gone back to with Back from the second row too", async () => {
    const { pick, scrollToOffset, pressBack } = await renderLetters();
    await pick("B");
    await waitFor(() =>
      expect(scrollToOffset).toHaveBeenCalledWith({
        offset: ROW,
        animated: false,
      }),
    );
    await scrollGrid(ROW);
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    await fireEvent(await screen.findByText("B1"), "focus");

    expect(await pressBack()).toBe(true);
  });

  test("are gone back to with Back from the posters, once", async () => {
    const { pick, scrollToOffset, pressBack, focusRequest } =
      await renderLetters();
    await fireEvent(screen.getByText("A1"), "focus");
    expect(await pressBack()).toBe(false);

    await pick("N");
    await waitFor(() => expect(scrollToOffset).toHaveBeenCalledTimes(1));
    await scrollGrid(N_ROW);
    await fireEvent(await screen.findByText("N1"), "focus");

    expect(await pressBack()).toBe(true);
    expect(scrollToOffset).toHaveBeenLastCalledWith({
      offset: 0,
      animated: false,
    });
    expect(focusRequest()).toEqual({ key: "letters" });
    expect(await pressBack()).toBe(false);
  });
});

test("keeps the selected TV tab mounted when its items replace the grid", async () => {
  stubReactNative({ OS: "android", isTV: true });
  const scrollToOffset = jest
    .spyOn(FlatList.prototype, "scrollToOffset")
    .mockImplementation(() => {});
  mockVersion = "12.0.0";
  const { api } = await renderLibrary(LIBRARY_ID, shows(2));
  const tab = await screen.findByText("library.tabs.playlists");
  api.mock.onGet(/\/Items\?/).reply(200, {
    Items: Array.from({ length: 10 }, (_, index) => ({
      Id: `list-${index}`,
      Type: "Playlist",
      Name: `Videos ${index}`,
    })),
    TotalRecordCount: 10,
  });
  await fireEvent.press(tab);
  await screen.findByText("Videos 0");
  expect(scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
  expect(screen.getByText("library.tabs.playlists")).toBe(tab);
  expect(screen.queryByText("library.sort")).toBeNull();
  // Nine 180pt squares and their 20pt gaps take 1780pt of 1800pt.
  expect(libraryList().props.data).toHaveLength(2);
});

// The TV tab bar centres its tabs and makes each one focusable, so from the end
// of a grid narrower than it Android's focus search reaches the outermost tab
// and a left or right press leaves the grid. The grid traps those directions,
// and leaves up and down free for the toolbar and the tab bar.
test("keeps left and right presses inside the TV grid", async () => {
  stubReactNative({ OS: "android", isTV: true });
  await renderLibrary(LIBRARY_ID, [
    { Id: "a", Name: "A" },
    { Id: "b", Name: "B" },
    { Id: "c", Name: "C" },
  ]);

  const first = await screen.findByText("A");
  expect(first.parent?.props.autoFocus).toBeFalsy();
  const grid = screen.root;
  expect(grid?.props).toEqual(
    expect.objectContaining({ trapFocusLeft: true, trapFocusRight: true }),
  );
  expect(grid?.props?.trapFocusUp).toBeFalsy();
  expect(grid?.props?.trapFocusDown).toBeFalsy();
});

const lastSort = (api: ReturnType<typeof libraryServer>) => {
  const { url } = api.mock.history.get
    .filter(({ url }) => new URL(url!).pathname === "/Items")
    .at(-1)!;
  const params = new URL(url!).searchParams;
  return [params.getAll("sortBy")[0], params.get("sortOrder")];
};

// The order was picked for the sort that is gone: kept, it would open the
// library from Z to A.
test("drops the order with a sort the library does not offer, until one is picked", async () => {
  stubReactNative({ OS: "android", isTV: true });
  storage.set("sortByPreference", JSON.stringify({ [LIBRARY_ID]: "Studio" }));
  storage.set(
    "sortOrderPreference",
    JSON.stringify({ [LIBRARY_ID]: "Descending" }),
  );
  const { api } = await renderLibrary(LIBRARY_ID, shows(1));
  await screen.findByText("Show 1");
  expect(lastSort(api)).toEqual(["SortName", "Ascending"]);

  await fireEvent.press(screen.getByText("library.sort"));
  const groups = mockOpenSheet.mock.lastCall?.[0].groups ?? [];
  const selected = groups.flatMap((group) =>
    group.options.filter((option) => option.selected).map((o) => o.label),
  );
  expect(selected).toEqual(["Name", "Ascending"]);

  await act(async () => groups[1].onSelect("Descending"));
  await screen.findByText("Show 1");
  expect(lastSort(api)).toEqual(["SortName", "Descending"]);
});

// The sheet shows Name, Ascending in place of the saved sort. A sort picked
// there goes with the order on screen, not with the one kept from the old sort.
test.each([
  // Name is already ticked, and a press on it still picks it.
  ["Studio", "SortName", "SortName", "Ascending"],
  ["Studio", "PremiereDate", "PremiereDate", "Ascending"],
  // Offered by a Movies library, so its order was on screen and stays.
  ["PremiereDate", "SortName", "SortName", "Descending"],
])(
  "with %s saved newest first, picking %s sorts by %s %s",
  async (saved, picked, sortBy, sortOrder) => {
    stubReactNative({ OS: "android", isTV: true });
    storage.set("sortByPreference", JSON.stringify({ [LIBRARY_ID]: saved }));
    storage.set(
      "sortOrderPreference",
      JSON.stringify({ [LIBRARY_ID]: "Descending" }),
    );
    const { api } = await renderLibrary(LIBRARY_ID, shows(1));
    await screen.findByText("Show 1");
    await fireEvent.press(screen.getByText("library.sort"));

    const groups = mockOpenSheet.mock.lastCall?.[0].groups ?? [];
    await act(async () => groups[0].onSelect(picked));
    await screen.findByText("Show 1");

    expect(lastSort(api)).toEqual([sortBy, sortOrder]);
    // And the library opens the same way next time.
    expect(savedInLibraryTab("sortByPreference")).toBe(sortBy);
    // The order on screen may still be the one an older version saved.
    expect(
      savedInLibraryTab("sortOrderPreference") ?? SortOrderOption.Descending,
    ).toBe(sortOrder);
  },
);

// TV opens a playlist in this page. It lists the videos in it, so it takes
// their sorts and not those of a list of playlists.
test("sorts an opened playlist by what its videos have", async () => {
  stubReactNative({ OS: "android", isTV: true });
  await renderLibrary(LIBRARY_ID, shows(1), { Type: "Playlist" });
  await screen.findByText("Show 1");
  await fireEvent.press(screen.getByText("library.sort"));

  const labels = mockOpenSheet.mock.lastCall?.[0].groups.flatMap((group) =>
    group.options.map((option) => option.label),
  );
  expect(labels).toEqual(
    expect.arrayContaining(["Community Rating", "Date Played", "Runtime"]),
  );
  expect(labels).not.toContain("Date Playlist Updated");
});

// A Recently added row's "See all" opens the library with a sort of its own,
// which is never saved.
describe.each([
  ["phone", false],
  ["TV", true],
])("a library opened from See all, on a %s", (_platform, isTV) => {
  const openFromSeeAll = async (alsoPinned = false) => {
    stubReactNative({ OS: "android", isTV });
    const view = await renderLibrary(LIBRARY_ID, shows(1), undefined, {
      params: recentlyAddedSeeAllParams("movies"),
      alsoPinned,
    });
    await screen.findAllByText(isTV ? "Show 1" : "library.filters.genres");
    return view;
  };
  const sortIn = (store: ReturnType<typeof createStore>) => [
    store.get(sortByAtom),
    store.get(sortOrderAtom),
  ];

  test("keeps that sort after a title is opened and left", async () => {
    const { store } = await openFromSeeAll();
    const opened = [[SortByOption.DateCreated], [SortOrderOption.Descending]];
    expect(sortIn(store)).toEqual(opened);

    await leaveAndReturn();

    expect(sortIn(store)).toEqual(opened);
  });

  // Both tabs keep their page mounted, on the same library.
  test("keeps that sort after the library's own tab was opened", async () => {
    const { store } = await openFromSeeAll(true);
    const opened = sortIn(store);

    await setFocused(false);
    expect(sortIn(store)).toEqual([
      [SortByOption.SortName],
      [SortOrderOption.Ascending],
    ]);

    await setFocused(true);
    expect(sortIn(store)).toEqual(opened);
    expect(opened[0]).toEqual([SortByOption.DateCreated]);
  });

  test("keeps what was picked over it since", async () => {
    const { store } = await openFromSeeAll();
    // As a pick does: saved, and written into the shared atom.
    await act(async () => {
      store.set(sortByPreferenceAtom, { [LIBRARY_ID]: SortByOption.Runtime });
      store.set(sortByAtom, [SortByOption.Runtime]);
    });

    await leaveAndReturn();

    expect(sortIn(store)).toEqual([
      [SortByOption.Runtime],
      [SortOrderOption.Descending],
    ]);
  });
});

// The same library is open in the Library tab and in the one it is pinned to.
// Each keeps what it shows, and finds it again when the app is started again.
describe("a library open in two tabs", () => {
  const LIBRARY_TAB = 0;
  const PINNED_TAB = 1;

  type Store = ReturnType<typeof createStore>;
  type Picked = readonly string[];

  /** The list a chip opens, on the page of one of the tabs. */
  const openList = async (tab: number, chip: RegExp) => {
    mockShowModal.mockClear();
    // A chip opens nothing until its options are there.
    await waitFor(async () => {
      const chips = screen.getAllByRole("button", { name: chip });
      await fireEvent.press(chips[tab]);
      expect(mockShowModal).toHaveBeenCalled();
    });
    return mockShowModal.mock.lastCall?.[0].props;
  };
  const pick = async (tab: number, filter: string, picked: Picked) => {
    const list = await openList(
      tab,
      new RegExp(`^library\\.filters\\.${filter}`),
    );
    await act(async () => list.set([...picked]));
  };
  const pickSort = async (tab: number, [sortBy, sortOrder]: Picked) => {
    const list = await openList(tab, /^library\.filters\.sort_by/);
    await act(async () => list.onChange({ sortBy, sortOrder }));
  };
  const reset = async (tab: number) =>
    fireEvent.press(screen.getAllByText("reset")[tab]);

  const openLibraryTab = () => setFocused(true);
  const openPinnedTab = () => setFocused(false);

  const LISTS = [
    ["genres", genreFilterAtom, ["Drama"], ["Comedy"]],
    ["years", yearFilterAtom, ["2021"], ["1999"]],
    ["tags", tagsFilterAtom, ["Family"], ["Space"]],
    ["official_ratings", officialRatingFilterAtom, ["PG"], ["R"]],
    ["audio_languages", audioLanguageFilterAtom, ["eng"], ["jpn"]],
    ["subtitle_languages", subtitleLanguageFilterAtom, ["fre"], ["swe"]],
    [
      "filter_by",
      filterByAtom,
      [FilterByOption.IsUnplayed],
      [FilterByOption.IsPlayed],
    ],
  ] as const;
  const listFields = LISTS.map(
    ([filter, atom, first, second]) =>
      [
        filter,
        {
          shown: (store: Store): Picked => store.get(atom),
          choose: (tab: number, picked: Picked) => pick(tab, filter, picked),
          untouched: [],
          first,
          second,
        },
      ] as const,
  );
  const sortIn = (store: Store): Picked => [
    store.get(sortByAtom)[0],
    store.get(sortOrderAtom)[0],
  ];
  const { Ascending, Descending } = SortOrderOption;
  const BY_NAME = [SortByOption.SortName, Ascending];
  const allFields = [
    ...listFields,
    [
      "sort",
      {
        shown: sortIn,
        choose: pickSort,
        untouched: BY_NAME,
        first: [SortByOption.Runtime, Ascending],
        second: [SortByOption.PremiereDate, Ascending],
      },
    ],
    [
      "sort order",
      {
        shown: sortIn,
        choose: pickSort,
        untouched: BY_NAME,
        first: [SortByOption.SortName, Descending],
        second: BY_NAME,
      },
    ],
  ] as const;

  beforeEach(() => {
    stubReactNative({ OS: "android", isTV: false });
    // The language filters need Jellyfin 12.
    mockVersion = "12.0.0";
    filterAnswer = {
      ...ALL_FILTERS,
      OfficialRatings: ["PG", "R"],
      AudioLanguages: [{ Name: "English", Value: "eng" }],
      SubtitleLanguages: [{ Name: "French", Value: "fre" }],
    };
  });

  const openInBothTabs = async (library?: LibraryKind) => {
    const { store } = await renderLibrary(LIBRARY_ID, shows(1), library, {
      alsoPinned: true,
    });
    await screen.findAllByText("library.filters.genres");
    return store;
  };
  /** Closes the app, and opens it again on the Library tab. */
  const restart = async (library?: LibraryKind) => {
    await screen.unmount();
    mockFocused = true;
    return openInBothTabs(library);
  };

  test.each(allFields)(
    "keeps the %s of each tab",
    async (_, { shown, choose, untouched, first, second }) => {
      const store = await openInBothTabs();
      await choose(LIBRARY_TAB, first);

      await openPinnedTab();
      expect(shown(store)).toEqual(untouched);
      await choose(PINNED_TAB, second);

      await openLibraryTab();
      expect(shown(store)).toEqual(first);
      await openPinnedTab();
      expect(shown(store)).toEqual(second);
    },
  );

  test.each(listFields)(
    "keeps the %s of a tab empty once they are cleared there",
    async (_, { shown, choose, first, second }) => {
      const store = await openInBothTabs();
      await choose(LIBRARY_TAB, first);
      await choose(LIBRARY_TAB, []);
      await openPinnedTab();
      await choose(PINNED_TAB, second);

      await openLibraryTab();

      expect(shown(store)).toEqual([]);
    },
  );

  test("leaves the tab's other filters alone when one is picked", async () => {
    const store = await openInBothTabs();
    await pick(LIBRARY_TAB, "genres", ["Drama"]);
    await openPinnedTab();
    await pick(PINNED_TAB, "genres", ["Comedy"]);
    await openLibraryTab();

    await pick(LIBRARY_TAB, "years", ["2021"]);

    expect(store.get(yearFilterAtom)).toEqual(["2021"]);
    expect(store.get(genreFilterAtom)).toEqual(["Drama"]);
  });

  // The saved filters are only read from the storage once the page is mounted.
  test.each(allFields)(
    "opens each tab on its own %s when the app starts again",
    async (_, { shown, choose, untouched, first, second }) => {
      await openInBothTabs();
      await choose(LIBRARY_TAB, first);
      let store = await restart();
      expect(shown(store)).toEqual(first);
      await openPinnedTab();
      expect(shown(store)).toEqual(untouched);

      await choose(PINNED_TAB, second);
      store = await restart();

      expect(shown(store)).toEqual(first);
      await openPinnedTab();
      expect(shown(store)).toEqual(second);
    },
  );

  // Saved for the library, before each tab had its own.
  describe("with a choice saved by an older version", () => {
    const SAVED = {
      genrePreference: ["Drama"],
      yearPreference: ["2021"],
      tagPreference: ["Family"],
      officialRatingPreference: ["PG"],
      audioLanguagePreference: ["eng"],
      subtitleLanguagePreference: ["fre"],
      filterByPreference: FilterByOption.IsUnplayed,
      sortByPreference: SortByOption.Runtime,
      sortOrderPreference: Descending,
    };
    const everyField = (store: Store) => [
      ...LISTS.map(([, atom]) => store.get(atom)),
      sortIn(store),
    ];
    const allSaved = [
      ...LISTS.map(([, , first]) => first),
      [SortByOption.Runtime, Descending],
    ];
    const nothingPicked = [...LISTS.map(() => []), BY_NAME];

    beforeEach(() => {
      for (const [preference, value] of Object.entries(SAVED)) {
        save(preference, value);
      }
    });

    test("opens both tabs on it, until something else is picked there", async () => {
      let store = await openInBothTabs();
      expect(everyField(store)).toEqual(allSaved);
      await openPinnedTab();
      expect(everyField(store)).toEqual(allSaved);

      await pick(PINNED_TAB, "genres", ["Comedy"]);
      store = await restart();

      expect(everyField(store)).toEqual(allSaved);
      await openPinnedTab();
      expect(everyField(store)).toEqual([["Comedy"], ...allSaved.slice(1)]);
    });

    test.each(listFields)(
      "does not bring back the %s cleared in a tab",
      async (_, { shown, choose, first }) => {
        await openInBothTabs();
        await choose(LIBRARY_TAB, []);

        const store = await restart();

        expect(shown(store)).toEqual([]);
        await openPinnedTab();
        expect(shown(store)).toEqual(first);
      },
    );

    // Or it would come back much later, in a tab the library is pinned to.
    test("forgets it for every tab once one is reset", async () => {
      let store = await openInBothTabs();
      await reset(LIBRARY_TAB);
      expect(everyField(store)).toEqual(nothingPicked);

      store = await restart();

      expect(everyField(store)).toEqual(nothingPicked);
      await openPinnedTab();
      expect(everyField(store)).toEqual(nothingPicked);
    });

    test("opens a playlist that was reset in its own order", async () => {
      await openInBothTabs({ Type: "Playlist" });
      await reset(LIBRARY_TAB);

      const store = await restart({ Type: "Playlist" });

      expect(sortIn(store)).toEqual([SortByOption.Default, Ascending]);
    });

    // The page has its bar all the same, and takes it for a library.
    test("opens a playlist in its own order when it was reset while the server failed", async () => {
      libraryFails = true;
      await openInBothTabs({ Type: "Playlist" });
      await reset(LIBRARY_TAB);
      libraryFails = false;

      const store = await restart({ Type: "Playlist" });

      expect(sortIn(store)).toEqual([SortByOption.Default, Ascending]);
    });
  });

  test("resets the tab it is pressed in, not the other one", async () => {
    let store = await openInBothTabs();
    const newest = [SortByOption.DateCreated, Descending];
    await pick(LIBRARY_TAB, "genres", ["Drama"]);
    await pickSort(LIBRARY_TAB, newest);
    await openPinnedTab();
    await pick(PINNED_TAB, "years", ["1999"]);

    await reset(PINNED_TAB);

    const expectEachItsOwn = async () => {
      await openLibraryTab();
      expect(store.get(genreFilterAtom)).toEqual(["Drama"]);
      expect(store.get(yearFilterAtom)).toEqual([]);
      expect(sortIn(store)).toEqual(newest);
      await openPinnedTab();
      expect(store.get(genreFilterAtom)).toEqual([]);
      expect(store.get(yearFilterAtom)).toEqual([]);
      expect(sortIn(store)).toEqual(BY_NAME);
    };
    await expectEachItsOwn();
    store = await restart();
    await expectEachItsOwn();
  });

  test("takes the sort of a new See all, and keeps the rest of what it showed", async () => {
    const store = await openInBothTabs();
    await pick(LIBRARY_TAB, "genres", ["Drama"]);
    await pickSort(LIBRARY_TAB, [SortByOption.Runtime, Ascending]);
    await openPinnedTab();
    await pick(PINNED_TAB, "genres", ["Comedy"]);

    const seeAll = recentlyAddedSeeAllParams("movies");
    mockParams.current = { libraryId: LIBRARY_ID, ...seeAll };
    await openLibraryTab();

    expect(sortIn(store)).toEqual([seeAll.sortBy, seeAll.sortOrder]);
    expect(store.get(genreFilterAtom)).toEqual(["Drama"]);
  });

  // The storage throws when it has no room for the choice.
  test.each(LISTS)(
    "applies the %s that a full disk does not save",
    async (filter, atom, picked) => {
      const store = await openInBothTabs();
      const list = await openList(
        LIBRARY_TAB,
        new RegExp(`^library\\.filters\\.${filter}`),
      );
      fillDisk();

      await act(async () =>
        expect(() => list.set([...picked])).toThrow("Failed to set"),
      );

      expect(store.get(atom)).toEqual(picked);
    },
  );

  // Until then the page is sorted by name, which nobody chose.
  test.each([
    ["in its own order", null, [SortByOption.Default, Ascending]],
    [
      "by the sort picked in that tab",
      [SortByOption.Runtime, Descending],
      [SortByOption.Runtime, Descending],
    ],
  ])(
    "shows a playlist %s when what it is arrives over another tab",
    async (_, picked, expected) => {
      let answer!: () => void;
      libraryAnswered = new Promise((resolve) => {
        answer = resolve;
      });
      const { store } = await renderLibrary(
        LIBRARY_ID,
        shows(1),
        { Type: "Playlist" },
        { alsoPinned: true },
      );
      expect(sortIn(store)[0]).toBe(SortByOption.SortName);
      await openPinnedTab();
      await act(async () => answer());
      await screen.findAllByText("library.filters.genres");
      if (picked) await pickSort(PINNED_TAB, picked);

      await openLibraryTab();

      expect(sortIn(store)).toEqual(expected);
    },
  );

  // Its own page can be opened from any tab, and it stays the same playlist.
  // A TV opens it on the library's route instead.
  test.each(["playlist/[libraryId]", "[libraryId]"])(
    "opens a playlist on its one choice in every tab, from %s",
    async (routeName) => {
      mockRouteName = routeName;
      const runtime = [SortByOption.Runtime, Descending];
      await openInBothTabs({ Type: "Playlist" });
      await pickSort(LIBRARY_TAB, runtime);

      let store = await restart({ Type: "Playlist" });
      expect(sortIn(store)).toEqual(runtime);
      await openPinnedTab();
      expect(sortIn(store)).toEqual(runtime);

      await reset(PINNED_TAB);
      store = await restart({ Type: "Playlist" });
      expect(sortIn(store)).toEqual([SortByOption.Default, Ascending]);
    },
  );

  test("keeps a playlist sorted by name after a reset in the other tab", async () => {
    const store = await openInBothTabs({ Type: "Playlist" });
    await pickSort(LIBRARY_TAB, [SortByOption.SortName, Ascending]);
    await openPinnedTab();
    await reset(PINNED_TAB);
    expect(sortIn(store)[0]).toBe(SortByOption.Default);

    await openLibraryTab();

    expect(sortIn(store)[0]).toBe(SortByOption.SortName);
  });
});
