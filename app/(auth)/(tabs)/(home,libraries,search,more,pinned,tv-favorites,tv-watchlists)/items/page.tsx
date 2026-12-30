import {
  type BaseItemDto,
  ItemFields,
} from "@jellyfin/sdk/lib/generated-client/models";
import { useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import type React from "react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet } from "react-native";
import { View } from "react-native-css/components";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { Text } from "@/components/common/Text";
import { ItemContent } from "@/components/ItemContent";
import { seasonEpisodesKey, useItemQuery } from "@/hooks/useItemQuery";
import { OfflineModeProvider } from "@/providers/OfflineModeProvider";

const ItemContentSkeletonTV = Platform.isTV
  ? require("@/components/ItemContentSkeleton.tv").ItemContentSkeletonTV
  : null;

const Page: React.FC = () => {
  const { id } = useLocalSearchParams() as { id: string };
  const { t } = useTranslation();

  const { offline } = useLocalSearchParams() as { offline?: string };
  const isOffline = offline === "true";
  const queryClient = useQueryClient();

  // An episode picked in the season's row takes the place of the one shown. The row has most of
  // it already: shown until the rest is in, it keeps the page, and the row where it was scrolled.
  const pickedFromSeason = (previousItem: BaseItemDto | null | undefined) =>
    queryClient
      .getQueryData<BaseItemDto[]>(
        seasonEpisodesKey(previousItem?.SeasonId, isOffline),
      )
      ?.find((episode) => episode.Id === id);

  // Exclude MediaSources/MediaStreams from initial fetch for faster loading
  // (especially important for plugins like Gelato)
  const {
    data: item,
    isError,
    isLoading,
    isPlaceholderData,
  } = useItemQuery(
    id,
    isOffline,
    undefined,
    [
      ItemFields.MediaSources,
      ItemFields.MediaSourceCount,
      ItemFields.MediaStreams,
    ],
    { placeholderData: pickedFromSeason },
  );

  // Lazily preload item with full media sources in background — never cache
  const { data: itemWithSources, isError: isSourcesError } = useItemQuery(
    id,
    isOffline,
    undefined,
    [],
    { gcTime: 0 },
  );

  const opacity = useSharedValue(1);
  const animatedStyle = useAnimatedStyle(() => {
    return {
      opacity: opacity.value,
    };
  });

  // Fast fade out when item loads (no setTimeout delay)
  useEffect(() => {
    if (item) {
      opacity.value = withTiming(0, { duration: 150 });
    } else {
      opacity.value = withTiming(1, { duration: 150 });
    }
  }, [item, opacity]);

  // A failed refresh keeps the item it had: only an empty page shows the error.
  if (isError && !item)
    return (
      <View className='flex-1 items-center justify-center'>
        <Text>{t("item_card.could_not_load_item")}</Text>
      </View>
    );

  return (
    <OfflineModeProvider isOffline={isOffline}>
      <View className='flex flex-1 relative'>
        {/* Always render ItemContent - it handles loading state internally on TV */}
        <ItemContent
          item={item}
          itemWithSources={itemWithSources}
          itemWithSourcesFailed={isSourcesError && !itemWithSources}
          isLoading={isLoading}
          isItemProvisional={isPlaceholderData}
        />

        {/* Skeleton overlay - fades out when content loads */}
        {!item && (
          <Animated.View
            pointerEvents={"none"}
            style={[
              { alignItems: "flex-start", zIndex: 50, backgroundColor: "#000" },
              StyleSheet.absoluteFill,
              animatedStyle,
            ]}
          >
            {Platform.isTV && ItemContentSkeletonTV ? (
              <ItemContentSkeletonTV />
            ) : (
              <View style={{ paddingHorizontal: 16, width: "100%" }}>
                <View
                  style={{
                    height: 450,
                  }}
                  className='bg-transparent rounded-lg mb-4 w-full'
                />
                <View className='h-6 bg-neutral-900 rounded mb-4 w-14' />
                <View className='h-10 bg-neutral-900 rounded-lg mb-2 w-1/2' />
                <View className='h-3 bg-neutral-900 rounded mb-3 w-8' />
                <View className='flex flex-row gap-x-1 mb-8'>
                  <View className='h-6 bg-neutral-900 rounded mb-3 w-14' />
                  <View className='h-6 bg-neutral-900 rounded mb-3 w-14' />
                  <View className='h-6 bg-neutral-900 rounded mb-3 w-14' />
                </View>
                <View className='h-3 bg-neutral-900 rounded w-2/3 mb-1' />
                <View className='h-10 bg-neutral-900 rounded-lg w-full mb-2' />
                <View className='h-12 bg-neutral-900 rounded-lg w-full mb-2' />
                <View className='h-24 bg-neutral-900 rounded-lg mb-1 w-full' />
              </View>
            )}
          </Animated.View>
        )}
      </View>
    </OfflineModeProvider>
  );
};

export default Page;
