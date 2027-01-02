import { Ionicons } from "@expo/vector-icons";
import type {
  BaseItemDto,
  MediaSourceInfo,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client";
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Platform,
  TouchableOpacity,
  View,
} from "react-native";
import { Colors } from "@/constants/Colors";
import {
  TINTED_ROUND_BUTTON_COLOR,
  TINTED_ROUND_BUTTON_SIZE,
} from "@/constants/TintedPage";
import { useSettings } from "@/utils/atoms/settings";
import {
  type TrackPicks,
  tracksOnVersion,
} from "@/utils/jellyfin/tracksOnVersion";
import { rememberSeriesTrackFromRow } from "@/utils/seriesTrackMemory";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";
import { buildAudioMenu, buildSubtitleMenu } from "@/utils/subtitles/trackMenu";
import { bitrateOptions } from "./BitrateSelector";
import type { SelectedOptions } from "./ItemContent";
import { type OptionGroup, PlatformDropdown } from "./PlatformDropdown";

// @expo/ui's SwiftUI native module (ExpoUI) does not exist in tvOS builds:
// load it lazily, off TV.
const { Image, ProgressView } = Platform.isTV
  ? ({} as typeof import("@expo/ui/swift-ui"))
  : require("@expo/ui/swift-ui");
const { accessibilityLabel, background, frame, shapes } = Platform.isTV
  ? ({} as typeof import("@expo/ui/swift-ui/modifiers"))
  : require("@expo/ui/swift-ui/modifiers");

interface Props extends React.ComponentProps<typeof TouchableOpacity> {
  item?: BaseItemDto | null;
  selectedOptions: SelectedOptions;
  /** Called for what is picked here alone: the page sets the defaults. */
  setSelectedOptions: React.Dispatch<
    React.SetStateAction<SelectedOptions | undefined>
  >;
  /** Opens the file's technical details, from the end of the menu. */
  onShowDetails?: () => void;
}

export const MediaSourceButton: React.FC<Props> = ({
  item,
  selectedOptions,
  setSelectedOptions,
  onShowDetails,
}: Props) => {
  const { t } = useTranslation();
  const { settings } = useSettings();
  const [open, setOpen] = useState(false);
  // Which tracks were picked, and on which version: turning subtitles off is a
  // pick too, though it can look the same as a default.
  const picks = useRef<{ itemId?: string; tracks: TrackPicks }>({ tracks: {} });

  const getMediaSourceDisplayName = useCallback(
    (source: MediaSourceInfo) => {
      const videoStream = source.MediaStreams?.find((x) => x.Type === "Video");
      if (source.Name) return source.Name;
      if (videoStream?.DisplayTitle) return videoStream.DisplayTitle;
      return t("item_card.source_name", { name: source.Id });
    },
    [t],
  );

  const trackLabel = useCallback(
    (s: MediaStream) => s.DisplayTitle || `${t("common.track")} ${s.Index}`,
    [t],
  );

  const audioRows = useMemo(
    () =>
      buildAudioMenu(selectedOptions.mediaSource?.MediaStreams, {
        selectedIndex: selectedOptions.audioIndex,
        isTranscoding: Boolean(selectedOptions.mediaSource?.TranscodingUrl),
        formatLabel: trackLabel,
        originalLabel: t("common.original_audio"),
      }),
    [selectedOptions.mediaSource, selectedOptions.audioIndex, trackLabel, t],
  );

  const subtitleRows = useMemo(
    () =>
      buildSubtitleMenu(selectedOptions.mediaSource?.MediaStreams, {
        selectedIndex: selectedOptions.subtitleIndex ?? SUBTITLES_OFF,
        offLabel: t("common.none"),
        isTranscoding: Boolean(selectedOptions.mediaSource?.TranscodingUrl),
        formatLabel: trackLabel,
      }),
    [selectedOptions.mediaSource, selectedOptions.subtitleIndex, trackLabel, t],
  );

  const optionGroups: OptionGroup[] = useMemo(() => {
    const groups: OptionGroup[] = [];
    const picksOf = ({ Id }: BaseItemDto): TrackPicks =>
      picks.current.itemId === Id ? picks.current.tracks : {};
    const rememberPick = (kind: keyof TrackPicks, index: number) => {
      const source = selectedOptions.mediaSource;
      if (!item || !source) return;
      picks.current = {
        itemId: item.Id,
        tracks: { ...picksOf(item), [kind]: { source, index } },
      };
    };

    // Bitrate group
    groups.push({
      title: t("item_card.quality"),
      options: bitrateOptions(
        t,
        selectedOptions.bitrate,
        selectedOptions.mediaSource,
      ).map(({ label, value: bitrate, selected }) => ({
        type: "radio" as const,
        label,
        value: bitrate,
        selected,
        onPress: () =>
          setSelectedOptions((prev) => prev && { ...prev, bitrate }),
      })),
    });

    // Media Source group (only if multiple sources)
    if (item?.MediaSources && item.MediaSources.length > 1) {
      groups.push({
        title: t("item_card.video"),
        options: item.MediaSources.map((source) => ({
          type: "radio" as const,
          label: getMediaSourceDisplayName(source),
          value: source,
          selected: source.Id === selectedOptions.mediaSource?.Id,
          onPress: () =>
            // The indexes of the version left name other tracks in this one.
            setSelectedOptions(
              (prev) =>
                prev && {
                  ...prev,
                  mediaSource: source,
                  ...tracksOnVersion(item, source, settings, picksOf(item)),
                },
            ),
        })),
      });
    }

    // A pick here is as deliberate as one made inside the player, so it feeds
    // the per-series memory the same way — otherwise the next episode comes
    // back on the server's default track.
    if (audioRows.length > 0) {
      groups.push({
        title: t("item_card.audio"),
        options: audioRows.map((row) => ({
          type: "radio" as const,
          label: row.label,
          value: row.index,
          selected: row.selected,
          onPress: () => {
            setSelectedOptions(
              (prev) => prev && { ...prev, audioIndex: row.index },
            );
            rememberPick("audio", row.index);
            rememberSeriesTrackFromRow({
              item,
              kind: "audio",
              row,
              settings,
            });
          },
        })),
      });
    }

    if (subtitleRows.some((r) => r.kind === "server")) {
      const [noneOption, ...subtitleOptions] = subtitleRows.map((row) => ({
        type: "radio" as const,
        label: row.label,
        value: row.index,
        selected: row.selected,
        onPress: () => {
          setSelectedOptions(
            (prev) => prev && { ...prev, subtitleIndex: row.index },
          );
          rememberPick("subtitle", row.index);
          rememberSeriesTrackFromRow({
            item,
            kind: "subtitle",
            row,
            settings,
          });
        },
      }));

      groups.push({
        title: t("item_card.subtitles.label"),
        options: [noneOption, ...subtitleOptions],
      });
    }

    if (onShowDetails) {
      groups.push({
        options: [
          {
            type: "action" as const,
            label: t("item_card.more_details"),
            systemImage: "info.circle",
            onPress: onShowDetails,
          },
        ],
      });
    }

    return groups;
  }, [
    onShowDetails,
    item,
    selectedOptions,
    audioRows,
    subtitleRows,
    getMediaSourceDisplayName,
    t,
    setSelectedOptions,
    settings,
  ]);

  const size = TINTED_ROUND_BUTTON_SIZE;
  const trigger = (
    <TouchableOpacity
      disabled={!item}
      onPress={() => setOpen(true)}
      className='relative'
    >
      <View
        style={{
          backgroundColor: TINTED_ROUND_BUTTON_COLOR,
          width: size,
          height: size,
        }}
        className='absolute rounded-full'
      />
      <View
        style={{ width: size, height: size }}
        className='rounded-full z-10 items-center justify-center'
      >
        {!item ? (
          <ActivityIndicator size='small' color={Colors.foreground} />
        ) : (
          <Ionicons
            name='options-outline'
            size={22}
            color={Colors.foreground}
          />
        )}
      </View>
    </TouchableOpacity>
  );

  // iOS draws the button in SwiftUI as the menu's own label: a React Native
  // trigger inside the menu is hosted in a view that both layout engines
  // place, and it could be left below its place on the page. The progress
  // view stands for the button while the item loads, so it carries the
  // button's name too.
  const label = [
    frame({ width: size, height: size }),
    background(TINTED_ROUND_BUTTON_COLOR, shapes.circle()),
    accessibilityLabel(t("item_card.media_options")),
  ];
  const nativeLabel =
    Platform.OS !== "ios" || Platform.isTV ? undefined : item ? (
      <Image
        systemName='slider.horizontal.3'
        size={18}
        color={Colors.foreground}
        modifiers={label}
      />
    ) : (
      <ProgressView modifiers={label} />
    );

  return (
    <PlatformDropdown
      groups={optionGroups}
      trigger={trigger}
      nativeLabel={nativeLabel}
      title={t("item_card.media_options")}
      open={open}
      onOpenChange={setOpen}
      bottomSheetConfig={{
        enablePanDownToClose: true,
      }}
    />
  );
};
