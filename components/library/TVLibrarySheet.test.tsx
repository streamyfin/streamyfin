import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { pressTVBack } from "@/test-utils/tvBackPress";
import type {
  TVLibrarySheetGroup,
  TVLibrarySheetState,
} from "@/utils/atoms/tvLibrarySheet";
import { TVLibrarySheet } from "./TVLibrarySheet";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);

let mockTextGrowth = 1;
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ callout: 18 }),
  useTVTextGrowth: () => mockTextGrowth,
}));

const group = (
  overrides: Partial<TVLibrarySheetGroup> & { key: string },
): TVLibrarySheetGroup => ({
  label: overrides.key,
  summary: "All",
  options: [
    // The first one is the pick: the list opens scrolled to the pick, and a
    // test renderer has no layout to draw what lies before it.
    { label: "One", value: "one", selected: true },
    { label: "Two", value: "two", selected: false },
  ],
  onSelect: jest.fn(),
  ...overrides,
});

const renderSheet = async (
  sheet: NonNullable<TVLibrarySheetState>,
  placement: "bottom" | "right" = "bottom",
) => {
  const onClose = jest.fn();
  await render(
    <TVLibrarySheet sheet={sheet} placement={placement} onClose={onClose} />,
  );
  return { onClose };
};

describe.each(["bottom", "right"] as const)(
  "TVLibrarySheet at the %s",
  (placement) => {
    test("lists its groups with what each is set to", async () => {
      await renderSheet(
        {
          title: "Filters",
          groups: [
            group({ key: "Genres", summary: "Drama" }),
            group({ key: "Years" }),
          ],
        },
        placement,
      );

      expect(screen.getByText("Genres")).toBeTruthy();
      expect(screen.getByText("Drama")).toBeTruthy();
      expect(screen.getByText("Years")).toBeTruthy();
      // The options stay out of sight until a group is opened.
      expect(screen.queryByText("One")).toBeNull();
    });

    // A filter is a set being built: the options stay up for the next pick.
    test("a pick in a multi group applies and stays", async () => {
      const genres = group({ key: "Genres", multi: true });
      const { onClose } = await renderSheet(
        { title: "Filters", groups: [genres, group({ key: "Years" })] },
        placement,
      );

      await fireEvent.press(screen.getByText("Genres"));
      await fireEvent.press(screen.getByText("One"));

      expect(genres.onSelect).toHaveBeenCalledWith("one");
      expect(screen.getByText("Two")).toBeTruthy();
      expect(onClose).not.toHaveBeenCalled();
    });

    test("a pick in a single group goes back to the groups", async () => {
      const order = group({ key: "Order" });
      const { onClose } = await renderSheet(
        { title: "Sort", groups: [order, group({ key: "Field" })] },
        placement,
      );

      await fireEvent.press(screen.getByText("Order"));
      await fireEvent.press(screen.getByText("One"));

      expect(order.onSelect).toHaveBeenCalledWith("one");
      expect(screen.getByText("Field")).toBeTruthy();
      expect(screen.queryByText("One")).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
    });

    // The letter jump: one group, so its options are the sheet.
    test("a sheet with one group opens on its options and closes on a pick", async () => {
      const letters = group({ key: "Letters", compact: true });
      const { onClose } = await renderSheet(
        { title: "Jump to letter", groups: [letters] },
        placement,
      );

      await fireEvent.press(screen.getByText("One"));

      expect(letters.onSelect).toHaveBeenCalledWith("one");
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    test("back leaves an open group first, then the sheet", async () => {
      const { onClose } = await renderSheet(
        {
          title: "Filters",
          groups: [group({ key: "Genres" }), group({ key: "Years" })],
        },
        placement,
      );
      await fireEvent.press(screen.getByText("Genres"));

      await act(async () => {
        expect(pressTVBack()).toBe(true);
      });
      expect(screen.getByText("Years")).toBeTruthy();
      expect(onClose).not.toHaveBeenCalled();

      await act(async () => {
        pressTVBack();
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    describe("the order of an open group", () => {
      const genres = (selected: string[]) =>
        group({
          key: "Genres",
          multi: true,
          settings: [
            {
              key: "all",
              label: "All",
              selected: selected.length === 0,
              onSelect: () => {},
            },
          ],
          options: ["Action", "Comedy", "Drama"].map((label) => ({
            label,
            value: label,
            selected: selected.includes(label),
          })),
        });
      const sheetWith = (groups: TVLibrarySheetGroup[]) => (
        <TVLibrarySheet
          sheet={{ title: "Filters", groups }}
          placement={placement}
          onClose={() => {}}
        />
      );
      const listed = (labels: string[]) =>
        screen
          .getAllByText(new RegExp(`^(${labels.join("|")})$`))
          .map((label) => label.props.children);
      const options = ["All", "Action", "Comedy", "Drama"];

      test("starts with all, then the picks", async () => {
        await render(sheetWith([genres(["Drama"]), group({ key: "Years" })]));

        await fireEvent.press(screen.getByText("Genres"));

        expect(listed(options)).toEqual(["All", "Drama", "Action", "Comedy"]);
      });

      // The page updates the sheet after each pick, while the group is open.
      test("holds still while picks are made, until it is opened again", async () => {
        const years = group({ key: "Years" });
        const view = await render(sheetWith([genres(["Drama"]), years]));
        await fireEvent.press(screen.getByText("Genres"));

        await view.rerender(sheetWith([genres(["Comedy"]), years]));
        expect(listed(options)).toEqual(["All", "Drama", "Action", "Comedy"]);

        await act(async () => {
          pressTVBack();
        });
        await fireEvent.press(screen.getByText("Genres"));
        expect(listed(options)).toEqual(["All", "Comedy", "Action", "Drama"]);
      });

      // The page lists a saved pick the server no longer has only while it is
      // picked. Taken out, its card would drop from under the focus.
      test("keeps the card of a pick that leaves the options, and adds late ones last", async () => {
        const ratings = (labels: string[], selected: string[]) =>
          group({
            key: "Ratings",
            multi: true,
            options: labels.map((label) => ({
              label,
              value: label,
              selected: selected.includes(label),
            })),
          });
        const years = group({ key: "Years" });
        const view = await render(
          sheetWith([ratings(["G", "PG", "OLD"], ["OLD"]), years]),
        );
        await fireEvent.press(screen.getByText("Ratings"));

        const unpicked = ratings(["PG", "G", "R"], []);
        await view.rerender(sheetWith([unpicked, years]));

        expect(listed(["G", "PG", "R", "OLD"])).toEqual([
          "OLD",
          "G",
          "PG",
          "R",
        ]);
        await fireEvent.press(screen.getByText("OLD"));
        expect(unpicked.onSelect).toHaveBeenCalledWith("OLD");
      });

      // The server names the values, and can use any text.
      test("keeps a setting apart from the values that have its name", async () => {
        const logged = jest.spyOn(console, "error").mockImplementation();
        const onAll = jest.fn();
        const values = ["all", "setting:all"];
        const named = group({
          key: "Genres",
          multi: true,
          settings: [
            { key: "all", label: "All", selected: true, onSelect: onAll },
          ],
          options: values.map((value) => ({
            label: value,
            value,
            selected: false,
          })),
        });
        await render(sheetWith([named]));

        for (const value of values)
          await fireEvent.press(screen.getByText(value));
        expect(named.onSelect).toHaveBeenCalledTimes(2);
        expect(named.onSelect).toHaveBeenNthCalledWith(1, "all");
        expect(named.onSelect).toHaveBeenNthCalledWith(2, "setting:all");
        expect(onAll).not.toHaveBeenCalled();

        await fireEvent.press(screen.getByText("All"));
        expect(onAll).toHaveBeenCalledTimes(1);
        expect(named.onSelect).toHaveBeenCalledTimes(2);
        // React says so when two cards have one key.
        expect(
          logged.mock.calls.filter(([message]) =>
            String(message).includes("same key"),
          ),
        ).toEqual([]);
        logged.mockRestore();
      });

      test("a sheet with one group starts with its pick", async () => {
        const order = group({
          key: "Order",
          options: [
            { label: "One", value: "one", selected: false },
            { label: "Two", value: "two", selected: true },
          ],
        });
        await render(sheetWith([order]));

        expect(listed(["One", "Two"])).toEqual(["Two", "One"]);
      });

      // The alphabet does not scroll, so grown cards would leave the panel.
      test("keeps the letters' cards the same size for larger text", async () => {
        const letters = group({ key: "Letters", compact: true });
        const sizesOf = async () => {
          const view = await render(sheetWith([letters]));
          const card = view.toJSON();
          await view.unmount();
          return JSON.stringify(card).match(/"(width|height)":\d+(\.\d+)?/g);
        };
        const before = await sizesOf();
        mockTextGrowth = 1.6;
        const after = await sizesOf();
        mockTextGrowth = 1;

        expect(before?.length).toBeGreaterThan(0);
        expect(after).toEqual(before);
      });

      test("leaves the letters in the alphabet's order", async () => {
        const letters = group({
          key: "Letters",
          compact: true,
          options: ["A", "B", "C"].map((label) => ({
            label,
            value: label,
            selected: label === "C",
          })),
        });
        await render(sheetWith([letters]));

        expect(listed(["A", "B", "C"])).toEqual(["A", "B", "C"]);
      });
    });

    test("offers a reset only when there is something to reset", async () => {
      const onReset = jest.fn();
      const groups = [group({ key: "Genres" }), group({ key: "Years" })];
      const view = await render(
        <TVLibrarySheet
          sheet={{ title: "Filters", groups }}
          placement={placement}
          onClose={() => {}}
        />,
      );
      expect(screen.queryByText("library.filters.reset")).toBeNull();

      await view.rerender(
        <TVLibrarySheet
          sheet={{ title: "Filters", groups, onReset }}
          placement={placement}
          onClose={() => {}}
        />,
      );
      await fireEvent.press(screen.getByText("library.filters.reset"));

      expect(onReset).toHaveBeenCalledTimes(1);
    });
  },
);

// On TV the list sits in a focus guide that takes no style, so what bounds it
// is the view around that guide. Jest has no layout: the scroll itself is
// checked with a remote.
describe("the list on TV", () => {
  beforeEach(() => stubReactNative({ OS: "android", isTV: true }));
  afterEach(() => jest.restoreAllMocks());

  const openSort = async (placement: "bottom" | "right") => {
    await renderSheet(
      { title: "Sort", groups: [group({ key: "Field" })] },
      placement,
    );
    const [list] = screen.container.queryAll(
      (node) => node.type === "RCTScrollView",
    );
    const guide = list.parent;
    // The list's own guide, not the sheet's: it only traps past what is drawn.
    expect(guide?.props).toMatchObject({ trapFocusUp: false });
    return { list, frame: guide?.parent };
  };

  // In a column the guide grew to its content, and the thirteenth sort could
  // not be reached. Stretched across a row, it takes the panel's height.
  test("stops at the height of the right panel", async () => {
    const { list, frame } = await openSort("right");

    expect(list.props.horizontal).toBeFalsy();
    expect(frame).toHaveStyle({ flex: 1, flexDirection: "row" });
  });

  // The bottom sheet is as tall as its cards: a frame that fills would not be,
  // and a list that clips would cut the focused card.
  test("keeps the bottom sheet at the height of its cards", async () => {
    const { list, frame } = await openSort("bottom");

    expect(list.props.horizontal).toBe(true);
    expect(list).toHaveStyle({ overflow: "visible" });
    expect(frame).not.toHaveStyle({ flex: 1 });
  });
});
