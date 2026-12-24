// How a filter list leaves the screen: the chip, the modal and the list
// together, with only gorhom's sheet stood in for.
import type { BottomSheetModalProps } from "@gorhom/bottom-sheet";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { type ReactNode, StrictMode, useState } from "react";
import { BackHandler, Text } from "react-native";
import { GlobalModal } from "@/components/GlobalModal";
import { GlobalModalProvider } from "@/providers/GlobalModalProvider";
import { stubReactNative } from "@/test-utils/reactNative";
import { FilterButton } from "./FilterButton";

const mockSheet: { props?: BottomSheetModalProps; closing?: boolean } = {};
jest.mock("@gorhom/bottom-sheet", () => {
  const actual = jest.requireActual("@gorhom/bottom-sheet/mock");
  const { forwardRef, useImperativeHandle, useState } =
    jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    // Mounts its content once presented, and keeps it until it is gone.
    BottomSheetModal: forwardRef<unknown, BottomSheetModalProps>(
      (props, ref) => {
        const [presented, setPresented] = useState(false);
        mockSheet.props = props;
        useImperativeHandle(ref, () => ({
          present: () => {
            mockSheet.closing = false;
            setPresented(true);
            props.onAnimate?.(-1, 0, 0, 0);
          },
          dismiss: () => {
            mockSheet.closing = true;
            props.onAnimate?.(0, -1, 0, 0);
          },
        }));
        return presented ? (props.children as ReactNode) : null;
      },
    ),
  };
});

let leavePage: () => void;
let offerMatchAll: () => void;
let nameSortLikeGenres: () => void;
const set = jest.fn();
const setSort = jest.fn();

const Page = () => {
  const [genres, setGenres] = useState(["Drama"]);
  const [matchAll, setMatchAll] = useState<boolean>();
  offerMatchAll = () => setMatchAll(false);
  const [sortTitle, setSortTitle] = useState("Sort by");
  nameSortLikeGenres = () => setSortTitle("Genres");
  return (
    <>
      <FilterButton
        // The library page builds its chips again when a choice is applied.
        key={`${genres} ${matchAll}`}
        id='movies'
        title='Genres'
        options={["Action", "Comedy", "Drama"]}
        values={genres}
        set={(...choice) => {
          set(...choice);
          setGenres(choice[0]);
          setMatchAll(choice[1]);
        }}
        matchAll={matchAll}
        renderItemLabel={(item) => item}
        multiple
      />
      <FilterButton
        id='movies'
        title={sortTitle}
        options={["Name", "Runtime"]}
        values={["Name"]}
        set={setSort}
        renderItemLabel={(item) => item}
      />
    </>
  );
};

const App = () => {
  const [onPage, setOnPage] = useState(true);
  leavePage = () => setOnPage(false);
  return (
    <GlobalModalProvider>
      {onPage ? <Page /> : <Text>Elsewhere</Text>}
      <GlobalModal />
    </GlobalModalProvider>
  );
};

// What gorhom reports once the sheet has left the screen.
const sheetGone = async () => {
  expect(mockSheet.closing).toBe(true);
  await act(async () => mockSheet.props?.onDismiss?.());
};

// A swipe down or a tap on the backdrop, which the app only hears about.
const sheetClosed = async () => {
  mockSheet.closing = true;
  await act(async () => mockSheet.props?.onAnimate?.(0, -1, 0, 0));
  await sheetGone();
};

const pressDone = () =>
  fireEvent.press(screen.getByText("custom_headers.done"));

const openGenres = async () => {
  await fireEvent.press(screen.getByText("Genres"));
  expect(screen.getAllByRole("checkbox")).toHaveLength(3);
};

const pick = (name: string) =>
  fireEvent.press(screen.getByRole("checkbox", { name }));

let pressBack: () => unknown;

beforeEach(async () => {
  stubReactNative({ OS: "android", isTV: false });
  jest
    .spyOn(BackHandler, "addEventListener")
    .mockImplementation((_event, handler) => {
      pressBack = () => handler({} as never);
      return { remove: () => {} };
    });
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } },
  });
  await render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  );
});

afterEach(() => jest.restoreAllMocks());

const waysOut: [string, () => Promise<unknown>][] = [
  [
    "Done",
    async () => {
      await pressDone();
      await sheetGone();
    },
  ],
  ["a swipe down or a tap on the backdrop", sheetClosed],
  [
    "Android's back",
    async () => {
      await act(async () => {
        expect(pressBack()).toBe(true);
      });
      await sheetGone();
    },
  ],
  [
    "the app going away",
    async () => {
      await screen.unmount();
    },
  ],
];

test.each(waysOut)(
  "closing by %s applies the choice once",
  async (_, close) => {
    await openGenres();
    await pick("Action");
    await pick("Drama");
    await pick("Comedy");
    expect(set).not.toHaveBeenCalled();

    await close();

    expect(set.mock.calls).toEqual([[["Action", "Comedy"]]]);
    expect(screen.queryAllByRole("checkbox")).toEqual([]);
  },
);

test.each(waysOut)(
  "closing by %s with nothing changed applies nothing",
  async (_, close) => {
    await openGenres();

    await close();

    expect(set).not.toHaveBeenCalled();
  },
);

// The list lives in the app's one modal, not in the page that opened it.
test("applies once when the page left before the list closed", async () => {
  await openGenres();
  await pick("Action");

  await act(async () => leavePage());
  expect(screen.getByText("Elsewhere")).toBeTruthy();
  await sheetClosed();

  expect(set.mock.calls).toEqual([[["Drama", "Action"]]]);
});

test("opens again on what was applied, with that first", async () => {
  await openGenres();
  await pick("Drama");
  await pick("Comedy");
  await sheetClosed();

  await openGenres();
  expect(
    screen.getAllByRole("checkbox").map((row) => row.props.accessibilityState),
  ).toEqual([{ checked: true }, { checked: false }, { checked: false }]);
  await sheetClosed();

  expect(set.mock.calls).toEqual([[["Comedy"]]]);
});

// The first list applies its choice as it goes, after the tap that asks for the
// second one.
test("opened again while it closes, it starts from what was just applied", async () => {
  await openGenres();
  await pick("Action");
  await pressDone();
  const [chip] = screen.getAllByText("Genres");
  await fireEvent.press(chip);
  await sheetGone();

  expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(2);
  await pick("Comedy");
  await pressDone();
  await sheetGone();

  expect(set.mock.calls).toEqual([
    [["Drama", "Action"]],
    [["Drama", "Action", "Comedy"]],
  ]);
});

test("opened again while it closes, it keeps how the choices combine", async () => {
  await act(async () => offerMatchAll());
  await openGenres();
  await fireEvent.press(screen.getByText("library.filters.match_all"));
  await pressDone();
  const [chip] = screen.getAllByText("Genres");
  await fireEvent.press(chip);
  await sheetGone();

  await pick("Action");
  await pressDone();
  await sheetGone();

  expect(set.mock.calls).toEqual([
    [["Drama"], true],
    [["Drama", "Action"], true],
  ]);
});

// Two quick taps: the second chip is reached before the first one's sheet
// covers it, and the one modal swaps its content in place.
test("a second chip tapped before the sheet is up opens its own list", async () => {
  await openGenres();
  await pick("Action");
  await fireEvent.press(screen.getByText("Sort by"));

  expect(screen.queryAllByRole("checkbox")).toEqual([]);
  expect(
    screen.getAllByRole("radio").map((row) => row.props.accessibilityState),
  ).toEqual([{ checked: true }, { checked: false }]);
  expect(set.mock.calls).toEqual([[["Drama", "Action"]]]);

  await fireEvent.press(screen.getByRole("radio", { name: "Runtime" }));
  // A single choice closes its list by itself, a moment later.
  await waitFor(() => expect(mockSheet.closing).toBe(true));
  await sheetGone();
  expect(screen.queryAllByRole("radio")).toEqual([]);
  expect(setSort.mock.calls).toEqual([[["Runtime"]]]);
});

// Norwegian has one text for "Sort by" and "Sort order".
test("a second chip with the same title opens its own list too", async () => {
  await act(async () => nameSortLikeGenres());
  const [genres, sort] = screen.getAllByText("Genres");
  await fireEvent.press(genres);
  await fireEvent.press(sort);

  expect(screen.queryAllByRole("checkbox")).toEqual([]);
  expect(screen.getAllByRole("radio")).toHaveLength(2);
  expect(screen.getByText("Runtime")).toBeTruthy();
});
