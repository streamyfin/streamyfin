// Spec for app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/series/[id].tsx.
// It lives here rather than next to the page because Expo Router turns every
// file under app/ into a route. Whether the page draws is under test: the
// sections it holds are stubbed, and useSeriesQueries has its own spec.
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { render, screen } from "@testing-library/react-native";
import { JotaiQueryWrapper } from "@/test-utils/queryWrapper";

const mockItem: { current: BaseItemDto | null } = { current: null };
let mockOffline: string | undefined;
let mockEpisodes: BaseItemDto[] = [];
let mockLoading = false;
const mockSetOptions = jest.fn();

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: "series-1", offline: mockOffline }),
  useNavigation: () => ({ setOptions: mockSetOptions }),
}));
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock("@/components/series/useSeriesQueries", () => ({
  useSeriesQueries: () => ({
    item: mockItem.current,
    allEpisodes: mockEpisodes,
    isItemLoading: mockLoading,
    isLoading: mockLoading,
  }),
}));
jest.mock("@/hooks/useLeaveWhenGone", () => ({ useLeaveWhenGone: () => {} }));
// Reaches the native player module, and nothing is played here.
jest.mock("@/hooks/usePlayMedia", () => ({ usePlayMedia: () => () => {} }));
jest.mock("@/hooks/useShuffleQueue", () => ({
  ...jest.requireActual("@/hooks/useShuffleQueue"),
  useShuffleQueue: () => ({ startShuffle: () => {} }),
}));
jest.mock("@/components/ParallaxPage", () => {
  const { View: MockView } = jest.requireActual("react-native");
  return {
    ParallaxScrollView: ({
      headerImage,
      children,
    }: {
      headerImage: React.ReactNode;
      children: React.ReactNode;
    }) => (
      <MockView>
        <MockView testID='header'>{headerImage}</MockView>
        {children}
      </MockView>
    ),
  };
});
jest.mock("@/components/series/SeriesHeader", () => {
  const { Text: MockText } = jest.requireActual("react-native");
  return {
    SeriesHeader: ({ item }: { item: BaseItemDto }) => (
      <MockText>{item.Name}</MockText>
    ),
  };
});
jest.mock("@/components/series/NextUp", () => ({ NextUp: () => null }));
jest.mock("@/components/series/SeasonPicker", () => {
  const { View } = jest.requireActual("react-native");
  return {
    SeasonPicker: (props: object) => <View testID='seasons' {...props} />,
    seasonIndexAtom: jest.requireActual("jotai").atom({}),
  };
});
jest.mock("@/components/SimilarItems", () => ({ SimilarItems: () => null }));
jest.mock("@/components/series/TVSeriesPage", () => ({
  TVSeriesPage: () => null,
}));
jest.mock("@/components/AddToFavorites", () => ({
  AddToFavorites: () => null,
}));
jest.mock("@/components/item/ItemMoreMenu", () => {
  const { View } = jest.requireActual("react-native");
  return { ItemMoreMenu: (props: object) => <View testID='more' {...props} /> };
});
jest.mock("@/components/series/SeriesPlayRow", () => ({
  SeriesPlayRow: () => null,
}));
// Reads the picture's color through a native module.
jest.mock("@/hooks/usePictureTint", () => ({
  usePictureTint: () => ({ tint: null, buttonColors: {} }),
}));
// A header button the page draws, never pressed here: its SyncPlay check loads the native player module.
jest.mock("@/components/cast/OutputButton", () => ({
  OutputButton: () => null,
}));

const renderPage = async (item: BaseItemDto | null) => {
  mockItem.current = item;
  const Page =
    require("@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/series/[id]").default;
  await render(<Page />, { wrapper: JotaiQueryWrapper });
};

beforeEach(() => {
  mockOffline = undefined;
  mockEpisodes = [];
  mockLoading = false;
  mockSetOptions.mockClear();
});

describe("series page", () => {
  // getItemImageUrl answers null for a series without artwork, where the old
  // helper built an untagged URL; the page hid itself, episodes included.
  test("shows a series that has no artwork", async () => {
    await renderPage({ Id: "series-1", Name: "A Show", Type: "Series" });

    expect(await screen.findByText("A Show")).toBeTruthy();
    expect(screen.getByTestId("header")).toBeTruthy();
  });

  test("draws a series' backdrop in the header", async () => {
    await renderPage({
      Id: "series-1",
      Name: "A Show",
      Type: "Series",
      BackdropImageTags: ["backdrop"],
    });

    await screen.findByText("A Show");
    expect(
      screen.getByTestId(/\/Items\/series-1\/Images\/Backdrop\?.*tag=backdrop/),
    ).toBeTruthy();
  });

  test("shows where things will be until the series is there", async () => {
    mockLoading = true;
    await renderPage(null);
    expect(screen.getByTestId("item-page-skeleton")).toBeTruthy();
  });

  test("shows nothing for a series that is gone", async () => {
    await renderPage(null);
    expect(screen.queryByTestId("item-page-skeleton")).toBeNull();
  });

  // It holds the trailer, which needs no episodes.
  test("a series without episodes keeps its menu, less SyncPlay", async () => {
    await renderPage({ Id: "series-1", Name: "A Show", Type: "Series" });
    const headerRight = mockSetOptions.mock.lastCall?.[0].headerRight;
    await render(headerRight());
    expect(screen.getByTestId("more").props.canSyncPlay).toBe(false);
  });

  test("opens on the season up next, not on the specials", async () => {
    mockEpisodes = [
      { Id: "special", ParentIndexNumber: 0 },
      { Id: "s1e1", ParentIndexNumber: 1 },
    ];
    await renderPage({ Id: "series-1", Name: "A Show", Type: "Series" });
    expect(screen.getByTestId("seasons").props.initialSeasonIndex).toBe(1);
  });

  test("offline, the header has a menu once there is something to shuffle", async () => {
    mockOffline = "true";
    mockEpisodes = [{ Id: "e1" }];
    await renderPage({ Id: "series-1", Name: "A Show", Type: "Series" });
    expect(mockSetOptions.mock.lastCall?.[0].headerRight).toBeUndefined();

    // The server lists an episode it has no file for.
    mockEpisodes = [{ Id: "e1" }, { Id: "e2", LocationType: "Virtual" }];
    await renderPage({ Id: "series-1", Name: "A Show", Type: "Series" });
    expect(mockSetOptions.mock.lastCall?.[0].headerRight).toBeUndefined();

    mockEpisodes = [{ Id: "e1" }, { Id: "e2" }];
    await renderPage({ Id: "series-1", Name: "A Show", Type: "Series" });
    expect(mockSetOptions.mock.lastCall?.[0].headerRight).toBeInstanceOf(
      Function,
    );
  });
});
