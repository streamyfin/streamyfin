import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useAtom } from "jotai";
import React, { useCallback, useMemo } from "react";
import { TouchableOpacity, View } from "react-native";
import { Text } from "@/components/common/Text";
import { ArtworkImage } from "@/components/music/ArtworkImage";
import { Colors } from "@/constants/Colors";
import { POSTER_IMAGE_TRANSITION } from "@/constants/Values";
import useRouter from "@/hooks/useAppRouter";
import { apiAtom } from "@/providers/JellyfinProvider";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";

interface Props {
  artist: BaseItemDto;
  size?: number;
}

const IMAGE_SIZE = 48;

export const MusicArtistCard: React.FC<Props> = ({ artist }) => {
  const [api] = useAtom(apiAtom);
  const router = useRouter();

  const imageUrl = useMemo(
    () => getItemImageUrl(api, artist, "primary", { width: IMAGE_SIZE }),
    [api, artist],
  );

  const handlePress = useCallback(() => {
    router.push({
      pathname: "/music/artist/[artistId]",
      params: { artistId: artist.Id! },
    });
  }, [router, artist.Id]);

  return (
    <TouchableOpacity
      onPress={handlePress}
      className='flex-row items-center py-2'
    >
      <View
        style={{
          width: IMAGE_SIZE,
          height: IMAGE_SIZE,
          borderRadius: IMAGE_SIZE / 2,
          overflow: "hidden",
          backgroundColor: Colors.surface,
        }}
      >
        {imageUrl ? (
          <ArtworkImage
            recyclingKey={artist.Id}
            transition={POSTER_IMAGE_TRANSITION}
            source={{ uri: imageUrl }}
            style={{ width: "100%", height: "100%" }}
            contentFit='cover'
            cachePolicy='memory-disk'
          />
        ) : (
          <View className='flex-1 items-center justify-center bg-surface-raised'>
            <Text className='text-xl'>👤</Text>
          </View>
        )}
      </View>
      <Text
        numberOfLines={1}
        className='text-foreground text-base font-medium ml-3 flex-1'
      >
        {artist.Name}
      </Text>
    </TouchableOpacity>
  );
};
