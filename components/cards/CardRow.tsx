import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, type ViewProps } from "react-native";
import { View } from "react-native-css/components";
import { SectionHeader } from "@/components/common/SectionHeader";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { withClassName } from "@/utils/withClassName";
import { Card } from "./Card";
import {
  CARD_LAYOUTS,
  type CardData,
  type CardKind,
  type CardSlots,
  cardRowHeight,
  rowCardOffsets,
  rowCardWidth,
} from "./CardData";
import { CardRowSkeleton } from "./CardRowSkeleton";
import { useItemCardBehavior } from "./useItemCardBehavior";

interface Props extends ViewProps {
  /** Section heading. Omit for a bare row. */
  title?: string | null;
  /** Renders a "See all" action next to the title. */
  onPressSeeAll?: () => void;
  seeAllLabel?: string;
  kind?: CardKind;

  /** Media items — cards, navigation and the action sheet are handled here. */
  items?: BaseItemDto[];
  /** Prebuilt cards, for anything that isn't a `BaseItemDto` (cast members). */
  cards?: CardData[];

  /** Prefer the episode's own still over the series thumbnail. */
  useEpisodePoster?: boolean;
  /** Show a TV child's series name before its own name. */
  showParentTitle?: boolean;
  /** Item to keep at full opacity; every other card is faded back. */
  selectedId?: string | null;
  /** Card to scroll into view when this value changes. */
  scrollToId?: string | null;

  /**
   * Where each card's title goes. "below" leaves the artwork clean, for rows
   * that carry more than the two lines a frosted band can hold.
   */
  textPlacement?: "over" | "below";
  /** Per-card extras — see `CardSlots`. Memoize at the call site. */
  slots?: Pick<CardSlots, "overlay" | "footer">;
  /**
   * Extra height to reserve under each card, for text below the artwork and
   * whatever `slots.footer` draws. The row can't measure it.
   */
  footerHeight?: number;

  loading?: boolean;
  /**
   * Shape of the placeholders while the row loads, where the artwork to come
   * isn't the kind's own shape: album covers, say.
   */
  skeletonAspectRatio?: number;
  /** Spinner after the last card while the next page loads. */
  loadingMore?: boolean;
  onEndReached?: () => void;
  /** Shown in place of the row when there is nothing to draw. */
  emptyText?: string;
  /** Renders nothing at all when the row is empty. */
  hideIfEmpty?: boolean;

  /** Replaces the default navigation (items mode). */
  onPressItem?: (item: BaseItemDto) => void;
  /** Press handler for `cards` mode. */
  onPressId?: (id: string) => void;
  /** Replaces the long-press action sheet (items mode). */
  onLongPressItem?: (item: BaseItemDto) => void;
  /** Long-press handler for `cards` mode. */
  onLongPressId?: (id: string) => void;
  /** Drawn at the end of the heading — a count pill, a small action. */
  headerAccessory?: React.ReactNode;
  /**
   * Long press opens the played/favorite sheet (items mode). Off by default —
   * a row only gets it where the screen it replaced had it, so converting a
   * row never adds an affordance behind the user's back.
   */
  enableActionSheet?: boolean;
}

/**
 * A horizontal row of media cards — the one component every section uses.
 *
 * It draws the heading, the loading skeleton, the empty state and the cards
 * themselves, so a section only has to say which items it wants shown.
 */
const BaseCardRow: React.FC<Props> = ({
  title,
  onPressSeeAll,
  seeAllLabel,
  kind = "wide",
  items,
  cards: providedCards,
  useEpisodePoster = false,
  showParentTitle = false,
  selectedId,
  scrollToId,
  textPlacement = "over",
  slots,
  footerHeight = 0,
  loading = false,
  skeletonAspectRatio,
  loadingMore = false,
  onEndReached,
  emptyText,
  hideIfEmpty = false,
  onPressItem,
  onPressId,
  onLongPressItem,
  onLongPressId,
  headerAccessory,
  enableActionSheet = false,
  ...props
}) => {
  const { cards, handlePress, handleLongPress, actionSheet } =
    useItemCardBehavior({
      items,
      cards: providedCards,
      kind,
      useEpisodePoster,
      showParentTitle,
      selectedId,
      onPressItem,
      onPressId,
      onLongPressItem,
      onLongPressId,
      enableActionSheet,
    });

  const layout = CARD_LAYOUTS[kind];
  const listRef = useRef<FlashListRef<CardData>>(null);
  // Where each card starts, both for snapping and for bringing one into view.
  // Not a multiple of one width: a square cover is wider than a poster.
  const offsets = useMemo(() => rowCardOffsets(kind, cards), [kind, cards]);
  // As tall as its tallest card, so a row of covers leaves no gap under them.
  const rowHeight = useMemo(() => cardRowHeight(kind, cards), [kind, cards]);

  // Scrolling before the list has measured is silently ignored, so the request
  // waits for the first content-size report rather than for a timeout.
  const [isMeasured, setIsMeasured] = useState(false);
  const handleContentSizeChange = useCallback((width: number) => {
    if (width > 0) setIsMeasured(true);
  }, []);

  // Only act on a *change* of scrollToId, so bringing a card into view never
  // fights the user's own scrolling on an unrelated re-render.
  const scrolledToId = useRef<string | null>(null);
  useEffect(() => {
    if (!isMeasured || !scrollToId || scrollToId === scrolledToId.current)
      return;
    const index = cards.findIndex((card) => card.id === scrollToId);
    // The cards may not have arrived yet; this runs again when they do.
    if (index < 0) return;
    scrolledToId.current = scrollToId;
    listRef.current?.scrollToOffset({ offset: offsets[index], animated: true });
  }, [isMeasured, scrollToId, cards, offsets]);

  const Separator = useMemo(
    () => () => <View style={{ width: layout.spacing }} />,
    [layout.spacing],
  );

  const renderCard = useCallback(
    ({ item }: { item: CardData }) => (
      <Card
        card={item}
        kind={kind}
        width={rowCardWidth(kind, item.aspectRatio)}
        textPlacement={textPlacement}
        slots={slots}
        onPress={handlePress}
        onLongPress={handleLongPress}
      />
    ),
    [kind, textPlacement, slots, handlePress, handleLongPress],
  );

  const isEmpty = cards.length === 0;
  if (hideIfEmpty && isEmpty && !loading) return null;

  return (
    <View {...props}>
      {Boolean(title) && (
        <SectionHeader
          title={title as string}
          actionLabel={seeAllLabel}
          actionDisabled={loading}
          onPressAction={onPressSeeAll}
          accessory={headerAccessory}
        />
      )}

      {loading ? (
        <CardRowSkeleton kind={kind} aspectRatio={skeletonAspectRatio} />
      ) : isEmpty ? (
        emptyText ? (
          <View className='px-4'>
            <Text className='text-foreground-muted'>{emptyText}</Text>
          </View>
        ) : null
      ) : (
        <View style={{ height: rowHeight + footerHeight }}>
          <FlashList
            ref={listRef}
            data={cards}
            renderItem={renderCard}
            keyExtractor={(card) => card.id}
            horizontal
            showsHorizontalScrollIndicator={false}
            // Settle on a card rather than drifting to an arbitrary offset.
            snapToOffsets={offsets}
            snapToAlignment='start'
            decelerationRate='fast'
            onEndReached={onEndReached}
            onEndReachedThreshold={0.5}
            onContentSizeChange={handleContentSizeChange}
            ItemSeparatorComponent={Separator}
            ListFooterComponent={
              loadingMore ? (
                <View
                  style={{
                    width: 48,
                    height: "100%",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <ActivityIndicator size='small' color={Colors.primary} />
                </View>
              ) : null
            }
            contentContainerStyle={{
              paddingHorizontal: layout.contentInset,
              paddingVertical: layout.verticalPadding,
            }}
          />
        </View>
      )}

      {actionSheet}
    </View>
  );
};

export const CardRow = withClassName(BaseCardRow);
