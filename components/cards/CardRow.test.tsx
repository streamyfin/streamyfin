import { render } from "@testing-library/react-native";
import type { CardData } from "./CardData";
import { CardRow } from "./CardRow";

const mockCardWidths: Record<string, number | undefined> = {};
const mockListProps: Record<string, any>[] = [];

jest.mock("./Card", () => ({
  Card: ({ card, width }: { card: CardData; width?: number }) => {
    mockCardWidths[card.id] = width;
    return null;
  },
}));
// The cards are handed in, so navigation and the action sheet stay out of it.
jest.mock("./useItemCardBehavior", () => ({
  useItemCardBehavior: ({ cards }: { cards: CardData[] }) => ({
    cards,
    handlePress: () => {},
    actionSheet: null,
  }),
}));
jest.mock("@shopify/flash-list", () => ({
  FlashList: (props: Record<string, any>) => {
    mockListProps.push(props);
    return props.data.map((item: CardData) => props.renderItem({ item }));
  },
}));

const poster: CardData = { id: "poster", title: "Movie" };
const cover: CardData = { id: "cover", title: "Album", aspectRatio: 1 };

test("widens a square cover to the height of the posters beside it", async () => {
  await render(<CardRow kind='portrait' cards={[poster, cover]} />);

  expect(mockCardWidths).toEqual({ poster: 118, cover: 177 });
});

test("snaps to where each card starts in a row of mixed widths", async () => {
  const last = { ...poster, id: "last" };
  await render(<CardRow kind='portrait' cards={[poster, cover, last]} />);

  expect(mockListProps.at(-1)?.snapToOffsets).toEqual([0, 128, 315]);
});
