import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, render, renderHook, screen } from "@testing-library/react-native";
import { Fragment } from "react";
import { Text, View } from "react-native";
import type { CardData } from "./CardData";
import { usePlacedCards } from "./usePlacedCards";

const POSTER = 2 / 3;
const SQUARE = 1;

const card = (id: string): CardData => ({ id, title: id });
const grid = {
  data: [card("a"), card("b")],
  renderItem: ({ item }: { item: CardData; index: number }) => (
    <Text>{item.id}</Text>
  ),
  renderEmpty: () => <Text>nothing</Text>,
  rowGap: 12,
};

/** So many places, with the two items at these. */
const placesOf = (length: number, a: number, b: number) =>
  Array.from({ length }, (_, index): BaseItemDto | undefined =>
    index === a ? { Id: "a" } : index === b ? { Id: "b" } : undefined,
  );

const renderPlaces = async (places: (BaseItemDto | undefined)[]) => {
  const initialProps = {
    places,
    results: "movies",
    cardWidth: 120,
    ratio: POSTER,
    openAt: 0,
  };
  const hook = await renderHook(
    ({ places, results, cardWidth, ratio, openAt }: typeof initialProps) =>
      usePlacedCards(
        { ...grid, cardWidth, tallestRatio: ratio },
        3,
        { places, openAt },
        results,
      ),
    { initialProps },
  );
  return {
    ...hook,
    show: (props: Partial<typeof initialProps>) =>
      hook.rerender({ ...initialProps, ...props }),
  };
};

test("stands the cards where they belong and leaves the rest empty", async () => {
  const { result } = await renderPlaces(placesOf(5, 1, 3));
  const { data, renderItem, keyExtractor } = result.current;
  expect(data.map((item, index) => keyExtractor(item, index))).toEqual([
    "0",
    "1",
    "2",
    "3",
    "4",
  ]);
  // Two empty places have to differ, or the list keeps what it drew for one
  // when it uses the cell for the other.
  expect(new Set(data).size).toBe(5);

  await render(
    <View>
      {data.map((item, index) => (
        <Fragment key={index}>{renderItem({ item, index })}</Fragment>
      ))}
    </View>,
  );
  expect(
    screen.getAllByText(/./).map(({ props }) => props.children as string),
  ).toEqual(["nothing", "a", "nothing", "b", "nothing"]);
});

test("starts a list with a screen of places until it has measured a row", async () => {
  const { result, show } = await renderPlaces(placesOf(100, 50, 51));
  // Far from the cards, which a list opened at a letter has to get to.
  expect(result.current.data).toEqual(
    Array.from({ length: 36 }, (_, index) => index),
  );

  await act(async () => result.current.onLoad());
  expect(result.current.data).toHaveLength(100);
  expect(result.current.data[50]).toEqual(card("a"));

  // Turned and turned back before it had drawn a row, it is another list.
  const { listKey } = result.current;
  await show({ cardWidth: 130 });
  await show({ cardWidth: 120 });
  expect(result.current.listKey).not.toBe(listKey);
  expect(result.current.isMeasured).toBe(false);
  expect(result.current.data).toHaveLength(36);
});

test("keeps the list for other results, but not for those of another shape", async () => {
  const places = placesOf(100, 50, 51);
  const { result, show } = await renderPlaces([]);
  const { listKey } = result.current;
  // It has measured nothing yet, whatever comes first.
  await show({ places, ratio: SQUARE });
  expect(result.current.listKey).toBe(listKey);
  await act(async () => result.current.onLoad());

  await show({ places: [], results: "crimes" });
  await show({ places, results: "crimes", ratio: SQUARE });
  expect(result.current.listKey).toBe(listKey);
  expect(result.current.data).toHaveLength(100);
  // Nor for a letter in what it has.
  await show({ places, results: "crimes", ratio: SQUARE, openAt: 50 });
  expect(result.current.listKey).toBe(listKey);

  await show({ places: [], results: "playlists" });
  expect(result.current.listKey).toBe(listKey);
  await show({ places, results: "playlists", ratio: POSTER });
  expect(result.current.listKey).not.toBe(listKey);
  expect(result.current.data).toHaveLength(36);
});
