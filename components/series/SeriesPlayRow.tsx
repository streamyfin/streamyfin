import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type React from "react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { TouchableOpacity, View } from "react-native";
import { DownloadPageItems } from "@/components/DownloadItem";
import { PlayButton } from "@/components/PlayButton";
import {
  TINTED_ROUND_BUTTON_COLOR,
  TINTED_ROUND_BUTTON_SIZE,
} from "@/constants/TintedPage";
import useDefaultPlaySettings from "@/hooks/useDefaultPlaySettings";
import type { ThemeColors } from "@/hooks/useImageColorsReturn";
import { playableQueueItems, useShuffleQueue } from "@/hooks/useShuffleQueue";
import { useSettings } from "@/utils/atoms/settings";
import { getSeriesPlaybackTarget } from "@/utils/seriesPlaybackTarget";

/** A style, not a class: NativeWind makes `gap-*` of margins, and undoes `mt-*`. */
const ROW = { gap: 14 };
const ROUND_BUTTON = {
  width: TINTED_ROUND_BUTTON_SIZE,
  height: TINTED_ROUND_BUTTON_SIZE,
  backgroundColor: TINTED_ROUND_BUTTON_COLOR,
};

interface Props {
  episodes: BaseItemDto[];
  colors: ThemeColors;
  isOffline: boolean;
}

/** Shuffle, Play with the episode that is up next, and the download of the series. */
export const SeriesPlayRow: React.FC<Props> = ({
  episodes,
  colors,
  isOffline,
}) => {
  const { t } = useTranslation();
  const { settings } = useSettings();
  const { startShuffle } = useShuffleQueue();
  const target = useMemo(() => getSeriesPlaybackTarget(episodes), [episodes]);
  const {
    defaultAudioIndex,
    defaultBitrate,
    defaultMediaSource,
    defaultSubtitleIndex,
  } = useDefaultPlaySettings(target, settings);
  const canShuffle = playableQueueItems(episodes).length > 1;

  return (
    <View className='flex-row justify-center items-center mt-4' style={ROW}>
      {canShuffle && (
        <TouchableOpacity
          accessibilityRole='button'
          accessibilityLabel={t("player.shuffle")}
          onPress={() => startShuffle(episodes, { isOffline })}
          style={ROUND_BUTTON}
          className='items-center justify-center rounded-full'
        >
          <Ionicons name='shuffle' size={22} color='white' />
        </TouchableOpacity>
      )}
      {target && (
        <PlayButton
          fit
          label={t(
            target.UserData?.PlaybackPositionTicks
              ? "item_card.resume_episode"
              : "item_card.play_episode",
            {
              episode: `S${target.ParentIndexNumber} E${target.IndexNumber}`,
            },
          )}
          item={target}
          selectedOptions={{
            bitrate: defaultBitrate,
            mediaSource: defaultMediaSource ?? undefined,
            audioIndex: defaultAudioIndex,
            subtitleIndex: defaultSubtitleIndex ?? -1,
          }}
          colors={colors}
        />
      )}
      {!isOffline && (
        <DownloadPageItems
          title={t("item_card.download.download_series")}
          items={episodes}
        />
      )}
    </View>
  );
};
