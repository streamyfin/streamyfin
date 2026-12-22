import { useCallback, useMemo } from "react";
import type { CardData } from "./CardData";
import type { useCardGrid } from "./useCardGrid";

/** A card, or the number of a place that has none yet. */
type Place = CardData | number;

/** Named by the place, which never changes hands. */
const keyExtractor = (_place: Place, index: number) => String(index);

/**
 * A card grid that is longer than the cards it has: they stand from `first`
 * on, and the rest of its `length` places are empty. Takes over the pieces of
 * `useCardGrid` a list needs.
 */
export const usePlacedCards = (
  {
    data: cards,
    renderItem: renderCard,
    renderEmpty,
  }: Pick<ReturnType<typeof useCardGrid>, "data" | "renderItem" | "renderEmpty">,
  { first, length }: { first: number; length: number },
) => {
  const data = useMemo(() => {
    // An empty place is its own number, not undefined: the list draws no
    // separator next to an undefined item, and draws a cell again for another
    // place only when its item is another one.
    const places = Array.from({ length }, (_, index): Place => index);
    cards.forEach((card, index) => {
      places[first + index] = card;
    });
    return places;
  }, [cards, first, length]);

  const renderItem = useCallback(
    ({ item, index }: { item: Place; index: number }) =>
      typeof item === "number"
        ? renderEmpty(index)
        : renderCard({ item, index }),
    [renderCard, renderEmpty],
  );

  return { data, renderItem, keyExtractor };
};
