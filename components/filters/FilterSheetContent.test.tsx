import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import { type ComponentProps, StrictMode } from "react";
import { Dimensions, FlatList, StyleSheet } from "react-native";
import {
  FILTER_SINGLE_CHOICE_CLOSE_DELAY_MS,
  SHEET_HANDLE_HEIGHT,
  SHEET_MAX_HEIGHT_RATIO,
} from "@/constants/Values";
import { FilterSheetContent } from "./FilterSheetContent";

// The shared double drops the counts, which the header is about. One `t` for
// every render, as react-i18next keeps it.
jest.mock("react-i18next", () => {
  const t = (key: string, options?: { count: number }) =>
    options ? `${options.count} ${key}` : key;
  return { useTranslation: () => ({ t }) };
});

// Told apart from a plain field, which the sheet does not move for.
jest.mock("@gorhom/bottom-sheet", () => {
  const actual = jest.requireActual("@gorhom/bottom-sheet/mock");
  return {
    ...actual,
    BottomSheetTextInput: (props: object) => (
      <actual.BottomSheetTextInput testID='sheet-field' {...props} />
    ),
  };
});

const noop = () => {};

const entries = (count: number) =>
  Array.from({ length: count }, (_, index) => `Genre ${index}`);

const press = async (text: string) => {
  await act(async () => {
    fireEvent.press(screen.getByText(text));
  });
};

const renderList = (
  props: Partial<ComponentProps<typeof FilterSheetContent<string>>> = {},
) =>
  render(
    <FilterSheetContent
      title='Genres'
      data={["Action", "Comedy", "Drama"]}
      initialValues={[]}
      set={noop}
      renderItemLabel={(item) => item}
      onClose={noop}
      {...props}
    />,
  );

// The rows as listed, by the label each one shows.
const rows = (role: "checkbox" | "radio" = "checkbox") =>
  screen
    .getAllByRole(role)
    .map((row) => within(row).getByText(/./).props.children);

// The rows by group: a group starts and ends with rounded corners.
const groups = () => {
  const labels = rows();
  const corners = screen
    .getAllByRole("checkbox")
    .map((row) => StyleSheet.flatten(row.props.style));
  const found: string[][] = [];
  corners.forEach(({ borderTopLeftRadius, borderBottomLeftRadius }, index) => {
    if (borderTopLeftRadius) found.push([]);
    found[found.length - 1].push(labels[index]);
    const next = corners[index + 1];
    expect(Boolean(borderBottomLeftRadius)).toBe(
      !next || Boolean(next.borderTopLeftRadius),
    );
  });
  return found;
};

const searchFor = async (text: string) => {
  await act(async () => {
    fireEvent.changeText(screen.getByTestId("sheet-field"), text);
  });
};

// The scroll view the sheet measures to find its own height.
const scrollView = () => {
  const [found] = screen.container.queryAll(
    (node) => node.type === "RCTScrollView",
  );
  return found;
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

  test.each([
    ["checkbox", true],
    ["radio", false],
  ] as const)(
    "opens a %s list on its selected entries, however short",
    async (role, multiple) => {
      await renderList({ initialValues: ["Drama"], multiple });

      expect(rows(role)).toEqual(["Drama", "Action", "Comedy"]);
    },
  );

  test("keeps every row where it is while entries are picked", async () => {
    await renderList({ initialValues: ["Drama"], multiple: true });

    await press("Comedy");
    await press("Drama");

    expect(rows()).toEqual(["Drama", "Action", "Comedy"]);
  });

  test("keeps what was selected at opening in a group of its own", async () => {
    await renderList({ initialValues: ["Drama"], multiple: true });
    const opened = [["Drama"], ["Action", "Comedy"]];
    expect(groups()).toEqual(opened);

    await press("Comedy");
    await press("Drama");
    expect(groups()).toEqual(opened);
  });

  test.each<[string, string[]]>([
    ["nothing", []],
    ["everything", ["Action", "Comedy", "Drama"]],
    ["only what the list does not have", ["Western"]],
  ])("is one group when it opens with %s selected", async (_, selected) => {
    await renderList({ initialValues: selected, multiple: true });

    expect(groups()).toEqual([["Action", "Comedy", "Drama"]]);
  });

  test("shows what a search finds as one group", async () => {
    await renderList({
      data: entries(20),
      initialValues: ["Genre 12"],
      multiple: true,
    });
    const search = screen.getByPlaceholderText("search.search");

    await act(async () => {
      fireEvent.changeText(search, "genre 12");
    });
    expect(groups()).toEqual([["Genre 12"]]);
    await act(async () => {
      fireEvent.changeText(search, "genre 1");
    });
    expect(groups()).toHaveLength(1);

    await act(async () => {
      fireEvent.changeText(search, "");
    });
    expect(groups()[0]).toEqual(["Genre 12"]);
  });

  // Otherwise the sheet shrinks to the few rows a search leaves, and those are
  // behind the keyboard.
  test("keeps the height of the whole list while a search is on", async () => {
    const minHeight = () =>
      StyleSheet.flatten(scrollView().props.contentContainerStyle).minHeight;
    await renderList({ data: entries(20), multiple: true });
    await fireEvent(scrollView(), "contentSizeChange", 400, 500);
    expect(minHeight()).toBe(0);

    await searchFor("genre 12");
    expect(minHeight()).toBe(500);
    await fireEvent(scrollView(), "contentSizeChange", 400, 510);
    await searchFor("genre 1");
    expect(minHeight()).toBe(500);

    await searchFor("");
    expect(minHeight()).toBe(0);
  });

  // Any more is room to scroll the hits under the header, where they stay.
  test("holds no more than the sheet can show", async () => {
    await renderList({ data: entries(20), multiple: true });
    await fireEvent(scrollView(), "contentSizeChange", 400, 50_000);

    await searchFor("genre 12");

    expect(
      StyleSheet.flatten(scrollView().props.contentContainerStyle).minHeight,
    ).toBe(
      Dimensions.get("window").height * SHEET_MAX_HEIGHT_RATIO -
        SHEET_HANDLE_HEIGHT,
    );
  });

  test("shows what a search finds from the top", async () => {
    await renderList({ data: entries(20), multiple: true });
    // From here on: the list also goes to the top as it opens.
    const scrollToOffset = jest.spyOn(FlatList.prototype, "scrollToOffset");

    await searchFor("genre 1");

    expect(scrollToOffset).toHaveBeenLastCalledWith({
      offset: 0,
      animated: false,
    });
    scrollToOffset.mockRestore();
  });

  test("ends a search with the button in the field, not the selection", async () => {
    const clearSearch = () =>
      within(screen.getByTestId("sheet-field").parent!).queryByRole("button");
    await renderList({
      data: entries(20),
      initialValues: ["Genre 5"],
      multiple: true,
    });
    expect(clearSearch()).toBeNull();

    await searchFor("genre 12");
    expect(rows()).toEqual(["Genre 12"]);
    await fireEvent.press(clearSearch()!);

    expect(screen.getByTestId("sheet-field").props.value).toBe("");
    expect(clearSearch()).toBeNull();
    expect(rows()).toHaveLength(20);
    expect(
      screen.getByRole("checkbox", { name: "Genre 5", checked: true }),
    ).toBeTruthy();
  });

  // A screen reader has only the names: one clears the picks, one the search.
  test("names the button in the field apart from the one for the picks", async () => {
    await renderList({
      data: entries(20),
      initialValues: ["Genre 5"],
      multiple: true,
    });

    await searchFor("genre 12");

    expect(
      screen.getAllByRole("button", { name: "seerr.clear_selection" }),
    ).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: "home.settings.search.clear" }),
    ).toHaveLength(1);
  });

  test("says so when a search finds nothing", async () => {
    await renderList({ data: entries(20), multiple: true });
    expect(screen.queryByText("search.no_results")).toBeNull();

    await searchFor("western");

    expect(screen.getByText("search.no_results")).toBeTruthy();
    expect(screen.queryAllByRole("checkbox")).toEqual([]);
  });

  test("searches a list that has its selected entries first", async () => {
    await renderList({
      data: entries(20),
      initialValues: ["Genre 12", "Genre 5"],
      multiple: true,
    });
    const search = screen.getByPlaceholderText("search.search");

    await act(async () => {
      fireEvent.changeText(search, "genre 1");
    });
    expect(rows().slice(0, 3)).toEqual(["Genre 12", "Genre 1", "Genre 10"]);

    // Picked while searching: back in the whole list, it has not moved up.
    await press("Genre 10");
    await act(async () => {
      fireEvent.changeText(search, "");
    });
    expect(rows().slice(0, 4)).toEqual([
      "Genre 5",
      "Genre 12",
      "Genre 0",
      "Genre 1",
    ]);
    expect(
      screen.getByRole("checkbox", { name: "Genre 10", checked: true }),
    ).toBeTruthy();
  });

  test("applies a multiple choice once, as the list goes away", async () => {
    const set = jest.fn();
    const view = await renderList({
      initialValues: ["Action"],
      set,
      multiple: true,
    });

    await press("Comedy");
    await press("Action");
    await press("Drama");
    expect(set).not.toHaveBeenCalled();

    await view.unmount();
    expect(set.mock.calls).toEqual([[["Comedy", "Drama"]]]);
  });

  test("applies nothing when the list closes on the choice it opened with", async () => {
    const set = jest.fn();
    const view = await renderList({
      initialValues: ["Action", "Comedy"],
      set,
      multiple: true,
    });

    // Taken out and put back: the same choice, now held in another order.
    await press("Action");
    await press("Action");

    await view.unmount();
    expect(set).not.toHaveBeenCalled();
  });

  // Strict mode runs every effect, its cleanup and the effect again on mount.
  test("applies once under strict mode, and nothing on mount", async () => {
    const set = jest.fn();
    const view = await render(
      <StrictMode>
        <FilterSheetContent
          title='Genres'
          data={["Action", "Comedy"]}
          initialValues={["Action"]}
          set={set}
          renderItemLabel={(item) => item}
          multiple
          onClose={noop}
        />
      </StrictMode>,
    );
    expect(set).not.toHaveBeenCalled();

    await press("Comedy");
    await view.unmount();
    expect(set.mock.calls).toEqual([[["Action", "Comedy"]]]);
  });

  const matchMode = (name: "any" | "all") =>
    screen.getByRole("radio", { name: `library.filters.match_${name}` });

  test("offers to match any or all only where the list can", async () => {
    const view = await renderList({ multiple: true });
    expect(screen.queryByText("library.filters.match_all")).toBeNull();
    await view.unmount();

    await renderList({ multiple: true, matchAll: true });
    expect(matchMode("all")).toBeChecked();
    expect(matchMode("any")).not.toBeChecked();
  });

  type Shown = ReturnType<typeof screen.toJSON> | string;

  // Every text on the sheet from top to bottom, a field by its placeholder.
  const shownTexts = (node: Shown = screen.toJSON()): string[] => {
    if (!node) return [];
    if (typeof node === "string") return [node];
    const { placeholder } = node.props;
    return [
      ...(placeholder ? [placeholder] : []),
      ...(node.children ?? []).flatMap((child) => shownTexts(child as Shown)),
    ];
  };

  // The keyboard of a phone on its side leaves room for one row under the title.
  // With the switch there, the field being typed into was behind the keyboard.
  test("puts the search box right under the title, then the match switch", async () => {
    await renderList({ data: entries(20), multiple: true, matchAll: true });

    const order = [
      "20 search.x_items",
      "search.search",
      "library.filters.match_any",
      "library.filters.match_all",
      "Genre 0",
    ];
    expect(shownTexts().filter((text) => order.includes(text))).toEqual(order);
  });

  // The switch shares the room over the keyboard with the rows a search leaves,
  // and turning the phone changes how much of it there is.
  test("keeps the switch, its pick and the hits through a search and a rotation", async () => {
    const atStart = {
      window: Dimensions.get("window"),
      screen: Dimensions.get("screen"),
    };
    const turnTo = (width: number, height: number) =>
      act(async () => {
        const size = { width, height, scale: 2, fontScale: 1 };
        Dimensions.set({ window: size, screen: size });
      });
    const set = jest.fn();
    try {
      await turnTo(375, 667);
      const view = await renderList({
        data: entries(20),
        set,
        multiple: true,
        matchAll: false,
      });
      await fireEvent(scrollView(), "contentSizeChange", 375, 1200);
      await press("library.filters.match_all");
      await searchFor("genre 12");

      for (const [width, height] of [
        [375, 667],
        [667, 375],
        [375, 667],
      ]) {
        await turnTo(width, height);
        expect(shownTexts().slice(-4)).toEqual([
          "search.search",
          "library.filters.match_any",
          "library.filters.match_all",
          "Genre 12",
        ]);
        expect(matchMode("all")).toBeChecked();
        expect(
          StyleSheet.flatten(scrollView().props.contentContainerStyle)
            .minHeight,
        ).toBe(height * SHEET_MAX_HEIGHT_RATIO - SHEET_HANDLE_HEIGHT);
      }

      await press("Genre 12");
      await view.unmount();
      expect(set.mock.calls).toEqual([[["Genre 12"], true]]);
    } finally {
      await act(async () => Dimensions.set(atStart));
    }
  });

  test("keeps the match switch where a list is too short to search", async () => {
    await renderList({ data: entries(15), multiple: true, matchAll: true });

    expect(screen.queryByPlaceholderText("search.search")).toBeNull();
    expect(matchMode("all")).toBeChecked();
  });

  test("hands back the picks and how they combine at once", async () => {
    const set = jest.fn();
    const view = await renderList({
      initialValues: ["Action"],
      set,
      multiple: true,
      matchAll: false,
    });

    await press("library.filters.match_all");
    await press("Drama");
    expect(matchMode("all")).toBeChecked();
    expect(set).not.toHaveBeenCalled();

    await view.unmount();
    expect(set.mock.calls).toEqual([[["Action", "Drama"], true]]);
  });

  test("applies a change of how the picks combine on its own", async () => {
    const set = jest.fn();
    const view = await renderList({
      initialValues: ["Action", "Drama"],
      set,
      multiple: true,
      matchAll: true,
    });

    await press("library.filters.match_any");

    await view.unmount();
    expect(set.mock.calls).toEqual([[["Action", "Drama"], false]]);
  });

  test("applies nothing when match all is switched on and off again", async () => {
    const set = jest.fn();
    const view = await renderList({
      initialValues: ["Action"],
      set,
      multiple: true,
      matchAll: false,
    });

    await press("library.filters.match_all");
    await press("library.filters.match_any");

    await view.unmount();
    expect(set).not.toHaveBeenCalled();
  });

  test("counts the entries, or the selected ones once there are any", async () => {
    await renderList({ multiple: true });
    expect(screen.getByText("3 search.x_items")).toBeTruthy();
    expect(screen.queryByText(/selected_count/)).toBeNull();

    await press("Drama");
    expect(screen.getByText("1 library.filters.selected_count")).toBeTruthy();
    expect(screen.queryByText(/x_items/)).toBeNull();
  });

  test("counts the entries of a single choice, which always has one", async () => {
    await renderList({ initialValues: ["Action"] });

    expect(screen.getByText("3 search.x_items")).toBeTruthy();
    expect(screen.queryByText(/selected_count/)).toBeNull();
  });

  test("clears every entry and stays open", async () => {
    const set = jest.fn();
    const onClose = jest.fn();
    const view = await renderList({
      initialValues: ["Action", "Drama"],
      set,
      multiple: true,
      onClose,
    });
    const clear = () =>
      screen.getByRole("button", { name: "seerr.clear_selection" });
    expect(clear()).toBeEnabled();

    await press("seerr.clear_selection");

    expect(screen.queryAllByRole("checkbox", { checked: true })).toEqual([]);
    expect(clear()).toBeDisabled();
    expect(onClose).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();

    await view.unmount();
    expect(set.mock.calls).toEqual([[[]]]);
  });

  test("offers Done and Clear for a multiple choice only", async () => {
    const onClose = jest.fn();
    const view = await renderList({ multiple: true, onClose });
    await press("custom_headers.done");
    expect(onClose).toHaveBeenCalledTimes(1);
    await view.unmount();

    await renderList();
    expect(screen.queryByText("custom_headers.done")).toBeNull();
    expect(screen.queryByText("seerr.clear_selection")).toBeNull();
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
    const view = await render(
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
    expect(screen.queryAllByRole("checkbox", { checked: true })).toEqual([]);

    await press("Two");
    await view.unmount();
    expect(set.mock.calls).toEqual([[[data[1]]]]);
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
