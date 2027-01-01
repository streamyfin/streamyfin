// Expo Router treats files under app/ as routes, so the item page spec lives here.
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react-native";
import { StyleSheet, Text } from "react-native";
import ItemPage from "@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/items/page";
import { useItemQuery } from "@/hooks/useItemQuery";

jest.mock("@/hooks/useItemQuery", () => ({ useItemQuery: jest.fn() }));
const mockItemContent = jest.fn();
jest.mock("@/components/ItemContent", () => ({
  ItemContent: (props: object) => mockItemContent(props),
}));
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);

// A width or a height among the classes.
const SIZED = /(?:^| )[wh]-/;
const mockUseItemQuery = jest.mocked(useItemQuery);
beforeEach(() => {
  mockItemContent.mockReturnValue(null);
});

const renderItemPage = async (isError: boolean, data?: null) => {
  mockUseItemQuery.mockReturnValue({
    data,
    isError,
    isLoading: !isError,
  } as ReturnType<typeof useItemQuery>);
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <ItemPage />
    </QueryClientProvider>,
  );
  const root = screen.toJSON();
  if (!root || Array.isArray(root))
    throw new Error("Expected one item page root");
  return root;
};

test("anchors the item loading overlay to all four sides of the page", async () => {
  const root = await renderItemPage(false);
  const overlay = root.children?.[0];
  if (!overlay || typeof overlay === "string")
    throw new Error("Expected the item loading overlay");

  const style = StyleSheet.flatten(overlay.props.style);
  expect(style).toMatchObject(StyleSheet.absoluteFill);
  expect(style.width).toBeUndefined();
  expect(style.height).toBeUndefined();
  expect(overlay.props.className ?? "").not.toMatch(SIZED);
});

// null is the server's answer for a title it no longer has.
test.each([undefined, null])(
  "fills the item page when the request fails with %s to show",
  async (data) => {
    const root = await renderItemPage(true, data);
    expect(screen.getByText("item_card.could_not_load_item")).toBeOnTheScreen();

    // It grows into the page, with no size of its own.
    const classes = root.props.className.split(" ");
    expect(classes).toContain("flex-1");
    expect(classes.join(" ")).not.toMatch(SIZED);
  },
);

test("keeps the loaded item on screen when its refresh fails", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });
  const queryKey = ["item", "item-1"];
  client.setQueryData(queryKey, { Id: "item-1", Name: "Loaded movie" });
  mockUseItemQuery.mockImplementation(
    () =>
      useQuery({
        queryKey,
        queryFn: () => Promise.reject(new Error("Network Error")),
        networkMode: "always",
        staleTime: Infinity,
      }) as ReturnType<typeof useItemQuery>,
  );
  mockItemContent.mockImplementation(({ item }) => <Text>{item?.Name}</Text>);
  await render(
    <QueryClientProvider client={client}>
      <ItemPage />
    </QueryClientProvider>,
  );

  await act(() => client.refetchQueries({ queryKey }));

  // The page hears of the failure a tick after the refetch settles.
  await waitFor(() =>
    expect(mockUseItemQuery.mock.results.at(-1)?.value.isError).toBe(true),
  );
  expect(screen.getByText("Loaded movie")).toBeOnTheScreen();
  expect(screen.queryByText("item_card.could_not_load_item")).toBeNull();
});

test.each([
  ["nothing to show for it", undefined, true],
  ["the one it had", { Id: "item-1" }, false],
])(
  "tells the page's content the full item failed only with %s",
  async (_, full, failed) => {
    mockUseItemQuery.mockImplementation((...args) => {
      const isFullItem = args[3]?.length === 0;
      return {
        data: isFullItem ? full : { Id: "item-1" },
        isError: isFullItem,
        isLoading: false,
      } as ReturnType<typeof useItemQuery>;
    });
    await render(
      <QueryClientProvider client={new QueryClient()}>
        <ItemPage />
      </QueryClientProvider>,
    );

    expect(mockItemContent).toHaveBeenLastCalledWith(
      expect.objectContaining({ itemWithSourcesFailed: failed }),
    );
  },
);
