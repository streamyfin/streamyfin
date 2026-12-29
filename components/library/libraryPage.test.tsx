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
import { FlatList } from "react-native";
import { toast } from "sonner-native";
import { posterGridColumns } from "@/components/cards/posterGridColumns";
import { TVPadding } from "@/constants/TVSizes";
import { TVOS_TAB_BAR_TOP_INSET } from "@/constants/Values";
import { useTVItemActionModal } from "@/hooks/useTVItemActionModal";
import { useTVLibrarySheet } from "@/hooks/useTVLibrarySheet";
import { apiAtom } from "@/providers/JellyfinProvider";
import {
  flashListOffset,
  flashListTopRow,
  scrollFlashList,
} from "@/test-utils/flashList";
import { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import { UnderNativeTabs } from "@/test-utils/nativeTabs";
import { PageFrame } from "@/test-utils/pageFrame";
import { stubReactNative } from "@/test-utils/reactNative";
import {
  FilterByOption,
  FilterByPreferenceAtom,
  filterByAtom,
  filterOwnerAtom,
  genreFilterAtom,
  genrePreferenceAtom,
  matchAllAtom,
  matchAllPreferenceAtom,
  officialRatingPreferenceAtom,
  SortByOption,
  SortOrderOption,
  sortByAtom,
  sortByPreferenceAtom,
  sortOrderAtom,
  tagPreferenceAtom,
  tagsFilterAtom,
  yearFilterAtom,
  yearPreferenceAtom,
} from "@/utils/atoms/filters";
import type { TVLibrarySheetState } from "@/utils/atoms/tvLibrarySheet";
import { recentlyAddedSeeAllParams } from "@/utils/library/seeAll";
import { writeToLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { scaleSize } from "@/utils/scaleSize";

let mockTopInset = 0;
let mockWindowWidth = 1920;
let mockListColumns: number | undefined;
let mockFocused = true;
const mockFocusListeners = new Set<() => void>();
let mockVersion: string | undefined;
const mockOpenSheet = jest.fn<void, [NonNullable<TVLibrarySheetState>]>();
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: () => ({
    width: mockWindowWidth,
    height: 1080,
    scale: 1,
    fontScale: 1,
  }),
}));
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
  filterAnswer = ALL_FILTERS;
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
  return {
    useLocalSearchParams: () => mockParams.current,
    useNavigation: () => ({
      setOptions: () => {},
      getState: () => ({ routes: [] }),
      reset: () => {},
    }),
    // Focused on mount, and until a test puts another screen in front.
    useFocusEffect: (effect: () => undefined | (() => void)) => {
      const focused = useSyncExternalStore(
        (listener: () => void) => {
          mockFocusListeners.add(listener);
          return () => mockFocusListeners.delete(listener);
        },
        () => mockFocused,
      );
      useEffect(() => (focused ? effect() : undefined), [effect, focused]);
    },
  };
});
jest.mock("expo-router/react-navigation", () => ({
  useHeaderHeight: () => 90,
}));
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
}));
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
jest.mock("@/hooks/useOrientation", () => ({
  useOrientation: () => ({ orientation: 1 }),
}));
jest.mock("@/hooks/useLibraryPlayQueue", () => ({
  useLibraryPlayQueue: () => ({
    playAll: () => {},
    shuffle: () => {},
    isStarting: false,
  }),
}));
jest.mock("@/hooks/useTVItemActionModal", () => ({
  useTVItemActionModal: jest.fn(() => ({ showItemActions: () => {} })),
}));
jest.mock("@/hooks/useTVLibrarySheet", () => ({
  useTVLibrarySheet: jest.fn(() => ({ openSheet: mockOpenSheet })),
}));
const mockGrid: { current: Record<string, unknown> } = { current: {} };
jest.mock("@/components/cards/useCardGrid", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    useCardGrid: (options: Record<string, unknown>) => {
      mockGrid.current = options;
      return {
        data: options.items,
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
  toast: { success: jest.fn(), error: jest.fn() },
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
// Sits in the filter bar, so its renders are the bar's.
const mockFilterBarRender = jest.fn();
jest.mock("@/components/filters/ResetFiltersButton", () => ({
  ResetFiltersButton: () => {
    mockFilterBarRender();
    return null;
  },
}));
jest.mock("@/components/library/AlphabetRail", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    AlphabetRail: ({ onSelect }: { onSelect: (letter: string) => void }) =>
      ["C", "G"].map((letter) => (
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
jest.mock("@/components/tv/TVPosterCard", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    TVPosterCard: ({ item }: { item: { Name: string } }) => (
      <Text>{item.Name}</Text>
    ),
  };
});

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

const libraryServer = (
  items: { Id: string; Name: string; Genres?: string[] }[] = [],
  pageSize = 36,
  library: LibraryKind = MOVIES,
) => {
  const api = makeApi();
  api.mock
    .onGet(/\/Items\/Filters2?\?/)
    .reply(async () => [200, await filterAnswer]);
  api.mock.onGet(new RegExp(`/Items/${LIBRARY_ID}\\?`)).reply(200, {
    Id: LIBRARY_ID,
    Name: "Films",
    ...library,
  });
  api.mock.onGet(/\/Items\/[^/?]+\?/).reply(400, VALIDATION_PROBLEM);
  api.mock
    .onGet(/\/Playlists\/[^/]+\/Items/)
    .reply(() => [200, { Items: playlistEntries }]);
  api.mock.onDelete(/\/Playlists\/[^/]+\/Items/).reply(204);
  api.mock.onGet(/\/Items\?/).reply(({ url }) => {
    const params = new URL(url!).searchParams;
    const start = Number(params.get("startIndex"));
    const limit = Math.min(Number(params.get("limit") ?? pageSize), pageSize);
    const genres = params.getAll("genres");
    const ids = params.getAll("ids");
    // As the server does for the items that name genres: any of those asked.
    const found = items.filter(
      (item) =>
        (ids.length === 0 || ids.includes(item.Id)) &&
        (genres.length === 0 ||
          !item.Genres ||
          genres.some((genre) => item.Genres?.includes(genre))),
    );
    return [
      200,
      {
        Items: found.slice(start, start + limit),
        TotalRecordCount: found.length,
      },
    ];
  });
  return api;
};

/** Opens a title over the library, and comes back to it. */
const leaveAndReturn = async () => {
  for (const focused of [false, true]) {
    await act(async () => {
      mockFocused = focused;
      for (const listener of mockFocusListeners) listener();
    });
  }
};

const renderLibrary = async (
  libraryId: unknown,
  items: { Id: string; Name: string }[] = [],
  pageSize?: number,
  library?: LibraryKind,
  pageWidth?: number,
  params?: Record<string, string>,
) => {
  mockParams.current = { libraryId, ...params };
  const api = libraryServer(items, pageSize, library);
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
  await renderLibrary(LIBRARY_ID, shows(1), undefined, undefined, 800);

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

// Back from G to C, the new list holds the first G title as well.
test("opens the phone list at the letter after a jump back", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  mockVersion = "10.11.3";
  const movies = ["Alien", "Casino", "Fargo", "Gladiator", "Heat"].map(
    (Name) => ({ Id: Name, Name }),
  );
  const { api } = await renderLibrary(LIBRARY_ID, movies);
  const from = (params: URLSearchParams) =>
    movies.filter(
      ({ Name }) => Name >= (params.get("nameStartsWithOrGreater") ?? ""),
    );
  const landG = holdItems(api, from);
  await fireEvent.press(await screen.findByText("G"));
  await landG();
  await waitFor(() => expect(flashListTopRow()).toHaveTextContent("Gladiator"));
  await scrollFlashList(100);
  const strip = chipStrip();

  const landC = holdItems(api, from);
  await fireEvent.press(screen.getByText("C"));
  // The list being left stays up, and in place, until the new one is there.
  expect(flashListTopRow()).toHaveTextContent("Heat");
  expect(flashListOffset()).toBe(100);
  await landC();
  await waitFor(() => expect(flashListTopRow()).toHaveTextContent("Casino"));
  expect(flashListOffset()).toBe(-90);

  // The same letter again is the way back to the first of its titles.
  await scrollFlashList(200);
  await fireEvent.press(screen.getByText("C"));
  expect(flashListOffset()).toBe(-90);
  expect(chipStrip()).toBe(strip);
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
      [LIBRARY_ID]: picks,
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
  ["genres", genrePreferenceAtom, "Western", ["Western", "Drama"]],
  ["years", yearPreferenceAtom, "1950", ["1950", "2021"]],
  ["tags", tagPreferenceAtom, "Gone", ["Gone", "Family"]],
] as const)(
  "offers a saved pick the server no longer lists among the %s",
  async (filter, preferenceAtom, gone, offered) => {
    stubReactNative({ OS: "ios", isTV: false });
    const { store } = await renderLibrary(LIBRARY_ID);
    await act(async () => store.set(preferenceAtom, { [LIBRARY_ID]: [gone] }));
    await fireEvent.press(await screen.findByText(`library.filters.${filter}`));

    const list = mockShowModal.mock.lastCall?.[0].props;
    expect(list.initialValues()).toEqual([gone]);
    expect([...list.data].sort()).toEqual([...offered].sort());
  },
);

describe.each([
  ["genres", "Genres", genrePreferenceAtom, "Western"],
  ["years", "Years", yearPreferenceAtom, "1950"],
  ["tags", "Tags", tagPreferenceAtom, "Gone"],
] as const)("with no %s left on the server", (filter, field, atom, gone) => {
  const openPhoneList = async () => {
    stubReactNative({ OS: "ios", isTV: false });
    const { store } = await renderLibrary(LIBRARY_ID);
    await act(async () => store.set(atom, { [LIBRARY_ID]: [gone] }));
    mockShowModal.mockClear();
    await fireEvent.press(await screen.findByText(`library.filters.${filter}`));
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
    const { store } = await renderLibrary(LIBRARY_ID, shows(1));
    await act(async () => store.set(atom, { [LIBRARY_ID]: [gone] }));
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
});

// The list is drawn over the app, so it is still open when a link or a
// notification brings another library or a collection to the front.
test.each([
  ["genres", genreFilterAtom, genrePreferenceAtom, ["Drama"]],
  ["years", yearFilterAtom, yearPreferenceAtom, ["2021"]],
  ["tags", tagsFilterAtom, tagPreferenceAtom, ["Family"]],
] as const)(
  "saves the %s of a list that closes over another screen, and leaves that one alone",
  async (filter, filterAtom, preferenceAtom, picks) => {
    stubReactNative({ OS: "ios", isTV: false });
    const { store } = await renderLibrary(LIBRARY_ID);
    await fireEvent.press(await screen.findByText(`library.filters.${filter}`));
    const list = mockShowModal.mock.lastCall?.[0].props;
    // On the other list, so that the one that closes would show if it came on.
    const theirMode = filter === "tags" ? "genres" : "tags";

    mockFocused = false;
    await act(async () => {
      store.set(filterOwnerAtom, "other");
      store.set(filterAtom, ["Theirs"]);
      store.set(matchAllAtom, [theirMode]);
    });
    await act(async () => list.set([...picks], true));

    expect(store.get(filterAtom)).toEqual(["Theirs"]);
    expect(store.get(matchAllAtom)).toEqual([theirMode]);
    expect(store.get(preferenceAtom)[LIBRARY_ID]).toEqual(picks);
  },
);

const itemRequests = (api: ReturnType<typeof makeApi>) =>
  api.mock.history.get
    .map(({ url }) => new URL(url!))
    .filter(({ pathname }) => pathname === "/Items")
    .map(({ searchParams }) => searchParams);

/** Three shows, of which the first and the last have both genres. */
const genreShows = () =>
  shows(3).map((show, index) => ({
    ...show,
    Genres: index === 1 ? ["Drama"] : ["Drama", "Comedy"],
  }));

test("asks once for a phone list's picks and how they combine", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  const { api, client, store } = await renderLibrary(LIBRARY_ID, genreShows());
  await fireEvent.press(await screen.findByText("library.filters.genres"));
  const list = mockShowModal.mock.lastCall?.[0].props;
  expect(list.matchAll()).toBe(false);
  await act(async () => store.set(matchAllPreferenceAtom, { other: ["tags"] }));

  api.mock.resetHistory();
  await act(async () => list.set(["Drama", "Comedy"], true));
  await waitFor(() => expect(itemRequests(api)).toHaveLength(3));
  await waitFor(() => expect(client.isFetching()).toBe(0));

  // Each pick by itself, then the cards. Nothing for the picks "match any".
  expect(itemRequests(api).map((params) => params.getAll("genres"))).toEqual([
    ["Drama"],
    ["Comedy"],
    [],
  ]);
  expect(store.get(matchAllPreferenceAtom)).toEqual({
    other: ["tags"],
    [LIBRARY_ID]: ["genres"],
  });
});

// Changing the picks is the way out of a list that is slow to come.
test("keeps the phone filters while a list is on its way", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  const { api, store } = await renderLibrary(LIBRARY_ID, genreShows());
  api.mock.onGet(/\/Items\?/).reply(() => new Promise(() => {}));
  await act(async () => {
    store.set(genreFilterAtom, ["Drama", "Comedy"]);
    store.set(matchAllAtom, ["genres"]);
  });

  expect(screen.getByText("library.filters.genres")).toBeTruthy();
  expect(screen.queryByText("library.no_results")).toBeNull();
});

/** A group of the TV sheet that was opened last. */
const sheetGroup = (key: string) =>
  mockOpenSheet.mock.lastCall?.[0].groups.find((group) => group.key === key);

test("matches all the genres of a TV library from the card after all", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  createStore().set(genrePreferenceAtom, { [LIBRARY_ID]: ["Drama", "Comedy"] });
  const { store } = await renderLibrary(LIBRARY_ID, genreShows());
  await screen.findByText("Show 2");

  await fireEvent.press(screen.getByText("library.filters.title_count"));
  const settings = sheetGroup("genres")?.settings;
  expect(settings).toEqual([
    expect.objectContaining({ key: "all", selected: false }),
    expect.objectContaining({ key: "matchAll", selected: false }),
  ]);
  await act(async () => settings?.[1].onSelect());

  await waitFor(() => expect(screen.queryByText("Show 2")).toBeNull());
  expect(await screen.findByText("Show 1")).toBeTruthy();
  expect(screen.getByText("Show 3")).toBeTruthy();
  expect(screen.queryByText("Show 2")).toBeNull();
  expect(store.get(matchAllPreferenceAtom)).toEqual({
    [LIBRARY_ID]: ["genres"],
  });
});

// The server can name a genre or a rating anything, the app's own names for the
// cards in front of them included.
const NAMES_OF_CARDS = ["__all__", "__match_all__", "matchAll"];

test.each(NAMES_OF_CARDS)(
  "picks a TV genre named %s like any other",
  async (name) => {
    stubReactNative({ OS: "android", isTV: true });
    const { api, client, store } = await renderLibrary(LIBRARY_ID, shows(1));
    await screen.findByText("Show 1");
    api.mock
      .onGet(/\/Items\/Filters2?\?/)
      .reply(200, { Genres: ["Drama", name] });
    await act(async () => client.invalidateQueries({ queryKey: ["filters"] }));

    await fireEvent.press(screen.getByText("library.filters.title"));
    await act(async () => sheetGroup("genres")?.onSelect(name));

    expect(store.get(genreFilterAtom)).toEqual([name]);
    expect(store.get(matchAllAtom)).toEqual([]);
    expect(
      await screen.findByText(`library.filters.genres: ${name}`),
    ).toBeTruthy();
  },
);

test.each(NAMES_OF_CARDS)(
  "shows a TV library's rating named %s in the toolbar",
  async (name) => {
    stubReactNative({ OS: "android", isTV: true });
    createStore().set(officialRatingPreferenceAtom, { [LIBRARY_ID]: [name] });
    await renderLibrary(LIBRARY_ID, shows(1));

    expect(
      await screen.findByText(`library.filters.official_ratings: ${name}`),
    ).toBeTruthy();
  },
);

// The page puts back what is saved each time it regains the focus.
test("forgets what a TV library is filtered by with the card for all", async () => {
  stubReactNative({ OS: "android", isTV: true });
  createStore().set(FilterByPreferenceAtom, {
    [LIBRARY_ID]: FilterByOption.IsUnplayed,
  });
  const { store } = await renderLibrary(LIBRARY_ID, shows(1));
  await screen.findByText("Show 1");
  expect(store.get(filterByAtom)).toEqual([FilterByOption.IsUnplayed]);

  await fireEvent.press(screen.getByText("library.filters.title_count"));
  await act(async () => sheetGroup("filterBy")?.settings?.[0].onSelect());

  expect(store.get(filterByAtom)).toEqual([]);
  expect(store.get(FilterByPreferenceAtom)[LIBRARY_ID]).toBeUndefined();
});

test("opens a library the way its picks were last combined", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  const saved = createStore();
  saved.set(genrePreferenceAtom, { [LIBRARY_ID]: ["Drama", "Comedy"] });
  saved.set(matchAllPreferenceAtom, { [LIBRARY_ID]: ["genres"] });

  await renderLibrary(LIBRARY_ID, genreShows());

  expect(await screen.findByText("Show 3")).toBeTruthy();
  expect(screen.queryByText("Show 2")).toBeNull();
});

test("mounts the playlist options sheet behind a video playlist's More button", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  await renderLibrary(LIBRARY_ID, [], undefined, { Type: "Playlist" });
  expect(
    await screen.findByText(`playlist-options:${LIBRARY_ID}`),
  ).toBeTruthy();
});

/** The sort chip's words: what it is sorted by, and the direction if any. */
const sortChip = () =>
  screen.findByRole("button", { name: /^library\.filters\.sort_by/ });

test("offers no sort order on a playlist that keeps its own order", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  await renderLibrary(LIBRARY_ID, [], undefined, { Type: "Playlist" });
  const chip = await sortChip();
  expect(chip).toHaveAccessibleName("library.filters.sort_by, Default");
  expect(chip).not.toBeSelected();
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
  const saved = (key: string) =>
    JSON.parse(storage.getString(key) ?? "{}")[LIBRARY_ID];
  expect(saved("sortByPreference")).toBe(SortByOption.Runtime);
  expect(saved("sortOrderPreference")).toBe(SortOrderOption.Descending);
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
  expect(
    JSON.parse(storage.getString("sortOrderPreference") ?? "{}")[LIBRARY_ID],
  ).toBe("Ascending");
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
    const { api } = await renderLibrary(LIBRARY_ID, [FILM, OTHER], undefined, {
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
    expect(list.props.keyExtractor(list.props.data[0], 0)).toBe("show-1");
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

test("fits square playlists and posters exactly across an Apple TV row", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  // Five 224pt posters, three 180pt playlists and seven 20pt gaps fill 1800pt.
  await renderLibrary(
    LIBRARY_ID,
    Array.from({ length: 9 }, (_, index) => ({
      Id: `show-${index + 1}`,
      Name: `Show ${index + 1}`,
      Type: index < 3 ? "Playlist" : "Movie",
    })),
  );

  const first = await screen.findByText("Show 4");
  const last = await screen.findByText("Show 9");
  expect(screen.getByText("Show 8").parent).toBe(first.parent);
  expect(first.parent).toHaveStyle({ justifyContent: "center", gap: 20 });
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
      contentSize: { width: 1920, height: 3000 },
    },
  });

test.each([37, 42, 43])(
  "keeps the Apple TV library poster mounted when appending to %i items",
  async (total) => {
    stubReactNative({ OS: "ios", isTV: true });
    const scrollToOffset = jest.spyOn(FlatList.prototype, "scrollToOffset");
    await renderLibrary(LIBRARY_ID, shows(total));
    await screen.findByText("Show 1");
    const toolbar = screen.getByText("Films");
    await measureGrid();
    const poster = await screen.findByText("Show 36");
    const row = poster.parent;
    expect(row?.props.autoFocus).toBe(false);
    expect(screen.queryByText("Show 37")).toBeNull();
    await scrollGrid(1500);

    const last = await screen.findByText(`Show ${total}`);
    expect(screen.getByText("Films")).toBe(toolbar);
    expect(screen.getByText("Show 36")).toBe(poster);
    expect(screen.getByText("Show 36").parent).toBe(row);
    expect(screen.getByText("Show 37").parent).toBe(row);
    expect(row?.props.autoFocus).toBe(total === 37);
    expect(last.parent?.props.autoFocus).toBe(total !== 42);
    expect(mockSetDestinations).toHaveBeenCalledTimes(total === 37 ? 1 : 0);
    expect(scrollToOffset).not.toHaveBeenCalled();
  },
);

test("retries a failed TV append when scrolling away and back", async () => {
  stubReactNative({ OS: "android", isTV: true });
  const { api, errors } = await renderLibrary(LIBRARY_ID, shows(37));
  await screen.findByText("Show 1");
  await measureGrid();
  const poster = await screen.findByText("Show 36");
  const starts: number[] = [];
  api.mock.onGet(/\/Items\?/).reply(({ url }) => {
    starts.push(Number(new URL(url!).searchParams.get("startIndex")));
    return starts.length === 1
      ? [503, {}]
      : [200, { Items: shows(37).slice(36), TotalRecordCount: 37 }];
  });
  await scrollGrid(1500);
  // The page only counts a scroll away once it shows the failure.
  await screen.findByText("home.retry");
  expect(errors).toHaveLength(1);
  expect(starts).toEqual([36]);
  await scrollGrid(0);
  await scrollGrid(1500);
  expect(await screen.findByText("Show 37")).toBeTruthy();
  expect(screen.getByText("Show 36")).toBe(poster);
  expect(starts).toEqual([36, 36]);
  // Android TV finds the filled row itself.
  expect(mockSetDestinations).not.toHaveBeenCalled();
});

test("offers a retry when an unscrollable TV grid fails to fill", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  const { api, errors } = await renderLibrary(LIBRARY_ID, shows(7), 3);
  await screen.findByText("Show 3");
  const starts: number[] = [];
  api.mock.onGet(/\/Items\?/).reply(({ url }) => {
    starts.push(Number(new URL(url!).searchParams.get("startIndex")));
    return starts.length === 1
      ? [503, {}]
      : [200, { Items: shows(7).slice(3), TotalRecordCount: 7 }];
  });

  await fireEvent(libraryList(), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 1920, height: 1080 } },
  });
  await fireEvent(libraryList(), "contentSizeChange", 1920, 620);
  const retry = await screen.findByText("home.retry");
  expect(errors).toHaveLength(1);
  expect(starts).toEqual([3]);
  await fireEvent.press(retry);
  expect(await screen.findByText("Show 7")).toBeTruthy();
  expect(starts).toEqual([3, 3]);
  expect(screen.queryByText("home.retry")).toBeNull();
});

test("continues paging after the end is reached during a background refresh", async () => {
  stubReactNative({ OS: "android", isTV: true });
  const { api, client } = await renderLibrary(LIBRARY_ID, shows(37));
  await screen.findByText("Show 1");
  await measureGrid();
  await screen.findByText("Show 36");
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const starts: number[] = [];
  api.mock.onGet(/\/Items\?/).reply(async ({ url }) => {
    const start = Number(new URL(url!).searchParams.get("startIndex"));
    starts.push(start);
    if (start === 0) await pending;
    return [
      200,
      { Items: shows(37).slice(start, start + 36), TotalRecordCount: 37 },
    ];
  });
  await act(() => {
    void client.invalidateQueries({ queryKey: ["library-items", LIBRARY_ID] });
  });
  await waitFor(() => expect(starts).toEqual([0]));
  await waitFor(() =>
    expect(libraryList().props.ListFooterComponent).toBeTruthy(),
  );
  await scrollGrid(1500);
  expect(starts).toEqual([0]);
  await act(() => release());
  expect(await screen.findByText("Show 37")).toBeTruthy();
  expect(starts).toEqual([0, 36]);
});

test("keeps the toolbar and dimmed posters while a letter jump lands", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  const scrollToOffset = jest
    .spyOn(FlatList.prototype, "scrollToOffset")
    .mockImplementation(() => {});
  mockVersion = "10.11.3";
  const { api } = await renderLibrary(LIBRARY_ID, shows(2));
  const poster = await screen.findByText("Show 1");
  const letters = screen.getByText("library.letters");
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  api.mock.onGet(/\/Items\?/).reply(async () => {
    await pending;
    return [200, { Items: [{ Id: "m", Name: "Movie" }], TotalRecordCount: 1 }];
  });
  await fireEvent.press(letters);
  const sheet = mockOpenSheet.mock.calls[0][0];
  await act(async () => {
    sheet.groups[0].onSelect("M");
    sheet.onClose?.();
  });
  await waitFor(() => expect(poster.parent).toHaveStyle({ opacity: 0.4 }));
  expect(scrollToOffset).not.toHaveBeenCalled();
  expect(
    api.mock.history.get.some(({ url }) =>
      url?.includes("nameStartsWithOrGreater=M"),
    ),
  ).toBe(true);
  expect(libraryList().props.ListHeaderComponent.props.focusRequest).toEqual({
    key: "letters",
  });
  await act(async () => release());
  expect((await screen.findByText("Movie")).parent).toHaveStyle({ opacity: 1 });
  expect(scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
  expect(scrollToOffset).toHaveBeenCalledTimes(1);

  await fireEvent.press(letters);
  const repeat = mockOpenSheet.mock.lastCall?.[0];
  if (!repeat) throw new Error("Expected the letter sheet to open again");
  await act(async () => {
    repeat.groups[0].onSelect("M");
    repeat.onClose?.();
  });
  expect(scrollToOffset).toHaveBeenCalledTimes(2);
  expect(screen.getByText("library.letters")).toBe(letters);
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
    Items: [{ Id: "list", Type: "Playlist", Name: "Videos" }],
    TotalRecordCount: 1,
  });
  await fireEvent.press(tab);
  await screen.findByText("Videos");
  expect(scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
  expect(screen.getByText("library.tabs.playlists")).toBe(tab);
  expect(screen.queryByText("library.sort")).toBeNull();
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
    const kept = (key: string) =>
      JSON.parse(storage.getString(key) ?? "{}")[LIBRARY_ID];
    expect(kept("sortByPreference")).toBe(sortBy);
    expect(kept("sortOrderPreference")).toBe(sortOrder);
  },
);

// TV opens a playlist in this page. It lists the videos in it, so it takes
// their sorts and not those of a list of playlists.
test("sorts an opened playlist by what its videos have", async () => {
  stubReactNative({ OS: "android", isTV: true });
  await renderLibrary(LIBRARY_ID, shows(1), undefined, { Type: "Playlist" });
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
  const openFromSeeAll = async () => {
    stubReactNative({ OS: "android", isTV });
    const view = await renderLibrary(
      LIBRARY_ID,
      shows(1),
      undefined,
      undefined,
      undefined,
      recentlyAddedSeeAllParams("movies"),
    );
    await screen.findByText(isTV ? "Show 1" : "library.filters.genres");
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
