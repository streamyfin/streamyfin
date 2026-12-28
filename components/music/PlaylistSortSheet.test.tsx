import { fireEvent, render, screen } from "@testing-library/react-native";
import type { PlaylistSort } from "@/utils/music/playlistSort";
import { PlaylistSortSheet } from "./PlaylistSortSheet";

jest.mock("@gorhom/bottom-sheet", () => ({
  BottomSheetModal: ({ children }: { children: React.ReactNode }) => children,
  BottomSheetScrollView: ({ children }: { children: React.ReactNode }) =>
    children,
  BottomSheetView: ({ children }: { children: React.ReactNode }) => children,
  BottomSheetBackdrop: () => null,
}));

const onSortChange = jest.fn<void, [PlaylistSort]>();

const show = (sort: PlaylistSort) =>
  render(
    <PlaylistSortSheet
      open
      setOpen={() => {}}
      sort={sort}
      onSortChange={onSortChange}
    />,
  );

beforeEach(() => onSortChange.mockClear());

test("says which sort is selected and in which direction", async () => {
  await show({ by: "DateCreated", order: "Descending" });

  const selected = screen.getByRole("button", { selected: true });
  expect(selected).toHaveTextContent("music.sort.date_created");
  expect(selected).toHaveAccessibilityValue({ text: "library.filters.desc" });
  expect(screen.getAllByRole("button", { selected: false })).toHaveLength(5);
});

test("a random order has no direction", async () => {
  await show({ by: "Random", order: "Ascending" });

  const selected = screen.getByRole("button", { selected: true });
  expect(selected).toHaveTextContent("music.sort.random");
  expect(selected).not.toHaveAccessibilityValue({
    text: "library.filters.asc",
  });
});

test("a sort starts in its own direction, and turns around when picked again", async () => {
  await show({ by: "SortName", order: "Ascending" });

  await fireEvent.press(screen.getByText("music.recently_played"));
  expect(onSortChange).toHaveBeenLastCalledWith({
    by: "DatePlayed",
    order: "Descending",
  });

  await fireEvent.press(screen.getByText("music.sort.alphabetical"));
  expect(onSortChange).toHaveBeenLastCalledWith({
    by: "SortName",
    order: "Descending",
  });
});
