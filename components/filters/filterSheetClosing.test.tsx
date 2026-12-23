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

const mockSheet: { props?: BottomSheetModalProps } = {};
jest.mock("@gorhom/bottom-sheet", () => {
  const actual = jest.requireActual("@gorhom/bottom-sheet/mock");
  return {
    ...actual,
    BottomSheetModal: (props: BottomSheetModalProps) => {
      mockSheet.props = props;
      return props.children as ReactNode;
    },
  };
});

let leavePage: () => void;
const set = jest.fn();
const setSort = jest.fn();

const Page = () => {
  const [genres, setGenres] = useState(["Drama"]);
  return (
    <>
      <FilterButton
        id='movies'
        title='Genres'
        options={["Action", "Comedy", "Drama"]}
        values={genres}
        set={(values) => {
          set(values);
          setGenres(values);
        }}
        renderItemLabel={(item) => item}
        multiple
      />
      <FilterButton
        id='movies'
        title='Sort by'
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

const nextFrame = () =>
  new Promise((resolve) => requestAnimationFrame(resolve));

// What gorhom reports once a swipe down or a tap on the backdrop has closed it.
const sheetClosed = () =>
  act(async () => {
    mockSheet.props?.onChange?.(-1, 0, 0);
    await nextFrame();
  });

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
    () =>
      act(async () => {
        fireEvent.press(screen.getByText("custom_headers.done"));
        await nextFrame();
      }),
  ],
  ["a swipe down or a tap on the backdrop", sheetClosed],
  [
    "Android's back",
    () =>
      act(async () => {
        expect(pressBack()).toBe(true);
        await nextFrame();
      }),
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
  await waitFor(() => expect(screen.queryAllByRole("radio")).toEqual([]));
  expect(setSort.mock.calls).toEqual([[["Runtime"]]]);
});
