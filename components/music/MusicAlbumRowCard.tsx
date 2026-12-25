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
  album: BaseItemDto;
}

const IMAGE_SIZE = 56;

export const MusicAlbumRowCard: React.FC<Props> = ({ album }) => {
  const [api] = useAtom(apiAtom);
  const router = useRouter();

  const imageUrl = useMemo(
    () => getItemImageUrl(api, album, "primary", { width: IMAGE_SIZE }),
    [api, album],
  );

  const handlePress = useCallback(() => {
    router.push({
      pathname: "/music/album/[albumId]",
      params: { albumId: album.Id! },
    });
  }, [router, album.Id]);

  return (
    <TouchableOpacity
      onPress={handlePress}
      className='flex-row items-center py-2'
    >
      <View
        style={{
          width: IMAGE_SIZE,
          height: IMAGE_SIZE,
          borderRadius: 8,
          overflow: "hidden",
          backgroundColor: Colors.surface,
        }}
      >
        {imageUrl ? (
          <ArtworkImage
            recyclingKey={album.Id}
            transition={POSTER_IMAGE_TRANSITION}
            source={{ uri: imageUrl }}
            style={{ width: "100%", height: "100%" }}
            contentFit='cover'
            cachePolicy='memory-disk'
          />
        ) : (
          <View className='flex-1 items-center justify-center bg-surface-raised'>
            <Text className='text-2xl'>🎵</Text>
          </View>
        )}
      </View>
      <View className='flex-1 ml-3'>
        <Text
          numberOfLines={1}
          className='text-foreground text-base font-medium'
        >
          {album.Name}
        </Text>
        <Text
          numberOfLines={1}
          className='text-foreground-muted text-sm mt-0.5'
        >
          {album.AlbumArtist || album.Artists?.join(", ")}
        </Text>
      </View>
    </TouchableOpacity>
  );
};
