import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import type { CardData } from "./CardData";
import type { useCardGrid } from "./useCardGrid";

/** A card, or the number of a place that has none yet. */
type Place = CardData | number;

/** How many places a list gets until it has measured a row: about a screen. */
const PLACES_TO_MEASURE = 36;

/** Named by the place, which never changes hands. */
const keyExtractor = (_place: Place, index: number) => String(index);

/**
 * A card grid that is longer than the cards it has: they stand from `first`
 * on, and the rest of its `length` places are empty. Takes over the pieces of
 * `useCardGrid` a FlashList needs. `listKey` is the key of that list.
 */
export const usePlacedCards = (
  {
    data: cards,
    renderItem: renderCard,
    renderEmpty,
    rowGap,
  }: Pick<
    ReturnType<typeof useCardGrid>,
    "data" | "renderItem" | "renderEmpty" | "rowGap"
  >,
  { first, length }: { first: number; length: number },
  listKey: string,
) => {
  // FlashList takes a row for 200 points high until it has measured one, and
  // works out where every row stands from that. Thousands of rows later the
  // difference is many screens, and it only corrects part of them at a time.
  // So a list starts with its first places only, and gets the others once it
  // knows the height, which all rows share.
  const [measured, setMeasured] = useState<string>();
  const isMeasured = measured === listKey;
  const onLoad = useCallback(() => setMeasured(listKey), [listKey]);
  const drawn = isMeasured ? length : Math.min(length, PLACES_TO_MEASURE);

  // An empty place is its own number: the list draws a cell again for another
  // place only when its item is another one, and the columns differ.
  const data = useMemo(
    () =>
      Array.from(
        { length: drawn },
        (_, index): Place => cards[index - first] ?? index,
      ),
    [cards, first, drawn],
  );

  // The gap is part of every row. A separator is not drawn below the last one,
  // which would make that row lower than the others.
  const renderItem = useCallback(
    ({ item, index }: { item: Place; index: number }) => (
      <View style={{ paddingBottom: rowGap }}>
        {typeof item === "number"
          ? renderEmpty(index)
          : renderCard({ item, index })}
      </View>
    ),
    [renderCard, renderEmpty, rowGap],
  );

  return { data, renderItem, keyExtractor, onLoad, isMeasured };
};
