import { FlashList, type FlashListProps } from "@shopify/flash-list";
import React, { useImperativeHandle, useRef } from "react";
import { useTranslation } from "react-i18next";
import { View, type ViewStyle } from "react-native";
import { Text } from "./Text";

export interface HorizontalScrollRef {
  scrollToIndex: (index: number, viewOffset: number) => void;
}

interface HorizontalScrollProps<T>
  extends Omit<FlashListProps<T>, "renderItem" | "estimatedItemSize" | "data"> {
  data?: T[] | null;
  renderItem: (item: T, index: number) => React.ReactNode;
  keyExtractor?: (item: T, index: number) => string;
  containerStyle?: ViewStyle;
  contentContainerStyle?: ViewStyle;
  height?: number;
  loading?: boolean;
  extraData?: any;
  noItemsText?: string;
}

export const HorizontalScroll = <T,>(
  props: HorizontalScrollProps<T> & {
    ref?: React.ForwardedRef<HorizontalScrollRef>;
  },
) => {
  const { t } = useTranslation();
  const {
    data = [],
    keyExtractor,
    renderItem,
    containerStyle,
    contentContainerStyle,
    loading = false,
    height = 164,
    extraData,
    noItemsText,
    ref,
    ...restProps
  } = props;

  const flashListRef = useRef<React.ComponentRef<typeof FlashList<T>>>(null);

  useImperativeHandle(ref!, () => ({
    scrollToIndex: (index: number, viewOffset: number) => {
      flashListRef.current?.scrollToIndex({
        index,
        animated: true,
        viewPosition: 0,
        viewOffset,
      });
    },
  }));

  const renderFlashListItem = ({ item, index }: { item: T; index: number }) => (
    <View className='mr-2'>{renderItem(item, index)}</View>
  );

  if (!data || loading) {
    return (
      <View className='px-4'>
        <View className='bg-surface h-24 w-full rounded-md mb-2' />
        <View className='bg-surface h-10 w-full rounded-md mb-1' />
      </View>
    );
  }

  return (
    <View style={[{ height }, containerStyle]}>
      <FlashList<T>
        ref={flashListRef}
        data={data}
        extraData={extraData}
        renderItem={renderFlashListItem}
        horizontal
        // A tap on the iPhone's status bar is for the page's own list. With two
        // scroll views that listen, neither scrolls.
        scrollsToTop={false}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: 16,
          ...contentContainerStyle,
        }}
        keyExtractor={keyExtractor}
        ListEmptyComponent={() => (
          <View className='flex-1 justify-center items-center'>
            <Text className='text-center text-foreground-muted'>
              {noItemsText || t("item_card.no_items_to_display")}
            </Text>
          </View>
        )}
        {...restProps}
      />
    </View>
  );
};
