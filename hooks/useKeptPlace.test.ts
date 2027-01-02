import type { FlashListRef } from "@shopify/flash-list";
import { renderHook } from "@testing-library/react-native";
import { useKeptPlace } from "./useKeptPlace";

const HEADER_HEIGHT = 62;
const GAP = 10;

interface Screen {
  /** Another one when the list is started over. */
  listKey: string;
  isMeasured: boolean;
  columns: number;
  rowHeight: number;
  width: number;
  coveredTop: number;
  serial?: number;
  place?: number;
  list?: string;
}

// What a phone goes through as it is turned, taken from a log of one. The
// window comes first, and the insets and the header with the final row height
// some 200 ms later.
const PORTRAIT: Screen = {
  listKey: "1",
  isMeasured: true,
  columns: 3,
  rowHeight: 184,
  width: 402,
  coveredTop: 116,
};
const LANDSCAPE: Screen = {
  listKey: "3",
  isMeasured: true,
  columns: 6,
  rowHeight: 176.5,
  width: 874,
  coveredTop: 78,
};
const turningTo = (from: Screen, to: Screen, rowHeight: number): Screen[] => [
  {
    ...to,
    listKey: "between",
    rowHeight,
    coveredTop: from.coveredTop,
  },
  to,
];

const renderList = async (initial: Screen) => {
  let screen = initial;
  let offset = -initial.coveredTop;
  const list = {
    getLayout: () => ({ height: screen.rowHeight }),
    getFirstItemOffset: () => HEADER_HEIGHT,
    recomputeViewableItems: () => {},
    scrollToOffset: (to: { offset: number }) => {
      offset = to.offset;
    },
    scrollToIndex: (to: { index: number; viewOffset: number }) => {
      const row = Math.floor(to.index / screen.columns);
      offset = HEADER_HEIGHT + row * screen.rowHeight + to.viewOffset;
    },
  };
  const listRef = { current: list as unknown as FlashListRef<number> };
  const hook = await renderHook(
    ({ serial = 0, place = 0, list: name = "movies", ...props }: Screen) =>
      useKeptPlace({
        isMeasured: props.isMeasured,
        columns: props.columns,
        coveredTop: props.coveredTop,
        listRef,
        rowGap: GAP,
        destination: { list: name, serial, place },
      }),
    { initialProps: initial },
  );
  const event = () =>
    ({
      nativeEvent: {
        contentOffset: { x: 0, y: offset },
        layoutMeasurement: { width: screen.width, height: 0 },
      },
    }) as Parameters<typeof hook.result.current.onScroll>[0];

  return {
    ...hook,
    /** What the page renders next. Another list starts at its top. */
    show: async (next: Partial<Screen>) => {
      const started = { ...screen, ...next };
      if (started.listKey !== screen.listKey) {
        offset = -started.coveredTop;
        screen = { ...started, isMeasured: false };
        await hook.rerender(screen);
      }
      screen = started;
      await hook.rerender(screen);
    },
    /** The user drags the list until this row is the first one. */
    dragTo: (row: number, hidden = 0) => {
      hook.result.current.onScrollBeginDrag(event());
      offset =
        HEADER_HEIGHT +
        row * screen.rowHeight -
        GAP -
        screen.coveredTop +
        hidden;
      hook.result.current.onScroll(event());
      hook.result.current.onScrollEndDrag(event());
    },
    /** Let go of, the list runs on to this row, where it stops if it `isThere`. */
    runOnTo: (row: number, isThere = true) => {
      hook.result.current.onMomentumScrollBegin(event());
      offset = HEADER_HEIGHT + row * screen.rowHeight - GAP - screen.coveredTop;
      hook.result.current.onScroll(event());
      if (isThere) hook.result.current.onMomentumScrollEnd(event());
    },
    offset: () => offset,
    /** The list reports an offset that no one scrolled to. */
    report: (y: number, width: number) =>
      hook.result.current.onScroll({
        nativeEvent: {
          contentOffset: { x: 0, y },
          layoutMeasurement: { width, height: 0 },
        },
      } as Parameters<typeof hook.result.current.onScroll>[0]),
    /** The places of the first row that the header leaves free. */
    firstRow: () => {
      const top = offset + screen.coveredTop - HEADER_HEIGHT;
      const row = Math.max(0, Math.ceil((top - GAP) / screen.rowHeight));
      return Array.from(
        { length: screen.columns },
        (_, column) => row * screen.columns + column,
      );
    },
  };
};

type List = Awaited<ReturnType<typeof renderList>>;

const turn = async (list: List, from: Screen, to: Screen, between: number) => {
  for (const screen of turningTo(from, to, between)) await list.show(screen);
};

test.each<[string, (list: List) => void | Promise<void>, number]>([
  ["a letter led to", (list) => list.show({ serial: 1, place: 230 }), 230],
  ["the user scrolled to", (list) => list.dragTo(50), 150],
  [
    "the list ran on to",
    (list) => {
      list.dragTo(20);
      list.runOnTo(50);
    },
    150,
  ],
  [
    "the user scrolled to after a letter",
    async (list) => {
      await list.show({ serial: 1, place: 230 });
      list.dragTo(20);
    },
    60,
  ],
])("keeps the first row %s as the phone is turned", async (_, go, place) => {
  const list = await renderList(PORTRAIT);
  await go(list);
  expect(list.firstRow()).toContain(place);

  await turn(list, PORTRAIT, LANDSCAPE, 208);
  expect(list.firstRow()).toContain(place);
  await turn(list, LANDSCAPE, { ...PORTRAIT, listKey: "5" }, 122.5);
  expect(list.firstRow()).toContain(place);
});

test("does not creep up when the phone is turned over and over", async () => {
  const list = await renderList(PORTRAIT);
  // The second portrait row of a landscape one.
  list.dragTo(51);
  for (const round of ["a", "b", "c"]) {
    await turn(list, PORTRAIT, { ...LANDSCAPE, listKey: `${round}1` }, 208);
    expect(list.firstRow()).toContain(153);
    await turn(list, LANDSCAPE, { ...PORTRAIT, listKey: `${round}2` }, 122.5);
    expect(list.firstRow()).toEqual([153, 154, 155]);
  }
});

test("takes the next row for the first when the header covers one", async () => {
  const list = await renderList(PORTRAIT);
  list.dragTo(50, 60);
  expect(list.firstRow()).toEqual([153, 154, 155]);

  await turn(list, PORTRAIT, LANDSCAPE, 208);
  expect(list.firstRow()).toContain(153);
});

test("ignores what a turned list reports before the page knows", async () => {
  const list = await renderList(PORTRAIT);
  list.dragTo(20);
  list.runOnTo(50, false);
  list.report(200, LANDSCAPE.width);

  await turn(list, PORTRAIT, LANDSCAPE, 208);
  expect(list.firstRow()).toContain(150);
});

// Taken from a log of an iPhone: UIKit moves the list by what the header loses
// in height, and reports that before the new width.
test("ignores how far the list moves with the header as the phone is turned", async () => {
  const list = await renderList(PORTRAIT);
  // The next one is in another row when turned.
  list.dragTo(51);
  list.report(
    list.offset() + PORTRAIT.coveredTop - LANDSCAPE.coveredTop,
    PORTRAIT.width,
  );

  await turn(list, PORTRAIT, LANDSCAPE, 208);
  expect(list.firstRow()).toContain(153);
});

test("stays at the top of a list that was not scrolled, or was left there", async () => {
  const list = await renderList(PORTRAIT);
  await turn(list, PORTRAIT, LANDSCAPE, 208);
  expect(list.firstRow()).toContain(0);

  list.dragTo(20);
  list.result.current.onScrollToTop();
  await turn(list, LANDSCAPE, { ...PORTRAIT, listKey: "5" }, 122.5);
  expect(list.firstRow()).toContain(0);
});

test("starts another list at its top", async () => {
  const list = await renderList(PORTRAIT);
  await list.show({ serial: 1, place: 230 });

  await list.show({ list: "series", listKey: "2", serial: 0, place: 0 });
  expect(list.firstRow()).toContain(0);
});
