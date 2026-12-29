import { render, screen } from "@testing-library/react-native";
import { LibraryOptionsSheet } from "./LibraryOptionsSheet";

jest.mock("@gorhom/bottom-sheet", () => ({
  BottomSheetModal: ({ children }: { children: React.ReactNode }) => children,
  BottomSheetView: ({ children }: { children: React.ReactNode }) => children,
  BottomSheetBackdrop: () => null,
}));

beforeEach(async () => {
  await render(
    <LibraryOptionsSheet
      open
      setOpen={() => {}}
      settings={{
        display: "list",
        imageStyle: "cover",
        showTitles: true,
        showStats: false,
      }}
      updateSettings={() => {}}
    />,
  );
});

test("says which option of a group is selected", () => {
  const button = (name: string) => screen.getByRole("button", { name });

  expect(button("library.options.list")).toBeSelected();
  expect(button("library.options.row")).not.toBeSelected();
});

test("says whether a toggle is on", () => {
  const toggle = (name: string) => screen.getByRole("switch", { name });

  expect(toggle("library.options.show_titles")).toBeChecked();
  expect(toggle("library.options.show_stats")).not.toBeChecked();
});
