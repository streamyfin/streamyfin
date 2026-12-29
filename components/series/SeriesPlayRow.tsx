import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import type { BottomSheetModal } from "@/components/common/BottomSheetModal";
import { DownloadPageItems } from "@/components/DownloadItem";
import type { SelectedOptions } from "@/components/ItemContent";
import { ItemTechnicalDetailsSheet } from "@/components/ItemTechnicalDetails";
import { MediaSourceButton } from "@/components/MediaSourceButton";
import { PlayButton } from "@/components/PlayButton";
import useDefaultPlaySettings from "@/hooks/useDefaultPlaySettings";
import type { ThemeColors } from "@/hooks/useImageColorsReturn";
import { useSettings } from "@/utils/atoms/settings";
import { seriesDownloadChoices } from "@/utils/downloads/seriesDownloadChoices";
import { episodeCode } from "@/utils/episodeLabel";
import { getSeriesPlaybackTarget } from "@/utils/seriesPlaybackTarget";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";

/** A style, not a class: NativeWind makes `gap-*` of margins, and undoes `mt-*`. */
const ROW = { gap: 14 };

interface Props {
  episodes: BaseItemDto[];
  colors: ThemeColors;
  isOffline: boolean;
}

/** The download of the series, Play with the episode that is up next, and that episode's options. */
export const SeriesPlayRow: React.FC<Props> = ({
  episodes,
  colors,
  isOffline,
}) => {
  const { t } = useTranslation();
  const { settings } = useSettings();
  const target = useMemo(() => getSeriesPlaybackTarget(episodes), [episodes]);
  const choices = useMemo(
    () => seriesDownloadChoices(episodes, target),
    [episodes, target],
  );
  const {
    defaultAudioIndex,
    defaultBitrate,
    defaultMediaSource,
    defaultSubtitleIndex,
  } = useDefaultPlaySettings(target, settings);
  const [selectedOptions, setSelectedOptions] = useState<
    SelectedOptions | undefined
  >(undefined);
  const detailsSheet = useRef<BottomSheetModal>(null);
  const showDetails = useCallback(() => detailsSheet.current?.present(), []);

  // The options belong to the episode Play starts: another one, its own.
  useEffect(() => {
    setSelectedOptions({
      bitrate: defaultBitrate,
      mediaSource: defaultMediaSource ?? undefined,
      audioIndex: defaultAudioIndex,
      subtitleIndex: defaultSubtitleIndex ?? SUBTITLES_OFF,
    });
  }, [
    target?.Id,
    defaultAudioIndex,
    defaultBitrate,
    defaultMediaSource,
    defaultSubtitleIndex,
  ]);

  if (!target || !selectedOptions) return null;

  return (
    <View className='flex-row justify-center items-center mt-4' style={ROW}>
      {!isOffline && (
        <DownloadPageItems
          title={t("item_card.download.download_series")}
          items={episodes}
          choices={choices}
        />
      )}
      <PlayButton
        label={t(
          target.UserData?.PlaybackPositionTicks
            ? "item_card.resume_episode"
            : "item_card.play_episode",
          { episode: episodeCode(target, " ") || (target.Name ?? "") },
        )}
        item={target}
        selectedOptions={selectedOptions}
        colors={colors}
      />
      {!isOffline && (
        <>
          <MediaSourceButton
            item={target}
            selectedOptions={selectedOptions}
            setSelectedOptions={setSelectedOptions}
            onShowDetails={showDetails}
          />
          <ItemTechnicalDetailsSheet
            ref={detailsSheet}
            source={selectedOptions.mediaSource}
          />
        </>
      )}
    </View>
  );
};
