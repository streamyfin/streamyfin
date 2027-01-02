import type {
  MediaSourceInfo,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client/models";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import {
  audioDisplayTitle,
  tagOriginalAudioTrack,
} from "@/utils/jellyfin/trackLabel";
import { SheetMenuRow } from "./downloads/SheetRows";
import type { OptionGroup } from "./PlatformDropdown";

interface Props {
  source?: MediaSourceInfo;
  onChange: (value: number) => void;
  selected?: number | undefined;
}

export const AudioTrackSelector: React.FC<Props> = ({
  source,
  onChange,
  selected,
}) => {
  const { t } = useTranslation();
  const originalLabel = t("common.original_audio");

  const audioStreams = useMemo(
    () => source?.MediaStreams?.filter((x) => x.Type === "Audio"),
    [source],
  );

  const selectedAudioSteam = useMemo(
    () => audioStreams?.find((x) => x.Index === selected),
    [audioStreams, selected],
  );

  // One label for the row and for the trigger, so the closed selector reads
  // like the option that was picked.
  const labelFor = useCallback(
    (audio: MediaStream, position: number) =>
      tagOriginalAudioTrack(
        audioDisplayTitle(audio) ||
          t("common.track_number", { number: position + 1 }),
        audio,
        originalLabel,
      ),
    [originalLabel, t],
  );

  const selectedName =
    selectedAudioSteam &&
    labelFor(
      selectedAudioSteam,
      audioStreams?.indexOf(selectedAudioSteam) ?? 0,
    );

  const optionGroups: OptionGroup[] = useMemo(
    () => [
      {
        options:
          audioStreams?.map((audio, idx) => ({
            type: "radio" as const,
            label: labelFor(audio, idx),
            value: audio.Index ?? idx,
            selected: audio.Index === selected,
            onPress: () => {
              if (audio.Index !== null && audio.Index !== undefined) {
                onChange(audio.Index);
              }
            },
          })) || [],
      },
    ],
    [audioStreams, selected, onChange, labelFor],
  );

  if (Platform.isTV || !audioStreams?.length) return null;

  return (
    <SheetMenuRow
      title={t("item_card.audio")}
      value={selectedName ?? ""}
      groups={optionGroups}
    />
  );
};
