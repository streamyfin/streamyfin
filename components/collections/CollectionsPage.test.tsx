import { FlashList } from "@shopify/flash-list";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import CollectionsPage from "@/app/(auth)/(tabs)/(home,libraries,search,more,tv-favorites,tv-watchlists)/collections/[collectionId]";
import { TVOS_TAB_BAR_TOP_INSET } from "@/constants/Values";
import { useTVItemActionModal } from "@/hooks/useTVItemActionModal";
import { useTVOptionModal } from "@/hooks/useTVOptionModal";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { UnderNativeTabs } from "@/test-utils/nativeTabs";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { scaleSize } from "@/utils/scaleSize";

jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useLocalSearchParams: () => ({ collectionId: "collection-1" }),
}));
jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);
jest.mock("@shopify/flash-list", () => ({
  FlashList: jest.fn(() => null),
}));
jest.mock("@/components/cards/useCardGrid", () => ({
  useCardGrid: () => ({}),
}));
jest.mock("@/components/common/TouchableItemRouter", () => ({
  getItemNavigation: () => ({}),
}));
jest.mock("@/components/filters/FilterSheetContent", () => ({
  FilterSheetContent: () => null,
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
jest.mock("@/hooks/useTVOptionModal", () => ({
  useTVOptionModal: jest.fn(() => ({ showOptions: jest.fn() })),
}));
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => undefined,
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 60, bottom: 60, left: 0, right: 0 }),
}));

const renderCollection = async (isTV = true) => {
  stubReactNative({ OS: "ios", isTV });
  const api = makeApi();
  api.mock.onGet(/\/Items\/collection-1/).reply(200, {
    Id: "collection-1",
    Name: "The Collection",
    Type: "BoxSet",
  });
  api.mock.onGet(/\/Items\/Filters/).reply(200, {});
  api.mock.onGet(/\/Items\?/).reply(({ url }) => {
    const offset = Number(new URL(url!).searchParams.get("startIndex") ?? 0);
    const items = Array.from({ length: offset === 0 ? 4 : 3 }, (_, index) => ({
      Id: `item-${offset + index + 1}`,
      Name: `Movie ${offset + index + 1}`,
      Type: "Movie",
    }));
    return [200, { Items: items, TotalRecordCount: 7 }];
  });
  const { Wrapper } = createPerfWrapper((store) => {
    store.set(apiAtom, api);
    store.set(userAtom, { Id: "viewer" });
  });
  await render(
    <UnderNativeTabs>
      <CollectionsPage />
    </UnderNativeTabs>,
    { wrapper: Wrapper },
  );
  return api;
};

const renderTVCollection = async () => {
  await renderCollection();
  await screen.findByText("Movie 4");
  const scrollView = screen.root;
  if (!scrollView) throw new Error("Expected the collection scroll view");
  return scrollView;
};

test("scrolls the TV filters with the grid and guides focus into a short final row", async () => {
  const scrollView = await renderTVCollection();
  const gridContent = within(scrollView);
  expect(gridContent.getByText("library.filters.genres")).toBeTruthy();
  expect(gridContent.getByText("Movie 4")).toBeTruthy();
  expect(scrollView.props.contentContainerStyle).toMatchObject({
    paddingTop: scaleSize(TVOS_TAB_BAR_TOP_INSET) + scaleSize(24),
    paddingBottom: 120,
  });
  expect(scrollView.props.contentInsetAdjustmentBehavior).toBe("never");
  const grid = gridContent.getByText("Movie 1").parent?.parent;
  expect(gridContent.getByText("Movie 4").parent?.parent).toBe(grid);

  await fireEvent.scroll(scrollView, {
    nativeEvent: {
      layoutMeasurement: { height: 500 },
      contentOffset: { y: 600 },
      contentSize: { height: 1500 },
    },
  });

  const lastRow = (await screen.findByText("Movie 7")).parent?.parent;
  expect(lastRow).not.toBe(grid);
  expect(lastRow?.props.autoFocus).toBe(true);
  expect(lastRow).toHaveStyle({ width: "100%" });
});

test("continues loading when the collection is too short to scroll", async () => {
  const scrollView = await renderTVCollection();
  await fireEvent(scrollView, "layout", {
    nativeEvent: { layout: { height: 800 } },
  });
  await fireEvent(scrollView, "contentSizeChange", 1920, 800);

  expect(await screen.findByText("Movie 7")).toBeTruthy();
});

test("keeps the phone list and skips TV filters and modal hooks on a phone", async () => {
  const api = await renderCollection(false);

  await waitFor(() => expect(FlashList).toHaveBeenCalled());
  expect(jest.mocked(FlashList).mock.lastCall?.[0]).toMatchObject({
    contentInsetAdjustmentBehavior: "automatic",
    onEndReachedThreshold: 0.5,
    contentContainerStyle: { paddingBottom: 24 },
  });
  expect(useTVItemActionModal).not.toHaveBeenCalled();
  expect(useTVOptionModal).not.toHaveBeenCalled();
  expect(
    api.mock.history.get.some(({ url }) => url?.includes("/Items/Filters")),
  ).toBe(false);
});
