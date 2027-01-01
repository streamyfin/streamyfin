import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type React from "react";
import {
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import type { BottomSheetModal } from "@/components/common/BottomSheetModal";
import { DownloadPageItems } from "@/components/DownloadItem";
import type { SelectedOptions } from "@/components/ItemContent";
import { ItemTechnicalDetailsSheet } from "@/components/ItemTechnicalDetails";
import { MediaSourceButton } from "@/components/MediaSourceButton";
import { PlayButton } from "@/components/PlayButton";
import { PLAY_ROW } from "@/constants/TintedPage";
import useDefaultPlaySettings from "@/hooks/useDefaultPlaySettings";
import type { ThemeColors } from "@/hooks/useImageColorsReturn";
import { useOpensDownload } from "@/hooks/useOpensDownload";
import { useVersionItemState } from "@/hooks/useVersionItem";
import { useDownload } from "@/providers/DownloadProvider";
import { useSettings } from "@/utils/atoms/settings";
import { recordedTracks } from "@/utils/downloads/recordedTracks";
import { seriesDownloadChoices } from "@/utils/downloads/seriesDownloadChoices";
import { episodeCode } from "@/utils/episodeLabel";
import { getPlayingRunTimeTicks } from "@/utils/jellyfin/mediaSourceVersion";
import { getSeriesPlaybackTarget } from "@/utils/seriesPlaybackTarget";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";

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
  // A download has the tracks it was pulled with, which only its record names.
  const { getDownloadedItemById } = useDownload();
  const recorded =
    isOffline && target?.Id
      ? recordedTracks(getDownloadedItemById(target.Id)?.userData)
      : undefined;
  const audioIndex = recorded?.audioStreamIndex ?? defaultAudioIndex;
  const subtitleIndex =
    recorded?.subtitleStreamIndex ?? defaultSubtitleIndex ?? SUBTITLES_OFF;
  const [selectedOptions, setSelectedOptions] = useState<
    SelectedOptions | undefined
  >(undefined);
  const detailsSheet = useRef<BottomSheetModal>(null);
  const showDetails = useCallback(() => detailsSheet.current?.present(), []);

  // The episode something was picked for, null while all is as it came.
  const pickedFor = useRef<string | null>(null);
  const pickOptions = useCallback(
    (action: SetStateAction<SelectedOptions | undefined>) => {
      pickedFor.current = target?.Id ?? null;
      setSelectedOptions(action);
    },
    [target?.Id],
  );

  // The options belong to the episode Play starts: another one, its own. The
  // same one comes again after each playback, and keeps what was picked for it
  // as long as it has that version.
  useEffect(() => {
    const isPicked = !!target?.Id && pickedFor.current === target.Id;
    setSelectedOptions((prev) => {
      const source =
        isPicked &&
        target.MediaSources?.find(({ Id }) => Id === prev?.mediaSource?.Id);
      if (prev && source) return { ...prev, mediaSource: source };
      return {
        bitrate: defaultBitrate,
        mediaSource: defaultMediaSource ?? undefined,
        audioIndex,
        subtitleIndex,
      };
    });
  }, [target, audioIndex, defaultBitrate, defaultMediaSource, subtitleIndex]);

  // On Jellyfin 12 each version keeps its own resume point. A download has the
  // episode's, as on the item page.
  const opensDownload = useOpensDownload(target?.Id, isOffline);
  const { versionItem, isPending: isVersionPending } = useVersionItemState(
    target,
    target?.MediaSources,
    opensDownload ? undefined : selectedOptions?.mediaSource?.Id,
  );
  const playItem = useMemo(
    () =>
      target && versionItem && versionItem !== target
        ? {
            ...target,
            RunTimeTicks: getPlayingRunTimeTicks(target, versionItem),
            UserData: versionItem.UserData,
          }
        : target,
    [target, versionItem],
  );

  if (!target || !playItem || !selectedOptions) return null;

  const hasDetails = !!selectedOptions.mediaSource?.MediaStreams?.length;

  return (
    <View className='flex-row justify-center items-center' style={PLAY_ROW}>
      {!isOffline && (
        <DownloadPageItems
          title={t("item_card.download.download_series")}
          items={episodes}
          choices={choices}
        />
      )}
      <PlayButton
        label={t(
          playItem.UserData?.PlaybackPositionTicks
            ? "item_card.resume_episode"
            : "item_card.play_episode",
          { episode: episodeCode(target, " ") || (target.Name ?? "") },
        )}
        item={playItem}
        selectedOptions={selectedOptions}
        colors={colors}
        disabled={isVersionPending}
      />
      {!isOffline && (
        <>
          <MediaSourceButton
            item={target}
            selectedOptions={selectedOptions}
            setSelectedOptions={pickOptions}
            onShowDetails={hasDetails ? showDetails : undefined}
          />
          {hasDetails && (
            <ItemTechnicalDetailsSheet
              ref={detailsSheet}
              source={selectedOptions.mediaSource}
            />
          )}
        </>
      )}
    </View>
  );
};
