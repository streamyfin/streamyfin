import type { TFunction } from "i18next";
import type React from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { TouchableOpacity } from "react-native-gesture-handler";
import { RowText } from "@/components/settings/rows/RowFrame";
import { Colors } from "@/constants/Colors";
import type { DownloadChoice } from "@/utils/downloads/seriesDownloadChoices";
import { episodeCode } from "@/utils/episodeLabel";
import { seasonLabel } from "@/utils/seasonLabel";

type Kind = DownloadChoice["kind"];

/** Past it the tabs would each shrink to a size of their own to fit. */
const MAX_FONT_SCALE = 1.2;

interface Props {
  choices: DownloadChoice[];
  selected: Kind;
  onSelect: (kind: Kind) => void;
  /** Whether there is something of it still to download. */
  hasLeft: (choice: DownloadChoice) => boolean;
  isDownloaded: (id: string | undefined) => boolean;
}

const labelOf = (
  t: TFunction,
  { kind, items: [first] }: DownloadChoice,
  hasSeasons: boolean,
): string => {
  if (kind === "series") return t("item_card.download.entire_series");
  if (kind === "episode") return episodeCode(first, " ") || (first.Name ?? "");
  return hasSeasons
    ? t("item_card.seasons")
    : seasonLabel(t, first.SeasonName, first.ParentIndexNumber);
};

/** What to download of a series: the episode that is up next, seasons of it, or all of it. */
export const DownloadTabs: React.FC<Props> = ({
  choices,
  selected,
  onSelect,
  hasLeft,
  isDownloaded,
}) => {
  const { t } = useTranslation();
  const hasSeasons = choices.some(({ kind }) => kind === "series");
  return (
    <View accessibilityRole='tablist' style={styles.track}>
      {choices.map((choice) => {
        const { kind, items } = choice;
        const isSelected = kind === selected;
        const disabled = !hasLeft(choice);
        const label = labelOf(t, choice, hasSeasons);
        const why = items.every(({ Id }) => isDownloaded(Id))
          ? t("item_card.download.already_downloaded")
          : t("home.downloads.live_activity.downloading");
        return (
          <View key={kind} style={styles.slot}>
            <TouchableOpacity
              testID={`download-choice-${kind}`}
              accessibilityRole='tab'
              accessibilityLabel={disabled ? `${label}, ${why}` : label}
              accessibilityState={{ selected: isSelected, disabled }}
              disabled={disabled}
              onPress={() => onSelect(kind)}
            >
              <View style={[styles.tab, isSelected && styles.selected]}>
                <RowText
                  numberOfLines={1}
                  // Three words share the width: a long one gets smaller first.
                  adjustsFontSizeToFit
                  minimumFontScale={0.6}
                  maxFontSizeMultiplier={MAX_FONT_SCALE}
                  style={[
                    styles.label,
                    isSelected && styles.selectedLabel,
                    disabled && styles.disabledLabel,
                  ]}
                >
                  {label}
                </RowText>
              </View>
            </TouchableOpacity>
          </View>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  track: {
    flexDirection: "row",
    backgroundColor: Colors.surfaceRaised,
    borderRadius: 12,
    padding: 3,
    gap: 2,
  },
  slot: { flex: 1 },
  tab: {
    minHeight: 34,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  selected: { backgroundColor: Colors.surfaceHigh },
  label: { fontSize: 14, color: Colors.foregroundMuted },
  selectedLabel: { color: Colors.foreground, fontWeight: "600" },
  disabledLabel: { color: Colors.foregroundDisabled },
});
