import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
import type React from "react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Platform,
  type StyleProp,
  TouchableOpacity,
  View,
  type ViewStyle,
} from "react-native";
import { Text } from "@/components/common/Text";
import {
  type OptionGroup,
  PlatformDropdown,
} from "@/components/PlatformDropdown";
import { useLanguageNames } from "@/hooks/useLanguageNames";
import {
  type LanguageOption,
  languageChoices,
  type MissingLanguage,
  missingLanguage,
  NO_SUBTITLES,
  pickKey,
  type TrackKind,
} from "@/providers/Downloads/downloadLanguages";
import type { Settings } from "@/utils/atoms/settings";
import { textCollator } from "@/utils/collation";
import { episodeCode } from "@/utils/episodeLabel";
import type { LanguagePicks } from "@/utils/jellyfin/getDefaultPlaySettings";

/** The row for "leave each episode its own". */
const EACH_DEFAULT = "default";

type NameOf = (language: string) => string;

const pickLabel = (
  t: TFunction,
  pick: LanguageOption["pick"],
  nameOf: NameOf,
): string => {
  if (pick === NO_SUBTITLES) return t("item_card.none");
  const language = nameOf(pick.language);
  return pick.forced
    ? t("item_card.download.language_forced", { language })
    : language;
};

interface PickerProps {
  /** The episodes that will be downloaded: the counts are of these. */
  items: BaseItemDto[];
  /**
   * Every episode the sheet can offer, to name the languages by: "Unwatched
   * only", or a season picked after the whole series, can leave a picked one
   * without an episode.
   */
  allItems: BaseItemDto[];
  settings: Settings | null;
  picks: LanguagePicks;
  onChange: (picks: LanguagePicks) => void;
}

const LanguagePicker: React.FC<
  Omit<PickerProps, "allItems"> & {
    kind: TrackKind;
    nameOf: NameOf;
    title: string;
  }
> = ({ items, settings, picks, onChange, kind, nameOf, title }) => {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);

  const { options, total, byDefault } = useMemo(
    () =>
      languageChoices({
        items,
        settings,
        picks,
        kind,
        nameOf,
        collator: textCollator(i18n.language),
      }),
    [items, settings, picks, kind, nameOf, i18n.language],
  );

  const selected = picks[kind] ?? byDefault;

  const groups: OptionGroup[] = useMemo(() => {
    const selectedKey = selected && pickKey(selected);
    const rows = options.map(({ key, pick, episodes }) => {
      const label = pickLabel(t, pick, nameOf);
      return {
        type: "radio" as const,
        label:
          episodes < total
            ? t("item_card.download.language_in_some", {
                language: label,
                episodes,
                total,
              })
            : label,
        value: key,
        selected: key === selectedKey,
        onPress: () => onChange({ ...picks, [kind]: pick }),
      };
    });
    // The way back from a pick. Picking the language they share is not it: the
    // default can be another track in that language.
    if (!byDefault || picks[kind]) {
      rows.unshift({
        type: "radio" as const,
        label: t("common.track_default"),
        value: EACH_DEFAULT,
        selected: !selected,
        onPress: () => onChange({ ...picks, [kind]: undefined }),
      });
    }
    return [{ options: rows }];
  }, [options, total, selected, byDefault, picks, kind, nameOf, onChange, t]);

  if (options.length === 0) return null;

  const value = selected
    ? pickLabel(t, selected, nameOf)
    : t("common.track_default");

  return (
    <PlatformDropdown
      groups={groups}
      trigger={
        <View className='flex flex-col'>
          <Text className='opacity-50 mb-1 text-xs'>{title}</Text>
          <TouchableOpacity
            className='bg-surface h-10 rounded-xl border-surface-raised border px-3 py-2 flex flex-row items-center justify-between'
            onPress={() => setOpen(true)}
          >
            <Text numberOfLines={1}>{value}</Text>
          </TouchableOpacity>
        </View>
      }
      title={title}
      accessibilityLabel={title}
      accessibilityValue={value}
      open={open}
      onOpenChange={setOpen}
      onOptionSelect={() => setOpen(false)}
      expoUIConfig={{ hostStyle: { flex: 1 } }}
      bottomSheetConfig={{ enablePanDownToClose: true }}
    />
  );
};

/**
 * The audio and subtitle languages of a season or series download, beside
 * Quality. A picker with nothing to offer is not there.
 */
export const DownloadLanguagePickers: React.FC<PickerProps> = (props) => {
  const { t } = useTranslation();
  const nameOf = useLanguageNames(props.allItems);
  if (Platform.isTV) return null;
  return (
    <>
      <LanguagePicker
        {...props}
        kind='audio'
        nameOf={nameOf}
        title={t("item_card.audio")}
      />
      <LanguagePicker
        {...props}
        kind='subtitle'
        nameOf={nameOf}
        title={t("item_card.subtitles.label")}
      />
    </>
  );
};

const episodeLabel = (episode: BaseItemDto): string =>
  episodeCode(episode, " ") || (episode.Name ?? "");

const missingText = (
  t: TFunction,
  kind: TrackKind,
  { pick, items, fallback }: MissingLanguage,
  nameOf: NameOf,
): string => {
  const params = {
    count: items.length,
    episode: episodeLabel(items[0]),
    language: pickLabel(t, pick, nameOf),
    fallback: fallback && pickLabel(t, fallback, nameOf),
  };
  if (kind === "audio") {
    return fallback
      ? t("item_card.download.missing_audio", params)
      : t("item_card.download.missing_audio_default", params);
  }
  if (fallback === NO_SUBTITLES) {
    return t("item_card.download.missing_subtitles_none", params);
  }
  return fallback
    ? t("item_card.download.missing_subtitles", params)
    : t("item_card.download.missing_subtitles_default", params);
};

/** Which episodes lack a picked language, and what they get instead. */
export const DownloadLanguageNotes: React.FC<
  Omit<PickerProps, "onChange"> & { style?: StyleProp<ViewStyle> }
> = ({ items, allItems, settings, picks, style }) => {
  const { t } = useTranslation();
  const nameOf = useLanguageNames(allItems);
  const notes = useMemo(
    () =>
      (["audio", "subtitle"] as const).flatMap((kind) => {
        const missing = missingLanguage({ items, settings, picks, kind });
        return missing ? [missingText(t, kind, missing, nameOf)] : [];
      }),
    [items, settings, picks, nameOf, t],
  );
  if (notes.length === 0) return null;
  return (
    <View style={style}>
      {notes.map((note) => (
        <Text key={note} className='text-sm text-neutral-300'>
          {note}
        </Text>
      ))}
    </View>
  );
};
