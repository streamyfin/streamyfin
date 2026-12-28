import { render, screen } from "@testing-library/react-native";
import { FlatList, Text } from "react-native";
import { FilterBar } from "./FilterBar";

const bar = (...active: string[]) => (
  <FilterBar
    reset={<Text>Reset</Text>}
    sort={<Text>Name</Text>}
    chips={["Genres", "Years", "Tags"].map((name) => ({
      key: name,
      active: active.includes(name),
      component: <Text>{name}</Text>,
    }))}
  />
);

const shown = () =>
  screen.getAllByText(/./).map((chip) => chip.props.children as string);

test("keeps the filters in their order while none is in use", async () => {
  await render(bar());
  expect(shown()).toEqual(["Reset", "Name", "Genres", "Years", "Tags"]);
});

test("puts the filters in use first, after the reset button and the sort", async () => {
  await render(bar("Tags", "Years"));
  expect(shown()).toEqual(["Reset", "Name", "Years", "Tags", "Genres"]);
});

// The chip that was pressed leaves for the start of the row.
test("scrolls to the start when a filter comes into use, and only then", async () => {
  const scroll = jest
    .spyOn(FlatList.prototype, "scrollToOffset")
    .mockImplementation(() => {});
  await render(bar("Years"));
  await screen.rerender(bar("Years"));
  expect(scroll).not.toHaveBeenCalled();

  await screen.rerender(bar("Years", "Tags"));
  expect(scroll).toHaveBeenCalledWith({ offset: 0, animated: true });
  scroll.mockRestore();
});
