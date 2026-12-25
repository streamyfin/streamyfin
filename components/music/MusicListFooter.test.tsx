import { fireEvent, render, screen } from "@testing-library/react-native";
import { MusicListFooter } from "./MusicListFooter";

const show = async (state: {
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
}) => {
  const fetchNextPage = jest.fn();
  await render(<MusicListFooter {...state} fetchNextPage={fetchNextPage} />);
  return fetchNextPage;
};

// A list cut short by a failed page used to look like the whole list.
test("says a later page failed and asks for it again", async () => {
  const fetchNextPage = await show({
    isFetchingNextPage: false,
    isFetchNextPageError: true,
  });

  expect(screen.getByText("common.something_went_wrong")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "home.retry" }));
  expect(fetchNextPage).toHaveBeenCalledTimes(1);
});

// React Query keeps the error until the new request succeeds.
test.each([
  ["the page is asked for again", true, true],
  ["nothing failed", false, false],
])("shows no error while %s", async (_label, fetching, failed) => {
  await show({ isFetchingNextPage: fetching, isFetchNextPageError: failed });

  expect(screen.queryByText("common.something_went_wrong")).toBeNull();
  expect(screen.queryByText("home.retry")).toBeNull();
});
