import { Ionicons } from "@expo/vector-icons";
import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
import type React from "react";
import { useTranslation } from "react-i18next";
import { type StyleProp, View, type ViewStyle } from "react-native";
import { TouchableOpacity } from "react-native-gesture-handler";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import {
  countSeasons,
  type DownloadChoice,
  totalSize,
} from "@/utils/downloads/seriesDownloadChoices";
import { episodeCode } from "@/utils/episodeLabel";
import { seasonLabel } from "@/utils/seasonLabel";

interface Props {
  choices: DownloadChoice[];
  selected: DownloadChoice["kind"];
  onSelect: (kind: DownloadChoice["kind"]) => void;
  /** Whether an episode is on the device already. */
  isDownloaded: (id: string | undefined) => boolean;
  /** Whether an episode is coming down, or queued to. */
  isOnItsWay: (id: string | undefined) => boolean;
  /** The files come down as they are, so what they weigh is known. */
  showSizes: boolean;
  /** Watched episodes are left out of a season and of the series. */
  unwatchedOnly: boolean;
  /** The version picked, which only a download of a single episode takes. */
  pickedSource?: MediaSourceInfo;
  // The sheet's space-y column spaces its children through this.
  style?: StyleProp<ViewStyle>;
}

const titleOf = (t: TFunction, { kind, items }: DownloadChoice): string => {
  const [first] = items;
  if (kind === "series") return t("item_card.download.entire_series");
  if (kind === "season")
    return seasonLabel(t, first.SeasonName, first.ParentIndexNumber);
  return episodeCode(first, " ") || (first.Name ?? "");
};

const detailOf = (
  t: TFunction,
  { kind, items }: DownloadChoice,
  left: DownloadChoice["items"],
  {
    showSizes,
    unwatchedOnly,
    pickedSource,
    isDownloaded,
  }: Pick<
    Props,
    "showSizes" | "unwatchedOnly" | "pickedSource" | "isDownloaded"
  >,
): string => {
  if (left.length === 0)
    return items.every(({ Id }) => isDownloaded(Id))
      ? t("item_card.download.already_downloaded")
      : t("home.downloads.live_activity.downloading");
  const fetched =
    unwatchedOnly && kind !== "episode"
      ? left.filter(({ UserData }) => !UserData?.Played)
      : left;
  const facts: string[] = [];
  if (kind === "episode") facts.push(items[0].Name ?? "");
  else {
    if (kind === "series")
      facts.push(
        t("item_card.download.seasons", { count: countSeasons(fetched) }),
      );
    facts.push(t("item_card.download.episodes", { count: fetched.length }));
  }
  const size = showSizes
    ? totalSize(fetched, fetched.length === 1 ? pickedSource : undefined)
    : null;
  if (size) facts.push(size.bytesToReadable(1));
  return facts.filter(Boolean).join(" · ");
};

/** What to download of a series: the episode that is up next, its season, or all of it. */
export const DownloadChoiceList: React.FC<Props> = ({
  choices,
  selected,
  onSelect,
  isDownloaded,
  isOnItsWay,
  showSizes,
  unwatchedOnly,
  pickedSource,
  style,
}) => {
  const { t } = useTranslation();
  return (
    <View
      style={style}
      accessibilityRole='radiogroup'
      className='bg-surface-raised rounded-xl overflow-hidden'
    >
      {choices.map((choice, index) => {
        const isSelected = choice.kind === selected;
        const left = choice.items.filter(
          ({ Id }) => !isDownloaded(Id) && !isOnItsWay(Id),
        );
        const title = titleOf(t, choice);
        const detail = detailOf(t, choice, left, {
          showSizes,
          unwatchedOnly,
          pickedSource,
          isDownloaded,
        });
        return (
          <TouchableOpacity
            key={choice.kind}
            testID={`download-choice-${choice.kind}`}
            accessibilityRole='radio'
            accessibilityLabel={`${title}, ${detail}`}
            accessibilityState={{
              checked: isSelected,
              disabled: left.length === 0,
            }}
            disabled={left.length === 0}
            onPress={() => onSelect(choice.kind)}
          >
            <View
              className={`flex-row items-center justify-between px-4 py-3 ${index > 0 ? "border-t border-outline" : ""} ${left.length === 0 ? "opacity-50" : ""}`}
            >
              <View className='flex-1 mr-3'>
                <Text className='text-foreground text-base font-medium'>
                  {title}
                </Text>
                <Text
                  numberOfLines={1}
                  className='text-foreground-muted text-sm'
                >
                  {detail}
                </Text>
              </View>
              <Ionicons
                name={isSelected ? "checkmark-circle" : "ellipse-outline"}
                size={24}
                color={isSelected ? Colors.primary : Colors.foregroundDisabled}
              />
            </View>
          </TouchableOpacity>
        );
      })}
    </View>
  );
};
