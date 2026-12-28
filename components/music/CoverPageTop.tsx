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

const ARTWORK_RADIUS = 10;
const BUTTON_SIZE = 48;
/** The artist is one short line: make it easier to hit. */
const ARTIST_HIT_SLOP = { top: 4, bottom: 10, left: 20, right: 20 };
/** The buttons beside Play, on an artist's page too. */
export const ROUND_BUTTON = {
  width: BUTTON_SIZE,
  height: BUTTON_SIZE,
  backgroundColor: "rgba(255, 255, 255, 0.15)",
};

interface Props {
  name: string;
  /** Under the name: who an album is by. */
  artist?: string | null;
  /** Opens the artist. Without it the name is only text. */
  onArtistPress?: () => void;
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
  onArtistPress,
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
          backgroundColor: "#1a1a1a",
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
          <View className='flex-1 items-center justify-center bg-neutral-800'>
            <Ionicons name={placeholderIcon} size={60} color='#666' />
          </View>
        )}
      </View>

      <Text
        accessibilityRole='header'
        className='text-white text-2xl font-bold mt-4 text-center'
      >
        {name}
      </Text>
      {artist ? (
        <TouchableOpacity
          className='mt-1'
          accessibilityRole={onArtistPress ? "button" : "text"}
          accessibilityHint={
            onArtistPress ? t("music.track_options.go_to_artist") : undefined
          }
          onPress={onArtistPress}
          disabled={!onArtistPress}
          hitSlop={ARTIST_HIT_SLOP}
        >
          <Text className='text-white text-base font-medium text-center'>
            {artist}
          </Text>
        </TouchableOpacity>
      ) : null}
      <Text className='text-white/70 text-sm mt-1'>{details}</Text>

      {/* Play in the middle, the lesser actions beside it */}
      <View className='flex-row mt-4 items-center'>
        <TouchableOpacity
          accessibilityRole='button'
          accessibilityLabel={t("music.shuffle")}
          onPress={onShuffle}
          style={ROUND_BUTTON}
          className='items-center justify-center rounded-full'
        >
          <Ionicons name='shuffle' size={22} color='white' />
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole='button'
          accessibilityLabel={t("music.play")}
          onPress={onPlay}
          style={{ height: BUTTON_SIZE }}
          className='flex-row items-center bg-white px-9 rounded-full mx-3.5'
        >
          <Ionicons name='play' size={20} color='black' />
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
            <ActivityIndicator size={20} color='white' />
          ) : (
            <Ionicons
              name={isDownloaded ? "checkmark-circle" : "download-outline"}
              size={22}
              color={isDownloaded ? "#22c55e" : "white"}
            />
          )}
        </TouchableOpacity>
      </View>
    </View>
  );
};
