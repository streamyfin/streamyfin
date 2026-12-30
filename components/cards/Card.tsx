import { LinearGradient } from "expo-linear-gradient";
import isEqual from "lodash/isEqual";
import { memo, useCallback } from "react";
import { TouchableOpacity, View } from "react-native";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { CardArtwork } from "./CardArtwork";
import {
  CARD_LAYOUTS,
  type CardData,
  type CardKind,
  type CardSlots,
} from "./CardData";

/** How far above a title drawn on the artwork its frosted band fades in. */
const FROST_FADE_HEIGHT = 32;

type CardProps = {
  card: CardData;
  kind: CardKind;
  /** Overrides the kind's card width — a grid sizes cards by its columns. */
  width?: number;
  /**
   * Where the title goes. "over" is the poster card: text on the artwork
   * behind a frosted band. "below" leaves the artwork clean and stacks the
   * text underneath, for rows that carry more than two lines.
   */
  textPlacement?: "over" | "below";
  slots?: Pick<CardSlots, "overlay" | "footer">;
  onPress: (id: string) => void;
  onLongPress?: (id: string) => void;
};

/**
 * A media card: artwork edge to edge, the title and subtitle over a frosted
 * band at the bottom, and the progress bar under them but still on the card.
 * Everything it draws comes from `CardData` — see `buildItemCards`.
 */
const CardComponent: React.FC<CardProps> = ({
  card,
  kind,
  width,
  textPlacement = "over",
  slots,
  onPress,
  onLongPress,
}) => {
  const layout = CARD_LAYOUTS[kind];
  const cardWidth = width ?? layout.cardWidth;
  const height = cardWidth / (card.aspectRatio ?? layout.aspectRatio);
  const progress = Math.min(Math.max(card.progress ?? 0, 0), 1);
  const isOver = textPlacement === "over";

  const handlePress = useCallback(() => {
    onPress(card.id);
  }, [onPress, card.id]);

  const handleLongPress = useCallback(() => {
    onLongPress?.(card.id);
  }, [onLongPress, card.id]);

  const progressBar = progress > 0 && (
    <View
      style={{
        height: 3,
        borderRadius: 2,
        marginTop: 5,
        backgroundColor: Colors.white20,
      }}
    >
      <View
        style={{
          height: 3,
          borderRadius: 2,
          width: `${progress * 100}%`,
          backgroundColor: Colors.primary,
        }}
      />
    </View>
  );

  return (
    <TouchableOpacity
      onPress={handlePress}
      onLongPress={onLongPress ? handleLongPress : undefined}
      style={{ width: cardWidth, opacity: card.dimmed ? 0.5 : 1 }}
    >
      <View>
        <CardArtwork
          card={card}
          width={cardWidth}
          height={height}
          cornerRadius={layout.cornerRadius}
          overlay={slots?.overlay?.(card)}
        />

        {isOver && (
          // Frosted band. The fade has a height of its own, above the text: as a
          // share of the band, it would reach further down a taller one and
          // leave the title on bare artwork.
          <View
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              minHeight: height * layout.frostFraction,
            }}
          >
            <LinearGradient
              colors={["transparent", Colors.black50]}
              style={{ height: FROST_FADE_HEIGHT }}
            />
            <LinearGradient
              colors={[Colors.black50, Colors.black60]}
              style={{
                flexGrow: 1,
                justifyContent: "flex-end",
                paddingHorizontal: 10,
                paddingBottom: 9,
                borderBottomLeftRadius: layout.cornerRadius,
                borderBottomRightRadius: layout.cornerRadius,
              }}
            >
              <Text
                numberOfLines={1}
                style={{ fontSize: 13, fontWeight: "600" }}
              >
                {card.title}
              </Text>
              {Boolean(card.subtitle) && (
                <Text
                  numberOfLines={1}
                  style={{ fontSize: 11, color: Colors.foregroundSoft }}
                >
                  {card.subtitle}
                </Text>
              )}
              {progressBar}
            </LinearGradient>
          </View>
        )}
      </View>

      {!isOver && (
        <View style={{ paddingTop: 6 }}>
          {progressBar}
          <Text
            numberOfLines={2}
            style={{ fontSize: 13, fontWeight: "600", marginTop: 2 }}
          >
            {card.title}
          </Text>
          {Boolean(card.subtitle) && (
            <Text
              numberOfLines={1}
              style={{ fontSize: 11, color: Colors.foregroundSoft }}
            >
              {card.subtitle}
            </Text>
          )}
          {Boolean(card.detail) && (
            <Text
              numberOfLines={1}
              style={{ fontSize: 11, color: Colors.white50 }}
            >
              {card.detail}
            </Text>
          )}
        </View>
      )}

      {slots?.footer?.(card)}
    </TouchableOpacity>
  );
};

export const Card = memo(CardComponent, isEqual);
