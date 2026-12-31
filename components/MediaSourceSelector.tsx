import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { SheetMenuRow } from "./downloads/SheetRows";
import type { OptionGroup } from "./PlatformDropdown";

interface Props {
  item: BaseItemDto;
  onChange: (value: MediaSourceInfo) => void;
  selected?: MediaSourceInfo | null;
}

export const MediaSourceSelector: React.FC<Props> = ({
  item,
  onChange,
  selected,
}) => {
  const { t } = useTranslation();

  // As the options beside Play name them: two versions can hold the same video.
  const getDisplayName = useCallback(
    (source: MediaSourceInfo) => {
      const video = source.MediaStreams?.find((x) => x.Type === "Video");
      return (
        source.Name ||
        video?.DisplayTitle ||
        t("item_card.source_name", { name: source.Id })
      );
    },
    [t],
  );

  const selectedName = useMemo(() => {
    if (!selected) return "";
    return getDisplayName(selected);
  }, [selected, getDisplayName]);

  const optionGroups: OptionGroup[] = useMemo(
    () => [
      {
        options:
          item.MediaSources?.map((source) => ({
            type: "radio" as const,
            label: getDisplayName(source),
            value: source,
            selected: source.Id === selected?.Id,
            onPress: () => onChange(source),
          })) || [],
      },
    ],
    [item.MediaSources, selected, getDisplayName, onChange],
  );

  // With one version there is nothing to pick.
  if (Platform.isTV || (item.MediaSources?.length ?? 0) < 2) return null;

  return (
    <SheetMenuRow
      title={t("item_card.download.version")}
      value={selectedName}
      groups={optionGroups}
    />
  );
};
