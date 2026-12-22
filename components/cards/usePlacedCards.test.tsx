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

const renderPlaces = async (listKey: string) => {
  const hook = await renderHook(
    (props: { listKey: string }) =>
      usePlacedCards(grid, { first: 2, length: 5 }, props.listKey),
    { initialProps: { listKey } },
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
  const { result, drawn } = await renderPlaces("list");
  await act(async () => result.current.onLoad());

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

test("adds the places after the cards once a list has measured a row", async () => {
  const { result, rerender } = await renderPlaces("list");
  expect(result.current.data).toHaveLength(4);

  await act(async () => result.current.onLoad());
  expect(result.current.data).toHaveLength(5);

  // Another list has measured nothing yet.
  await rerender({ listKey: "other" });
  expect(result.current.data).toHaveLength(4);
});
