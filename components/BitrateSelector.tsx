import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { BITRATES, type Bitrate } from "@/constants/Playback";
import {
  AUTO_BITRATE,
  bitrateLabel,
  bitratesForFile,
  toBitrateRequest,
} from "@/utils/bitrate";
import { SheetMenuRow } from "./downloads/SheetRows";

// The list moved to constants/Playback.ts, which utils read without this
// component's UI.
export type { Bitrate } from "@/constants/Playback";
export { BITRATES };

/**
 * The qualities as the item pages offer them for the version picked, on the
 * phone and on TV, Auto first. Told apart by key: neither Auto nor Max carries a
 * bitrate.
 */
export const bitrateOptions = (
  t: TFunction,
  selected?: Bitrate | null,
  mediaSource?: MediaSourceInfo | null,
) =>
  bitratesForFile(mediaSource, toBitrateRequest(selected ?? AUTO_BITRATE)).map(
    (bitrate) => ({
      label: bitrateLabel(t, bitrate),
      value: bitrate,
      selected: bitrate.key === selected?.key,
    }),
  );

interface Props {
  onChange: (value: Bitrate) => void;
  selected?: Bitrate | null;
  /** Whether a quality is worth offering: whether it is lighter than the files. */
  isOffered: (bitrate: Bitrate) => boolean;
  /** What the download weighs at a quality, or nothing when that is not known. */
  sizeOf: (bitrate: Bitrate) => string | undefined;
}

/** The quality of a download, each with what it weighs. */
export const BitrateSelector: React.FC<Props> = ({
  onChange,
  selected,
  isOffered,
  sizeOf,
}) => {
  const { t } = useTranslation();
  const labelOf = (bitrate: Bitrate) => {
    // A download at Max is the file as it is.
    const name = bitrate.value
      ? bitrate.key
      : t("item_card.download.original_quality");
    return [name, sizeOf(bitrate)].filter(Boolean).join(" · ");
  };
  const shown = BITRATES.find(({ key }) => key === selected?.key);
  // The one picked stays, also where it is not worth it: it can be the default.
  const offered = BITRATES.filter(
    (bitrate) => bitrate === shown || isOffered(bitrate),
  );

  if (Platform.isTV) return null;

  return (
    <SheetMenuRow
      title={t("item_card.quality")}
      value={shown ? labelOf(shown) : ""}
      groups={[
        {
          options: offered.map((bitrate) => ({
            type: "radio" as const,
            label: labelOf(bitrate),
            value: bitrate,
            selected: bitrate === shown,
            onPress: () => onChange(bitrate),
          })),
        },
      ]}
    />
  );
};
