import type React from "react";
import { View } from "react-native-css/components";
import {
  PICTURE_OVERLAP,
  PLAY_ROW,
  TINTED_ROUND_BUTTON_SIZE,
  TITLE_BLOCK_HEIGHT,
} from "@/constants/TintedPage";
import { useTintedHeaderHeight } from "@/hooks/useTintedHeaderHeight";

const ROUND_BUTTON = {
  width: TINTED_ROUND_BUTTON_SIZE,
  height: TINTED_ROUND_BUTTON_SIZE,
};

/** Play and its round buttons, before what they play is known. */
export const PlayRowSkeleton: React.FC = () => (
  <View
    testID='play-row-skeleton'
    className='flex-row justify-center items-center'
    style={PLAY_ROW}
  >
    <View className='rounded-full bg-surface-raised' style={ROUND_BUTTON} />
    <View
      className='w-32 rounded-full bg-surface-raised'
      style={{ height: TINTED_ROUND_BUTTON_SIZE }}
    />
    <View className='rounded-full bg-surface-raised' style={ROUND_BUTTON} />
  </View>
);

/** What a movie, an episode or a series shows until it is there: its title, Play and description where they will be. */
export const ItemPageSkeleton: React.FC = () => {
  const pictureHeight = useTintedHeaderHeight();
  return (
    <View
      testID='item-page-skeleton'
      accessible={false}
      className='w-full px-4'
      style={{ paddingTop: pictureHeight - PICTURE_OVERLAP }}
    >
      <View className='pt-2'>
        <View
          className='items-center justify-end'
          style={{ height: TITLE_BLOCK_HEIGHT }}
        >
          <View className='h-8 w-56 rounded-lg bg-surface-raised' />
          <View className='h-4 w-44 rounded bg-surface-raised mt-3' />
        </View>
        <PlayRowSkeleton />
        <View className='mt-7'>
          <View className='h-3.5 w-full rounded bg-surface-raised mb-2' />
          <View className='h-3.5 w-full rounded bg-surface-raised mb-2' />
          <View className='h-3.5 w-2/3 rounded bg-surface-raised' />
        </View>
      </View>
    </View>
  );
};
