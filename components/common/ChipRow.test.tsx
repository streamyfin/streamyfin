import {
  fireEvent,
  render,
  screen,
  userEvent,
} from "@testing-library/react-native";
import type { Ref } from "react";
import { I18nManager, type ScrollViewProps } from "react-native";
import { ChipRow } from "./ChipRow";

// The row's own ScrollView, with where it is told to scroll readable.
const mockScrollTo = jest.fn();
jest.mock("react-native/Libraries/Components/ScrollView/ScrollView", () => {
  const { useImperativeHandle } = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    __esModule: true,
    default: ({ ref, ...props }: ScrollViewProps & { ref?: Ref<object> }) => {
      useImperativeHandle(ref, () => ({ scrollTo: mockScrollTo }));
      return <View {...props} />;
    },
  };
});

const CHIPS = ["One", "Two", "Three", "Four"].map((label) => ({
  key: label.toLowerCase(),
  label,
}));
const ROW_WIDTH = 200;
const CHIP_WIDTH = 100;

const row = (selectedKey: string) => (
  <ChipRow chips={CHIPS} selectedKey={selectedKey} onSelect={() => {}} />
);

/** Lays the row out as four chips of 100 in 200 points, so half of them show. */
const layOut = async () => {
  const row = screen.getAllByRole("tab")[0].parent;
  await fireEvent(row!, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: ROW_WIDTH, height: 50 } },
  });
  for (const [index, chip] of screen.getAllByRole("tab").entries()) {
    await fireEvent(chip, "layout", {
      nativeEvent: {
        layout: {
          x: index * CHIP_WIDTH,
          y: 0,
          width: CHIP_WIDTH,
          height: 34,
        },
      },
    });
  }
};

test("reports the chip that is pressed", async () => {
  const onSelect = jest.fn();
  const user = userEvent.setup();
  await render(<ChipRow chips={CHIPS} selectedKey='one' onSelect={onSelect} />);

  await user.press(screen.getByRole("tab", { name: "Three" }));
  expect(onSelect).toHaveBeenCalledWith("three");
});

test("tells a screen reader which chip is selected", async () => {
  await render(row("two"));

  expect(screen.getByRole("tab", { name: "Two" })).toBeSelected();
  expect(screen.getByRole("tab", { name: "One" })).not.toBeSelected();
});

// A swipe between the pages selects a chip that may be outside the row.
test("scrolls to a chip selected elsewhere", async () => {
  await render(row("one"));
  await layOut();
  mockScrollTo.mockClear();

  await screen.rerender(row("three"));
  expect(mockScrollTo).toHaveBeenLastCalledWith({ x: 150, animated: true });

  // The first chip cannot be centred: the row stops at its start.
  await screen.rerender(row("one"));
  expect(mockScrollTo).toHaveBeenLastCalledWith({ x: 0, animated: true });
});

test("opens at the selected chip, without sliding there", async () => {
  await render(row("four"));
  await layOut();

  expect(mockScrollTo).toHaveBeenLastCalledWith({ x: 250, animated: false });
});

// Both listening, neither the row nor the list would scroll.
test("leaves a tap on the status bar to the page's list", async () => {
  await render(row("one"));

  expect(screen.getAllByRole("tab")[0].parent!.props.scrollsToTop).toBe(false);
});

// The insets are physical, and React Native swaps left and right styles in a
// right-to-left layout: the camera's side has to get the camera's room.
test.each([
  [false, { paddingLeft: 60, paddingRight: 16 }],
  [true, { paddingLeft: 16, paddingRight: 60 }],
])("keeps clear of the safe area, right to left %s", async (isRTL, padding) => {
  const before = I18nManager.isRTL;
  I18nManager.isRTL = isRTL;
  try {
    await render(
      <ChipRow
        chips={CHIPS}
        selectedKey='one'
        onSelect={() => {}}
        insets={{ left: 44, right: 0 }}
      />,
    );
    const { contentContainerStyle } =
      screen.getAllByRole("tab")[0].parent!.props;
    expect(contentContainerStyle).toMatchObject(padding);
  } finally {
    I18nManager.isRTL = before;
  }
});
