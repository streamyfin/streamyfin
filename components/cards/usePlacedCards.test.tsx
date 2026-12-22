import { act, render, renderHook, screen } from "@testing-library/react-native";
import { Fragment } from "react";
import { Text, View } from "react-native";
import type { CardData } from "./CardData";
import { usePlacedCards } from "./usePlacedCards";

const card = (id: string): CardData => ({ id, title: id });
const grid = {
  data: [card("a"), card("b")],
  renderItem: ({ item }: { item: CardData; index: number }) => (
    <Text>{item.id}</Text>
  ),
  renderEmpty: () => <Text>nothing</Text>,
  rowGap: 12,
};

const renderPlaces = async (first: number, length: number) => {
  const hook = await renderHook(
    (props: { listKey: string }) =>
      usePlacedCards(grid, { first, length }, props.listKey),
    { initialProps: { listKey: "list" } },
  );
  const drawn = async () => {
    const { data, renderItem } = hook.result.current;
    const view = await render(
      <View>
        {data.map((item, index) => (
          <Fragment key={index}>{renderItem({ item, index })}</Fragment>
        ))}
      </View>,
    );
    const texts = screen
      .getAllByText(/./)
      .map(({ props }) => props.children as string);
    await view.unmount();
    return texts;
  };
  return { ...hook, drawn };
};

test("stands the cards where they belong and leaves the rest empty", async () => {
  const { result, drawn } = await renderPlaces(2, 5);

  expect(await drawn()).toEqual(["nothing", "nothing", "a", "b", "nothing"]);
  const { data, keyExtractor } = result.current;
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
});

test("starts a list with a screen of places until it has measured a row", async () => {
  const { result, rerender } = await renderPlaces(50, 100);
  // Far from the cards, which a list opened at a letter has to get to.
  expect(result.current.data).toEqual(
    Array.from({ length: 36 }, (_, index) => index),
  );

  await act(async () => result.current.onLoad());
  expect(result.current.data).toHaveLength(100);
  expect(result.current.data[50]).toEqual(card("a"));

  // Another list has measured nothing yet.
  await rerender({ listKey: "other" });
  expect(result.current.data).toHaveLength(36);
});
