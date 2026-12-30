import { useQueryClient } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import Page from "@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/items/page";
import { QueryWrapper } from "@/test-utils/queryWrapper";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
const mockGetItem = jest.fn();
jest.mock("@/hooks/useItemQuery", () => ({
  useItemQuery: () =>
    jest.requireActual("@tanstack/react-query").useQuery({
      queryKey: ["item"],
      queryFn: mockGetItem,
    }),
}));
jest.mock("@/components/ItemContent", () => ({
  ItemContent: ({ item }: { item?: { Name: string } }) => (
    <MockItem name={item?.Name} />
  ),
}));
const MockItem = ({ name }: { name?: string }) => <Text>{name}</Text>;

let refetch: () => Promise<unknown>;
const Refetch = () => {
  const queryClient = useQueryClient();
  refetch = () => queryClient.refetchQueries();
  return null;
};

const renderPage = () =>
  render(
    <>
      <Page />
      <Refetch />
    </>,
    { wrapper: QueryWrapper },
  );

test("says so when its item could not be loaded", async () => {
  mockGetItem.mockRejectedValue(new Error("timeout"));
  await renderPage();

  expect(await screen.findByText("item_card.could_not_load_item")).toBeTruthy();
});

// The page is loaded again on its own, on TV every minute. One failure took the
// item off the screen, and with it the play it was starting.
test("keeps the item it shows when loading it again fails", async () => {
  mockGetItem.mockResolvedValueOnce({ Id: "movie-1", Name: "The Movie" });
  await renderPage();
  await screen.findByText("The Movie");

  mockGetItem.mockRejectedValue(new Error("timeout"));
  await act(async () => {
    await refetch();
    // React Query tells the page on the next tick.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(mockGetItem.mock.calls.length).toBeGreaterThan(1);
  expect(screen.getByText("The Movie")).toBeTruthy();
});
