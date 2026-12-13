import { FlashList, type FlashListProps } from "@shopify/flash-list";
import {
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import CollectionsPage from "@/app/(auth)/(tabs)/(home,libraries,search,more,tv-favorites,tv-watchlists)/collections/[collectionId]";
import type { CardData } from "@/components/cards/CardData";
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
  FlashList: jest.fn(({ data, renderItem }: FlashListProps<CardData>) =>
    data?.length
      ? renderItem?.({ item: data[0], index: 0, target: "Cell" })
      : null,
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

afterEach(() => {
  mockWindowWidth = 1552;
});

const renderCollection = async (total: number, pageSize?: number) => {
  const api = makeApi();
  api.mock.onGet(/\/Items\/collection-1/).reply(200, {
    Id: "collection-1",
    Name: "The Collection",
    Type: "BoxSet",
  });
  api.mock.onGet(/\/Items\/Filters/).reply(200, {});
  api.mock.onGet(/\/Items\?/).reply(({ url }) => {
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

const renderTVCollection = async (total: number, pageSize?: number) => {
  stubReactNative({ OS: "ios", isTV: true });
  await renderCollection(total, pageSize);
  await screen.findByText("Movie 4");
  const scrollView = screen.root;
  if (!scrollView) throw new Error("Expected the collection scroll view");
  return scrollView;
};

// Seven 200pt posters with 16pt right margins exactly fill 1552pt minus 40pt padding.
test.each([37, 42, 43])(
  "keeps the TV collection poster mounted when appending to %i items",
  async (total) => {
    const scrollView = await renderTVCollection(total);
    const gridContent = within(scrollView);
    expect(gridContent.getByText("library.filters.genres")).toBeTruthy();
    expect(gridContent.getByText("Movie 4")).toBeTruthy();
    expect(scrollView.props.contentContainerStyle).toMatchObject({
      paddingTop: scaleSize(TVOS_TAB_BAR_TOP_INSET) + scaleSize(24),
      paddingBottom: 120,
      paddingHorizontal: 20,
    });
    expect(scrollView.props.contentInsetAdjustmentBehavior).toBe("never");
    const movie = gridContent.getByText("Movie 36");
    const row = movie.parent?.parent;
    expect(movie.parent).toHaveStyle({ marginRight: 16, marginBottom: 16 });
    expect(row?.parent).toHaveStyle({ rowGap: 10 });
    expect(row?.props.autoFocus).toBe(false);
    expect(row?.parent?.props).toMatchObject({
      trapFocusLeft: true,
      trapFocusRight: true,
    });

    await fireEvent.scroll(scrollView, {
      nativeEvent: {
        layoutMeasurement: { height: 500 },
        contentOffset: { y: 600 },
        contentSize: { height: 1500 },
      },
    });

    const lastRow = (await screen.findByText(`Movie ${total}`)).parent?.parent;
    expect(screen.getByText("Movie 36")).toBe(movie);
    expect(screen.getByText("Movie 36").parent?.parent).toBe(row);
    expect(screen.getByText("Movie 37").parent?.parent).toBe(row);
    expect(row?.props.autoFocus).toBe(total === 37);
    expect(lastRow?.props.autoFocus).toBe(total !== 42);
    expect(lastRow).toHaveStyle({ width: "100%" });
  },
);

test("counts the trailing margin when wrapping the last Apple TV poster", async () => {
  mockWindowWidth = 1551;
  await renderTVCollection(7);
  const sixth = screen.getByText("Movie 6").parent?.parent;
  const seventh = screen.getByText("Movie 7").parent?.parent;
  expect(seventh).not.toBe(sixth);
  expect(seventh?.props.autoFocus).toBe(true);
});

test("keeps Android TV posters in one wrapping grid", async () => {
  stubReactNative({ OS: "android", isTV: true });
  await renderCollection(8);
  const grid = (await screen.findByText("Movie 1")).parent?.parent;
  expect(screen.getByText("Movie 8").parent?.parent).toBe(grid);
  expect(grid).toHaveStyle({ flexWrap: "wrap" });
  expect(grid?.props).toMatchObject({
    trapFocusLeft: true,
    trapFocusRight: true,
  });
});

test("continues loading when the collection is too short to scroll", async () => {
  const scrollView = await renderTVCollection(7, 4);
  await fireEvent(scrollView, "layout", {
    nativeEvent: { layout: { height: 800 } },
  });
  await fireEvent(scrollView, "contentSizeChange", 1552, 800);

  expect(await screen.findByText("Movie 7")).toBeTruthy();
});

test("keeps the phone list and skips TV filters and modal hooks on a phone", async () => {
  mockWindowWidth = 430;
  stubReactNative({ OS: "ios", isTV: false });
  const api = await renderCollection(4);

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
  expect(
    api.mock.history.get.some(({ url }) => url?.includes("/Items/Filters")),
  ).toBe(false);
});
