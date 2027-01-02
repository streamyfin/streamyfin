// How usePlacedCards gets on with the real FlashList, whose layout is worked
// out in JS. Only what it measures natively is made up here.
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { createRef, useEffect } from "react";
import { Text } from "react-native";
import type { CardData } from "./CardData";
import { usePlacedCards } from "./usePlacedCards";

let mockRowHeight = 0;
jest.mock("@shopify/flash-list/dist/recyclerview/utils/measureLayout", () => {
  const box = (width: number, height: number) => ({
    x: 0,
    y: 0,
    width,
    height,
  });
  return {
    ...jest.requireActual(
      "@shopify/flash-list/dist/recyclerview/utils/measureLayout",
    ),
    measureParentSize: () => box(400, 900),
    measureFirstChildLayout: () => box(400, 900),
    measureItemLayout: () => box(200, mockRowHeight),
  };
});

const LENGTH = 6000;
const LAST_ROWS = LENGTH / 2 - 100;
const listRef = createRef<FlashListRef<CardData | number>>();

/** How high the list was, with the room left below it, render by render. */
const heights: number[] = [];

const List = ({ results, length }: { results: string; length: number }) => {
  const {
    listKey,
    isMeasured: _isMeasured,
    roomBelow,
    ...placed
  } = usePlacedCards(
    {
      data: [],
      renderItem: () => <Text>card</Text>,
      renderEmpty: () => <Text>nothing</Text>,
      rowGap: 0,
      cardWidth: 200,
      // A phone rounds the height of a row up to whole pixels.
      tallestRatio: 200 / (mockRowHeight - 0.7),
    },
    2,
    { places: Array.from({ length }, () => undefined), openAt: 0 },
    results,
  );
  useEffect(() => {
    const rows = listRef.current?.getChildContainerDimensions().height ?? 0;
    heights.push(rows + roomBelow);
  });
  return (
    <FlashList
      key={listKey}
      ref={listRef}
      numColumns={2}
      maintainVisibleContentPosition={{ disabled: true }}
      {...placed}
    />
  );
};

/** As long as the list takes to draw, and to tell that it has. */
const settle = () =>
  act(() => new Promise((resolve) => setTimeout(resolve, 50)));
const scrollTo = async (y: number) => {
  const [list] = screen.container.queryAll(
    (node) => node.type === "RCTScrollView",
  );
  await fireEvent.scroll(list, {
    nativeEvent: {
      contentOffset: { x: 0, y },
      contentSize: { width: 400, height: (LENGTH / 2) * mockRowHeight },
      layoutMeasurement: { width: 400, height: 900 },
    },
  });
  await settle();
};
const rowTop = (row: number) => listRef.current?.getLayout(row * 2)?.y;

test.each([
  ["in the same shape", 184],
  ["in another shape", 122],
])(
  "knows where a row far down stands in other results %s",
  async (_, height) => {
    mockRowHeight = 184;
    const view = await render(<List results='movies' length={LENGTH} />);
    await settle();
    expect(rowTop(LAST_ROWS)).toBe(LAST_ROWS * 184);
    await scrollTo(1000 * 184);

    // Read before, they come without a list that is empty in between.
    mockRowHeight = height;
    await view.rerender(<List results='others' length={LENGTH} />);
    await scrollTo(0);
    expect(rowTop(LAST_ROWS)).toBe(LAST_ROWS * height);
  },
);

// A scroll that comes with the other rows is held to what was there before.
test("is as high before it has all its rows as with them", async () => {
  mockRowHeight = 189;
  heights.length = 0;
  await render(<List results='movies' length={LENGTH} />);
  await settle();

  const whole = (LENGTH / 2) * mockRowHeight;
  expect(heights.length).toBeGreaterThan(1);
  expect(heights.at(-1)).toBe(whole);
  expect(heights.at(-2)).toBeGreaterThanOrEqual(whole);
});
