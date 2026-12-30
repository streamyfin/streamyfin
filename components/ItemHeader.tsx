import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type React from "react";
import { type ViewProps } from "react-native";
import { View } from "react-native-css/components";
import { withClassName } from "@/utils/withClassName";
import { GenreTags } from "./GenreTags";
import { MoviesTitleHeader } from "./movies/MoviesTitleHeader";
import { Ratings } from "./Ratings";
import { EpisodeTitleHeader } from "./series/EpisodeTitleHeader";
import { ItemActions } from "./series/SeriesActions";

interface Props extends ViewProps {
  item?: BaseItemDto | null;
}

const BaseItemHeader: React.FC<Props> = ({ item, ...props }) => {
  if (!item)
    return (
      <View
        className='flex flex-col gap-y-1.5 w-full items-start h-32'
        {...props}
      >
        <View className='w-1/3 h-6 bg-neutral-900 rounded' />
        <View className='w-2/3 h-8 bg-neutral-900 rounded' />
        <View className='w-2/3 h-4 bg-neutral-900 rounded' />
        <View className='w-1/4 h-4 bg-neutral-900 rounded' />
      </View>
    );

  return (
    <View className='flex flex-col' {...props}>
      <View className='flex flex-col' {...props}>
        <View className='flex flex-row items-center justify-between'>
          <Ratings item={item} className='flex-1 mr-2 mb-2' />
          <ItemActions item={item} />
        </View>
        {item.Type === "Episode" && (
          <View>
            <EpisodeTitleHeader item={item} />
            <GenreTags genres={item.Genres!} />
          </View>
        )}
        {item.Type === "Movie" && (
          <View>
            <MoviesTitleHeader item={item} />
            <GenreTags genres={item.Genres!} />
          </View>
        )}
      </View>
    </View>
  );
};

export const ItemHeader = withClassName(BaseItemHeader);
