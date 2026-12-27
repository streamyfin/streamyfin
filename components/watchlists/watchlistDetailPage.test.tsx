// Spec for the watchlist page, app/(auth)/(tabs)/**/watchlists/[watchlistId].tsx.
// It lives here because Expo Router turns every file under app/ into a route.
import { render, screen } from "@testing-library/react-native";
import WatchlistDetailScreen from "@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/watchlists/[watchlistId]";
import { flashListOffset, scrollFlashList } from "@/test-utils/flashList";
import { stubReactNative } from "@/test-utils/reactNative";

jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useLocalSearchParams: () => ({ watchlistId: "1" }),
}));
jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);
jest.mock(
  "@shopify/flash-list",
  () => jest.requireActual("@/test-utils/flashList").flashListModule,
);
const mockWindow = { width: 390, orientation: 1 };
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: () => ({
    width: mockWindow.width,
    height: 800,
    scale: 1,
    fontScale: 1,
  }),
}));
jest.mock("@/hooks/useOrientation", () => ({
  useOrientation: () => ({ orientation: mockWindow.orientation }),
}));
const mockItems = Array.from({ length: 9 }, (_, index) => ({
  Id: `item-${index + 1}`,
  Name: `Movie ${index + 1}`,
  Type: "Movie",
}));
jest.mock("@/hooks/useWatchlists", () => ({
  useWatchlistDetailQuery: () => ({
    data: { name: "Weekend", description: "For the weekend" },
    isLoading: false,
    refetch: async () => {},
  }),
  useWatchlistItemsQuery: () => ({
    data: mockItems,
    isLoading: false,
    refetch: async () => {},
  }),
}));
jest.mock("@/hooks/useWatchlistMutations", () => ({
  useDeleteWatchlist: () => ({ mutateAsync: async () => {} }),
  useRemoveFromWatchlist: () => ({ mutateAsync: async () => {} }),
}));
jest.mock("@/components/cards/CardArtwork", () => ({
  CardArtwork: () => null,
}));
jest.mock("@/components/common/TouchableItemRouter", () => ({
  getItemNavigation: () => ({}),
}));
jest.mock("@/components/common/ItemActionSheetHost", () => ({
  ItemActionSheetHost: () => null,
}));
jest.mock("@/hooks/useTVItemActionModal", () => ({
  useTVItemActionModal: () => ({ showItemActions: () => {} }),
}));

afterEach(() => {
  Object.assign(mockWindow, { width: 390, orientation: 1 });
});

// Keyed by the orientation, the list was built again on a rotation and opened
// at the top.
test("stays where it was scrolled to on a rotation", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  const view = await render(<WatchlistDetailScreen />);
  const description = screen.getByText("For the weekend");
  await scrollFlashList(500);

  Object.assign(mockWindow, { width: 844, orientation: 3 });
  await view.rerender(<WatchlistDetailScreen />);

  expect(flashListOffset()).toBe(500);
  expect(screen.getByText("For the weekend")).toBe(description);
});
