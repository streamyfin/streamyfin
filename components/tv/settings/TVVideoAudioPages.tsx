/** The TV's pages of the "Video and audio" section: what each hands its page. */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  bitrateChoices,
  subtitleColorChoices,
  subtitleFontChoices,
} from "@/components/settings/sources";
import { useAutoBitrateMeasure } from "@/hooks/useAutoBitrateMeasure";
import { lastMeasureLabel } from "@/utils/autoBitrateLabels";
import type { TVRowPlacement } from "./rows/settingRowProps";
import { TVActionRow } from "./rows/TVActionRow";
import { TVInfoRow } from "./rows/TVInfoRow";
import { TVSettingsPage } from "./TVSettingsPage";

export const AudioSubtitlesTVPage = () => {
  const { t } = useTranslation();
  const sources = useMemo(
    () => ({
      subtitleFonts: subtitleFontChoices(t),
      subtitleColors: subtitleColorChoices(t),
    }),
    [t],
  );
  return <TVSettingsPage page='audio-subtitles' sources={sources} />;
};

const LastMeasure = (placement: TVRowPlacement) => {
  const { t, i18n } = useTranslation();
  const { last } = useAutoBitrateMeasure();
  return (
    <TVInfoRow
      {...placement}
      id='last-measure'
      title={t("home.settings.quality.last_measure")}
      value={lastMeasureLabel(t, last, i18n.language)}
    />
  );
};

const MeasureNow = ({ about, preferred }: TVRowPlacement) => {
  const { t } = useTranslation();
  const { measuring, measure } = useAutoBitrateMeasure();
  const title = t(
    measuring
      ? "home.settings.quality.measuring"
      : "home.settings.quality.measure_now",
  );
  return (
    <TVActionRow
      id='measure-now'
      title={title}
      panel={{ title, about }}
      preferred={preferred}
      busy={measuring}
      onPress={measure}
    />
  );
};

const QUALITY_PIECES = {
  "last-measure": LastMeasure,
  "measure-now": MeasureNow,
};

/** With the measure Auto streams at now, and a way to run one. */
export const QualityTVPage = () => {
  const { t } = useTranslation();
  const sources = useMemo(() => ({ bitrates: bitrateChoices(t) }), [t]);
  return (
    <TVSettingsPage
      page='quality'
      sources={sources}
      pieces={QUALITY_PIECES}
    />
  );
};
