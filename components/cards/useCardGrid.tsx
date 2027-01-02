import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useCallback, useMemo } from "react";
import { View } from "react-native";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { Card } from "./Card";
import { CARD_LAYOUTS, type CardData, type CardKind } from "./CardData";
import { useItemCardBehavior } from "./useItemCardBehavior";

type Options = {
  items: BaseItemDto[];
  /** Cards per row, as the screen's own breakpoints decide. */
  columns: number;
  kind?: CardKind;
  /** Replaces the default navigation. */
  onPressItem?: (item: BaseItemDto) => void;
  /** Replaces the long-press action sheet. */
  onLongPressItem?: (item: BaseItemDto) => void;
  enableActionSheet?: boolean;
  /** Adds "Remove from playlist" to the action sheet. */
  onRemoveFromPlaylist?: (item: BaseItemDto) => void;
};

/**
 * The grid counterpart to `CardRow` — the same cards, laid out in columns.
 *
 * It hands back the pieces a list needs rather than a list of its own, so a
 * screen keeps its header, filters, paging and empty state and only borrows
 * the cells. Card width comes from the column count, since a grid fills the
 * screen where a row's cards are a fixed size.
 */
export function useCardGrid({
  items,
  columns,
  kind = "portrait",
  onPressItem,
  onLongPressItem,
  enableActionSheet,
  onRemoveFromPlaylist,
}: Options) {
  const { width: windowWidth } = usePageDimensions();
  const insets = useSafeAreaInsets();

  const layout = CARD_LAYOUTS[kind];
  const cardWidth = useMemo(() => {
    const safeColumns = Math.max(columns, 1);
    const available =
      windowWidth -
      insets.left -
      insets.right -
      layout.contentInset * 2 -
      layout.spacing * (safeColumns - 1);
    return Math.floor(available / safeColumns);
  }, [windowWidth, insets.left, insets.right, columns, layout]);

  // The artwork is requested for the column width, not the kind's row width.
  const { cards, handlePress, handleLongPress, actionSheet } =
    useItemCardBehavior({
      items,
      kind,
      cardWidth,
      onPressItem,
      onLongPressItem,
      enableActionSheet,
      onRemoveFromPlaylist,
    });

  // A library can mix poster art with square album art, and a grid row is as
  // tall as its tallest cell — so without a common height the short cards
  // leave ragged gaps. Reserve the tallest card's height for every cell and
  // let the shorter ones sit at the top of it. A grid of one shape (the usual
  // case) reserves exactly that shape and wastes nothing.
  const tallestRatio = useMemo(() => {
    if (cards.length === 0) return layout.aspectRatio;
    // A smaller ratio is a taller card.
    return cards.reduce(
      (min, card) => Math.min(min, card.aspectRatio ?? layout.aspectRatio),
      Number.POSITIVE_INFINITY,
    );
  }, [cards, layout.aspectRatio]);
  const cellHeight = cardWidth / tallestRatio;

  // A column is wider than the card it holds, so each card is nudged within
  // its column to land on the row inset and keep even gutters. Doing it here
  // rather than padding the list keeps a header spanning the full width.
  const columnOffset = useCallback(
    (index: number) => {
      const safeColumns = Math.max(columns, 1);
      const column = index % safeColumns;
      return (
        layout.contentInset +
        (column * (layout.spacing - layout.contentInset * 2)) / safeColumns
      );
    },
    [columns, layout],
  );

  const renderItem = useCallback(
    ({ item, index }: { item: CardData; index: number }) => (
      <View
        style={{
          width: "100%",
          height: cellHeight,
          paddingLeft: columnOffset(index),
        }}
      >
        <Card
          card={item}
          kind={kind}
          width={cardWidth}
          onPress={handlePress}
          onLongPress={handleLongPress}
        />
      </View>
    ),
    [cardWidth, cellHeight, columnOffset, kind, handlePress, handleLongPress],
  );

  const renderEmpty = useCallback(
    (index: number) => (
      <View
        style={{
          width: "100%",
          height: cellHeight,
          paddingLeft: columnOffset(index),
        }}
      >
        <View
          style={{
            width: cardWidth,
            height: cellHeight,
            borderRadius: layout.cornerRadius,
            backgroundColor: "#171717",
          }}
        />
      </View>
    ),
    [cardWidth, cellHeight, columnOffset, layout],
  );

  const keyExtractor = useCallback((card: CardData) => card.id, []);

  return {
    /** Feed the list these instead of the raw items. */
    data: cards,
    renderItem,
    /** The place of a card that is not there yet, see `usePlacedCards`. */
    renderEmpty,
    keyExtractor,
    /** What the height of every row comes from. */
    cardWidth,
    tallestRatio,
    /** Vertical gap between rows. */
    rowGap: layout.spacing,
    /** Mount alongside the list; renders nothing until a long press. */
    actionSheet,
  };
}
