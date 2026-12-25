import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useAtom } from "jotai";
import React, { useCallback, useMemo } from "react";
import { TouchableOpacity, View } from "react-native";
import { Text } from "@/components/common/Text";
import { ArtworkImage } from "@/components/music/ArtworkImage";
import { Colors } from "@/constants/Colors";
import useRouter from "@/hooks/useAppRouter";
import { apiAtom } from "@/providers/JellyfinProvider";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";

interface Props {
  album: BaseItemDto;
  width?: number;
}

export const MusicAlbumCard: React.FC<Props> = ({ album, width = 130 }) => {
  const [api] = useAtom(apiAtom);
  const router = useRouter();

  const imageUrl = useMemo(
    () => getItemImageUrl(api, album, "primary", { width }),
    [api, album, width],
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
      style={{ width }}
      className='flex flex-col'
    >
      <View
        style={{
          width,
          height: width,
          borderRadius: 8,
          overflow: "hidden",
          backgroundColor: Colors.surface,
        }}
      >
        {imageUrl ? (
          <ArtworkImage
            source={{ uri: imageUrl }}
            style={{ width: "100%", height: "100%" }}
            contentFit='cover'
            cachePolicy='memory-disk'
          />
        ) : (
          <View className='flex-1 items-center justify-center bg-surface-raised'>
            <Text className='text-4xl'>🎵</Text>
          </View>
        )}
      </View>
      <Text
        numberOfLines={1}
        className='text-foreground text-sm font-medium mt-2'
      >
        {album.Name}
      </Text>
      <Text numberOfLines={1} className='text-foreground-muted text-xs'>
        {album.AlbumArtist || album.Artists?.join(", ")}
      </Text>
    </TouchableOpacity>
  );
};
