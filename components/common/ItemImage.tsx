import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type { ImageProps } from "expo-image";
import { useAtom } from "jotai";
import { type FC, useMemo } from "react";
import { type ViewProps } from "react-native";
import { View } from "react-native-css/components";
import { Image } from "@/components/common/ServerImage";
import { Colors } from "@/constants/Colors";
import { BACKGROUND_IMAGE_TRANSITION } from "@/constants/Values";
import { apiAtom } from "@/providers/JellyfinProvider";
import { getItemImage } from "@/utils/getItemImage";
import type { ImageKind } from "@/utils/jellyfin/image/resolveItemImage";

interface Props extends ImageProps {
  item: BaseItemDto;
  kind?: ImageKind;
  /** Width of the box the image is drawn in, in layout points. */
  width?: number;
  /**
   * Height of the box the image is drawn in, in layout points. Pass it with
   * `width` for a cover fit image, so the request is sized to the box.
   */
  height?: number;
  onError?: () => void;
}

export const ItemImage: FC<Props> = ({
  item,
  kind = "primary",
  width,
  height,
  onError,
  ...props
}) => {
  const [api] = useAtom(apiAtom);

  // biome-ignore lint/correctness/useExhaustiveDependencies(onError): called while rendering, a new onError on each render would be called again
  const source = useMemo(() => {
    if (!api) {
      onError?.();
      return;
    }
    return getItemImage({
      item,
      api,
      kind,
      width,
      height,
    });
  }, [api, item, kind, width, height]);

  // return placeholder icon if no source
  if (!source?.uri)
    return (
      <View
        {...(props as ViewProps)}
        className='flex flex-col items-center justify-center border border-surface-raised bg-surface'
      >
        <Ionicons
          name='image-outline'
          size={24}
          color={Colors.foreground}
          style={{ opacity: 0.4 }}
        />
      </View>
    );

  return (
    <Image
      cachePolicy={"memory-disk"}
      transition={BACKGROUND_IMAGE_TRANSITION}
      placeholder={{
        blurhash: source?.blurhash,
      }}
      style={{
        width: "100%",
        height: "100%",
      }}
      // Pass the uri only: ServerImage resolves the server's proxy auth headers
      // from it (and re-resolves them when the custom headers change).
      source={source?.uri}
      {...props}
    />
  );
};
