import { renderHook } from "@testing-library/react-native";
import type { CardData } from "./CardData";
import { usePlacedCards } from "./usePlacedCards";

const card = (id: string): CardData => ({ id, title: id });
const grid = {
  data: [card("a"), card("b")],
  renderItem: ({ item, index }: { item: CardData; index: number }) => (
    <>{`${item.id} at ${index}`}</>
  ),
  renderEmpty: (index: number) => <>{`nothing at ${index}`}</>,
};

test("stands the cards where they belong and leaves the rest empty", async () => {
  const { result } = await renderHook(() =>
    usePlacedCards(grid, { first: 2, length: 5 }),
  );
  const { data, renderItem, keyExtractor } = result.current;

  expect(data.map((item, index) => renderItem({ item, index }))).toEqual([
    <>nothing at 0</>,
    <>nothing at 1</>,
    <>a at 2</>,
    <>b at 3</>,
    <>nothing at 4</>,
  ]);
  expect(data.map(keyExtractor)).toEqual(["0", "1", "2", "3", "4"]);
  // Two empty places have to differ, or the list keeps what it drew for one
  // when it uses the cell for the other.
  expect(new Set(data).size).toBe(5);
});
