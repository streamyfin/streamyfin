import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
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
 * A card grid with a place for every item of its list, and an empty one for
 * those that are not there yet. Takes over the pieces of `useCardGrid` a
 * FlashList needs, where `data` holds the cards of the items that are there.
 * `results` names what the grid shows.
 */
export const usePlacedCards = (
  {
    data: cards,
    renderItem: renderCard,
    renderEmpty,
    rowGap,
    cardWidth,
    tallestRatio,
  }: Pick<
    ReturnType<typeof useCardGrid>,
    | "data"
    | "renderItem"
    | "renderEmpty"
    | "rowGap"
    | "cardWidth"
    | "tallestRatio"
  >,
  columns: number,
  places: (BaseItemDto | undefined)[],
  results: string,
) => {
  // FlashList works out where every row stands from those it has measured, and
  // keeps that for the rows it has drawn. In rows of another height, thousands
  // of them later, the difference is many screens, and it only corrects part of
  // them at a time. So it is mounted anew whenever the cards get another width,
  // as they do when the phone is turned, and for results that come in another
  // shape, squares after posters. For all others it stays, and its header.
  const [list, setList] = useState<{
    mount: number;
    width?: string;
    results?: string;
    ratio?: number;
    isMeasured: boolean;
  }>({ mount: 0, isMeasured: false });
  const { mount, isMeasured } = list;
  const width = `${columns}|${cardWidth}`;
  const areOthers = places.length > 0 && list.results !== results;
  const isAnew =
    list.width !== width ||
    (areOthers && isMeasured && list.ratio !== tallestRatio);
  if (areOthers || isAnew)
    setList({
      mount: isAnew ? mount + 1 : mount,
      width,
      results: areOthers ? results : list.results,
      ratio: areOthers ? tallestRatio : list.ratio,
      isMeasured: isMeasured && !isAnew,
    });
  // It takes a row for 200 points high until it has measured one: it starts
  // with its first places only, and gets the others once it knows better.
  const onLoad = useCallback(
    () =>
      setList((list) =>
        list.mount === mount ? { ...list, isMeasured: true } : list,
      ),
    [mount],
  );

  // An empty place is its own number: the list draws a cell again for another
  // place only when its item is another one, and the columns differ.
  const data = useMemo(() => {
    const drawn = isMeasured ? places : places.slice(0, PLACES_TO_MEASURE);
    let taken = 0;
    return drawn.map(
      // An item without an id has no card.
      (item, index): Place => (item?.Id ? cards[taken++] : undefined) ?? index,
    );
  }, [cards, places, isMeasured]);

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

  return {
    /** The key of the FlashList: with another one, it is mounted anew. */
    listKey: mount,
    data,
    renderItem,
    keyExtractor,
    onLoad,
    /** Whether the list knows where its rows stand, and has all of them. */
    isMeasured,
  };
};
