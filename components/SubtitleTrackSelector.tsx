import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";
import { buildSubtitleMenu } from "@/utils/subtitles/trackMenu";
import { SheetMenuRow } from "./downloads/SheetRows";
import type { OptionGroup } from "./PlatformDropdown";

interface Props {
  source?: MediaSourceInfo;
  onChange: (value: number) => void;
  selected?: number | undefined;
}

export const SubtitleTrackSelector: React.FC<Props> = ({
  source,
  onChange,
  selected,
}) => {
  const { t } = useTranslation();

  const rows = useMemo(
    () =>
      buildSubtitleMenu(source?.MediaStreams, {
        selectedIndex: selected ?? SUBTITLES_OFF,
        offLabel: t("item_card.none"),
        isTranscoding: Boolean(source?.TranscodingUrl),
        formatLabel: (s) =>
          s.DisplayTitle || t("common.track_number", { number: s.Index }),
      }),
    [source, selected, t],
  );

  const selectedRow = useMemo(
    () => rows.find((r) => r.kind === "server" && r.selected),
    [rows],
  );

  const optionGroups: OptionGroup[] = useMemo(
    () => [
      {
        options: rows.map((row) => ({
          type: "radio" as const,
          label: row.label,
          value: row.index,
          selected: row.selected,
          onPress: () => onChange(row.index),
        })),
      },
    ],
    [rows, onChange],
  );

  // "Off" is always present, so emptiness is about the server tracks.
  if (Platform.isTV || !rows.some((r) => r.kind === "server")) return null;

  return (
    <SheetMenuRow
      title={t("player.menu.subtitles")}
      value={selectedRow?.label ?? t("item_card.none")}
      groups={optionGroups}
    />
  );
};
