import { render, screen } from "@testing-library/react-native";
import { PlaylistSortSheet } from "./PlaylistSortSheet";

jest.mock("@gorhom/bottom-sheet", () => ({
  BottomSheetModal: ({ children }: { children: React.ReactNode }) => children,
  BottomSheetView: ({ children }: { children: React.ReactNode }) => children,
  BottomSheetBackdrop: () => null,
}));

test("says which sort is selected and in which direction", async () => {
  await render(
    <PlaylistSortSheet
      open
      setOpen={() => {}}
      sortBy='DateCreated'
      sortOrder='Descending'
      onSortChange={() => {}}
    />,
  );

  const selected = screen.getByRole("button", { selected: true });
  expect(selected).toHaveTextContent("music.sort.date_created");
  expect(selected).toHaveAccessibilityValue({ text: "library.filters.desc" });
  expect(screen.getByRole("button", { selected: false })).toHaveTextContent(
    "music.sort.alphabetical",
  );
});
