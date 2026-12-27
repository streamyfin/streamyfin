import { Ionicons } from "@expo/vector-icons";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  type LayoutChangeEvent,
  TouchableOpacity,
  View,
} from "react-native";
import { Text } from "@/components/common/Text";
import { ArtworkImage } from "@/components/music/ArtworkImage";
import { CoverGradient } from "@/components/music/CoverGradient";
import { Colors } from "@/constants/Colors";

const ARTWORK_RADIUS = 10;
const BUTTON_SIZE = 48;
const ROUND_BUTTON = {
  width: BUTTON_SIZE,
  height: BUTTON_SIZE,
  backgroundColor: Colors.white20,
};

interface Props {
  name: string;
  /** Under the name: who an album is by. */
  artist?: string | null;
  /** The last line: how many songs, how long. */
  details: string;
  imageUrl: string | null;
  /** The cover's color, undefined until it is read. */
  color: string | null | undefined;
  /** In place of a cover the item does not have. */
  placeholderIcon: ComponentProps<typeof Ionicons>["name"];
  artworkSize: number;
  paddingTop: number;
  onLayout: (event: LayoutChangeEvent) => void;
  onPlay: () => void;
  onShuffle: () => void;
  onDownload: () => void;
  isDownloading: boolean;
  isDownloaded: boolean;
}

/** The top of an album's or a playlist's page. `useCoverPage` gives most of its props. */
export const CoverPageTop = ({
  name,
  artist,
  details,
  imageUrl,
  color,
  placeholderIcon,
  artworkSize,
  paddingTop,
  onLayout,
  onPlay,
  onShuffle,
  onDownload,
  isDownloading,
  isDownloaded,
}: Props) => {
  const { t } = useTranslation();
  return (
    <View
      className='items-center px-4 pb-6'
      onLayout={onLayout}
      style={{ paddingTop }}
    >
      <CoverGradient color={color} />
      <View
        style={{
          width: artworkSize,
          height: artworkSize,
          borderRadius: ARTWORK_RADIUS,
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
            <Ionicons
              name={placeholderIcon}
              size={60}
              color={Colors.foregroundDisabled}
            />
          </View>
        )}
      </View>

      <Text
        accessibilityRole='header'
        className='text-foreground text-2xl font-bold mt-4 text-center'
      >
        {name}
      </Text>
      {artist ? (
        <Text className='text-foreground text-base font-medium mt-1 text-center'>
          {artist}
        </Text>
      ) : null}
      <Text className='text-foreground-soft text-sm mt-1'>{details}</Text>

      {/* Play in the middle, the lesser actions beside it */}
      <View className='flex-row mt-4 items-center'>
        <TouchableOpacity
          accessibilityRole='button'
          accessibilityLabel={t("music.shuffle")}
          onPress={onShuffle}
          style={ROUND_BUTTON}
          className='items-center justify-center rounded-full'
        >
          <Ionicons name='shuffle' size={22} color={Colors.foreground} />
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole='button'
          accessibilityLabel={t("music.play")}
          onPress={onPlay}
          style={{ height: BUTTON_SIZE }}
          className='flex-row items-center bg-white px-9 rounded-full mx-3.5'
        >
          <Ionicons name='play' size={20} color={Colors.black} />
          <Text className='text-black font-semibold ml-2'>
            {t("music.play")}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole='button'
          accessibilityLabel={t(
            isDownloaded
              ? "music.track_options.downloaded"
              : "music.track_options.download",
          )}
          accessibilityState={{ busy: isDownloading }}
          onPress={onDownload}
          disabled={isDownloaded || isDownloading}
          style={ROUND_BUTTON}
          className='items-center justify-center rounded-full'
        >
          {isDownloading ? (
            <ActivityIndicator size={20} color={Colors.foreground} />
          ) : (
            <Ionicons
              name={isDownloaded ? "checkmark-circle" : "download-outline"}
              size={22}
              color={isDownloaded ? Colors.success : Colors.foreground}
            />
          )}
        </TouchableOpacity>
      </View>
    </View>
  );
};
