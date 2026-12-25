import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { FILTER_SINGLE_CHOICE_CLOSE_DELAY_MS } from "@/constants/Values";
import { FilterSheetContent } from "./FilterSheetContent";

const noop = () => {};

const entries = (count: number) =>
  Array.from({ length: count }, (_, index) => `Genre ${index}`);

const press = async (text: string) => {
  await act(async () => {
    fireEvent.press(screen.getByText(text));
  });
};

describe("FilterSheetContent", () => {
  test("offers the search box only past the threshold", async () => {
    await render(
      <FilterSheetContent
        title='Genres'
        data={entries(15)}
        initialValues={[]}
        set={noop}
        renderItemLabel={(item) => item}
        onClose={noop}
      />,
    );

    expect(screen.queryByPlaceholderText("search.search")).toBeNull();
  });

  test("filters the rows as the search box is typed into", async () => {
    await render(
      <FilterSheetContent
        title='Genres'
        data={entries(20)}
        initialValues={[]}
        set={noop}
        renderItemLabel={(item) => item}
        onClose={noop}
      />,
    );

    await act(async () => {
      fireEvent.changeText(
        screen.getByPlaceholderText("search.search"),
        "Genre 1",
      );
    });

    expect(screen.getByText("Genre 1")).toBeTruthy();
    expect(screen.getByText("Genre 10")).toBeTruthy();
    expect(screen.queryByText("Genre 5")).toBeNull();
  });

  test("toggles multi-select entries and reports each change", async () => {
    const set = jest.fn();
    await render(
      <FilterSheetContent
        title='Genres'
        data={["Action", "Comedy", "Drama"]}
        initialValues={["Action"]}
        set={set}
        renderItemLabel={(item) => item}
        multiple
        onClose={noop}
      />,
    );

    await press("Comedy");
    expect(set).toHaveBeenLastCalledWith(["Action", "Comedy"]);

    await press("Action");
    expect(set).toHaveBeenLastCalledWith(["Comedy"]);
  });

  test("says which entries are selected", async () => {
    await render(
      <FilterSheetContent
        title='Genres'
        data={["Action", "Comedy"]}
        initialValues={["Action"]}
        set={noop}
        renderItemLabel={(item) => item}
        multiple
        onClose={noop}
      />,
    );
    const row = (name: string) => screen.getByRole("button", { name });

    expect(row("Action")).toBeSelected();
    expect(row("Comedy")).not.toBeSelected();
  });

  // The sheet compares entries structurally, not by identity: an initial
  // value the caller built as a copy still counts as selected, and a press on
  // it deselects rather than adding a second copy.
  test("matches object entries structurally", async () => {
    const set = jest.fn();
    const data = [
      { id: "1", name: "One" },
      { id: "2", name: "Two" },
    ];
    await render(
      <FilterSheetContent
        title='Studios'
        data={data}
        initialValues={[{ id: "1", name: "One" }]}
        set={set}
        renderItemLabel={(item) => item.name}
        multiple
        onClose={noop}
      />,
    );

    await press("One");
    expect(set).toHaveBeenLastCalledWith([]);

    await press("Two");
    expect(set).toHaveBeenLastCalledWith([data[1]]);
  });

  test("reports a single pick and closes after the delay", async () => {
    jest.useFakeTimers();
    try {
      const set = jest.fn();
      const onClose = jest.fn();
      await render(
        <FilterSheetContent
          title='Genres'
          data={["Action", "Comedy"]}
          initialValues={[]}
          set={set}
          renderItemLabel={(item) => item}
          onClose={onClose}
        />,
      );

      await press("Comedy");

      expect(set).toHaveBeenLastCalledWith(["Comedy"]);
      expect(onClose).not.toHaveBeenCalled();

      await act(async () => {
        jest.advanceTimersByTime(FILTER_SINGLE_CHOICE_CLOSE_DELAY_MS);
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
