import { useCallback } from "react";
import { FlatList, type ListRenderItem, View } from "react-native";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import {
  SEERR_TV_ROW_CARD_GAP,
  SEERR_TV_ROW_GAP,
  SEERR_TV_ROW_PADDING,
  SEERR_TV_ROW_TITLE_GAP,
} from "@/constants/Seerr";
import {
  TVHorizontalListBatching,
  useScaledTVSizes,
} from "@/constants/TVSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { scaleSize } from "@/utils/scaleSize";

/** A row of TV Discover: its title and its cards, scrolling sideways. */
export const TVSeerrRow = <T,>({
  title,
  data,
  keyExtractor,
  renderItem,
  onEndReached,
}: {
  title: string;
  data: T[];
  keyExtractor: (item: T) => string;
  renderItem: (item: T, index: number) => React.ReactElement | null;
  onEndReached?: () => void;
}) => {
  const typography = useScaledTVTypography();
  const sizes = useScaledTVSizes();
  const renderCard = useCallback<ListRenderItem<T>>(
    ({ item, index }) => renderItem(item, index),
    [renderItem],
  );

  return (
    <View style={{ marginBottom: scaleSize(SEERR_TV_ROW_GAP) }}>
      <Text
        style={{
          fontSize: typography.heading,
          fontWeight: "bold",
          color: Colors.foreground,
          marginBottom: scaleSize(SEERR_TV_ROW_TITLE_GAP),
          marginLeft: sizes.padding.horizontal,
        }}
      >
        {title}
      </Text>
      <FlatList
        horizontal
        data={data}
        keyExtractor={keyExtractor}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: sizes.padding.horizontal,
          // Room for a focused card to grow without being cut by the row.
          paddingVertical: scaleSize(SEERR_TV_ROW_PADDING),
          gap: scaleSize(SEERR_TV_ROW_CARD_GAP),
        }}
        style={{ overflow: "visible" }}
        onEndReached={onEndReached}
        onEndReachedThreshold={0.5}
        {...TVHorizontalListBatching}
        removeClippedSubviews={false}
        renderItem={renderCard}
      />
    </View>
  );
};
