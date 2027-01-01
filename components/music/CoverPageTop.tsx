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
import { DownloadRing } from "@/components/music/DownloadRing";
import { Colors } from "@/constants/Colors";
import {
  PLAY_ROW,
  TINTED_ROUND_BUTTON_COLOR,
  TINTED_ROUND_BUTTON_SIZE,
} from "@/constants/TintedPage";
import { tintedButtonColor } from "@/utils/remotePlayer/remoteTint";

const ARTWORK_RADIUS = 10;
const BUTTON_SIZE = TINTED_ROUND_BUTTON_SIZE;
/** The artist is one short line: make it easier to hit. */
const ARTIST_HIT_SLOP = { top: 4, bottom: 10, left: 20, right: 20 };
const ROUND_BUTTON = {
  width: BUTTON_SIZE,
  height: BUTTON_SIZE,
  backgroundColor: TINTED_ROUND_BUTTON_COLOR,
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
  /** A person's picture is round, a cover is square. */
  round?: boolean;
  paddingTop: number;
  onLayout: (event: LayoutChangeEvent) => void;
  /** Without it Shuffle takes the place of Play. */
  onPlay?: () => void;
  /** What Play says when it does not play all of the page. */
  playLabel?: string;
  onShuffle: () => void;
  /** The songs to shuffle are still on their way. */
  isShuffling?: boolean;
  /** Without it there is no download button. */
  onDownload?: () => void;
  isDownloading?: boolean;
  /** How far the download is, 0 to 100. */
  downloadPercent?: number;
  isDownloaded?: boolean;
}

/** The top of an album's, a playlist's or an artist's page. `useCoverPage` gives most of its props. */
export const CoverPageTop = ({
  name,
  artist,
  onArtistPress,
  details,
  imageUrl,
  color,
  placeholderIcon,
  artworkSize,
  round = false,
  paddingTop,
  onLayout,
  onPlay,
  playLabel,
  onShuffle,
  isShuffling = false,
  onDownload,
  isDownloading = false,
  downloadPercent = 0,
  isDownloaded = false,
}: Props) => {
  const { t } = useTranslation();
  const mainLabel = onPlay
    ? (playLabel ?? t("music.play"))
    : t("music.shuffle");
  const isMainBusy = !onPlay && isShuffling;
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
          borderRadius: round ? artworkSize / 2 : ARTWORK_RADIUS,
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
      <View
        testID='cover-buttons'
        className='flex-row items-center'
        style={PLAY_ROW}
      >
        {onPlay ? (
          <TouchableOpacity
            accessibilityRole='button'
            accessibilityLabel={t("music.shuffle")}
            accessibilityState={{ busy: isShuffling }}
            onPress={onShuffle}
            disabled={isShuffling}
            style={ROUND_BUTTON}
            className='items-center justify-center rounded-full'
          >
            {isShuffling ? (
              <ActivityIndicator size={20} color='white' />
            ) : (
              <Ionicons name='shuffle' size={22} color='white' />
            )}
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          accessibilityRole='button'
          accessibilityLabel={mainLabel}
          accessibilityState={{ busy: isMainBusy }}
          onPress={onPlay ?? onShuffle}
          disabled={isMainBusy}
          style={{
            height: BUTTON_SIZE,
            backgroundColor: tintedButtonColor(color),
          }}
          className='flex-row items-center px-9 rounded-full'
        >
          {isMainBusy ? (
            <ActivityIndicator size={20} color='black' />
          ) : (
            <Ionicons
              name={onPlay ? "play" : "shuffle"}
              size={20}
              color='black'
            />
          )}
          <Text className='text-black font-semibold ml-2'>{mainLabel}</Text>
        </TouchableOpacity>
        {onDownload ? (
          <TouchableOpacity
            accessibilityRole='button'
            accessibilityLabel={t(
              isDownloading
                ? "music.track_options.downloading"
                : isDownloaded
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
              <DownloadRing
                size={22}
                percent={downloadPercent}
                color={Colors.white}
              />
            ) : (
              <Ionicons
                name={isDownloaded ? "checkmark-circle" : "download-outline"}
                size={22}
                color={isDownloaded ? "#22c55e" : "white"}
              />
            )}
          </TouchableOpacity>
        ) : null}
      </View>
    </View>
  );
};
