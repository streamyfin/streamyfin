import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
import type React from "react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import type { OptionGroup } from "@/components/PlatformDropdown";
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
import { SheetMenuRow } from "./SheetRows";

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

const episodeLabel = (episode: BaseItemDto): string =>
  episodeCode(episode, " ") || (episode.Name ?? "");

/** What the episodes without the picked language get in its place. */
const missingText = (
  t: TFunction,
  { items, fallback }: MissingLanguage,
  nameOf: NameOf,
): string => {
  const count = items.length;
  // One episode is named. Told by the number, not by the plural form: Russian
  // has one form for 1, 21 and 31.
  const isOne = count === 1;
  const episode = episodeLabel(items[0]);
  if (!fallback) {
    return isOne
      ? t("item_card.download.episode_gets_default", { episode })
      : t("item_card.download.episodes_get_default", { count });
  }
  if (fallback === NO_SUBTITLES) {
    return isOne
      ? t("item_card.download.episode_gets_no_subtitles", { episode })
      : t("item_card.download.episodes_get_no_subtitles", { count });
  }
  const language = pickLabel(t, fallback, nameOf);
  return isOne
    ? t("item_card.download.episode_gets", { episode, language })
    : t("item_card.download.episodes_get", { count, language });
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

  const note = useMemo(() => {
    const missing = missingLanguage({ items, settings, picks, kind });
    return missing && missingText(t, missing, nameOf);
  }, [items, settings, picks, kind, nameOf, t]);

  // "Unwatched only" can leave a picked language without any episode to offer.
  if (options.length === 0 && !picks[kind]) return null;

  return (
    <SheetMenuRow
      title={title}
      value={
        selected ? pickLabel(t, selected, nameOf) : t("common.track_default")
      }
      note={note}
      groups={groups}
    />
  );
};

/**
 * The audio and subtitle languages of a season or series download, and which
 * episodes lack them. A row with nothing to offer is not there.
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
        title={t("player.menu.subtitles")}
      />
    </>
  );
};
