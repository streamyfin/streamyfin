// Expo Router treats files under app/ as routes, so the item page spec lives here.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import ItemPage from "@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/items/page";
import { useItemQuery } from "@/hooks/useItemQuery";

jest.mock("@/hooks/useItemQuery", () => ({ useItemQuery: jest.fn() }));
jest.mock("@/components/ItemContent", () => ({ ItemContent: () => null }));
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);

// A width or a height among the classes.
const SIZED = /(?:^| )[wh]-/;
const mockUseItemQuery = jest.mocked(useItemQuery);
const renderItemPage = async (isError: boolean) => {
  mockUseItemQuery.mockReturnValue({
    data: undefined,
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

test("fills the item page when the request fails", async () => {
  const root = await renderItemPage(true);
  expect(screen.getByText("item_card.could_not_load_item")).toBeOnTheScreen();

  // It grows into the page, with no size of its own.
  const classes = root.props.className.split(" ");
  expect(classes).toContain("flex-1");
  expect(classes.join(" ")).not.toMatch(SIZED);
});
